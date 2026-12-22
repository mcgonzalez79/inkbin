// Run with: cd supabase/functions && deno test demo-reset/
import { assert, assertEquals } from 'jsr:@std/assert@1';
import type { Candidate, LookupRequest, LookupResponse, SavedIssue } from '../lookup/types.ts';
import { SAMPLE_BOXES, SAMPLE_COMICS, SAMPLE_MANUAL, SAMPLE_SERIES, SAMPLE_WANTS } from './sample.ts';
import { addedAt, pickCandidate, resolve } from './seed.ts';

const saga = SAMPLE_SERIES.find((s) => s.key === 'saga')!;
const cand = (over: Partial<Candidate>): Candidate => ({
  source: 'metron',
  id: 1,
  series: 'Saga',
  startYear: 2012,
  volume: null,
  publisher: null,
  number: '1',
  coverDate: null,
  image: null,
  url: null,
  ...over,
});
const saved = (id: number, seriesId: number) => ({ id, series_id: seriesId, series: { id: seriesId } }) as unknown as SavedIssue;
const credit = { source: 'metron' as const, name: 'Metron', url: '' };

Deno.test('the sample has about 40 comics, and every one names a known series and box', () => {
  assert(SAMPLE_COMICS.length >= 35 && SAMPLE_COMICS.length <= 50, `${SAMPLE_COMICS.length} comics`);
  const keys = new Set(SAMPLE_SERIES.map((s) => s.key));
  const boxes = new Set(SAMPLE_BOXES.map((b) => b.name));
  for (const c of SAMPLE_COMICS) {
    assert(keys.has(c.series), c.series);
    assert(c.box === null || boxes.has(c.box), String(c.box));
  }
  for (const w of SAMPLE_WANTS) assert(keys.has(w.series), w.series);
  for (const s of SAMPLE_SERIES) assert(SAMPLE_COMICS.some((c) => c.series === s.key), `${s.key} has comics`);
});

Deno.test('the sample has gaps and a duplicate, and only two things that need a look', () => {
  const review = SAMPLE_COMICS.filter((c) => c.needsReview).length + SAMPLE_MANUAL.filter((m) => m.needsReview).length;
  assertEquals(review, 1);
  assertEquals([...SAMPLE_COMICS, ...SAMPLE_MANUAL].filter((c) => c.unverifiedYear).length, 1);
  assert([...SAMPLE_COMICS, ...SAMPLE_MANUAL].every((c) => c.box), 'nothing left in the inbox');
  assert(SAMPLE_SERIES.filter((s) => s.goal === 'full_run').length >= 2);
  assert([...SAMPLE_SERIES, ...SAMPLE_MANUAL].every((s) => s.goal), 'every series has a goal');
  const seen = new Set<string>();
  assert(SAMPLE_COMICS.some((c) => {
    const k = `${c.series}#${c.issue}`;
    if (seen.has(k)) return true;
    seen.add(k);
    return false;
  }), 'a duplicate');
  const tlh = SAMPLE_COMICS.filter((c) => c.series === 'tlh').map((c) => Number(c.issue));
  assert(!tlh.includes(7) && !tlh.includes(11));
  assert(SAMPLE_COMICS.some((c) => c.value));
});

Deno.test('pickCandidate takes the right run and number', () => {
  const list = [cand({ id: 9, startYear: 1999 }), cand({ id: 2, number: '10' }), cand({ id: 3 })];
  assertEquals(pickCandidate(list, saga, '1')?.id, 3);
  assertEquals(pickCandidate([cand({ id: 4, number: '001' })], saga, '1')?.id, 4);
  assertEquals(pickCandidate([cand({ id: 5, series: 'Saga of the Swamp Thing', startYear: 1982 })], saga, '1'), null);
  assertEquals(pickCandidate([cand({ id: 6, startYear: null })], saga, '1')?.id, 6);
});

Deno.test('resolve uses the shared tables before any lookup', async () => {
  let asked = 0;
  const r = await resolve(SAMPLE_COMICS[0], SAMPLE_SERIES[0], {
    fromDatabase: () => Promise.resolve({ issueId: 7, seriesId: 3 }),
    lookup: () => {
      asked++;
      return Promise.resolve({ status: 'none', searched: [], message: '' });
    },
  });
  assertEquals(r, { status: 'found', issueId: 7, seriesId: 3 });
  assertEquals(asked, 0);
});

Deno.test('resolve picks from choices, and passes on waits and misses', async () => {
  const c = SAMPLE_COMICS.find((x) => x.series === 'saga')!;
  const calls: LookupRequest[] = [];
  const answers: LookupResponse[] = [
    { status: 'choices', source: 'metron', choices: [cand({ id: 1, startYear: 1982, series: 'Saga of the Swamp Thing' }), cand({ id: 42 })], total: 2, credit },
    { status: 'match', source: 'metron', issue: saved(100, 50), credit },
  ];
  const r = await resolve(c, saga, {
    fromDatabase: () => Promise.resolve(null),
    lookup: (req) => {
      calls.push(req);
      return Promise.resolve(answers.shift()!);
    },
  });
  assertEquals(r, { status: 'found', issueId: 100, seriesId: 50 });
  assertEquals(calls[0], { series: 'Saga', issue: '1', run: '2012' });
  assertEquals(calls[1], { pick: { source: 'metron', id: 42 } });

  const wait = await resolve(c, saga, {
    fromDatabase: () => Promise.resolve(null),
    lookup: () => Promise.resolve({ status: 'rate_limited', source: 'metron', retryAfter: 40, message: 'slow down' }),
  });
  assertEquals(wait, { status: 'wait', seconds: 40, message: 'slow down' });

  const none = await resolve(c, saga, {
    fromDatabase: () => Promise.resolve(null),
    lookup: () => Promise.resolve({ status: 'choices', source: 'metron', choices: [cand({ startYear: 1990 })], total: 1, credit }),
  });
  assertEquals(none.status, 'missing');
});

Deno.test('added dates go back the right number of days, in order', () => {
  const now = new Date('2026-12-20T12:00:00Z');
  const a = addedAt({ series: 'saga', issue: '1', box: null, daysAgo: 2 }, 0, now);
  assertEquals(a, '2026-12-18T12:00:00.000Z');
  assert(addedAt({ series: 'saga', issue: '2', box: null, daysAgo: 2 }, 1, now) > a);
});
