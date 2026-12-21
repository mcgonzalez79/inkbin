// Pure helpers for the missing-issue sheet (missing.ts), kept apart so they can be tested.

import type { Candidate, SavedIssue } from './lookup';

/** Picks the choice in the same run (start year or volume) when there is exactly one. */
export function sameRun(choices: Candidate[], run: string): Candidate | null {
  const r = run.trim().replace(/^(vol\.?|v)\s*/i, '');
  if (!r) return null;
  const hits = choices.filter((c) => (/^\d{4}$/.test(r) ? String(c.startYear ?? '') === r : String(c.volume ?? '') === r));
  return hits.length === 1 ? hits[0] : null;
}

/** "Writer: A, B · Artist: C": creators grouped by their first role. */
export function creatorLines(creators: SavedIssue['creators']): Array<[string, string]> {
  const byRole = new Map<string, string[]>();
  for (const c of creators ?? []) {
    const role = (c.roles?.[0] ?? 'Creator').trim() || 'Creator';
    const names = byRole.get(role) ?? [];
    if (!names.includes(c.name)) names.push(c.name);
    byRole.set(role, names);
  }
  return [...byRole].map(([role, names]) => [role, names.join(', ')]);
}
