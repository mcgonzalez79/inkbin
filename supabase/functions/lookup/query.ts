import type { LookupRequest, SearchQuery } from './types.ts';

const clean = (s: string | undefined) => (s ?? '').replace(/\s+/g, ' ').trim();

/** "#181" → "181"; "½" → "1/2". Keeps letters, dots and slashes ("1.MU", "0", "1/2"). */
export function normalizeIssue(raw: string | undefined): string {
  return clean(raw)
    .replace(/^(no\.?|#)\s*/i, '')
    .replace(/½/g, '1/2')
    .replace(/^0+(?=\d)/, '');
}

/** Splits a short search like "hulk 181" or "Amazing Spider-Man #300 1963" into parts. */
export function parseShortSearch(q: string): SearchQuery | null {
  const words = clean(q).split(' ').filter(Boolean);
  if (words.length < 2) return null;
  let runYear: number | undefined;
  // A trailing four-digit year after the issue number is the run's start year: "hulk 181 1968".
  const last = words[words.length - 1];
  if (words.length >= 3 && /^(19|20)\d\d$/.test(last) && /^#?[\d½][\w./½]*$/.test(words[words.length - 2])) {
    runYear = Number(words.pop());
  }
  // A year in parentheses works too: "Wolverine (2020) 1".
  const paren = words.findIndex((w) => /^\((19|20)\d\d\)$/.test(w));
  if (paren >= 0) runYear = Number(words.splice(paren, 1)[0].slice(1, 5));
  const issueWord = words[words.length - 1];
  if (!/^#?[\d½][\w./½]*$/.test(issueWord) || words.length < 2) return null;
  words.pop();
  return { series: words.join(' '), issue: normalizeIssue(issueWord), runYear };
}

/** Builds a search from typed fields, or explains what is missing. */
export function toSearchQuery(req: LookupRequest): SearchQuery | string {
  if (clean(req.q) && !clean(req.series)) {
    return parseShortSearch(req.q!) ?? 'Type a series and an issue number, like "hulk 181".';
  }
  const series = clean(req.series);
  const issue = normalizeIssue(req.issue);
  if (!series || !issue) return 'Enter a series and an issue number.';
  const query: SearchQuery = { series, issue };
  const run = clean(req.run).replace(/^(vol\.?|v)\s*/i, '');
  if (/^\d{4}$/.test(run)) query.runYear = Number(run);
  else if (/^\d{1,2}$/.test(run)) query.runVolume = Number(run);
  const years = /^(\d{4})(?:\s*[-\u2013]\s*(\d{4}))?$/.exec(clean(req.year));
  if (years) {
    const [from, to] = [Number(years[1]), Number(years[2] ?? years[1])].sort((a, b) => a - b);
    query.year = from;
    if (to > from) query.yearTo = to;
  }
  const publisher = clean(req.publisher);
  if (publisher) query.publisher = publisher;
  return query;
}

/** Whether a cover year is one of the years asked for. Any year is, when none were. */
export const inYears = (year: number | null, q: SearchQuery) =>
  !q.year || (year !== null && year >= q.year && year <= (q.yearTo ?? q.year));

/** Barcode digits only. A comic barcode is 12 digits, plus a 5-digit add-on when read. */
export function normalizeUpc(raw: string | undefined): string | null {
  const digits = (raw ?? '').replace(/\D/g, '');
  return digits.length === 12 || digits.length === 17 ? digits : null;
}

/** What a comic's 5-digit add-on says: issue number (3 digits), cover (1 digit) and printing (1 digit). */
export interface AddOn {
  issue: number;
  cover: number;
  printing: number;
}

/** Reads the add-on of a 17-digit barcode, or null when there is none. */
export function readAddOn(upc: string): AddOn | null {
  if (!/^\d{17}$/.test(upc)) return null;
  const a = upc.slice(12);
  return { issue: Number(a.slice(0, 3)), cover: Number(a[3]), printing: Number(a[4]) };
}

/** "Cover B" for cover digit 2; the main cover (1, or 0) has no variant name. */
export const coverName = (cover: number) => (cover > 1 && cover <= 26 ? `Cover ${String.fromCharCode(64 + cover)}` : null);

/**
 * Puts the closest series names first. "hulk": Hulk, then names that end with it (The Incredible Hulk),
 * then longer names around it (Captain Universe / Hulk), then part-words (She-Hulk, Fall of the Hulks).
 * Names that are equally close keep the order the database gave them.
 */
export function closestFirst<T extends { series: string }>(candidates: T[], series: string): T[] {
  // Hyphens stay, so that She-Hulk isn't read as a Hulk title.
  const plain = (s: string) =>
    s.toLowerCase().normalize('NFKD').replace(/[\u0300-\u036f'\u2019.]/g, '').replace(/[^a-z0-9-]+/g, ' ').trim().replace(/^the /, '');
  const words = plain(series).split(/[ -]+/).filter(Boolean);
  if (!words.length) return candidates;
  const phrase = new RegExp(`(?<![a-z0-9-])${words.join('[ -]?')}(?![a-z0-9-])`);
  const score = (name: string) => {
    const title = plain(name);
    const extra = title.split(/[ -]+/).filter(Boolean).length - words.length;
    const at = phrase.exec(title);
    if (!at) return 10_000 + extra;
    if (at[0] === title) return 0;
    // At the same length, "Incredible Hulk" is likelier than "Hulk 2099".
    return Math.max(1, extra) * 2 + (at.index + at[0].length === title.length ? 0 : 1);
  };
  return candidates
    .map((c) => ({ c, score: score(c.series) }))
    .sort((a, b) => a.score - b.score)
    .map(({ c }) => c);
}

/** Every word of the search appears in the title (ignoring case, punctuation and "the"). */
export function titleMatches(title: string, series: string): boolean {
  const norm = (s: string) =>
    s.toLowerCase().normalize('NFKD').replace(/[\u0300-\u036f]/g, '').replace(/[^a-z0-9]+/g, ' ').trim();
  const t = ` ${norm(title)} `;
  return norm(series)
    .split(' ')
    .filter((w) => w && w !== 'the')
    .every((w) => t.includes(` ${w} `) || t.includes(` ${w}`));
}
