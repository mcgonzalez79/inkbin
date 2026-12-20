import assert from 'node:assert/strict';
import test from 'node:test';
import {
  boxIdOf,
  boxSummaries,
  labelText,
  matches,
  moveBox,
  nextBoxName,
  NO_FILTERS,
  placeComics,
  seriesBoxes,
  toComic,
  type Box,
  type CopyRow,
  type IssueRow,
} from './model.ts';

const hulk = { id: 7, title: 'Incredible Hulk', run: null, publisher: 'Marvel', start_year: 1968, end_year: 1999, total_issues: 474 };
const saga = { id: 9, title: 'Saga', run: null, publisher: 'Image', start_year: 2012, end_year: null, total_issues: null };

function issue(n: string, series = hulk): IssueRow {
  return {
    id: series.id * 1000 + Number(n),
    series_id: series.id,
    issue_number: n,
    cover_date: null,
    year: series.start_year,
    variant: null,
    printing: 1,
    genres: [],
    characters: [],
    cover_image_url: null,
    cover_path: null,
    variant_art_missing: false,
    series,
  };
}

let nextId = 1;
function copy(box: number | null, i: IssueRow, value: number | null = null): CopyRow {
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
    added_at: '2026-12-19T00:00:00Z',
    manual_details: null,
    issue: i,
  };
}

const boxes: Box[] = [
  { id: 3, name: 'Long box 2', type: 'long_box', location: null, sort_order: 2 },
  { id: 1, name: 'Inbox', type: 'inbox_bin', location: null, sort_order: 0 },
  { id: 2, name: 'Long box 1', type: 'long_box', location: 'Closet shelf', sort_order: 1 },
  { id: 4, name: 'Short box 1', type: 'short_box', location: null, sort_order: 3 },
];

const comics = [
  copy(2, issue('3')),
  copy(2, issue('1'), 40),
  copy(2, issue('2')),
  copy(2, issue('7')),
  copy(2, issue('1', saga), 10),
  copy(null, issue('181'), 2000), // box removed outside the app: counts as the inbox
  copy(1, issue('2', saga)),
].map(toComic);
placeComics(comics, boxes);

test('a comic with no box counts as in the inbox bin', () => {
  assert.equal(boxIdOf(comics[5], boxes), 1);
  assert.equal(comics[5].box, 'Inbox');
  assert.equal(comics[0].box, 'Long box 1');
});

test('box summaries: order, counts, value, how full, and the label', () => {
  const sums = boxSummaries(boxes, comics);
  assert.deepEqual(sums.map((s) => s.box.name), ['Inbox', 'Long box 1', 'Long box 2', 'Short box 1']);
  const [inbox, long1, , short1] = sums;
  assert.equal(inbox.comics.length, 2);
  assert.equal(inbox.full, null);
  assert.equal(long1.comics.length, 5);
  assert.equal(long1.value, 50);
  assert.equal(long1.full, 5 / 300);
  assert.equal(short1.full, 0);
  // Filed by series, then issue.
  assert.deepEqual(long1.comics.map((c) => `${c.series} ${c.issue}`), ['Incredible Hulk 1', 'Incredible Hulk 2', 'Incredible Hulk 3', 'Incredible Hulk 7', 'Saga 1']);
  assert.deepEqual(long1.lines.map((l) => [l.name, l.issues]), [
    ['Incredible Hulk (1968)', '#1\u20133, #7'],
    ['Saga (2012)', '#1'],
  ]);
  assert.equal(labelText(long1), 'Long box 1 \u2013 Closet shelf\nIncredible Hulk (1968) #1\u20133, #7\nSaga (2012) #1');
});

test('next box name skips names in use', () => {
  assert.equal(nextBoxName('long_box', boxes), 'Long box 3');
  assert.equal(nextBoxName('short_box', boxes), 'Short box 2');
  assert.equal(nextBoxName('short_box', []), 'Short box 1');
});

test('moving a box up or down keeps the inbox bin first', () => {
  assert.deepEqual(moveBox(boxes, 3, -1), [
    { id: 3, sort_order: 1 },
    { id: 2, sort_order: 2 },
  ]);
  assert.deepEqual(moveBox(boxes, 2, -1), []); // already first after the inbox
  assert.deepEqual(moveBox(boxes, 4, 1), []); // already last
  assert.deepEqual(moveBox(boxes, 1, 1), []); // the inbox bin doesn't move
});

test('which boxes a series is in', () => {
  const sagaComics = { comics: comics.filter((c) => c.series === 'Saga') };
  assert.deepEqual(seriesBoxes(sagaComics, boxes).map(([b, n]) => [b.name, n]), [
    ['Inbox', 1],
    ['Long box 1', 1],
  ]);
});

test('filter by box', () => {
  const inLong1 = comics.filter((c) => matches(c, [], { ...NO_FILTERS, box: 'long box 1' }));
  assert.equal(inLong1.length, 5);
});

test('home long box: featured first, then the newest, in the sort order given', async () => {
  const { homeSpines } = await import('./model.ts');
  const mk = (key: string, addedAt: number, featured = false) => ({ key, addedAt, featured }) as unknown as import('./model.ts').Series;
  const list = [mk('a', 1), mk('b', 5, true), mk('c', 9), mk('d', 3), mk('e', 7)];
  assert.deepEqual(homeSpines(list, 3).map((s) => s.key), ['b', 'c', 'e']);
  assert.deepEqual(homeSpines(list, 10).map((s) => s.key), ['a', 'b', 'c', 'd', 'e']);
});
