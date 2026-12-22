// The lookup itself: Metron first, then Comic Vine (when turned on).
// Each source checks the cache before asking the service.

import { closestFirst, coverName, normalizeUpc, readAddOn, toSearchQuery } from './query.ts';
import { CREDITS, ConfigError, DemoLimit, RateLimited } from './types.ts';
import type { Candidate, IssueDetail, LookupRequest, LookupResponse, Provider, SavedIssue, Source } from './types.ts';

export interface LookupDeps {
  /** Metron, when its username and password are set. */
  metron: Provider | null;
  /** Comic Vine, when its key is set and it is turned on. */
  comicvine: Provider | null;
  save: (detail: IssueDetail) => Promise<SavedIssue>;
}

/** Comic Vine is on when its key is set, unless COMICVINE_ENABLED is false, 0, no or off. */
export function comicVineEnabled(flag: string | undefined, key: string | undefined): boolean {
  return Boolean(key) && !/^(false|0|no|off)$/i.test(flag ?? '');
}

/** Most series returned for a name. */
const MAX_SERIES = 300;
/** Most choices returned at once; the owner narrows with run, year or publisher. */
const MAX_CHOICES = 24;

const sourceName = (s: Source) => CREDITS[s].name;

export async function lookup(req: LookupRequest, deps: LookupDeps): Promise<LookupResponse> {
  const providers = [deps.metron, deps.comicvine].filter((p): p is Provider => p !== null);
  if (!providers.length) {
    return {
      status: 'error',
      message: 'No comic database is set up. Add METRON_USERNAME and METRON_PASSWORD as Supabase secrets (docs/SETUP.md, section 5).',
    };
  }

  try {
    // A choice tapped from an earlier answer.
    if (req.pick) {
      const provider = providers.find((p) => p.source === req.pick!.source);
      if (!provider) {
        return { status: 'error', message: `${sourceName(req.pick.source)} is turned off, so that choice can't be loaded.` };
      }
      return await matched(provider, req.pick.id, deps, normalizeUpc(req.pick.upc) ?? undefined);
    }

    // A barcode. Only Metron can search by barcode.
    if (req.upc !== undefined) {
      const upc = normalizeUpc(req.upc);
      if (!upc) return { status: 'error', message: 'A comic barcode has 12 digits, or 17 with the add-on.' };
      const byUpc = providers.filter((p) => p.searchUpc);
      for (const p of byUpc) {
        const found = await p.searchUpc!(upc);
        if (found.total > 0) return await answer(p, found.candidates, found.total, deps, upc);
      }
      return {
        status: 'none',
        searched: byUpc.map((p) => p.source),
        message: 'No comic with that barcode was found. Try the series and issue number instead.',
      };
    }

    // A series name without a number.
    if (req.find !== undefined) {
      const name = req.find.replace(/\s+/g, ' ').trim();
      if (!name) return { status: 'error', message: 'Enter a series.' };
      for (const p of providers) {
        const found = await p.findSeries(name);
        if (!found.series.length) continue;
        return { status: 'series', source: p.source, series: closestFirst(found.series, name).slice(0, MAX_SERIES), total: found.total, credit: CREDITS[p.source] };
      }
      return {
        status: 'none',
        searched: providers.map((p) => p.source),
        message: `No series called ${name} in ${providers.map((p) => sourceName(p.source)).join(' or ')}.`,
      };
    }

    // The issues of one series found that way.
    if (req.browse) {
      const { source, id } = req.browse;
      const p = providers.find((x) => x.source === source);
      if (!p) return { status: 'error', message: `${sourceName(source)} is turned off, so that series can't be loaded.` };
      const page = Math.max(1, Math.floor(Number(req.browse.page) || 1));
      const { candidates, total, next } = await p.seriesIssues(id, page);
      return { status: 'issues', source, issues: candidates, total, next, credit: CREDITS[source] };
    }

    // A typed search.
    const query = toSearchQuery(req);
    if (typeof query === 'string') return { status: 'error', message: query };
    let partial = false;
    for (const p of providers) {
      const found = await p.search(query);
      partial ||= !!found.partial;
      if (found.total > 0) return await answer(p, closestFirst(found.candidates, query.series), found.total, deps, undefined, found.partial);
    }
    return {
      status: 'none',
      searched: providers.map((p) => p.source),
      message: `No match for ${query.series} #${query.issue} in ${providers.map((p) => sourceName(p.source)).join(' or ')}.`,
      ...(partial ? { partial } : {}),
    };
  } catch (e) {
    if (e instanceof RateLimited) {
      return {
        status: 'rate_limited',
        source: e.source,
        retryAfter: e.retryAfter,
        message: `${sourceName(e.source)} asked us to slow down. Try again in ${e.retryAfter} seconds.`,
      };
    }
    if (e instanceof DemoLimit) {
      return { status: 'demo_limit', message: 'The demo account has used today\u2019s new lookups. Saved comics still work.' };
    }
    if (e instanceof ConfigError) return { status: 'error', message: e.message };
    console.error('lookup failed', e);
    return { status: 'error', message: e instanceof Error ? e.message : 'The lookup failed.' };
  }
}

async function matched(p: Provider, id: number, deps: LookupDeps, upc?: string): Promise<LookupResponse> {
  const detail = withAddOn(await p.getIssue(id, upc), upc);
  const issue = await deps.save(detail);
  return { status: 'match', source: p.source, issue, credit: { ...CREDITS[p.source], url: detail.url ?? CREDITS[p.source].url } };
}

/**
 * When the scanned barcode is not one the database lists, its add-on still says which
 * cover and printing this copy is. The database's main cover art stands in for the variant's.
 */
export function withAddOn(detail: IssueDetail, upc?: string): IssueDetail {
  const addOn = upc ? readAddOn(upc) : null;
  if (!addOn || detail.upc === upc) return detail;
  const out = { ...detail, upc: upc! };
  const cover = coverName(addOn.cover);
  if (cover && !detail.variant) {
    out.variant = cover;
    out.variantArtMissing = true;
  }
  if (addOn.printing > 1) out.printing = addOn.printing;
  return out;
}

/** One result is a match and gets saved; several are choices for the owner to tap. */
function answer(p: Provider, candidates: Candidate[], total: number, deps: LookupDeps, upc?: string, partial?: boolean) {
  if (total === 1 && !partial && candidates.length === 1) return matched(p, candidates[0].id, deps, upc);
  return Promise.resolve<LookupResponse>({
    status: 'choices',
    source: p.source,
    choices: candidates.slice(0, MAX_CHOICES),
    total,
    credit: CREDITS[p.source],
    ...(upc ? { upc } : {}),
    ...(partial ? { partial } : {}),
  });
}
