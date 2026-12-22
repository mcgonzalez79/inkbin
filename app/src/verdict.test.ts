import assert from 'node:assert/strict';
import test from 'node:test';
import { parseComicBarcode } from './barcode.ts';
import { groupSeries, toComic, type CopyRow, type Goal, type GoalRow, type IssueRow } from './model.ts';
import type { Want } from './tally.ts';
import { coverMark, filingName, issueRange, issuesInRange, judge, parsePaid, pickList, resolveBarcode, searchSeries, seriesInYears, shoppingList, titleYear, tripTotals, verdictLines, type Bought, type ShopLib, type Subject } from './verdict.ts';

const axis = { id: 7, title: 'Axis', run: null, publisher: 'Marvel', start_year: 2014, end_year: 2014, total_issues: 9 };
const saga = { id: 9, title: 'Saga', run: null, publisher: 'Image', start_year: 2012, end_year: null, total_issues: null };
type S = typeof axis | typeof saga;

let nextId = 1;
function copy(series: S, n: string, extra: Partial<IssueRow> = {}): CopyRow {
  return {
    id: nextId++, issue_id: 1000 + nextId, box_id: 1, photo_path: null, photo_source: null, condition: null, estimated_value: null,
    year_source: 'database', year_guess: null, needs_review: false, found_in_database: true, notes: null, added_at: '2026-12-01T00:00:00Z', manual_details: null,
    issue: {
      id: 1000 + nextId, series_id: series.id, issue_number: n, cover_date: null, year: 2014, variant: null, printing: 1, genres: [], characters: [],
      cover_image_url: null, cover_path: null, variant_art_missing: false, series, ...extra,
    },
  };
}
function lib(rows: CopyRow[], goals: Array<[string, Goal]> = [], wants: Want[] = []): ShopLib {
  const comics = rows.map(toComic);
  const g = new Map<string, GoalRow>(goals.map(([k, goal]) => [k, { collecting_goal: goal, issue_count_override: null }]));
  return { comics, series: groupSeries(comics, g), wants };
}
const want = (id: number, seriesKey: string, title: string, run: string, issue: string, variant = ''): Want => ({
  id, seriesKey, seriesId: seriesKey.startsWith('s:') ? Number(seriesKey.slice(2)) : null, issueId: null, title, run, issue, variant, note: null,
});
const subject = (s: Partial<Subject>): Subject => ({ seriesKey: null, seriesId: null, title: '', run: '', publisher: '', issue: '', variant: '', ...s });
const inAxis = (issue: string, variant = '') => subject({ seriesId: 7, title: 'Axis', run: '2014', issue, variant });

test('a gap in a full run is wanted, an owned issue is not, the rest is new', () => {
  const l = lib([copy(axis, '1'), copy(axis, '2'), copy(axis, '6'), copy(saga, '1')], [['s:7', 'full_run'], ['s:9', 'just_what_i_have']]);
  const gap = judge(inAxis('4'), l);
  assert.equal(gap.kind, 'want');
  assert.deepEqual(gap.gap, [3, 5]);
  assert.match(verdictLines(gap)[0], /missing #3–5/);
  assert.equal(judge(inAxis('6'), l).kind, 'have');
  assert.equal(judge(inAxis('6'), l).copies.length, 1);
  // Past the end of the run, and a series that isn't being completed.
  assert.equal(judge(inAxis('10'), l).kind, 'new');
  const other = judge(subject({ seriesId: 9, title: 'Saga', run: '2012', issue: '2' }), l);
  assert.equal(other.kind, 'new');
  assert.deepEqual(verdictLines(other), ['From this series you have #1.']);
  assert.deepEqual(verdictLines(judge(subject({ title: 'Bone', issue: '1' }), l)), ['Nothing from this series yet.']);
});

test('a picked comic is wanted, also when it was typed by name before the series was known', () => {
  const l = lib([copy(saga, '1')], [], [want(1, 's:9', 'Saga', '2012', '1', 'Gold foil'), want(2, 'm:watchmen|1986', 'Watchmen', '1986', '1')]);
  assert.equal(judge(subject({ seriesId: 88, title: 'Watchmen', run: '1986', issue: '1' }), l).kind, 'want');
  // A certain cover: owned with another cover it is still wanted, and the plain cover says so.
  const s1 = { seriesId: 9, title: 'Saga', run: '2012', issue: '1' };
  assert.equal(judge(subject({ ...s1, variant: 'gold foil' }), l).kind, 'want');
  const plain = judge(subject(s1), l);
  assert.equal(plain.kind, 'have');
  assert.ok(verdictLines(plain).some((x) => /Gold foil cover/.test(x)));
});

test('a comic bought on this trip counts as owned until the collection has it', () => {
  const rows = [copy(axis, '1'), copy(axis, '3')];
  const l = lib(rows, [['s:7', 'full_run']]);
  const now: Bought[] = [{ subject: inAxis('2'), copyId: null }];
  const v = judge(inAxis('2'), l, now);
  assert.equal(v.kind, 'have');
  assert.equal(v.boughtNow, 1);
  // Saved and loaded: the copy is counted once, as a copy.
  const saved = judge(inAxis('1'), l, [{ subject: inAxis('1'), copyId: rows[0].id }]);
  assert.equal(saved.boughtNow, 0);
  assert.equal(saved.copies.length, 1);
});

test('a barcode is worked out from the comics you own', () => {
  const l = lib([copy(axis, '1', { upc: '75960608954300111' }), copy(saga, '1', { upc: '70985301532900111' })]);
  const same = resolveBarcode(parseComicBarcode('759606089543', '00111')!, l)!;
  assert.equal(same.exact, true);
  assert.equal(same.subject.issue, '1');
  const next = resolveBarcode(parseComicBarcode('759606089543', '00411')!, l)!;
  assert.equal(next.exact, false);
  assert.equal(next.subject.seriesKey, 's:7');
  assert.equal(next.subject.issue, '4');
  // No 5-digit code: the number isn't known. And two series sharing the 12 digits can't be told apart.
  assert.equal(resolveBarcode(parseComicBarcode('759606089543')!, l), null);
  const shared = lib([copy(axis, '1', { upc: '75960608954300111' }), copy(saga, '1', { upc: '75960608954300211' })]);
  assert.equal(resolveBarcode(parseComicBarcode('759606089543', '00411')!, shared), null);
});

test('the shopping list is filed by publisher, series, number, and drops what you bought', () => {
  const l = lib([copy(axis, '1'), copy(axis, '4'), copy(saga, '1')], [['s:7', 'full_run']], [
    want(1, 's:9', 'Saga', '2012', '12'), want(2, 's:9', 'Saga', '2012', '3'), want(3, 'm:watchmen|1986', 'Watchmen', '1986', '1'),
  ]);
  const list = shoppingList(l, [{ subject: inAxis('2'), copyId: null }]);
  assert.deepEqual(list.map((g) => g.publisher), ['Image', 'Marvel', '']);
  assert.deepEqual(list[0].rows[0].entries.map((e) => e.issue), ['3', '12']);
  assert.deepEqual(list[1].rows[0].entries.map((e) => e.issue), ['3', '5', '6', '7', '8', '9']);
  assert.equal(filingName('The Amazing Spider-Man'), 'amazing spider-man');
  assert.deepEqual(searchSeries(pickList(l), 'mar ax').map((s) => s.name), ['Axis (2014)']);
  assert.equal(pickList(l).find((s) => s.title === 'Watchmen')?.owned, 0);
});

test('trip totals and typed prices', () => {
  assert.deepEqual(tripTotals([{ paid: 4.1, gap: true, want: false }, { paid: 0.2, gap: false, want: true }, { paid: null, gap: false, want: false }]), {
    count: 3, paid: 4.3, noPrice: 1, gaps: 1, wants: 1,
  });
  assert.equal(parsePaid('$3.50'), 3.5);
  assert.equal(parsePaid('1,200'), 1200);
  assert.equal(parsePaid('3,5'), 3.5);
  assert.equal(parsePaid(' '), null);
  assert.throws(() => parsePaid('cheap'), /number/);
});

test('series found by name can be narrowed to the years they came out in', () => {
  const s = (startYear: number | null, endYear: number | null, issues: number | null = 12) => ({ startYear, endYear, issues });
  const [old, bronze, oneShot, running, unknown] = [s(1962, 1963), s(1968, 1999), s(1974, null, 1), s(2018, null), s(null, null)];
  const all = [old, bronze, oneShot, running, unknown];
  assert.equal(seriesInYears(all, '', ''), all);
  assert.equal(seriesInYears(all, '19', ''), all, 'a year still being typed');
  assert.deepEqual(seriesInYears(all, '1974', ''), [bronze, oneShot]);
  assert.deepEqual(seriesInYears(all, '1963', '1970'), [old, bronze]);
  assert.deepEqual(seriesInYears(all, '1970', '1963'), [old, bronze], 'either way round');
  assert.deepEqual(seriesInYears(all, '', '1965'), [old]);
  assert.deepEqual(seriesInYears(all, '2024', ''), [running]);
});

test('a year typed after a series name is told apart from the name', () => {
  assert.deepEqual(titleYear(' incredible  hulk (1974) '), { title: 'incredible hulk', year: '1974', maybe: false });
  assert.deepEqual(titleYear('Hulk(2008)'), { title: 'Hulk', year: '2008', maybe: false });
  assert.deepEqual(titleYear('Wonder Woman 1984'), { title: 'Wonder Woman', year: '1984', maybe: true });
  assert.equal(titleYear('Spider-Man 2099').maybe, true, 'asked for as typed first');
  for (const q of ['1602', 'Hulk (Vol. 2)', '(1974)']) assert.equal(titleYear(q).title, q);
});

test('a series\u2019 issues can be narrowed to a range of numbers', () => {
  const list = ['1', '1.1', '9', '10', '20', '20.1', '181A', 'Annual 1'].map((number) => ({ number }));
  const pick = (from: string, to: string) => issuesInRange(list, from, to).map((c) => c.number);
  assert.equal(issuesInRange(list, '', ''), list);
  assert.deepEqual(pick('1', '9'), ['1', '1.1', '9']);
  assert.deepEqual(pick('10', '20'), ['10', '20', '20.1']);
  assert.deepEqual(pick('20', ''), ['20', '20.1', '181A']);
  assert.deepEqual(pick('', '9'), ['1', '1.1', '9']);
  assert.deepEqual(issueRange('100', '1'), { lo: 100, hi: null }, 'the last number is still being typed');
});

test('stickers: how many you have, wanted ones, and keys', () => {
  const l = lib(
    [copy(axis, '1'), copy(axis, '1', { variant: 'Second printing' }), { ...copy(axis, '2'), is_key: true, key_reason: '1st Red Onslaught' }, copy(saga, '3')],
    [['s:7', 'full_run']],
    [want(1, 's:9', 'Saga', '2012', '5', 'Gold foil')],
  );
  assert.deepEqual(coverMark(inAxis('1'), l), { have: 2, want: false, key: false });
  assert.deepEqual(coverMark(inAxis('2'), l), { have: 1, want: false, key: true });
  assert.deepEqual(coverMark(inAxis('3'), l), { have: 0, want: true, key: false });
  assert.deepEqual(coverMark(subject({ seriesId: 9, title: 'Saga', run: '2012', issue: '5' }), l), { have: 0, want: true, key: false });
  assert.deepEqual(coverMark(subject({ title: 'Bone', issue: '1' }), l), { have: 0, want: false, key: false });
  assert.deepEqual(coverMark(inAxis('3'), l, [{ subject: inAxis('3'), copyId: null }]), { have: 1, want: false, key: false });
  assert.equal(verdictLines(judge(inAxis('2'), l))[0], 'Key issue: 1st Red Onslaught.');
});
