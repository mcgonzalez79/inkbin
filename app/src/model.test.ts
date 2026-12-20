import assert from 'node:assert/strict';
import test from 'node:test';
import {
  gaps,
  groupSeries,
  issueGrid,
  issueNumber,
  manualDetails,
  matches,
  lookCounts,
  missingFor,
  reviewOrder,
  nextYearSource,
  NO_FILTERS,
  runMap,
  searchTokens,
  suggestGoal,
  toComic,
  yearNote,
  type CopyRow,
  type GoalRow,
  type IssueRow,
} from './model.ts';

const hulk = { id: 7, title: 'Incredible Hulk', run: null, publisher: 'Marvel', start_year: 1968, end_year: 1999, total_issues: 474 };

function issue(n: string, extra: Partial<IssueRow> = {}): IssueRow {
  return {
    id: 1000 + Number(n),
    series_id: 7,
    issue_number: n,
    cover_date: null,
    year: 1974,
    variant: null,
    printing: 1,
    genres: ['Superhero'],
    characters: ['Hulk', 'Wolverine'],
    cover_image_url: null,
    cover_path: null,
    variant_art_missing: false,
    series: hulk,
    ...extra,
  };
}

let nextId = 1;
function copy(extra: Partial<CopyRow> = {}): CopyRow {
  return {
    id: nextId++,
    issue_id: extra.issue?.id ?? null,
    box_id: 1,
    photo_path: null,
    photo_source: null,
    condition: null,
    estimated_value: null,
    year_source: 'database',
    year_guess: null,
    needs_review: false,
    found_in_database: !!extra.issue,
    notes: null,
    added_at: '2026-12-19T00:00:00Z',
    manual_details: null,
    issue: null,
    ...extra,
  };
}

test('issue numbers', () => {
  assert.equal(issueNumber('181'), 181);
  assert.equal(issueNumber('#5'), 5);
  assert.equal(issueNumber('1/2'), null);
  assert.equal(issueNumber('1.MU'), null);
});

test('gaps and missing issues by goal', () => {
  assert.deepEqual(gaps([2, 3, 7], 1, 10), [[1, 1], [4, 6], [8, 10]]);
  // No goal: only between lowest and highest owned.
  assert.deepEqual(missingFor([2, 3, 7], null, 474).missing, [[4, 6]]);
  // Full run: from #1 to the run's end.
  const full = missingFor([2, 3, 7], 'full_run', 10);
  assert.deepEqual(full.missing, [[1, 1], [4, 6], [8, 10]]);
  assert.equal(full.count, 7);
  // Full run with unknown length: up to the highest owned.
  assert.equal(missingFor([2, 3, 7], 'full_run', 0).count, 4);
  assert.equal(missingFor([2, 3, 7], 'just_what_i_have', 10).count, 0);
});

test('typed overrides win over the database, and comics group by series', () => {
  const a = toComic(copy({ issue: issue('181') }));
  const b = toComic(copy({ issue: issue('182'), manual_details: { publisher: 'Marvel Comics', year: '1975' }, year_source: 'owner' }));
  assert.equal(a.key, 's:7');
  assert.equal(b.key, 's:7');
  assert.equal(b.publisher, 'Marvel Comics');
  assert.equal(b.year, 1975);
  // A comic typed by hand with the same title and no run joins the database series.
  const c = toComic(copy({ manual_details: { series: 'incredible hulk', issue: '185' } }));
  assert.equal(c.key, 'm:incredible hulk|');
  const typed = toComic(copy({ manual_details: { series: 'Saga', run: '2012', issue: '1' }, year_source: null }));
  const goals = new Map<string, GoalRow>([['s:7', { collecting_goal: 'full_run', issue_count_override: 190 }]]);
  const list = groupSeries([a, b, c, typed], goals);
  assert.equal(list.length, 2);
  const h = list.find((s) => s.key === 's:7')!;
  assert.equal(h.name, 'Incredible Hulk (1968)');
  assert.deepEqual(h.owned, [181, 182, 185]);
  assert.equal(h.total, 190);
  assert.equal(h.missingCount, 190 - 3);
  assert.equal(h.era, 'bronze');
  const saga = list.find((s) => s.key === 'm:saga|2012')!;
  assert.equal(saga.goal, null);
  assert.equal(saga.name, 'Saga (2012)');
});

test('barcode review rows go to Unidentified with their issue number', () => {
  const r = toComic(copy({ manual_details: { barcode: '75960608954700111', issue_number: '1', reason: 'not_found' }, needs_review: true }));
  assert.equal(r.issue, '1');
  const [s] = groupSeries([r], new Map());
  assert.equal(s.name, 'Unidentified');
  assert.equal(s.reviewCount, 1);
});

test('issue grid collapses long gaps', () => {
  const comics = ['1', '2', '20', '22'].map((n) => toComic(copy({ issue: issue(n) })));
  const [s] = groupSeries(comics, new Map());
  const cells = issueGrid(s);
  const kinds = cells.map((c) => (c.kind === 'comic' ? `#${c.comic.issue}` : c.from === c.to ? `-${c.from}` : `-${c.from}-${c.to}`));
  assert.deepEqual(kinds, ['#1', '#2', '-3-19', '#20', '-21', '#22']);
  const map = runMap(s)!;
  assert.equal(map.end, 22);
  assert.ok(map.faded);
});

test('search matches whole numbers', () => {
  const c = toComic(copy({ issue: issue('150') }));
  assert.ok(matches(c, searchTokens('hulk 150'), NO_FILTERS));
  assert.ok(!matches(c, searchTokens('hulk 15'), NO_FILTERS));
  assert.ok(matches(c, searchTokens('wolverine'), NO_FILTERS));
  assert.ok(matches(c, [], { ...NO_FILTERS, character: 'wolverine' }));
  assert.ok(!matches(c, [], { ...NO_FILTERS, review: true }));
});

test('manual details keep only what differs from the database', () => {
  const db = { series: 'Incredible Hulk', run: '1968', issue: '181', publisher: 'Marvel', year: '1974', cover_date: '', variant: '', genres: 'Superhero', characters: 'Hulk, Wolverine' };
  const f = { ...db, publisher: 'Marvel Comics', characters: 'hulk,  wolverine', condition: 'VF', value: '', notes: '' };
  assert.deepEqual(manualDetails(f, db, { barcode: '123' }), { barcode: '123', publisher: 'Marvel Comics' });
  assert.deepEqual(manualDetails({ ...f, series: 'Saga', genres: 'Sci-fi, Drama' }, null, {})!.genres, ['Sci-fi', 'Drama']);
  assert.equal(manualDetails({ ...db, condition: '', value: '', notes: '' }, db, {}), null);
});

test('year sources', () => {
  assert.equal(nextYearSource({ year: '1974' }, null, '1974', false), 'database');
  assert.equal(nextYearSource({ year: '1975' }, null, '1974', false), 'owner');
  assert.equal(nextYearSource({ year: '' }, null, '1974', false), null);
  const guessed = { year: 1980, yearSource: 'unverified' as const };
  assert.equal(nextYearSource({ year: '1980' }, guessed, '', false), 'unverified');
  assert.equal(nextYearSource({ year: '1980' }, guessed, '', true), 'owner');
  assert.equal(yearNote({ year: 1980, yearSource: 'unverified', yearGuess: null }), 'Year not verified. Claude\u2019s guess: 1980.');
  assert.equal(yearNote({ year: null, yearSource: null, yearGuess: null }), 'No year yet.');
});

test('suggested collecting goals', () => {
  const base = { key: 's:1', goal: null, total: 0, endYear: 0 } as const;
  const run = (nums: number[], extra: Partial<{ total: number; endYear: number; goal: 'full_run' | null; key: string }> = {}) =>
    suggestGoal({ ...base, owned: nums, comics: nums.map(() => ({}) as never), ...extra });
  // Half or more of the run.
  assert.equal(run([1, 4, 9], { total: 6 })?.goal, 'full_run');
  // 5+ issues, mostly unbroken.
  assert.equal(run([10, 11, 12, 14, 15], { total: 400 })?.goal, 'full_run');
  // 2+ of a short finished series.
  assert.equal(run([2, 5], { total: 12, endYear: 1990 })?.goal, 'full_run');
  assert.equal(run([2, 5], { total: 12 })?.goal, undefined);
  // #1 plus several more.
  assert.equal(run([1, 40, 90, 200], { total: 400 })?.goal, 'full_run');
  // One comic, or a few scattered in a long run.
  assert.equal(run([181], { total: 474 })?.goal, 'just_what_i_have');
  assert.equal(run([3, 90, 200], { total: 474 })?.goal, 'just_what_i_have');
  assert.equal(run([3, 90, 200])?.goal, 'just_what_i_have');
  // In between: no guess.
  assert.equal(run([3, 7, 15, 30, 44, 60], { total: 474 }), null);
  // Never for a series with a goal, or for Unidentified.
  assert.equal(run([181], { goal: 'full_run' }), null);
  assert.equal(run([181], { key: 'm:|' }), null);
});

test('needs a look counts and review order', () => {
  const newer = toComic(copy({ manual_details: { barcode: '1', reason: 'not_found' }, needs_review: true, added_at: '2026-12-20T00:00:00Z' }));
  const older = toComic(copy({ manual_details: { barcode: '2', reason: 'not_found' }, needs_review: true, added_at: '2026-12-18T00:00:00Z' }));
  const hulk181 = toComic(copy({ issue: issue('181') }));
  const saga = toComic(copy({ manual_details: { series: 'Saga', run: '2012', issue: '1' }, year_source: null }));
  const comics = [newer, older, hulk181, saga];
  assert.deepEqual(reviewOrder(comics).map((c) => c.id), [older.id, newer.id]);
  const counts = lookCounts({ comics, series: groupSeries(comics, new Map()) });
  assert.equal(counts.review, 2);
  assert.equal(counts.noGoal, 2); // Hulk and Saga; Unidentified doesn't count
  assert.equal(counts.singles, 2);
  assert.equal(counts.suggested, 2);
  assert.equal(counts.years, 2); // Saga's typed comic and the Unidentified pair have no checked year
});
