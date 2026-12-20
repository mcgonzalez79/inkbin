// Milestone 8: stats, the wanted list, the duplicates report and manual values. No AI.
// Pure functions over the collection, no network, so they can be tested with `npm test`.

import { norm, parseValue, rangeText, yearVerified, type Comic, type Series } from './model.ts';

const WEEK = 7 * 24 * 60 * 60 * 1000;

export interface Totals {
  value: number;
  comics: number;
  series: number;
  /** Comics with a value typed in. */
  valued: number;
  /** Average over the comics that have a value (0 when none do). */
  average: number;
  mostValuable: Comic | null;
  /** Missing issues across full-run series: what the wanted list holds. */
  missing: number;
  /** Comics whose year isn't verified yet. */
  yearsToCheck: number;
  addedThisWeek: number;
  /** The comic with the earliest known year. */
  oldest: Comic | null;
  /** Extra copies: comics you own more than one of, counting the second copy on. */
  duplicates: number;
}

export function totals(lib: { comics: Comic[]; series: Series[] }, now = Date.now()): Totals {
  const valued = lib.comics.filter((c) => c.value > 0);
  const value = valued.reduce((s, c) => s + c.value, 0);
  const withYear = lib.comics.filter((c) => c.year);
  return {
    value,
    comics: lib.comics.length,
    series: lib.series.filter((s) => s.key !== 'm:|').length,
    valued: valued.length,
    average: valued.length ? value / valued.length : 0,
    mostValuable: valued.reduce<Comic | null>((best, c) => (!best || c.value > best.value ? c : best), null),
    missing: wanted(lib.series).reduce((s, w) => s + w.count, 0),
    yearsToCheck: lib.comics.filter((c) => !yearVerified(c)).length,
    addedThisWeek: lib.comics.filter((c) => c.addedAt >= now - WEEK).length,
    oldest: withYear.reduce<Comic | null>(
      (old, c) => (!old || c.year! < old.year! || (c.year === old.year && yearVerified(c) && !yearVerified(old)) ? c : old),
      null,
    ),
    duplicates: duplicates(lib.series).reduce((s, d) => s + d.comics.length - 1, 0),
  };
}

// ---------------------------------------------------------------- bar charts

export interface Bar {
  label: string;
  value: number;
  /** A series key or comic id, so a bar can open what it stands for. */
  key?: string;
  id?: number;
}

/** Counts comics by one field (a comic can count under several genres or characters). */
export function countBy(comics: Comic[], field: (c: Comic) => string[], limit = 8): Bar[] {
  const counts = new Map<string, { label: string; value: number }>();
  for (const c of comics) {
    for (const raw of new Set(field(c).map((x) => x.trim()).filter(Boolean))) {
      const k = norm(raw);
      const e = counts.get(k) ?? { label: raw, value: 0 };
      e.value++;
      counts.set(k, e);
    }
  }
  return [...counts.values()].sort((a, b) => b.value - a.value || a.label.localeCompare(b.label)).slice(0, limit);
}

/** Comics per decade, oldest first. Comics without a year are left out. */
export function byDecade(comics: Comic[]): Bar[] {
  const counts = new Map<number, number>();
  for (const c of comics) {
    const y = c.year ?? c.yearGuess;
    if (!y) continue;
    const d = Math.floor(y / 10) * 10;
    counts.set(d, (counts.get(d) ?? 0) + 1);
  }
  return [...counts].sort((a, b) => a[0] - b[0]).map(([d, value]) => ({ label: `${d}s`, value }));
}

export const topSeriesByValue = (series: Series[], limit = 8): Bar[] =>
  series
    .filter((s) => s.value > 0)
    .sort((a, b) => b.value - a.value || a.name.localeCompare(b.name))
    .slice(0, limit)
    .map((s) => ({ label: s.name, value: s.value, key: s.key }));

export const topComicsByValue = (comics: Comic[], limit = 5): Bar[] =>
  comics
    .filter((c) => c.value > 0)
    .sort((a, b) => b.value - a.value || a.id - b.id)
    .slice(0, limit)
    .map((c) => ({ label: `${c.series || 'Unidentified'} #${c.issue || '?'}${c.variant ? ` (${c.variant})` : ''}`, value: c.value, id: c.id }));

// ---------------------------------------------------------------- wanted list

export interface Wanted {
  series: Series;
  ranges: string;
  count: number;
}

/** Every full-run series with issues missing, by name. */
export const wanted = (series: Series[]): Wanted[] =>
  series
    .filter((s) => s.goal === 'full_run' && s.missingCount > 0)
    .sort((a, b) => a.name.localeCompare(b.name))
    .map((s) => ({ series: s, ranges: rangeText(s.missing), count: s.missingCount }));

/** The list as plain text, for the Copy button: one series per line. */
export function wantedText(list: Wanted[]): string {
  if (!list.length) return '';
  const total = list.reduce((s, w) => s + w.count, 0);
  return [
    `Wanted: ${total} issue${total === 1 ? '' : 's'} from ${list.length} series`,
    '',
    ...list.map((w) => `${w.series.name}: ${w.ranges.replace(/\u2013/g, '-')}`),
  ].join('\n');
}

// ---------------------------------------------------------------- duplicates

export interface Duplicate {
  series: Series;
  issue: string;
  variant: string;
  comics: Comic[];
  /** Box name and how many copies are in it, most first. Empty names are left out. */
  boxes: Array<[string, number]>;
}

/**
 * Comics owned more than once: the same series, issue number and variant. A different cover
 * or printing is a different comic, not a duplicate. Comics with no issue number are left out.
 */
export function duplicates(series: Series[]): Duplicate[] {
  const out: Duplicate[] = [];
  for (const s of series) {
    if (s.key === 'm:|') continue;
    const groups = new Map<string, Comic[]>();
    for (const c of s.comics) {
      if (!c.issue) continue;
      const k = `${c.num ?? norm(c.issue.replace(/^#/, ''))}|${norm(c.variant)}`;
      const g = groups.get(k) ?? [];
      g.push(c);
      groups.set(k, g);
    }
    for (const g of groups.values()) {
      if (g.length < 2) continue;
      const boxes = new Map<string, number>();
      for (const c of g) if (c.box) boxes.set(c.box, (boxes.get(c.box) ?? 0) + 1);
      out.push({
        series: s,
        issue: g[0].issue,
        variant: g[0].variant,
        comics: g,
        boxes: [...boxes].sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0])),
      });
    }
  }
  return out.sort(
    (a, b) => a.series.name.localeCompare(b.series.name) || (a.comics[0].num ?? 1e9) - (b.comics[0].num ?? 1e9) || a.issue.localeCompare(b.issue),
  );
}

// ---------------------------------------------------------------- manual values

/** Comics with no value typed in yet. */
export const unvalued = (s: Pick<Series, 'comics'>) => s.comics.filter((c) => !(c.value > 0));

/**
 * The copies row for a value typed in the Enter values sheet, or null when nothing changed.
 * A typed value is the owner's, and always wins over an estimate. Throws on text that isn't a price.
 */
export function valueChange(c: Pick<Comic, 'value'>, typed: string, now = new Date()) {
  const t = typed.trim();
  if (t && !/^\$?\s*[\d,]*\.?\d+$/.test(t)) throw new Error('A value is a number, like 12.50.');
  const value = parseValue(t);
  const before = c.value > 0 ? c.value : null;
  if (value === before) return null;
  return {
    estimated_value: value,
    value_source: value === null ? null : ('owner' as const),
    value_updated_at: value === null ? null : now.toISOString(),
  };
}

/** Money with cents when it has them and is small: "$3.50", "$1,200". */
export const price = (n: number) =>
  n < 100 && Math.round(n * 100) % 100 !== 0 ? `$${n.toFixed(2)}` : `$${Math.round(n).toLocaleString('en-US')}`;
