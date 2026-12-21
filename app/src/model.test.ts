import assert from 'node:assert/strict';
import test from 'node:test';
import {
  gaps,
  groupSeries,
  issueGrid,
  issueNumber,
  detailsWithRun,
  knownRuns,
  largestGap,
  manualDetails,
  matches,
  relinkFields,
  runHint,
  suggestRuns,
  yearChange,
  lookCounts,
  missingFor,
  reviewOrder,
  nextYearSource,
  NO_FILTERS,
  runMap,
  wholeRunGaps,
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

test('Show the whole run lists every issue you lack, without counting them missing', () => {
  const comics = ['2', '5'].map((n) => toComic(copy({ issue: issue(n) })));
  const goals = new Map<string, GoalRow>([['s:7', { collecting_goal: 'just_what_i_have', issue_count_override: 8 }]]);
  const [s] = groupSeries(comics, goals);
  assert.equal(s.missingCount, 0);
  assert.equal(runMap(s), null);
  assert.deepEqual(wholeRunGaps(s), [[1, 1], [3, 4], [6, 8]]);
  const cells = issueGrid(s, wholeRunGaps(s)).map((c) => (c.kind === 'comic' ? `#${c.comic.issue}` : `-${c.from}`));
  assert.deepEqual(cells, ['-1', '#2', '-3', '-4', '#5', '-6', '-7', '-8']);
  assert.equal(runMap(s, true)?.end, 8);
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

// ---------------------------------------------------------------- milestone 6: runs and years

const typedComic = (series: string, run: string, n: string, year?: string) =>
  toComic(copy({ manual_details: { series, run, issue: n, ...(year ? { year } : {}) }, year_source: year ? 'owner' : null }));

test('Sort into runs is offered for another run of the title, or a big gap in a typed series', () => {
  assert.deepEqual(largestGap([1, 2, 15, 16]), [2, 15, 12]);
  assert.equal(largestGap([1, 2, 3]), null);

  // Two runs of Wolverine owned.
  const w20 = typedComic('Wolverine', '2020', '1');
  const w24 = typedComic('Wolverine', '2024', '1');
  let list = groupSeries([w20, w24], new Map());
  const s20 = list.find((s) => s.run === '2020')!;
  assert.match(runHint(s20, list)!, /Wolverine \(2024\)/);
  assert.deepEqual(knownRuns('wolverine', list), ['2020', '2024']);

  // One typed run with 10+ issues missing in the middle.
  const xs = ['1', '2', '3', '30', '31'].map((n) => typedComic('X-Force', '', n));
  list = groupSeries(xs, new Map());
  assert.match(runHint(list[0], list)!, /26 issues missing between #3 and #30/);
  // A smaller gap is just missing issues.
  list = groupSeries(['1', '2', '9'].map((n) => typedComic('X-Force', '', n)), new Map());
  assert.equal(runHint(list[0], list), null);

  // A database series is already known to be one run, gap or not.
  list = groupSeries(['1', '40'].map((n) => toComic(copy({ issue: issue(n) }))), new Map());
  assert.equal(runHint(list[0], list), null);
  // Unless comics typed by hand joined it.
  list = groupSeries([toComic(copy({ issue: issue('1') })), typedComic('Incredible Hulk', '1968', '40')], new Map());
  assert.equal(list.length, 1);
  assert.match(runHint(list[0], list)!, /38 issues missing/);
});

test('suggested runs split at the gap and use each part\'s earliest year', () => {
  const a = [typedComic('X-Force', '', '1', '1991'), typedComic('X-Force', '', '2', '1991'), typedComic('X-Force', '', '20', '1993')];
  const b = [typedComic('X-Force', '', '1', '2004'), typedComic('X-Force', '', '2', '2004')];
  // No gap, no split (duplicate #1s are left to the owner).
  assert.equal(suggestRuns([...a.slice(0, 2), ...b]).size, 0);
  const split = suggestRuns([a[0], a[1], typedComic('X-Force', '', '40', '2008'), typedComic('X-Force', '', '41')]);
  assert.deepEqual([...split.values()], ['1991', '1991', '2008', '2008']);
  // A part with no year gets nothing.
  const partial = suggestRuns([a[0], typedComic('X-Force', '', '40')]);
  assert.deepEqual([...partial.values()], ['1991']);
});

test('a run change is a per-copy override for database comics', () => {
  const db = toComic(copy({ issue: issue('181') }));
  assert.deepEqual(detailsWithRun(db, '1999'), { run: '1999' });
  // Back to the database's own run: no override left.
  assert.equal(detailsWithRun(toComic(copy({ issue: issue('181'), manual_details: { run: '1999' } })), '1968'), null);
  const typed = typedComic('Saga', '', '1');
  assert.deepEqual(detailsWithRun(typed, '2012'), { series: 'Saga', run: '2012', issue: '1' });
  // The moved comic joins the database series it now names.
  const moved = toComic(copy({ manual_details: { series: 'Incredible Hulk', run: '1968', issue: '200' } }));
  const list = groupSeries([db, moved], new Map());
  assert.equal(list.length, 1);
});

test('moving a comic to the right run keeps what the owner typed', () => {
  const c = typedComic('Wolverine', '', '3', '2021');
  const fields = { series: 'Wolverine', run: '2020', issue: '3', publisher: 'Marvel', year: '2020', cover_date: 'OCT 2020', variant: '', genres: 'Superhero', characters: 'Wolverine' };
  const r = relinkFields(c, fields);
  // The owner's typed year stays; series, run and issue come from the match.
  assert.deepEqual(r.manual_details, { year: '2021' });
  assert.equal(r.year_source, 'owner');
  const plain = relinkFields(typedComic('Wolverine', '', '3'), fields);
  assert.equal(plain.manual_details, null);
  assert.equal(plain.year_source, 'database');
});

test('year review saves a typed or checked year, and nothing else', () => {
  const guessed = toComic(copy({ issue: issue('181', { year: null }), manual_details: { year: '1974' }, year_source: 'unverified' }));
  assert.equal(yearChange(guessed, '1974', false), null);
  assert.equal(yearChange(guessed, '', true), null);
  assert.equal(yearChange(guessed, '74', true), null);
  assert.deepEqual(yearChange(guessed, '1974', true), { manual_details: { year: '1974' }, year_source: 'owner' });
  assert.equal(yearChange(guessed, '1975', false)!.year_source, 'owner');
  const noYear = toComic(copy({ issue: issue('182', { year: 1974 }), year_source: null }));
  // The database's own year: verified as from the database, with no override.
  assert.deepEqual(yearChange(noYear, '1974', true), { manual_details: null, year_source: 'database' });
});
