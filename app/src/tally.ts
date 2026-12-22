// Milestone 8: stats, the wanted list, the duplicates report and manual values. No AI.
// Pure functions over the collection, no network, so they can be tested with `npm test`.

import { issueNumber, manualKey, norm, parseValue, rangeText, seriesName, yearVerified, type Comic, type Series } from './model.ts';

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
  /** Missing issues across full-run series. */
  missing: number;
  /** Everything on the wanted list: those gaps plus the comics you picked. */
  wanted: number;
  /** Comics whose year isn't verified yet. */
  yearsToCheck: number;
  addedThisWeek: number;
  /** The comic with the earliest known year. */
  oldest: Comic | null;
  /** Extra copies: comics you own more than one of, counting the second copy on. */
  duplicates: number;
  /** Comics marked as key issues. */
  keys: number;
}

export function totals(lib: { comics: Comic[]; series: Series[]; wants?: Want[] }, now = Date.now()): Totals {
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
    wanted: wanted(lib.series, lib.wants ?? []).reduce((s, w) => s + w.count, 0),
    yearsToCheck: lib.comics.filter((c) => !yearVerified(c)).length,
    addedThisWeek: lib.comics.filter((c) => c.addedAt >= now - WEEK).length,
    oldest: withYear.reduce<Comic | null>(
      (old, c) => (!old || c.year! < old.year! || (c.year === old.year && yearVerified(c) && !yearVerified(old)) ? c : old),
      null,
    ),
    duplicates: duplicates(lib.series).reduce((s, d) => s + d.comics.length - 1, 0),
    keys: lib.comics.filter((c) => c.isKey).length,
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

/** A comic picked for the Wanted list (a wanted_comics row). */
export interface Want {
  id: number;
  seriesKey: string;
  seriesId: number | null;
  issueId: number | null;
  title: string;
  run: string;
  issue: string;
  variant: string;
  note: string | null;
}

export const wantKey = (w: Pick<Want, 'seriesKey' | 'issue' | 'variant'>) => `${w.seriesKey}#${norm(w.issue)}|${norm(w.variant)}`;

export const sameIssue = (a: string, b: string) => {
  const x = issueNumber(a);
  const y = issueNumber(b);
  return x !== null && y !== null ? x === y : norm(a.replace(/^#/, '')) === norm(b.replace(/^#/, ''));
};

/**
 * Wants that a copy you own now covers: same series and issue, and the same variant when the
 * want names one (a want with no variant is met by any cover).
 */
export function metWants(wants: Want[], series: Series[]): Want[] {
  const bySeries = new Map<string, Comic[]>();
  for (const s of series) {
    for (const c of s.comics) {
      for (const k of new Set([s.key, c.key, `m:${manualKey(s.title, s.run)}`])) bySeries.set(k, [...(bySeries.get(k) ?? []), c]);
    }
  }
  return wants.filter((w) =>
    (bySeries.get(w.seriesKey) ?? []).some(
      (c) => (w.issueId !== null && c.issueId === w.issueId) || (sameIssue(c.issue, w.issue) && (!w.variant || norm(c.variant) === norm(w.variant))),
    ),
  );
}

export interface Wanted {
  key: string;
  name: string;
  /** The series, when you own any of it. */
  series: Series | null;
  /** Gaps in the full run, worked out from the collecting goal. */
  ranges: string;
  gapCount: number;
  /** Comics you picked that aren't owned yet and aren't already one of the gaps. */
  picks: Want[];
  count: number;
}

const inGaps = (s: Series | null, w: Want) => {
  const n = issueNumber(w.issue);
  return !!s && s.goal === 'full_run' && !w.variant && n !== null && s.missing.some(([a, b]) => n >= a && n <= b);
};

/** Every full-run series with issues missing, plus the comics you picked, by series name. */
export function wanted(series: Series[], wants: Want[] = []): Wanted[] {
  const met = new Set(metWants(wants, series).map((w) => w.id));
  const out = new Map<string, Wanted>();
  for (const s of series) {
    if (s.goal === 'full_run' && s.missingCount > 0) {
      out.set(s.key, { key: s.key, name: s.name, series: s, ranges: rangeText(s.missing), gapCount: s.missingCount, picks: [], count: s.missingCount });
    }
  }
  const byKey = new Map(series.map((s) => [s.key, s]));
  for (const w of wants) {
    if (met.has(w.id)) continue;
    const s = byKey.get(w.seriesKey) ?? null;
    if (inGaps(s, w)) continue;
    const g = out.get(w.seriesKey) ?? { key: w.seriesKey, name: s?.name ?? seriesName(w.title, w.run), series: s, ranges: '', gapCount: 0, picks: [], count: 0 };
    g.picks.push(w);
    g.count++;
    out.set(w.seriesKey, g);
  }
  for (const g of out.values()) g.picks.sort((a, b) => (issueNumber(a.issue) ?? 1e9) - (issueNumber(b.issue) ?? 1e9) || a.issue.localeCompare(b.issue) || a.variant.localeCompare(b.variant));
  return [...out.values()].sort((a, b) => a.name.localeCompare(b.name));
}

export const wantLabel = (w: Pick<Want, 'issue' | 'variant'>) => `#${w.issue.replace(/^#/, '')}${w.variant ? ` (${w.variant})` : ''}`;

/** The list as plain text, for the Copy button: one series per line. */
export function wantedText(list: Wanted[]): string {
  if (!list.length) return '';
  const total = list.reduce((s, w) => s + w.count, 0);
  return [
    `Wanted: ${total} comic${total === 1 ? '' : 's'} from ${list.length} series`,
    '',
    ...list.map((w) => `${w.name}: ${[w.ranges, ...w.picks.map(wantLabel)].filter(Boolean).join(', ').replace(/\u2013/g, '-')}`),
  ].join('\n');
}

/**
 * Issue numbers typed as a list: "12, 15-17, 1/2" → ["12", "15", "16", "17", "1/2"].
 * Ranges hold at most 200 issues. Throws a message for the owner on anything else.
 */
export function parseIssueList(text: string): string[] {
  const out: string[] = [];
  for (const raw of text.split(/[,;\s]+/).map((x) => x.trim().replace(/^#/, '')).filter(Boolean)) {
    const r = /^(\d{1,5})\s*[-\u2013]\s*(\d{1,5})$/.exec(raw);
    if (r) {
      const a = Number(r[1]);
      const b = Number(r[2]);
      if (b < a || b - a >= 200) throw new Error(`\u201c${raw}\u201d: a range goes from low to high, 200 issues at most.`);
      for (let n = a; n <= b; n++) out.push(String(n));
    } else if (raw.length <= 20) {
      out.push(/^\d+$/.test(raw) ? String(Number(raw)) : raw);
    } else {
      throw new Error(`\u201c${raw.slice(0, 20)}\u2026\u201d isn\u2019t an issue number.`);
    }
  }
  return [...new Set(out)];
}

/** A wanted_comics row as inserted. */
export interface WantRow extends Record<string, unknown> {
  series_key: string;
  series_id: number | null;
  issue_id: number | null;
  title: string;
  run: string;
  issue: string;
  variant: string;
}

/** The wanted_comics row for picking an issue of a series (one you own, or one typed in). */
export function wantRow(s: { key?: string; title: string; run: string; seriesId?: number | null }, issue: string, variant = '', issueId: number | null = null): WantRow {
  const key = s.key ?? (s.seriesId ? `s:${s.seriesId}` : `m:${manualKey(s.title, s.run)}`);
  return {
    series_key: key,
    series_id: s.seriesId ?? (key.startsWith('s:') ? Number(key.slice(2)) : null),
    issue_id: issueId,
    title: s.title.trim(),
    run: s.run.trim(),
    issue: issue.trim().replace(/^#/, ''),
    variant: variant.trim(),
  };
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

/** What was paid, to the cent: "$4", "$120.50". */
export const paidPrice = (n: number) => `$${n.toLocaleString('en-US', { minimumFractionDigits: Number.isInteger(n) ? 0 : 2, maximumFractionDigits: 2 })}`;
