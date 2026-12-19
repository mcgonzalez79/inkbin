// Database side of the lookup: the response cache, the shared rate limiter,
// and saving matches into the series and issues tables.

import type { SupabaseClient } from 'npm:@supabase/supabase-js@2';
import { ConfigError, RateLimited } from './types.ts';
import type { Fetcher, IssueDetail, SavedIssue, SeriesDetail, Source } from './types.ts';

/** Longest a lookup waits for a rate-limit slot before telling the app to retry later. */
const MAX_WAIT_SECONDS = 6;
const DAY_MS = 86_400_000;

/** True for a list answer with nothing in it, which is cached for a shorter time. */
function isEmpty(body: unknown): boolean {
  const b = body as { count?: number; number_of_total_results?: number; results?: unknown };
  return b?.count === 0 || b?.number_of_total_results === 0 || (Array.isArray(b?.results) && b.results.length === 0);
}

export interface FetcherDeps {
  db: SupabaseClient;
  source: Source;
  /** Called once, before the first request in a lookup that isn't answered from the cache. */
  beforeNetwork?: () => Promise<void>;
  fetchImpl?: typeof fetch;
  sleep?: (ms: number) => Promise<void>;
}

export function makeFetcher({ db, source, beforeNetwork, fetchImpl = fetch, sleep }: FetcherDeps): Fetcher {
  const wait = sleep ?? ((ms: number) => new Promise((r) => setTimeout(r, ms)));

  const takeSlot = async (rateKey: string, limits: unknown) => {
    for (let attempt = 0; attempt < 4; attempt++) {
      const { data, error } = await db.rpc('take_api_call', { p_key: rateKey, p_limits: limits });
      if (error) throw new Error(`Rate limiter failed: ${error.message}. Has the lookup migration been run?`);
      const seconds = Number(data);
      if (seconds === 0) return;
      if (seconds > MAX_WAIT_SECONDS) throw new RateLimited(source, seconds);
      await wait(seconds * 1000);
    }
    throw new RateLimited(source, MAX_WAIT_SECONDS);
  };

  return async (url, { rateKey, limits, cacheKey, ttlDays, headers, validate }) => {
    const { data: hit } = await db
      .from('lookup_cache')
      .select('response, fetched_at')
      .eq('source', source)
      .eq('query_key', cacheKey)
      .maybeSingle();
    if (hit) {
      const age = Date.now() - new Date(hit.fetched_at).getTime();
      if (age < (isEmpty(hit.response) ? 1 : ttlDays) * DAY_MS) return hit.response;
    }

    await beforeNetwork?.();
    await takeSlot(rateKey, limits);

    const res = await fetchImpl(url, { headers });
    if (res.status === 429) {
      const retry = Math.max(1, Number(res.headers.get('Retry-After')) || 60);
      await db.rpc('block_api', { p_key: rateKey, p_seconds: retry });
      throw new RateLimited(source, retry);
    }
    if (res.status === 401 || res.status === 403) {
      throw new ConfigError(
        source === 'metron'
          ? 'Metron did not accept the username and password. Check METRON_USERNAME (your Metron username, not your email) and METRON_PASSWORD.'
          : 'Comic Vine refused the request. Check COMICVINE_API_KEY.',
      );
    }
    if (!res.ok) throw new Error(`${source === 'metron' ? 'Metron' : 'Comic Vine'} answered HTTP ${res.status}.`);

    const body = await res.json();
    validate?.(body);
    await db
      .from('lookup_cache')
      .upsert({ source, query_key: cacheKey, response: body, fetched_at: new Date().toISOString() }, { onConflict: 'source,query_key' });
    return body;
  };
}

const ISSUE_SELECT =
  'id, series_id, issue_number, cover_date, year, variant, printing, upc, genres, characters, creators, cover_image_url, metron_id, comicvine_id, ' +
  'series:series_id (id, title, run, publisher, start_year, end_year, total_issues, ongoing, metron_id, comicvine_id)';

const idColumns = (source: Source) =>
  source === 'metron' ? (['metron_id', 'comicvine_id'] as const) : (['comicvine_id', 'metron_id'] as const);

/** Finds the series by its id in this source, or by the other database's id, and updates or adds it. */
async function saveSeries(db: SupabaseClient, s: SeriesDetail): Promise<number> {
  const [own, other] = idColumns(s.source);
  let { data: row } = await db.from('series').select('id').eq(own, s.id).maybeSingle();
  if (!row && s.otherId) {
    ({ data: row } = await db.from('series').select('id').eq(other, s.otherId).is(own, null).maybeSingle());
  }
  const fields: Record<string, unknown> = {
    title: s.title,
    run: s.startYear ? String(s.startYear) : s.volume ? `Vol. ${s.volume}` : null,
    publisher: s.publisher,
    start_year: s.startYear,
    end_year: s.endYear,
    total_issues: s.totalIssues,
    ongoing: s.ongoing,
    [own]: s.id,
  };
  if (s.otherId) fields[other] = s.otherId;
  // Metron is the main source: Comic Vine never overwrites a series Metron filled in.
  if (row && s.source === 'comicvine') {
    const { data: existing } = await db.from('series').select('metron_id').eq('id', row.id).single();
    if (existing?.metron_id) return row.id;
  }
  const write = () =>
    row
      ? db.from('series').update(fields).eq('id', row.id).select('id').single()
      : db.from('series').insert(fields).select('id').single();
  let { data, error } = await write();
  if (error?.code === '23505' && fields[other] !== undefined) {
    // Another row already holds the other database's id: keep the two apart.
    delete fields[other];
    ({ data, error } = await write());
  }
  if (error || !data) throw new Error(`Saving the series failed: ${error?.message}`);
  return data.id;
}

/** Saves a database match into series and issues and returns the saved issue. */
export async function saveIssue(db: SupabaseClient, d: IssueDetail): Promise<SavedIssue> {
  const seriesId = await saveSeries(db, d.series);
  const [own, other] = idColumns(d.source);

  const find = (col: string, id: number) => {
    let q = db.from('issues').select('id, metron_id').eq(col, id).eq('printing', 1);
    q = d.variant === null ? q.is('variant', null) : q.eq('variant', d.variant);
    return q.maybeSingle();
  };
  let { data: row } = await find(own, d.id);
  if (!row && d.otherId) ({ data: row } = await find(other, d.otherId));

  const fields: Record<string, unknown> = {
    series_id: seriesId,
    issue_number: d.number,
    cover_date: d.coverDate,
    year: d.year,
    variant: d.variant,
    printing: 1,
    upc: d.upc,
    genres: d.genres,
    characters: d.characters,
    creators: d.creators,
    cover_image_url: d.image,
    [own]: d.id,
  };
  if (d.otherId) fields[other] = d.otherId;

  let id: number;
  if (row && d.source === 'comicvine' && row.metron_id) {
    id = row.id; // already filled in from Metron
  } else {
    const write = () =>
      row
        ? db.from('issues').update(fields).eq('id', row.id).select('id').single()
        : db.from('issues').insert(fields).select('id').single();
    let { data, error } = await write();
    if (error?.code === '23505' && fields[other] !== undefined) {
      delete fields[other];
      ({ data, error } = await write());
    }
    if (error || !data) throw new Error(`Saving the issue failed: ${error?.message}`);
    id = data.id;
  }

  const { data: saved, error } = await db.from('issues').select(ISSUE_SELECT).eq('id', id).single();
  if (error) throw new Error(`Reading the saved issue failed: ${error.message}`);
  return saved as unknown as SavedIssue;
}
