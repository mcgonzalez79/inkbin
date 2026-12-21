// The demo account's sample collection: about 40 comics across 6 series, so every screen
// has something to show. Two complete or nearly complete full runs (gaps to fill), a long
// ongoing run for the wanted list, a few keys with values, a one-comic series, a series with
// no goal yet sitting in the inbox, a few comics waiting for review, a few years to check,
// one duplicate and one comic no database knows.
//
// Every comic but the last is looked up in Metron (Comic Vine as fallback) the first time,
// so covers and details come from the database. After that the issues are in the shared
// tables and a reset makes no outside calls.

export type Goal = 'full_run' | 'just_what_i_have' | null;

export interface SampleBox {
  name: string;
  type: 'long_box' | 'short_box';
  location: string;
}

export interface SampleSeries {
  key: string;
  /** What to search for. */
  title: string;
  /** Start year of the run. */
  run: number;
  goal: Goal;
  featured?: boolean;
}

export interface SampleComic {
  series: string; // SampleSeries.key
  issue: string;
  /** Box name; null = the inbox bin. */
  box: string | null;
  value?: number;
  condition?: string;
  needsReview?: boolean;
  /** The year shows as "to check" on the series page and in Needs a look. */
  unverifiedYear?: boolean;
  notes?: string;
  /** Days before the reset it was added, so "added this week" and the home order look real. */
  daysAgo: number;
}

/** A comic picked by hand for the wanted list. */
export interface SampleWant {
  series: string;
  issue: string;
  note?: string;
}

/** A comic saved exactly as typed, not found in any database. */
export interface SampleManual {
  details: Record<string, string>;
  box: string | null;
  needsReview: boolean;
  unverifiedYear: boolean;
  daysAgo: number;
}

export const SAMPLE_BOXES: SampleBox[] = [
  { name: 'Long box 1', type: 'long_box', location: 'Hall closet, top shelf' },
  { name: 'Long box 2', type: 'long_box', location: 'Hall closet, bottom shelf' },
  { name: 'Keys', type: 'short_box', location: 'Desk drawer' },
];

export const SAMPLE_SERIES: SampleSeries[] = [
  { key: 'watchmen', title: 'Watchmen', run: 1986, goal: 'full_run', featured: true },
  { key: 'tlh', title: 'Batman: The Long Halloween', run: 1996, goal: 'full_run' },
  { key: 'saga', title: 'Saga', run: 2012, goal: 'full_run', featured: true },
  { key: 'asm', title: 'Amazing Spider-Man', run: 1963, goal: 'just_what_i_have' },
  { key: 'hulk', title: 'Incredible Hulk', run: 1968, goal: null },
  { key: 'msm', title: 'Ms. Marvel', run: 2014, goal: null },
];

const run = (series: string, from: number, to: number, box: string | null, daysAgo: number, skip: number[] = []) =>
  Array.from({ length: to - from + 1 }, (_, i) => from + i)
    .filter((n) => !skip.includes(n))
    .map((n): SampleComic => ({ series, issue: String(n), box, daysAgo }));

const withExtras = (list: SampleComic[], extras: Record<string, Partial<SampleComic>>) =>
  list.map((c) => ({ ...c, ...(extras[c.issue] ?? {}) }));

export const SAMPLE_COMICS: SampleComic[] = [
  // A complete full run.
  ...withExtras(run('watchmen', 1, 12, 'Long box 1', 60), {
    '1': { value: 45, condition: 'VF 8.0' },
    '2': { value: 15 },
    '12': { value: 15 },
  }),
  // A full run with two gaps (#7 and #11) for the wanted list.
  ...withExtras(run('tlh', 1, 13, 'Long box 2', 45, [7, 11]), {
    '1': { value: 25, condition: 'NM 9.4' },
    '13': { value: 12 },
  }),
  // A long ongoing run: the start of it, plus the next issue still waiting for review.
  ...withExtras(run('saga', 1, 8, 'Long box 1', 30), {
    '1': { value: 120, condition: 'NM 9.4' },
    '8': { needsReview: true, box: null, daysAgo: 2 },
  }),
  // The duplicate: a second Saga #1, kept with the keys.
  { series: 'saga', issue: '1', box: 'Keys', value: 120, condition: 'VF/NM 9.0', notes: 'Second copy, for trading.', daysAgo: 20 },
  // A few keys, collected on their own.
  { series: 'asm', issue: '129', box: 'Keys', value: 1100, condition: 'VG 4.0', unverifiedYear: true, notes: 'First Punisher.', daysAgo: 90 },
  { series: 'asm', issue: '194', box: 'Keys', value: 200, condition: 'FN 6.0', unverifiedYear: true, notes: 'First Black Cat.', daysAgo: 90 },
  { series: 'asm', issue: '300', box: 'Keys', value: 550, condition: 'VF 8.0', notes: 'First full Venom.', daysAgo: 90 },
  // A series with one comic and no goal yet.
  { series: 'hulk', issue: '181', box: 'Keys', value: 1500, condition: 'GD 2.0', notes: 'First full Wolverine.', daysAgo: 75 },
  // Just scanned: still in the inbox, no goal yet, a gap at #6, one to review, one year to check.
  ...withExtras(run('msm', 1, 7, null, 1, [6]), {
    '1': { value: 60 },
    '3': { unverifiedYear: true },
    '7': { needsReview: true },
  }),
];

export const SAMPLE_MANUAL: SampleManual[] = [
  {
    details: { series: 'Ink & Ash', issue: '1', publisher: 'Self-published', year: '2019' },
    box: null,
    needsReview: true,
    unverifiedYear: true,
    daysAgo: 1,
  },
];

export const SAMPLE_WANTS: SampleWant[] = [
  { series: 'asm', issue: '121', note: 'Death of Gwen Stacy' },
  { series: 'asm', issue: '122' },
  { series: 'msm', issue: '6' },
];

export const sampleLabel = (c: SampleComic) => {
  const s = SAMPLE_SERIES.find((x) => x.key === c.series)!;
  return `${s.title} (${s.run}) #${c.issue}`;
};
