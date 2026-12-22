// Shop mode's answer to "should I buy this?": want it, have it already, or not in the collection.
// Pure functions over the saved collection, so they work with no signal and can be tested with `npm test`.

import type { ComicBarcode } from './barcode.ts';
import type { FoundSeries, SavedIssue } from './lookup.ts';
import { issueNumber, manualKey, norm, ownedRanges, rangeText, runLabel, seriesName, type Comic, type Series } from './model.ts';
import { sameIssue, wanted, type Want } from './tally.ts';

/** The parts of the collection a verdict needs. */
export interface ShopLib {
  comics: Comic[];
  series: Series[];
  wants: Want[];
}

/** The comic in your hand. */
export interface Subject {
  /** The series in your collection or on your Wanted list, when it was picked or worked out there. */
  seriesKey: string | null;
  seriesId: number | null;
  title: string;
  run: string;
  publisher: string;
  issue: string;
  variant: string;
}

/** A comic bought on this trip, which the saved collection may not have yet. */
export interface Bought {
  subject: Subject;
  copyId: number | null;
}

export const subjectName = (s: Pick<Subject, 'title' | 'run' | 'issue'>) => `${seriesName(s.title, s.run)} #${s.issue.replace(/^#/, '') || '?'}`;

export const subjectOfIssue = (i: SavedIssue): Subject => ({
  seriesKey: null,
  seriesId: i.series_id ?? i.series.id,
  title: i.series.title,
  run: runLabel(i.series),
  publisher: i.series.publisher ?? '',
  issue: i.issue_number,
  variant: i.variant ?? '',
});

const subjectOfSeries = (s: Series, issue: string, variant = ''): Subject => ({
  seriesKey: s.key,
  seriesId: s.seriesId,
  title: s.title,
  run: s.run,
  publisher: s.publisher,
  issue,
  variant,
});

/** The series a comic belongs to in your collection, or null when you own none of it. */
export function findSeries(lib: Pick<ShopLib, 'series'>, s: Subject): Series | null {
  if (s.seriesKey) {
    const byKey = lib.series.find((x) => x.key === s.seriesKey);
    if (byKey) return byKey;
  }
  if (s.seriesId) {
    const byId = lib.series.find((x) => x.seriesId === s.seriesId);
    if (byId) return byId;
  }
  if (!s.title) return null;
  const name = manualKey(s.title, s.run);
  const exact = lib.series.find((x) => manualKey(x.title, x.run) === name);
  if (exact) return exact;
  // Without a run on one side, the title is enough when there is only one series by that name.
  const titled = lib.series.filter((x) => norm(x.title) === norm(s.title));
  return titled.length === 1 && (!s.run || !titled[0].run) ? titled[0] : null;
}

/** Every key the Wanted list might file this comic's series under. */
export function seriesKeys(s: Subject, series: Series | null): Set<string> {
  const keys = new Set<string>();
  if (s.seriesKey) keys.add(s.seriesKey);
  if (s.seriesId) keys.add(`s:${s.seriesId}`);
  if (s.title) keys.add(`m:${manualKey(s.title, s.run)}`);
  if (series) {
    keys.add(series.key);
    keys.add(`m:${manualKey(series.title, series.run)}`);
  }
  return keys;
}

export interface Verdict {
  kind: 'want' | 'have' | 'new';
  series: Series | null;
  /** The copies you own of this issue, any cover. */
  copies: Comic[];
  /** Copies bought on this trip that the collection doesn't show yet. */
  boughtNow: number;
  /** The picks on the Wanted list this comic meets. */
  wants: Want[];
  /** Another cover of this issue that is on the Wanted list. */
  otherCovers: Want[];
  /** The stretch of missing issues it falls in, for a full run you're collecting. */
  gap: [number, number] | null;
  /** A copy you own is marked as a key issue: the reason, or empty when none was typed. */
  key: string | null;
}

export function judge(s: Subject, lib: ShopLib, bought: Bought[] = []): Verdict {
  const series = findSeries(lib, s);
  const keys = seriesKeys(s, series);
  const copies = (series?.comics ?? []).filter((c) => s.issue && sameIssue(c.issue, s.issue));
  const saved = new Set(lib.comics.map((c) => c.id));
  const mine = bought.filter((b) => {
    if (b.copyId !== null && saved.has(b.copyId)) return false;
    if (!sameIssue(b.subject.issue, s.issue)) return false;
    const theirs = seriesKeys(b.subject, findSeries(lib, b.subject));
    return [...theirs].some((k) => keys.has(k));
  });
  const boughtNow = mine.length;
  const listed = lib.wants.filter((w) => keys.has(w.seriesKey) && sameIssue(w.issue, s.issue));
  const sameCover = (w: Want) => !w.variant || norm(w.variant) === norm(s.variant);
  const owned = copies.length + boughtNow > 0;
  // A want for a certain cover still counts when you own the issue with another cover.
  const boughtCover = mine.some((b) => norm(b.subject.variant) === norm(s.variant));
  const wants = listed.filter((w) => sameCover(w) && (!owned || (!!w.variant && !boughtCover)));
  const otherCovers = listed.filter((w) => !sameCover(w));
  const n = issueNumber(s.issue);
  const gap = !owned && series?.goal === 'full_run' && n !== null ? (series.missing.find(([a, b]) => n >= a && n <= b) ?? null) : null;
  const marked = copies.filter((c) => c.isKey);
  const key = marked.length ? (marked.find((c) => c.keyReason)?.keyReason ?? '') : null;
  return { kind: wants.length || gap ? 'want' : owned ? 'have' : 'new', series, copies, boughtNow, wants, otherCovers, gap, key };
}

/** What the stickers on a cover say: how many you have, whether you want it, and whether it's a key. */
export interface CoverMark {
  have: number;
  want: boolean;
  key: boolean;
}

/** For a cover standing for the whole issue: wanting any cover of it counts as wanting it. */
export function coverMark(s: Subject, lib: ShopLib, bought: Bought[] = []): CoverMark {
  const v = judge(s, lib, bought);
  return { have: v.copies.length + v.boughtNow, want: v.kind === 'want' || v.otherCovers.length > 0, key: v.key !== null };
}

/** Which of a series' covers are shown. */
export type Show = 'all' | 'missing' | 'owned';

const coverText = (w: Want) => (/cover|variant|printing/i.test(w.variant) ? w.variant : `${w.variant} cover`);

/** Why, in short lines to read at arm's length. */
export function verdictLines(v: Verdict): string[] {
  const out: string[] = [];
  if (v.key !== null) out.push(v.key ? `Key issue: ${v.key.replace(/\.$/, '')}.` : 'Key issue.');
  if (v.gap && v.series) {
    const [a, b] = v.gap;
    out.push(a === b ? `Fills the gap at #${a}.` : `Fills a gap: you\u2019re missing ${rangeText([v.gap])}.`);
    out.push(v.series.missingCount === 1 ? 'It\u2019s the last one missing from your full run.' : `${v.series.missingCount} still missing from your full run.`);
  }
  if (v.wants.length) {
    const named = v.wants.find((w) => w.variant);
    out.push(named ? `On your wanted list: ${coverText(named)}.` : 'On your wanted list.');
    const note = v.wants.find((w) => w.note)?.note;
    if (note) out.push(note);
    if (v.copies.length) out.push('You have this issue with another cover.');
  }
  if (v.kind === 'have' && v.boughtNow) out.push('You bought it on this trip.');
  if (v.kind !== 'want' && v.otherCovers.length) out.push(`Another cover is on your wanted list: ${v.otherCovers.map(coverText).join(', ')}.`);
  if (v.kind === 'new') {
    if (!v.series) out.push('Nothing from this series yet.');
    else {
      const ranges = ownedRanges(v.series.owned);
      const count = v.series.comics.length;
      out.push(ranges && ranges.length <= 60 ? `From this series you have ${ranges}.` : `You have ${count} comic${count === 1 ? '' : 's'} from this series.`);
    }
  }
  return out;
}

// ---------------------------------------------------------------- barcodes without a lookup

/**
 * Works out a barcode from the collection alone. exact: you own a copy with this very barcode.
 * Otherwise the first 12 digits name the series of a comic you own, and the 5-digit code gives
 * the issue number; a publisher can reuse those 12 digits, so that is checked online when it can be.
 */
export function resolveBarcode(b: ComicBarcode, lib: Pick<ShopLib, 'series'>): { subject: Subject; exact: boolean } | null {
  if (!b.addOn) return null;
  const hits = new Set<Series>();
  for (const s of lib.series) {
    for (const c of s.comics) {
      if (!c.upc.startsWith(b.upc)) continue;
      if (c.upc === b.digits && c.issue && s.key !== 'm:|') return { subject: subjectOfSeries(s, c.issue, c.variant), exact: true };
      if (s.key !== 'm:|') hits.add(s);
    }
  }
  if (hits.size !== 1) return null;
  return { subject: subjectOfSeries([...hits][0], String(b.issue)), exact: false };
}

// ---------------------------------------------------------------- the series picker

export interface PickSeries {
  key: string;
  name: string;
  title: string;
  run: string;
  publisher: string;
  seriesId: number | null;
  /** How many you own. */
  owned: number;
  /** How many you're after. */
  wanted: number;
  /** Featured on home. */
  featured?: boolean;
}

/** "The Amazing Spider-Man" is filed under A. */
export const filingName = (name: string) => norm(name).replace(/^(the|a|an)\s+/, '');
const byName = (a: { name: string }, b: { name: string }) => filingName(a.name).localeCompare(filingName(b.name)) || a.name.localeCompare(b.name);

/** Every series you own or want something from, by name. */
export function pickList(lib: ShopLib): PickSeries[] {
  const counts = new Map(wanted(lib.series, lib.wants).map((w) => [w.key, w]));
  const out: PickSeries[] = lib.series
    .filter((s) => s.key !== 'm:|')
    .map((s) => ({ key: s.key, name: s.name, title: s.title, run: s.run, publisher: s.publisher, seriesId: s.seriesId, owned: s.comics.length, wanted: counts.get(s.key)?.count ?? 0, featured: s.featured }));
  for (const w of counts.values()) {
    if (w.series || !w.picks.length) continue;
    const p = w.picks[0];
    out.push({ key: w.key, name: w.name, title: p.title, run: p.run, publisher: '', seriesId: p.seriesId, owned: 0, wanted: w.count });
  }
  return out.sort(byName);
}

export function searchSeries(list: PickSeries[], query: string): PickSeries[] {
  const words = norm(query).split(' ').filter(Boolean);
  return words.length ? list.filter((s) => words.every((w) => norm(`${s.name} ${s.publisher}`).includes(w))) : list;
}

// ---------------------------------------------------------------- the shopping list

export interface ShopEntry {
  issue: string;
  variant: string;
}

export interface ShopRow extends PickSeries {
  /** Every issue to look for, in number order; empty when there are too many to list one by one. */
  entries: ShopEntry[];
  /** Said as ranges instead when there are too many. */
  ranges: string;
}

/** More gaps than this in one series are shown as ranges. */
export const MAX_CHIPS = 60;

/** Everything you're hunting, in the order shops file it: publisher, series, number. */
export function shoppingList(lib: ShopLib, bought: Bought[] = []): Array<{ publisher: string; rows: ShopRow[] }> {
  const picks = new Map(pickList(lib).map((p) => [p.key, p]));
  const groups = new Map<string, ShopRow[]>();
  for (const w of wanted(lib.series, lib.wants)) {
    const p = picks.get(w.key);
    if (!p) continue;
    const still = (e: ShopEntry) => judge({ ...p, seriesKey: p.key, issue: e.issue, variant: e.variant }, lib, bought).kind === 'want';
    const few = w.gapCount <= MAX_CHIPS;
    const gaps = few ? (w.series?.missing ?? []).flatMap(([a, b]) => (w.gapCount ? Array.from({ length: b - a + 1 }, (_, i) => String(a + i)) : [])) : [];
    const entries: ShopEntry[] = [...gaps.map((issue) => ({ issue, variant: '' })), ...w.picks.map((x) => ({ issue: x.issue, variant: x.variant }))]
      .filter((e) => !bought.length || still(e))
      .sort((a, b) => (issueNumber(a.issue) ?? 1e9) - (issueNumber(b.issue) ?? 1e9) || a.issue.localeCompare(b.issue) || a.variant.localeCompare(b.variant));
    const ranges = few ? '' : w.ranges;
    if (!entries.length && !ranges) continue;
    const rows = groups.get(p.publisher) ?? [];
    rows.push({ ...p, wanted: entries.length + (few ? 0 : w.gapCount), entries, ranges });
    groups.set(p.publisher, rows);
  }
  return [...groups]
    .map(([publisher, rows]) => ({ publisher, rows: rows.sort(byName) }))
    // Series whose publisher isn't known go last.
    .sort((a, b) => Number(!a.publisher) - Number(!b.publisher) || a.publisher.localeCompare(b.publisher));
}

// ---------------------------------------------------------------- the trip

export interface Purchase {
  paid: number | null;
  /** It filled a gap in a full run. */
  gap: boolean;
  /** It was picked on the Wanted list. */
  want: boolean;
}

export interface TripTotals {
  count: number;
  paid: number;
  /** Bought without typing a price. */
  noPrice: number;
  gaps: number;
  wants: number;
}

export const tripTotals = (list: Purchase[]): TripTotals => ({
  count: list.length,
  paid: Math.round(list.reduce((s, p) => s + (p.paid ?? 0), 0) * 100) / 100,
  noPrice: list.filter((p) => p.paid === null).length,
  gaps: list.filter((p) => p.gap).length,
  wants: list.filter((p) => p.want && !p.gap).length,
});

/** "$4", "3.50" → a price; blank → null. Throws a message for the owner on anything else. */
export function parsePaid(text: string): number | null {
  const t = text.trim().replace(/^\$\s*/, '').replace(/,(?=\d{3}(\D|$))/g, '').replace(',', '.');
  if (!t) return null;
  if (!/^(\d{1,6}(\.\d{0,2})?|\.\d{1,2})$/.test(t)) throw new Error('A price is a number, like 4 or 3.50.');
  return Number(t);
}

/**
 * The series that were coming out in these years: "1974" alone, a range, or only a last year.
 * A box still being typed (not 4 digits yet) counts as empty. A series with no end year is
 * taken as still running, unless it has a single issue; one with no start year is left out.
 */
export function seriesInYears<T extends Pick<FoundSeries, 'startYear' | 'endYear' | 'issues'>>(list: T[], from: string, to: string): T[] {
  const year = (s: string) => (/^\d{4}$/.test(s.trim()) ? Number(s) : null);
  const [a, b] = [year(from), year(to)];
  if (a === null && b === null) return list;
  const [lo, hi] = [a ?? 0, b ?? a!].sort((x, y) => x - y);
  return list.filter((s) => s.startYear !== null && s.startYear <= hi && (s.endYear ?? (s.issues === 1 ? s.startYear : Infinity)) >= lo);
}

/**
 * A year typed after a series' name, as series are named here: "Incredible Hulk (1974)".
 * One without brackets may be part of the name ("Wonder Woman 1984"), so it is only a maybe.
 */
export function titleYear(query: string): { title: string; year: string; maybe: boolean } {
  const q = query.replace(/\s+/g, ' ').trim();
  const m = /^(.+?) ?\(((?:19|20)\d{2})\)$/.exec(q) ?? /^(.+) ((?:19|20)\d{2})$/.exec(q);
  return m ? { title: m[1], year: m[2], maybe: !q.endsWith(')') } : { title: q, year: '', maybe: false };
}

/** The numbers typed as an issue range. A last number below the first is still being typed, so it counts as empty. */
export function issueRange(from: string, to: string): { lo: number | null; hi: number | null } {
  const n = (s: string) => (/^#?\d{1,5}$/.test(s.trim()) ? Number(s.trim().replace('#', '')) : null);
  const [lo, hi] = [n(from), n(to)];
  return { lo, hi: hi !== null && lo !== null && hi < lo ? null : hi };
}

/** The number an issue sorts by: 181 for "181" and "181A", 1.1 for "1.1", none for "Annual 1". */
export function issueOrder(number: string): number | null {
  const m = /^#?(\d+(?:\.\d+)?)/.exec(number.trim());
  return m ? Number(m[1]) : null;
}

/** The issues in a typed range; an empty end is open. */
export function issuesInRange<T extends { number: string }>(list: T[], from: string, to: string): T[] {
  const { lo, hi } = issueRange(from, to);
  if (lo === null && hi === null) return list;
  return list.filter((c) => {
    const n = issueOrder(c.number);
    // #20.1 belongs with #20 at the end of a range.
    return n !== null && n >= (lo ?? 0) && Math.floor(n) <= (hi ?? Infinity);
  });
}
