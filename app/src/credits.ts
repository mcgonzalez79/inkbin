// Pure helpers for the details sheets (details.ts), kept apart so they can be tested.

import type { SavedIssue } from './lookup';

/** The roles shown first, in this order. */
const TEAM = ['Writer', 'Penciller', 'Cover', 'Inker', 'Colorist', 'Letterer'];
/** Other roles that make the comic, in the databases' many words for them. */
const CREATIVE = /writ|script|plot|story|pencil|artist|\bart\b|ink|finish|embellish|breakdown|layout|colou?r|letter|cover|paint|illustrat|creator/i;
const OFFICE = /edit|publish|president|officer|producer|production|director|manager|assistant/i;

/** One name for a role: Comic Vine says "penciler" and "cover", Metron "Penciller" and "Cover". */
function roleName(raw: string): string {
  const r = raw.trim();
  if (!r) return 'Creator';
  if (/^pencill?er$/i.test(r)) return 'Penciller';
  if (/^colou?rist$/i.test(r)) return 'Colorist';
  if (/^cover( artist)?$/i.test(r)) return 'Cover';
  return r[0].toUpperCase() + r.slice(1);
}

/**
 * Creators by role, everyone under each role they had: the creative team in reading order, and
 * the editors, executives and production staff apart.
 */
export function credits(creators: SavedIssue['creators']): { team: Array<[string, string]>; others: Array<[string, string]> } {
  const byRole = new Map<string, string[]>();
  for (const c of creators) {
    for (const role of new Set((c.roles?.length ? c.roles : ['']).map(roleName))) {
      const names = byRole.get(role) ?? [];
      if (!names.includes(c.name)) names.push(c.name);
      byRole.set(role, names);
    }
  }
  const isTeam = (role: string) => TEAM.includes(role) || (CREATIVE.test(role) && !OFFICE.test(role));
  const place = (role: string) => (TEAM.includes(role) ? TEAM.indexOf(role) : TEAM.length);
  const rows = [...byRole].map(([role, names]): [string, string] => [role, names.join(', ')]);
  return {
    team: rows.filter(([role]) => isTeam(role)).sort((a, b) => place(a[0]) - place(b[0])),
    others: rows.filter(([role]) => !isTeam(role)),
  };
}

/** "2018–2021, 51 issues", as much of it as is known. */
export function seriesFact(s: Partial<Pick<SavedIssue['series'], 'start_year' | 'end_year' | 'total_issues'>> | null | undefined): string {
  if (!s) return '';
  const oneYear = s.end_year === s.start_year || (!s.end_year && s.total_issues === 1);
  const years = s.start_year ? (oneYear ? String(s.start_year) : `${s.start_year}\u2013${s.end_year ?? ''}`) : '';
  return [years, s.total_issues ? `${s.total_issues} issue${s.total_issues === 1 ? '' : 's'}` : ''].filter(Boolean).join(', ');
}
