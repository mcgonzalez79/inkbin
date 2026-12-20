import assert from 'node:assert/strict';
import test from 'node:test';
import { groupSeries, placeComics, toComic, type Box, type CopyRow, type GoalRow, type IssueRow } from './model.ts';
import { byDecade, countBy, duplicates, metWants, parseIssueList, price, topComicsByValue, topSeriesByValue, totals, unvalued, valueChange, wanted, wantedText, wantRow, type Want } from './tally.ts';

const hulk = { id: 7, title: 'Incredible Hulk', run: null, publisher: 'Marvel', start_year: 1968, end_year: 1999, total_issues: 10 };
const saga = { id: 9, title: 'Saga', run: null, publisher: 'Image', start_year: 2012, end_year: null, total_issues: null };

function issue(n: string, series = hulk, extra: Partial<IssueRow> = {}): IssueRow {
  return {
    id: series.id * 1000 + Number(n) + (extra.variant ? 500 : 0),
    series_id: series.id,
    issue_number: n,
    cover_date: null,
    year: series.start_year + Math.floor(Number(n) / 4),
    variant: null,
    printing: 1,
    genres: ['Superhero'],
    characters: series === hulk ? ['Hulk', 'Rick Jones'] : ['Alana', 'Marko'],
    cover_image_url: null,
    cover_path: null,
    variant_art_missing: false,
    series,
    ...extra,
  };
}

let nextId = 1;
function copy(box: number, i: IssueRow, value: number | null = null, added = '2026-12-01T00:00:00Z'): CopyRow {
  return {
    id: nextId++,
    issue_id: i.id,
    box_id: box,
    photo_path: null,
    photo_source: null,
    condition: null,
    estimated_value: value,
    year_source: 'database',
    year_guess: null,
    needs_review: false,
    found_in_database: true,
    notes: null,
    added_at: added,
    manual_details: null,
    issue: i,
  };
}

const boxes: Box[] = [
  { id: 1, name: 'Inbox', type: 'inbox_bin', location: null, sort_order: 0 },
  { id: 2, name: 'Long box 1', type: 'long_box', location: null, sort_order: 1 },
];
const comics = [
  copy(2, issue('1'), 400),
  copy(2, issue('2'), 12.5),
  copy(1, issue('2')), // a second #2: a duplicate
  copy(2, issue('2'), null, '2026-12-18T00:00:00Z'), // and a third
  copy(2, issue('2', hulk, { variant: 'Virgin cover' })), // a variant is not a duplicate
  copy(2, issue('5')),
  copy(2, issue('1', saga), 30, '2026-12-19T00:00:00Z'),
  copy(2, issue('4', saga)),
].map(toComic);
placeComics(comics, boxes);
const goals = new Map<string, GoalRow>([
  ['s:7', { collecting_goal: 'full_run', issue_count_override: null }],
  ['s:9', { collecting_goal: 'just_what_i_have', issue_count_override: null }],
]);
const series = groupSeries(comics, goals);
const lib = { comics, series };
const now = Date.parse('2026-12-20T12:00:00Z');

test('totals add up the collection', () => {
  const t = totals(lib, now);
  assert.equal(t.value, 442.5);
  assert.equal(t.comics, 8);
  assert.equal(t.series, 2);
  assert.equal(t.valued, 3);
  assert.equal(t.average, 147.5);
  assert.equal(t.mostValuable?.id, comics[0].id);
  assert.equal(t.addedThisWeek, 2);
  assert.equal(t.oldest?.issue, '1');
  assert.equal(t.oldest?.series, 'Incredible Hulk');
  assert.equal(t.duplicates, 2);
  // Hulk is a 10-issue full run: owns #1, #2, #5, so #3-4 and #6-10 are missing. Saga is just what I have.
  assert.equal(t.missing, 7);
});

test('an empty collection has no averages or picks', () => {
  const t = totals({ comics: [], series: [] }, now);
  assert.equal(t.average, 0);
  assert.equal(t.mostValuable, null);
  assert.equal(t.oldest, null);
});

test('the wanted list holds full-run series with gaps, as copyable text', () => {
  const w = wanted(series);
  assert.equal(w.length, 1);
  assert.equal(w[0].ranges, '#3\u20134, #6\u201310');
  assert.equal(wantedText(w), 'Wanted: 7 comics from 1 series\n\nIncredible Hulk (1968): #3-4, #6-10');
  assert.equal(wantedText([]), '');
});

test('duplicates are the same issue and variant, with the boxes they are in', () => {
  const d = duplicates(series);
  assert.equal(d.length, 1);
  assert.equal(d[0].issue, '2');
  assert.equal(d[0].comics.length, 3);
  assert.deepEqual(d[0].boxes, [
    ['Long box 1', 2],
    ['Inbox', 1],
  ]);
});

test('bars count, sort and cap', () => {
  assert.deepEqual(countBy(comics, (c) => (c.publisher ? [c.publisher] : [])), [
    { label: 'Marvel', value: 6 },
    { label: 'Image', value: 2 },
  ]);
  assert.equal(countBy(comics, (c) => c.characters, 1)[0].label, 'Hulk');
  assert.deepEqual(byDecade(comics).map((b) => b.label), ['1960s', '2010s']);
  assert.deepEqual(topSeriesByValue(series).map((b) => [b.key, b.value]), [
    ['s:7', 412.5],
    ['s:9', 30],
  ]);
  assert.deepEqual(topComicsByValue(comics, 2).map((b) => b.label), ['Incredible Hulk #1', 'Saga #1']);
});

test('valueChange keeps the owner\u2019s value and spots no-ops', () => {
  const at = new Date('2026-12-20T00:00:00Z');
  assert.equal(valueChange({ value: 12.5 }, '12.50', at), null);
  assert.equal(valueChange({ value: 0 }, '', at), null);
  assert.deepEqual(valueChange({ value: 0 }, '$1,200', at), {
    estimated_value: 1200,
    value_source: 'owner',
    value_updated_at: '2026-12-20T00:00:00.000Z',
  });
  assert.deepEqual(valueChange({ value: 5 }, '', at), { estimated_value: null, value_source: null, value_updated_at: null });
  assert.throws(() => valueChange({ value: 0 }, 'ten', at));
  assert.equal(unvalued(series.find((s) => s.key === 's:7')!).length, 4);
});

test('price shows cents only on small amounts that have them', () => {
  assert.equal(price(3.5), '$3.50');
  assert.equal(price(4), '$4');
  assert.equal(price(1234.5), '$1,235');
});

let wantId = 100;
const want = (row: ReturnType<typeof wantRow>): Want => ({
  id: wantId++,
  seriesKey: row.series_key,
  seriesId: row.series_id,
  issueId: row.issue_id,
  title: row.title,
  run: row.run,
  issue: row.issue,
  variant: row.variant,
  note: null,
});
const hulkSeries = () => series.find((s) => s.key === 's:7')!;
const sagaSeries = () => series.find((s) => s.key === 's:9')!;

test('picked comics join the wanted list, by series, after the gaps', () => {
  const s = sagaSeries();
  const wants = [
    want(wantRow({ key: s.key, title: s.title, run: s.run, seriesId: s.seriesId }, '12')),
    want(wantRow({ key: s.key, title: s.title, run: s.run, seriesId: s.seriesId }, '#3')),
    want(wantRow({ title: 'Watchmen', run: '1986' }, '1')),
    // Already a gap in the Hulk full run: not listed twice.
    want(wantRow({ key: 's:7', title: 'Incredible Hulk', run: '1968', seriesId: 7 }, '4')),
    // A Hulk variant past the gaps is listed.
    want(wantRow({ key: 's:7', title: 'Incredible Hulk', run: '1968', seriesId: 7 }, '1', 'Virgin cover')),
  ];
  const w = wanted(series, wants);
  assert.deepEqual(w.map((g) => [g.name, g.count]), [
    ['Incredible Hulk (1968)', 8],
    ['Saga (2012)', 2],
    ['Watchmen (1986)', 1],
  ]);
  assert.equal(wants[2].seriesKey, 'm:watchmen|1986');
  assert.equal(
    wantedText(w),
    'Wanted: 11 comics from 3 series\n\nIncredible Hulk (1968): #3-4, #6-10, #1 (Virgin cover)\nSaga (2012): #3, #12\nWatchmen (1986): #1',
  );
  assert.equal(totals({ comics, series, wants }, now).wanted, 11);
});

test('a want comes off once you own it', () => {
  const s = sagaSeries();
  const owned = want(wantRow({ key: s.key, title: s.title, run: s.run, seriesId: s.seriesId }, '4'));
  const anyCover = want(wantRow({ key: 's:7', title: 'Incredible Hulk', run: '', seriesId: 7 }, '2'));
  const virgin = want(wantRow({ key: 's:7', title: 'Incredible Hulk', run: '', seriesId: 7 }, '2', 'virgin cover'));
  const other = want(wantRow({ key: 's:7', title: 'Incredible Hulk', run: '', seriesId: 7 }, '2', 'Sketch cover'));
  assert.deepEqual(metWants([owned, anyCover, virgin, other], series).map((w) => w.id), [owned.id, anyCover.id, virgin.id]);
  assert.ok(hulkSeries());
});

test('issue lists accept singles, ranges and odd numbers', () => {
  assert.deepEqual(parseIssueList('12, 15-17 #1/2 012'), ['12', '15', '16', '17', '1/2']);
  assert.deepEqual(parseIssueList(''), []);
  assert.throws(() => parseIssueList('9-3'));
  assert.throws(() => parseIssueList('1-500'));
});
