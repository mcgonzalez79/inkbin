// Pure helpers for the missing-issue sheet (missing.ts), kept apart so they can be tested.

import type { Candidate } from './lookup';

/** Picks the choice in the same run (start year or volume) when there is exactly one. */
export function sameRun(choices: Candidate[], run: string): Candidate | null {
  const r = run.trim().replace(/^(vol\.?|v)\s*/i, '');
  if (!r) return null;
  const hits = choices.filter((c) => (/^\d{4}$/.test(r) ? String(c.startYear ?? '') === r : String(c.volume ?? '') === r));
  return hits.length === 1 ? hits[0] : null;
}
