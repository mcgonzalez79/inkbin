// Finding each sample comic's issue: first in the shared tables, then through the lookup.

import { titleMatches } from '../lookup/query.ts';
import type { Candidate, LookupRequest, LookupResponse } from '../lookup/types.ts';
import type { SampleComic, SampleSeries } from './sample.ts';

export type Found =
  | { status: 'found'; issueId: number; seriesId: number }
  | { status: 'wait'; seconds: number; message: string }
  | { status: 'missing'; message: string }
  | { status: 'error'; message: string };

export interface ResolveDeps {
  /** The issue already in the shared tables, if it is: main cover, first printing. */
  fromDatabase: (s: SampleSeries, issue: string) => Promise<{ issueId: number; seriesId: number } | null>;
  /** The lookup function's own code, run with the service role. */
  lookup: (req: LookupRequest) => Promise<LookupResponse>;
}

/** Same number, ignoring leading zeros and a leading #. */
const sameNumber = (a: string, b: string) => a.replace(/^#?0*(?=\d)/, '').toLowerCase() === b.replace(/^#?0*(?=\d)/, '').toLowerCase();

/** Of several search results, the one for this run and issue, if any. */
export function pickCandidate(list: Candidate[], s: SampleSeries, issue: string): Candidate | null {
  const fits = list.filter((c) => sameNumber(c.number, issue) && titleMatches(c.series, s.title));
  return fits.find((c) => c.startYear === s.run) ?? (fits.length === 1 && fits[0].startYear === null ? fits[0] : null);
}

export async function resolve(c: SampleComic, s: SampleSeries, deps: ResolveDeps): Promise<Found> {
  const have = await deps.fromDatabase(s, c.issue);
  if (have) return { status: 'found', ...have };

  const asked = (r: LookupResponse): Found | null => {
    if (r.status === 'match') return { status: 'found', issueId: r.issue.id, seriesId: r.issue.series_id ?? r.issue.series.id };
    if (r.status === 'rate_limited') return { status: 'wait', seconds: r.retryAfter, message: r.message };
    if (r.status === 'error') return { status: 'error', message: r.message };
    if (r.status === 'none' || r.status === 'demo_limit') return { status: 'missing', message: r.message };
    return null;
  };

  const first = await deps.lookup({ series: s.title, issue: c.issue, run: String(s.run) });
  const done = asked(first);
  if (done) return done;
  if (first.status !== 'choices') return { status: 'missing', message: 'No match.' };
  const pick = pickCandidate(first.choices, s, c.issue);
  if (!pick) return { status: 'missing', message: `None of the ${first.total} results was ${s.title} (${s.run}) #${c.issue}.` };
  return asked(await deps.lookup({ pick: { source: pick.source, id: pick.id } })) ?? { status: 'missing', message: 'No match.' };
}

/** Each sample comic's added date: so many days before now, a minute apart so the order holds. */
export function addedAt(c: SampleComic, index: number, now: Date): string {
  return new Date(now.getTime() - c.daysAgo * 86_400_000 + index * 60_000).toISOString();
}
