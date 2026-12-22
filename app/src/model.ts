// The collection as the core screens see it: copies turned into comics, comics grouped
// into series, and what is missing from each. Pure functions, no network, so they can be
// tested with `npm test`.

export type YearSource = 'printed' | 'database' | 'owner' | 'unverified' | null;
export type Goal = 'full_run' | 'just_what_i_have' | null;

/** A copies row as loaded, with its issue and series when it matched a database. */
export interface CopyRow {
  id: number;
  issue_id: number | null;
  box_id: number | null;
  photo_path: string | null;
  photo_source: 'stock_cover' | 'own_photo' | null;
  condition: string | null;
  estimated_value: number | string | null;
  /** What the owner paid (milestone 10.6). Missing until its migration runs. */
  price_paid?: number | string | null;
  /** A key issue (milestone 10.8). Null when nobody has said, false when the owner took the mark off. */
  is_key?: boolean | null;
  key_reason?: string | null;
  year_source: YearSource;
  year_guess: number | null;
  needs_review: boolean;
  found_in_database: boolean;
  notes: string | null;
  added_at: string;
  manual_details: Record<string, unknown> | null;
  issue: IssueRow | null;
}

export interface IssueRow {
  id: number;
  series_id: number;
  issue_number: string;
  cover_date: string | null;
  year: number | null;
  variant: string | null;
  printing: number | null;
  genres: string[] | null;
  characters: string[] | null;
  cover_image_url: string | null;
  cover_path: string | null;
  variant_art_missing: boolean | null;
  upc?: string | null;
  series: SeriesRow;
}

export interface SeriesRow {
  id: number;
  title: string;
  run: string | null;
  publisher: string | null;
  start_year: number | null;
  end_year: number | null;
  total_issues: number | null;
}

/** The fields a person can type in the edit sheet. Arrays are joined with ", " for the form. */
export interface ComicFields {
  series: string;
  run: string;
  issue: string;
  publisher: string;
  year: string;
  cover_date: string;
  variant: string;
  genres: string;
  characters: string;
  condition: string;
  value: string;
  /** What the owner paid for it. */
  paid: string;
  notes: string;
}

/** Fields that come from the database and can be overridden per copy (kept in manual_details). */
export const DETAIL_KEYS = ['series', 'run', 'issue', 'publisher', 'year', 'cover_date', 'variant', 'genres', 'characters'] as const;
export type DetailKey = (typeof DETAIL_KEYS)[number];

export interface Comic {
  id: number;
  issueId: number | null;
  seriesId: number | null;
  boxId: number | null;
  /** The name of the box it is in (filled in once the boxes load). */
  box: string;
  /** Grouping key: "s:<series id>" for database series, "m:<title>|<run>" for typed ones. */
  key: string;
  series: string;
  run: string;
  issue: string;
  /** Whole issue number, or null for #½, #1.MU, annuals and the like. */
  num: number | null;
  publisher: string;
  year: number | null;
  yearSource: YearSource;
  yearGuess: number | null;
  coverDate: string;
  variant: string;
  genres: string[];
  characters: string[];
  condition: string;
  value: number;
  /** What the owner paid, or null when not typed in. */
  paid: number | null;
  /** Marked as a key issue. */
  isKey: boolean;
  /** Why it's a key: "1st appearance of Wolverine". */
  keyReason: string;
  /** The barcode: the scanned one, else the database's. */
  upc: string;
  notes: string;
  needsReview: boolean;
  foundInDatabase: boolean;
  addedAt: number;
  /** Storage paths and URLs for the thumbnail. */
  photoPath: string | null;
  coverPath: string | null;
  coverUrl: string | null;
  ownPhoto: boolean;
  variantArtMissing: boolean;
  /** The database series, for run length. */
  db: SeriesRow | null;
  /** The issue's own values, before the owner's overrides. */
  dbFields: Partial<Record<DetailKey, string>> | null;
  /** What manual_details held, kept so a save does not lose barcode details. */
  manual: Record<string, unknown>;
}

const str = (v: unknown) => (v === null || v === undefined ? '' : String(v).trim());
const list = (v: unknown): string[] =>
  Array.isArray(v)
    ? v.map(str).filter(Boolean)
    : str(v)
        .split(/[,;]/)
        .map((x) => x.trim())
        .filter(Boolean);

export const norm = (s: string) => s.trim().toLowerCase().replace(/\s+/g, ' ');

/** Whole issue numbers only: "181", "#181", "0181". */
export function issueNumber(issue: string): number | null {
  const m = /^#?\s*(\d{1,5})$/.exec(issue.trim());
  return m ? Number(m[1]) : null;
}

export const runLabel = (s: Pick<SeriesRow, 'run' | 'start_year'>) => (s.start_year ? String(s.start_year) : str(s.run));

/** The database's values for the fields the owner can override. */
export function issueFields(issue: IssueRow): Record<DetailKey, string> {
  return {
    series: issue.series.title,
    run: runLabel(issue.series),
    issue: issue.issue_number,
    publisher: str(issue.series.publisher),
    year: issue.year ? String(issue.year) : '',
    cover_date: str(issue.cover_date),
    variant: str(issue.variant),
    genres: (issue.genres ?? []).join(', '),
    characters: (issue.characters ?? []).join(', '),
  };
}

export const manualKey = (series: string, run: string) => `${norm(series)}|${norm(run)}`;

export function toComic(row: CopyRow): Comic {
  const m = (row.manual_details ?? {}) as Record<string, unknown>;
  const db = row.issue ? issueFields(row.issue) : null;
  // A typed value wins over the database's. Barcode review rows keep the add-on's number as issue_number.
  const pick = (k: DetailKey) => (str(m[k]) || (db ? db[k] : '') || (k === 'issue' ? str(m.issue_number) : ''));
  const series = pick('series');
  const run = pick('run');
  const sameSeries = row.issue && !str(m.series) && !str(m.run);
  const yearText = pick('year');
  const year = /^\d{4}$/.test(yearText) ? Number(yearText) : null;
  const issue = pick('issue');
  return {
    id: row.id,
    issueId: row.issue_id,
    seriesId: row.issue ? row.issue.series_id : null,
    boxId: row.box_id,
    box: '',
    key: sameSeries ? `s:${row.issue!.series_id}` : `m:${manualKey(series, run)}`,
    series,
    run,
    issue,
    num: issueNumber(issue),
    publisher: pick('publisher'),
    year,
    yearSource: year ? row.year_source : null,
    yearGuess: row.year_guess,
    coverDate: pick('cover_date'),
    variant: pick('variant'),
    genres: list(str(m.genres) ? m.genres : row.issue?.genres),
    characters: list(str(m.characters) ? m.characters : row.issue?.characters),
    condition: str(row.condition),
    value: Number(row.estimated_value) || 0,
    paid: row.price_paid === null || row.price_paid === undefined ? null : Number(row.price_paid),
    isKey: !!row.is_key,
    keyReason: row.is_key ? str(row.key_reason) : '',
    upc: str(m.barcode) || str(row.issue?.upc),
    notes: str(row.notes),
    needsReview: row.needs_review,
    foundInDatabase: row.found_in_database,
    addedAt: Date.parse(row.added_at) || 0,
    photoPath: row.photo_path,
    coverPath: row.issue?.cover_path ?? null,
    coverUrl: row.issue?.cover_image_url ?? null,
    ownPhoto: row.photo_source === 'own_photo' && !!row.photo_path,
    variantArtMissing: !!row.issue?.variant_art_missing,
    db: row.issue ? row.issue.series : null,
    dbFields: db,
    manual: m,
  };
}

// ---------------------------------------------------------------- years

/** A year is verified when it was printed, came from a database match, or the owner entered it. */
export const yearVerified = (c: Pick<Comic, 'year' | 'yearSource'>) =>
  !!c.year && (c.yearSource === 'printed' || c.yearSource === 'database' || c.yearSource === 'owner');

export function yearNote(c: Pick<Comic, 'year' | 'yearSource' | 'yearGuess'>): string {
  if (yearVerified(c)) {
    return c.yearSource === 'printed'
      ? 'Year read from a printed date.'
      : c.yearSource === 'database'
        ? 'Year from the comic database.'
        : 'Year entered by you.';
  }
  const guess = c.yearGuess ?? c.year;
  return guess ? `Year not verified. Claude\u2019s guess: ${guess}.` : 'No year yet.';
}

// ---------------------------------------------------------------- series

export type Era = 'golden' | 'silver' | 'bronze' | 'modern';
export const eraOf = (year: number | null): Era =>
  !year ? 'modern' : year < 1956 ? 'golden' : year < 1970 ? 'silver' : year < 1985 ? 'bronze' : 'modern';

export interface GoalRow {
  collecting_goal: Goal;
  issue_count_override: number | null;
  /** Shown in the home screen's long box (milestone 7 follow-up). */
  featured?: boolean;
}

export interface Series {
  key: string;
  seriesId: number | null;
  name: string;
  title: string;
  run: string;
  publisher: string;
  comics: Comic[];
  /** Whole issue numbers owned, ascending. */
  owned: number[];
  goal: Goal;
  /** Has a goal row at all (even one saying "not set"). */
  goalAsked: boolean;
  /** The owner chose to show it in the home screen's long box. */
  featured: boolean;
  /** Issues in the full run: the owner's count, else the database's. 0 = unknown. */
  total: number;
  dbTotal: number;
  /** The year the database says the run ended, or 0 when it is ongoing or not known. */
  endYear: number;
  missing: Array<[number, number]>;
  missingCount: number;
  /** Lowest to highest issue the missing count spans (0 when not counted). */
  span: number;
  lo: number;
  hi: number;
  value: number;
  reviewCount: number;
  yearsToCheck: number;
  firstYear: number;
  lastYear: number;
  era: Era;
  addedAt: number;
  cover: Comic | null;
}

export const seriesName = (title: string, run: string) => (title ? `${title}${run ? ` (${run})` : ''}` : 'Unidentified');

/** Gaps between owned issues, from lo to hi inclusive. */
export function gaps(owned: number[], lo: number, hi: number): Array<[number, number]> {
  const out: Array<[number, number]> = [];
  if (hi < lo) return out;
  let prev = lo - 1;
  for (const n of owned) {
    if (n < lo || n > hi) continue;
    if (n - prev > 1) out.push([prev + 1, n - 1]);
    prev = n;
  }
  if (hi > prev) out.push([prev + 1, hi]);
  return out;
}

/**
 * Missing issues, computed from the collecting goal (build spec, "Data model"):
 * full run: #1 (or the lowest owned) to the run's last issue, or the highest owned if unknown;
 * just what I have: nothing; no goal yet: only gaps between the lowest and highest owned.
 */
export function missingFor(owned: number[], goal: Goal, total: number) {
  if (goal === 'just_what_i_have' || (!owned.length && goal !== 'full_run')) {
    return { missing: [] as Array<[number, number]>, lo: 0, hi: 0, span: 0, count: 0 };
  }
  let lo = owned[0];
  let hi = owned[owned.length - 1];
  if (goal === 'full_run') {
    lo = owned.length ? Math.min(1, owned[0]) : 1;
    hi = Math.max(total, owned.length ? hi : 0);
  }
  const missing = gaps(owned, lo, hi);
  const count = missing.reduce((s, [a, b]) => s + b - a + 1, 0);
  return { missing, lo, hi, span: hi >= lo && hi > 0 ? hi - lo + 1 : 0, count };
}

/**
 * Groups comics into series. Typed comics join a database series with the same title and
 * run (or the same title, when they have no run and only one run of that title is owned).
 */
export function groupSeries(
  comics: Comic[],
  goals: Map<string, GoalRow>,
): Series[] {
  const groups = new Map<string, Comic[]>();
  const dbByName = new Map<string, string>();
  const dbByTitle = new Map<string, string[]>();
  for (const c of comics) {
    if (!c.key.startsWith('s:')) continue;
    dbByName.set(manualKey(c.series, c.run), c.key);
    const t = norm(c.series);
    const keys = dbByTitle.get(t) ?? [];
    if (!keys.includes(c.key)) keys.push(c.key);
    dbByTitle.set(t, keys);
  }
  for (const c of comics) {
    let key = c.key;
    if (key.startsWith('m:') && c.series) {
      const exact = dbByName.get(manualKey(c.series, c.run));
      const byTitle = dbByTitle.get(norm(c.series));
      if (exact) key = exact;
      else if (!c.run && byTitle?.length === 1) key = byTitle[0];
    }
    if (!c.series && !c.issueId) key = 'm:|';
    const g = groups.get(key) ?? [];
    g.push(c);
    groups.set(key, g);
  }

  return [...groups].map(([key, list]) => {
    const db = list.find((c) => c.db)?.db ?? null;
    const first = list.find((c) => c.key === key) ?? list[0];
    const title = db ? db.title : first.series;
    const run = db ? runLabel(db) : first.run;
    const g = goals.get(key);
    const goal = g?.collecting_goal ?? null;
    const dbTotal = db?.total_issues ?? 0;
    const total = g?.issue_count_override ?? dbTotal;
    const owned = [...new Set(list.map((c) => c.num).filter((n): n is number => n !== null))].sort((a, b) => a - b);
    const m = missingFor(owned, goal, total);
    const years = list.filter(yearVerified).map((c) => c.year!);
    const guesses = list.map((c) => c.yearGuess ?? c.year).filter((y): y is number => !!y);
    const pubs = new Map<string, number>();
    for (const c of list) if (c.publisher) pubs.set(c.publisher, (pubs.get(c.publisher) ?? 0) + 1);
    const sorted = [...list].sort(byIssue);
    return {
      key,
      seriesId: db?.id ?? null,
      name: key === 'm:|' ? 'Unidentified' : seriesName(title, run),
      title,
      run,
      publisher: db?.publisher || [...pubs].sort((a, b) => b[1] - a[1])[0]?.[0] || '',
      comics: sorted,
      owned,
      goal,
      goalAsked: !!g,
      featured: !!g?.featured,
      total,
      dbTotal,
      endYear: db?.end_year ?? 0,
      missing: m.missing,
      missingCount: m.count,
      span: m.span,
      lo: m.lo,
      hi: m.hi,
      value: list.reduce((s, c) => s + c.value, 0),
      reviewCount: list.filter((c) => c.needsReview).length,
      yearsToCheck: list.filter((c) => !yearVerified(c)).length,
      firstYear: years.length ? Math.min(...years) : 0,
      lastYear: years.length ? Math.max(...years) : 0,
      era: eraOf(years.length ? Math.min(...years) : guesses.length ? Math.min(...guesses) : null),
      addedAt: Math.max(...list.map((c) => c.addedAt)),
      cover: sorted.find((c) => c.photoPath || c.coverPath || c.coverUrl) ?? null,
    };
  });
}

export const byIssue = (a: Comic, b: Comic) =>
  (a.num ?? 1e9) - (b.num ?? 1e9) || a.issue.localeCompare(b.issue) || a.variant.localeCompare(b.variant) || a.id - b.id;

export const seriesYears = (s: Pick<Series, 'firstYear' | 'lastYear'>) =>
  s.firstYear ? (s.lastYear && s.lastYear !== s.firstYear ? `${s.firstYear}\u2013${s.lastYear}` : String(s.firstYear)) : '';

/** "#1, #3–5, #9" from issue numbers owned. */
export function ownedRanges(owned: number[]): string {
  const out: Array<[number, number]> = [];
  for (const n of owned) {
    const last = out[out.length - 1];
    if (last && n === last[1] + 1) last[1] = n;
    else out.push([n, n]);
  }
  return rangeText(out);
}

export const rangeText = (r: Array<[number, number]>) => r.map(([a, b]) => (a === b ? `#${a}` : `#${a}\u2013${b}`)).join(', ');

// ---------------------------------------------------------------- suggested goals

export interface GoalSuggestion {
  goal: Exclude<Goal, null>;
  /** Why, in a sentence that follows "Suggested: Full run, because". */
  why: string;
}

/**
 * Guesses a collecting goal from what the owner has (rules approved by matt, 2026-12-19).
 * Full run: half or more of the run, or 5+ issues in a mostly unbroken stretch, or 2+ of a
 * short finished series (12 issues or fewer), or #1 plus several more. Just what I have: one
 * comic, or a few scattered issues of a long run. Otherwise no suggestion. Only for series
 * with no goal yet: a goal the owner set is never second-guessed.
 */
export function suggestGoal(
  s: Pick<Series, 'key' | 'goal' | 'owned' | 'comics' | 'total' | 'endYear'>,
): GoalSuggestion | null {
  if (s.goal || s.key === 'm:|') return null;
  const owned = s.owned;
  const n = owned.length;
  const total = s.total;
  if (total > 0 && n >= 2 && n * 2 >= total) {
    return { goal: 'full_run', why: `you have ${n} of its ${total} issues` };
  }
  if (n >= 5) {
    const span = owned[n - 1] - owned[0] + 1;
    if (n / span >= 0.8) return { goal: 'full_run', why: `you have ${n} issues in a mostly unbroken stretch, #${owned[0]} to #${owned[n - 1]}` };
  }
  if (n >= 2 && total > 0 && total <= 12 && s.endYear) {
    return { goal: 'full_run', why: `it\u2019s a short finished series of ${total} issues and you have ${n}` };
  }
  if (owned[0] === 1 && n >= 4) {
    return { goal: 'full_run', why: `you have #1 and ${n - 1} more` };
  }
  if (s.comics.length === 1) return { goal: 'just_what_i_have', why: 'you have one comic from it' };
  if (n <= 4 && (total === 0 || total >= 25)) {
    return {
      goal: 'just_what_i_have',
      why: total ? `you have a few scattered issues of a ${total}-issue run` : 'you have a few scattered issues',
    };
  }
  return null;
}

/** What the Needs a look tray lists. */
export function lookCounts(lib: { comics: Comic[]; series: Series[] }) {
  const named = lib.series.filter((s) => s.key !== 'm:|');
  return {
    review: lib.comics.filter((c) => c.needsReview).length,
    noGoal: named.filter((s) => !s.goal).length,
    singles: named.filter((s) => !s.goal && s.comics.length === 1).length,
    suggested: named.filter((s) => suggestGoal(s)).length,
    years: lib.series.filter((s) => s.yearsToCheck > 0).length,
  };
}

/** The review queue's order: oldest first. */
export const reviewOrder = (comics: Comic[]) =>
  comics.filter((c) => c.needsReview).sort((a, b) => a.addedAt - b.addedAt || a.id - b.id);

// ---------------------------------------------------------------- the issue grid

export type GridCell = { kind: 'comic'; comic: Comic } | { kind: 'missing'; from: number; to: number };

/** Owned issues in order with missing ones between; gaps longer than 13 issues collapse into one cell. */
export function issueGrid(s: Series, missing: Array<[number, number]> = s.missing): GridCell[] {
  const parts: Array<[number, GridCell]> = [];
  for (const c of s.comics) if (c.num !== null) parts.push([c.num, { kind: 'comic', comic: c }]);
  for (const [a, b] of missing) {
    if (b - a + 1 <= 13) for (let n = a; n <= b; n++) parts.push([n, { kind: 'missing', from: n, to: n }]);
    else parts.push([a, { kind: 'missing', from: a, to: b }]);
  }
  parts.sort((x, y) => x[0] - y[0]);
  const cells = parts.map((p) => p[1]);
  for (const c of s.comics) if (c.num === null) cells.push({ kind: 'comic', comic: c });
  return cells;
}

/**
 * "Show the whole run" on a Just what I have series: every issue you don't have, from #1 to the end
 * of the run (or your highest issue when the length isn't known). Nothing here counts as missing.
 */
export function wholeRunGaps(s: Series): Array<[number, number]> {
  if (!s.owned.length) return [];
  const end = Math.max(s.total, s.owned[s.owned.length - 1]);
  return end > 600 ? [] : gaps(s.owned, 1, end);
}

/** The run map: 1 to the end of the run (or the highest owned), up to 600 issues. Null when not drawn. */
export function runMap(s: Series, whole = false): { end: number; owned: Set<number>; faded: boolean } | null {
  if ((s.goal === 'just_what_i_have' && !whole) || !s.owned.length) return null;
  const end = Math.max(s.goal === 'full_run' || whole ? s.total : 0, s.owned[s.owned.length - 1]);
  if (end < 2 || end > 600) return null;
  return { end, owned: new Set(s.owned), faded: s.goal !== 'full_run' };
}

// ---------------------------------------------------------------- search, filter, sort

export const decadeOf = (c: Pick<Comic, 'year' | 'yearGuess'>) => {
  const y = c.year ?? c.yearGuess;
  return y ? `${Math.floor(y / 10) * 10}s` : '';
};

export interface Filters {
  genre: string;
  publisher: string;
  character: string;
  condition: string;
  decade: string;
  box: string;
  review: boolean;
  years: boolean;
  keys: boolean;
}
export const NO_FILTERS: Filters = { genre: '', publisher: '', character: '', condition: '', decade: '', box: '', review: false, years: false, keys: false };
export const filtersActive = (f: Filters) => Object.values(f).some(Boolean);

export const FILTER_FIELDS: Array<[keyof Filters & string, string, (c: Comic) => string[]]> = [
  ['genre', 'Genre', (c) => c.genres],
  ['publisher', 'Publisher', (c) => (c.publisher ? [c.publisher] : [])],
  ['character', 'Character', (c) => c.characters],
  ['condition', 'Condition', (c) => (c.condition ? [c.condition] : [])],
  ['decade', 'Decade', (c) => (decadeOf(c) ? [decadeOf(c)] : [])],
  ['box', 'Box', (c) => (c.box ? [c.box] : [])],
];

export const searchTokens = (q: string) => q.toLowerCase().replace(/#/g, ' ').split(/\s+/).filter(Boolean);

const haystack = (c: Comic) =>
  [c.series, c.run, c.issue, c.variant, c.publisher, c.year ?? '', c.genres.join(' '), c.characters.join(' '), c.notes, c.keyReason]
    .join(' ')
    .toLowerCase();

/** Every token must appear. A number only matches a whole number, so 15 does not match 150. */
export function matches(c: Comic, tokens: string[], f: Filters): boolean {
  if (tokens.length) {
    const h = haystack(c);
    const words = h.split(/[^a-z0-9]+/);
    for (const t of tokens) {
      if (/^\d+$/.test(t) ? !words.some((w) => w === t || (/^\d+$/.test(w) && Number(w) === Number(t))) : !h.includes(t)) {
        return false;
      }
    }
  }
  for (const [k, , get] of FILTER_FIELDS) {
    const want = f[k] as string;
    if (want && !get(c).some((v) => norm(v) === want)) return false;
  }
  if (f.review && !c.needsReview) return false;
  if (f.years && yearVerified(c)) return false;
  if (f.keys && !c.isKey) return false;
  return true;
}

/** Choices for each filter, with counts: [value key, label, count]. */
export function filterOptions(comics: Comic[]) {
  const out = {} as Record<string, Array<[string, string, number]>>;
  for (const [k, , get] of FILTER_FIELDS) {
    const seen = new Map<string, [string, number]>();
    for (const c of comics) {
      for (const v of get(c)) {
        const key = norm(v);
        const o = seen.get(key) ?? [v, 0];
        o[1]++;
        seen.set(key, o);
      }
    }
    out[k] = [...seen]
      .map(([key, [label, n]]) => [key, label, n] as [string, string, number])
      .sort((a, b) => (k === 'decade' ? a[0].localeCompare(b[0]) : a[1].localeCompare(b[1])));
  }
  return out;
}

export type SortKey = 'name' | 'value' | 'missing' | 'added' | 'yearup' | 'yeardown';
export const SORTS: Array<[SortKey, string]> = [
  ['name', 'Name (A to Z)'],
  ['value', 'Value, high to low'],
  ['missing', 'Most missing issues'],
  ['added', 'Recently added'],
  ['yearup', 'Year, oldest first'],
  ['yeardown', 'Year, newest first'],
];

const byName = (a: Series, b: Series) =>
  (a.key === 'm:|' ? 1 : 0) - (b.key === 'm:|' ? 1 : 0) || a.title.localeCompare(b.title) || a.run.localeCompare(b.run);

export function sortSeries(list: Series[], sort: SortKey): Series[] {
  const f: Record<SortKey, (a: Series, b: Series) => number> = {
    name: byName,
    value: (a, b) => b.value - a.value || byName(a, b),
    missing: (a, b) => b.missingCount - a.missingCount || byName(a, b),
    added: (a, b) => b.addedAt - a.addedAt || byName(a, b),
    yearup: (a, b) => (a.firstYear || 9999) - (b.firstYear || 9999) || byName(a, b),
    yeardown: (a, b) => (b.lastYear || 0) - (a.lastYear || 0) || byName(a, b),
  };
  return [...list].sort(f[sort]);
}

const comicByName = (a: Comic, b: Comic) =>
  (a.series || '~').localeCompare(b.series || '~') || a.run.localeCompare(b.run) || byIssue(a, b);

export function sortComics(list: Comic[], sort: SortKey): Comic[] {
  const f: Record<SortKey, (a: Comic, b: Comic) => number> = {
    name: comicByName,
    value: (a, b) => b.value - a.value || comicByName(a, b),
    missing: comicByName,
    added: (a, b) => b.addedAt - a.addedAt || comicByName(a, b),
    yearup: (a, b) => (a.year ?? 9999) - (b.year ?? 9999) || comicByName(a, b),
    yeardown: (a, b) => (b.year ?? 0) - (a.year ?? 0) || comicByName(a, b),
  };
  return [...list].sort(f[sort]);
}

// ---------------------------------------------------------------- saving

/** The edit form's starting values for a comic. */
export function formFields(c: Comic | null): ComicFields {
  return {
    series: c?.series ?? '',
    run: c?.run ?? '',
    issue: c?.issue ?? '',
    publisher: c?.publisher ?? '',
    year: c?.year ? String(c.year) : '',
    cover_date: c?.coverDate ?? '',
    variant: c?.variant ?? '',
    genres: c?.genres.join(', ') ?? '',
    characters: c?.characters.join(', ') ?? '',
    condition: c?.condition ?? '',
    value: c?.value ? String(c.value) : '',
    paid: c && c.paid !== null ? String(c.paid) : '',
    notes: c?.notes ?? '',
  };
}

const same = (k: DetailKey, a: string, b: string) =>
  k === 'genres' || k === 'characters' ? list(a).map(norm).join('|') === list(b).map(norm).join('|') : norm(a) === norm(b);

/**
 * What to keep in manual_details. Linked to a database issue: only the fields the owner typed
 * that differ from the database. Not linked: everything typed. Barcode details are kept.
 */
export function manualDetails(
  f: ComicFields,
  db: Partial<Record<DetailKey, string>> | null,
  previous: Record<string, unknown>,
): Record<string, unknown> | null {
  const out: Record<string, unknown> = {};
  for (const [k, v] of Object.entries(previous)) if (!(DETAIL_KEYS as readonly string[]).includes(k)) out[k] = v;
  for (const k of DETAIL_KEYS) {
    const v = f[k].trim();
    if (!v) continue;
    if (db && same(k, v, db[k] ?? '')) continue;
    out[k] = k === 'genres' || k === 'characters' ? list(v) : v;
  }
  return Object.keys(out).length ? out : null;
}

/** Where the year came from after a save. */
export function nextYearSource(
  f: Pick<ComicFields, 'year'>,
  before: Pick<Comic, 'year' | 'yearSource'> | null,
  dbYear: string,
  checked: boolean,
): YearSource {
  const y = f.year.trim();
  if (!/^\d{4}$/.test(y)) return null;
  const year = Number(y);
  const kept = before?.year === year ? before.yearSource : null;
  if (kept === 'printed') return 'printed';
  if (y === dbYear) return 'database';
  if (!before || before.year !== year || checked) return 'owner';
  return kept ?? 'unverified';
}

/** "12.50", "$1,200" → number; blank → null. */
export function parseValue(v: string): number | null {
  const n = Number(v.replace(/[^\d.]/g, ''));
  return v.trim() && Number.isFinite(n) ? Math.round(n * 100) / 100 : null;
}

export const money = (n: number) => `$${Math.round(n).toLocaleString('en-US')}`;
export const plural = (n: number, word: string) => `${n} ${word}${n === 1 ? '' : 's'}`;

// ---------------------------------------------------------------- runs (milestone 6)

/** Issues missing between two owned ones that suggest two runs were mixed together. */
export const RUN_GAP = 10;

/** The largest gap between owned whole issues, as [last before, first after, missing between]. */
export function largestGap(owned: number[]): [number, number, number] | null {
  let best: [number, number, number] | null = null;
  for (let i = 1; i < owned.length; i++) {
    const between = owned[i] - owned[i - 1] - 1;
    if (between > 0 && (!best || between > best[2])) best = [owned[i - 1], owned[i], between];
  }
  return best;
}

/** Other series the owner has with the same title (other runs), the "Unidentified" pile left out. */
export const sameTitle = (s: Pick<Series, 'key' | 'title'>, all: Series[]) =>
  all.filter((o) => o.key !== s.key && o.key !== 'm:|' && s.key !== 'm:|' && norm(o.title) === norm(s.title));

/**
 * Why "Sort into runs" is offered for a series, or null when it isn't (build spec, "Runs"):
 * the same title is owned in another run, or a gap of 10 or more issues suggests two runs.
 * The gap only counts where comics typed by hand are involved: a database series is one run.
 */
export function runHint(s: Series, all: Series[]): string | null {
  if (s.key === 'm:|' || !s.title) return null;
  const others = sameTitle(s, all);
  if (others.length) {
    return `You also have ${others.map((o) => o.name).join(', ')}. Check each comic is in the right run.`;
  }
  // A database series' own issues are known to be one run; comics typed into it are not.
  if (!s.seriesId || s.comics.some((c) => c.seriesId !== s.seriesId)) {
    const gap = largestGap(s.owned);
    if (gap && gap[2] >= RUN_GAP) {
      return `There are ${gap[2]} issues missing between #${gap[0]} and #${gap[1]}, which can mean two runs got mixed together.`;
    }
  }
  return null;
}

/**
 * Splits a series at gaps of 10 or more issues and names each part by its earliest year,
 * which is usually the run's start year. Only comics in a part with a known year get a
 * suggestion. Empty when there's nothing to split.
 */
export function suggestRuns(comics: Comic[]): Map<number, string> {
  const out = new Map<number, string>();
  const numbered = comics.filter((c) => c.num !== null).sort(byIssue);
  const parts: Comic[][] = [];
  for (const c of numbered) {
    const part = parts[parts.length - 1];
    const prev = part?.[part.length - 1];
    if (prev && c.num! - prev.num! - 1 < RUN_GAP) part.push(c);
    else parts.push([c]);
  }
  if (parts.length < 2) return out;
  const labels = parts.map((p) => {
    const years = p.map((c) => c.year ?? c.yearGuess).filter((y): y is number => !!y);
    return years.length ? String(Math.min(...years)) : '';
  });
  // Two parts that would get the same name aren't really told apart: suggest nothing for them.
  parts.forEach((p, i) => {
    if (!labels[i] || labels.filter((l) => l === labels[i]).length > 1) return;
    for (const c of p) out.set(c.id, labels[i]);
  });
  return out;
}

/** The runs already in use for a title, for the run field's suggestions. */
export function knownRuns(title: string, all: Series[]): string[] {
  const runs = new Set<string>();
  for (const s of all) if (s.key !== 'm:|' && norm(s.title) === norm(title) && s.run) runs.add(s.run);
  return [...runs].sort();
}

/** manual_details after the owner puts a comic in another run. A database comic keeps the run as a per-copy override. */
export const detailsWithRun = (c: Comic, run: string) => manualDetails({ ...formFields(c), run: run.trim() }, c.dbFields, c.manual);

/**
 * A comic moved to another database issue (the same issue number in the right run).
 * Series, run and issue come from the new match; anything else the owner typed stays.
 */
export function relinkFields(c: Comic, fields: Record<DetailKey, string>) {
  const f = formFields(c);
  const merged = { ...f } as ComicFields;
  for (const k of DETAIL_KEYS) {
    const typed = k !== 'series' && k !== 'run' && k !== 'issue' && str(c.manual[k]);
    merged[k] = typed ? f[k] : fields[k];
  }
  return {
    manual_details: manualDetails(merged, fields, c.manual),
    year_source: nextYearSource(merged, c, fields.year, false),
  };
}

// ---------------------------------------------------------------- years (milestone 6)

/** The comics in a series whose year still needs checking, in issue order. */
export const yearsToCheck = (s: Pick<Series, 'comics'>) => s.comics.filter((c) => !yearVerified(c));

/**
 * What to save when the owner checks a comic's year in the year review: null when nothing
 * changes (no year, or the same year left unchecked).
 */
export function yearChange(c: Comic, typed: string, checked: boolean) {
  const year = typed.trim();
  if (!/^\d{4}$/.test(year)) return null;
  if (c.year === Number(year) && !checked) return null;
  const f = { ...formFields(c), year };
  return {
    manual_details: manualDetails(f, c.dbFields, c.manual),
    year_source: nextYearSource(f, c, c.dbFields?.year ?? '', checked),
  };
}

// ---------------------------------------------------------------- boxes (milestone 7)

export type BoxType = 'short_box' | 'long_box' | 'inbox_bin';

export interface Box {
  id: number;
  name: string;
  type: BoxType;
  location: string | null;
  sort_order: number;
  /** Milestone 10.8. Missing until its migration runs, and in collections saved on a phone before it. */
  notes?: string | null;
  label_color?: LabelColor | null;
  /** Shown right under the inbox bin. */
  pinned?: boolean;
  /** New scans go here. At most one box; always a pinned one. */
  is_default?: boolean;
}

export const LABEL_COLORS = ['red', 'orange', 'yellow', 'green', 'blue', 'purple', 'brown', 'black'] as const;
export type LabelColor = (typeof LABEL_COLORS)[number];

export const BOX_TYPES: Array<[BoxType, string]> = [
  ['long_box', 'Long box'],
  ['short_box', 'Short box'],
  ['inbox_bin', 'Inbox bin'],
];
export const boxTypeLabel = (t: BoxType) => BOX_TYPES.find(([k]) => k === t)?.[1] ?? 'Box';

/** Roughly how many bagged and boarded comics fit. The inbox bin has no limit. */
export const BOX_HOLDS: Record<BoxType, number> = { long_box: 300, short_box: 150, inbox_bin: 0 };

/** Boxes in the order the owner set: the inbox bin first, then the pinned ones, then the rest. */
export const sortBoxes = (boxes: Box[]) =>
  [...boxes].sort(
    (a, b) => Number(b.type === 'inbox_bin') - Number(a.type === 'inbox_bin') || Number(!!b.pinned) - Number(!!a.pinned) || a.sort_order - b.sort_order || a.id - b.id,
  );

/** The box a comic is in. A comic with no box (its box was removed outside the app) counts as in the inbox bin. */
export const boxIdOf = (c: Pick<Comic, 'boxId'>, boxes: Box[]) =>
  c.boxId !== null && boxes.some((b) => b.id === c.boxId) ? c.boxId : (boxes.find((b) => b.type === 'inbox_bin')?.id ?? null);

/** Fills in each comic's box name. */
export function placeComics(comics: Comic[], boxes: Box[]) {
  const names = new Map(boxes.map((b) => [b.id, b.name]));
  for (const c of comics) {
    const id = boxIdOf(c, boxes);
    c.box = id === null ? '' : (names.get(id) ?? '');
  }
}

/** One line of a box label: a series and the issues of it in the box. */
export interface BoxLine {
  key: string;
  name: string;
  count: number;
  issues: string;
}

export interface BoxSummary {
  box: Box;
  comics: Comic[];
  value: number;
  /** 0 to 1 for boxes with a size; null for the inbox bin. */
  full: number | null;
  /** What's inside, series by series, as for a label on the end of the box. */
  lines: BoxLine[];
}

/** The order comics are filed in a box: by series, then issue. */
export const filingOrder = (list: Comic[]) =>
  [...list].sort(
    (a, b) => (a.series || '~').localeCompare(b.series || '~') || a.run.localeCompare(b.run) || byIssue(a, b),
  );

/** Which issues these are, in short: "#1\u20134, #7, Annual 1". */
export function issueNames(list: Comic[]): string {
  const nums = [...new Set(list.map((c) => c.num).filter((n): n is number => n !== null))].sort((a, b) => a - b);
  const others = [...new Set(list.filter((c) => c.num === null).map((c) => (c.issue ? `#${c.issue}` : '')).filter(Boolean))];
  return [ownedRanges(nums), ...others].filter(Boolean).join(', ');
}

export function boxLines(comics: Comic[]): BoxLine[] {
  const groups = new Map<string, Comic[]>();
  for (const c of filingOrder(comics)) {
    const g = groups.get(c.key);
    if (g) g.push(c);
    else groups.set(c.key, [c]);
  }
  return [...groups].map(([key, list]) => ({
    key,
    name: seriesName(list[0].series, list[0].run),
    count: list.length,
    issues: issueNames(list),
  }));
}

export function boxSummaries(boxes: Box[], comics: Comic[]): BoxSummary[] {
  const inside = new Map<number, Comic[]>();
  for (const c of comics) {
    const id = boxIdOf(c, boxes);
    if (id === null) continue;
    const list = inside.get(id);
    if (list) list.push(c);
    else inside.set(id, [c]);
  }
  return sortBoxes(boxes).map((box) => {
    const list = filingOrder(inside.get(box.id) ?? []);
    const holds = BOX_HOLDS[box.type];
    return {
      box,
      comics: list,
      value: list.reduce((s, c) => s + c.value, 0),
      full: holds ? list.length / holds : null,
      lines: boxLines(list),
    };
  });
}

/** Box label text, for Copy label. */
export function labelText(s: BoxSummary): string {
  const head = [s.box.name, s.box.location].filter(Boolean).join(' \u2013 ');
  return [head, ...s.lines.map((l) => `${l.name} ${l.issues}`.trim())].join('\n');
}

/** "Long box 3" when Long box 1 and 2 exist. */
export function nextBoxName(type: BoxType, boxes: Box[]): string {
  const base = boxTypeLabel(type);
  const taken = new Set(boxes.map((b) => norm(b.name)));
  for (let n = 1; ; n++) if (!taken.has(norm(`${base} ${n}`))) return `${base} ${n}`;
}

/**
 * New sort orders after a box is dropped at another place among its neighbours. Pinned boxes
 * stay together above the others, and the inbox bin always stays first, so a box only moves
 * within its own group. to is its new place in that group, counted from 0.
 */
export function placeBox(boxes: Box[], id: number, to: number): Array<{ id: number; sort_order: number }> {
  const list = sortBoxes(boxes).filter((b) => b.type !== 'inbox_bin');
  const moving = list.find((b) => b.id === id);
  if (!moving) return [];
  const group = list.filter((b) => !!b.pinned === !!moving.pinned && b !== moving);
  group.splice(Math.max(0, Math.min(to, group.length)), 0, moving);
  const others = list.filter((b) => !!b.pinned !== !!moving.pinned);
  return (moving.pinned ? [...group, ...others] : [...others, ...group])
    .map((b, k) => ({ id: b.id, sort_order: k + 1 }))
    .filter((x) => boxes.find((b) => b.id === x.id)!.sort_order !== x.sort_order);
}

/** The box new scans go into, when the owner chose one. */
export const defaultBox = (boxes: Box[]): Box | null => boxes.find((b) => b.is_default && b.type !== 'inbox_bin') ?? null;

/** Whether a box fits what is typed in the Boxes search: its name, kind, location, notes or the series inside. */
export function boxMatches(s: BoxSummary, tokens: string[]): boolean {
  const text = [s.box.name, boxTypeLabel(s.box.type), s.box.location, s.box.notes, ...s.lines.map((l) => l.name)].join(' ').toLowerCase();
  return tokens.every((t) => text.includes(t));
}

/** Where a series' comics are: [box, how many], in box order. */
export function seriesBoxes(s: Pick<Series, 'comics'>, boxes: Box[]): Array<[Box, number]> {
  const n = new Map<number, number>();
  for (const c of s.comics) {
    const id = boxIdOf(c, boxes);
    if (id !== null) n.set(id, (n.get(id) ?? 0) + 1);
  }
  return sortBoxes(boxes).filter((b) => n.has(b.id)).map((b) => [b, n.get(b.id)!]);
}

// ---------------------------------------------------------------- the home long box

/** How many spines stand in the home screen's long box. */
export const HOME_SPINES = 20;

/**
 * The series in the home long box: featured ones first, then the most recently added,
 * up to the limit. Returned in the order given (the home screen's sort).
 */
export function homeSpines(sorted: Series[], limit = HOME_SPINES): Series[] {
  if (sorted.length <= limit) return sorted;
  const featured = sorted.filter((s) => s.featured).slice(0, limit);
  const recent = sorted
    .filter((s) => !s.featured)
    .sort((a, b) => b.addedAt - a.addedAt)
    .slice(0, limit - featured.length);
  const pick = new Set([...featured, ...recent].map((s) => s.key));
  return sorted.filter((s) => pick.has(s.key));
}

/** For the shelf page: each box with the series in it and how many of each it holds. */
export function shelfRows(boxes: Box[], series: Series[]): Array<{ box: Box; spines: Array<{ series: Series; count: number }> }> {
  return sortBoxes(boxes)
    .map((box) => ({
      box,
      spines: series
        .map((s) => ({ series: s, count: s.comics.filter((c) => boxIdOf(c, boxes) === box.id).length }))
        .filter((x) => x.count > 0),
    }))
    .filter((r) => r.spines.length > 0);
}
