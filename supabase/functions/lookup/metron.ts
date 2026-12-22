// Metron (https://metron.cloud): the main source. Free account, HTTP Basic auth.
// Data is CC BY-SA 4.0, so the app credits Metron wherever it shows it.
// Limits: 20 requests a minute and 5,000 a day per account; we stay a little under.

import type { Candidate, Fetcher, IssueDetail, Provider, RateLimit, SearchQuery, SeriesDetail } from './types.ts';
import { inYears } from './query.ts';

const API = 'https://metron.cloud/api/';
export const METRON_LIMITS: RateLimit[] = [
  { seconds: 60, max: 18 },
  { seconds: 86400, max: 4800 },
];

/** Most pages read for one typed search. */
const MAX_PAGES = 3;
/** Metron filters by one cover year, not a range. Up to this many years are asked for one by one. */
const MAX_YEARS = 5;

interface Named {
  id: number;
  name: string;
}
interface MetronListIssue {
  id: number;
  number: string;
  issue?: string;
  cover_date: string | null;
  image: string | null;
  series: { id: number; name: string; volume: number | null; year_began: number | null };
}
interface MetronIssue {
  id: number;
  number: string;
  cover_date: string | null;
  image: string | null;
  upc: string;
  cv_id: number | null;
  publisher: Named | null;
  series: { id: number; name: string; volume: number | null; year_began: number | null; genres?: Named[] };
  credits?: { creator: string; role?: Named[] }[];
  characters?: Named[];
  variants?: { name: string; upc: string; image: string | null }[];
  resource_url?: string;
}
interface MetronSeries {
  id: number;
  name: string;
  volume: number | null;
  year_began: number | null;
  year_end: number | null;
  issue_count: number | null;
  status?: string;
  cv_id: number | null;
  publisher: Named | null;
  genres?: Named[];
}
interface MetronList<T> {
  count: number;
  results: T[];
}

export function metronProvider(fetcher: Fetcher, username: string, password: string): Provider {
  const headers = {
    Authorization: `Basic ${btoa(`${username}:${password}`)}`,
    Accept: 'application/json',
    'User-Agent': 'Inkbin/0.2 (personal comic catalog)',
  };

  const get = async <T>(path: string, params: Record<string, string | number | undefined>, ttlDays: number) => {
    const url = new URL(path, API);
    for (const [k, v] of Object.entries(params).sort(([a], [b]) => a.localeCompare(b))) {
      if (v !== undefined && v !== '') url.searchParams.set(k, String(v));
    }
    return (await fetcher(url, {
      rateKey: 'metron',
      limits: METRON_LIMITS,
      cacheKey: url.pathname.replace(/^\/api\//, '') + url.search,
      ttlDays,
      headers,
    })) as T;
  };

  const toCandidate = (i: MetronListIssue): Candidate => ({
    source: 'metron',
    id: i.id,
    series: i.series.name,
    startYear: i.series.year_began ?? null,
    volume: i.series.volume ?? null,
    publisher: null,
    number: i.number,
    coverDate: i.cover_date,
    image: i.image,
    url: null,
  });

  /** Metron answers a page at a time, in name order, so a common name needs a few pages to reach the closest ones. */
  const list = async (params: Record<string, string | number | undefined>, pages = 1) => {
    const data = await get<MetronList<MetronListIssue>>('issue/', params, 7);
    const total = data.count ?? 0;
    const results = [...(data.results ?? [])];
    for (let page = 2; page <= pages && results.length > 0 && results.length < total; page++) {
      try {
        const next = await get<MetronList<MetronListIssue>>('issue/', { ...params, page }, 7);
        if (!next.results?.length) break;
        results.push(...next.results);
      } catch (e) {
        // The first page is still a useful answer.
        console.error('metron: a further page failed', e);
        break;
      }
    }
    return { candidates: results.map(toCandidate), total };
  };

  const series = async (id: number): Promise<SeriesDetail> => {
    const s = await get<MetronSeries>(`series/${id}/`, {}, 7);
    return {
      source: 'metron',
      id: s.id,
      otherId: s.cv_id ?? null,
      title: s.name,
      volume: s.volume ?? null,
      publisher: s.publisher?.name ?? null,
      startYear: s.year_began ?? null,
      endYear: s.year_end ?? null,
      totalIssues: s.issue_count ?? null,
      ongoing: s.status ? /ongoing/i.test(s.status) : null,
      genres: (s.genres ?? []).map((g) => g.name),
    };
  };

  return {
    source: 'metron',

    async search(q: SearchQuery) {
      const params = {
        series_name: q.series,
        number: q.issue,
        series_year_began: q.runYear,
        series_volume: q.runVolume,
        cover_year: q.year,
        publisher_name: q.publisher,
      };
      if (!q.year || !q.yearTo) return list(params, MAX_PAGES);
      if (q.yearTo - q.year < MAX_YEARS) {
        const found: Candidate[] = [];
        let total = 0;
        for (let year = q.year; year <= q.yearTo; year++) {
          const one = await list({ ...params, cover_year: year });
          found.push(...one.candidates);
          total += one.total;
        }
        return { candidates: found, total };
      }
      // A long range: read the matches from every year and keep the ones in it.
      const all = await list({ ...params, cover_year: undefined }, MAX_PAGES);
      const kept = all.candidates.filter((c) => inYears(c.coverDate ? Number(c.coverDate.slice(0, 4)) : null, q));
      return { candidates: kept, total: kept.length, partial: all.candidates.length < all.total };
    },

    async searchUpc(upc: string) {
      const exact = await list({ upc });
      if (exact.total > 0 || upc.length !== 17) return exact;
      // The first 12 digits name the series; the add-on's first 3 digits are the issue number.
      const issue = String(Number(upc.slice(12, 15)));
      return list({ upc_starts_with: upc.slice(0, 12), number: issue });
    },

    async getIssue(id: number, upc?: string): Promise<IssueDetail> {
      const i = await get<MetronIssue>(`issue/${id}/`, {}, 30);
      const s = await series(i.series.id);
      const variant = upc ? i.variants?.find((v) => v.upc && v.upc === upc) : undefined;
      const year = i.cover_date ? Number(i.cover_date.slice(0, 4)) : null;
      return {
        source: 'metron',
        id: i.id,
        otherId: i.cv_id ?? null,
        series: { ...s, publisher: s.publisher ?? i.publisher?.name ?? null },
        number: i.number,
        coverDate: i.cover_date,
        year,
        variant: variant?.name || null,
        upc: variant ? variant.upc : i.upc || null,
        genres: s.genres.length ? s.genres : (i.series.genres ?? []).map((g) => g.name),
        characters: (i.characters ?? []).map((c) => c.name),
        creators: (i.credits ?? []).map((c) => ({ name: c.creator, roles: (c.role ?? []).map((r) => r.name) })),
        image: variant?.image || i.image,
        url: i.resource_url ?? null,
      };
    },
  };
}
