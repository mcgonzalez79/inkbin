// Run with: cd supabase/functions && deno test lookup/
import { assert, assertEquals } from 'jsr:@std/assert@1';
import { comicVineProvider } from './comicvine.ts';
import { comicVineEnabled, lookup, withAddOn } from './lookup.ts';
import { metronProvider } from './metron.ts';
import { closestFirst, coverName, normalizeIssue, normalizeUpc, parseShortSearch, readAddOn, titleMatches, toSearchQuery } from './query.ts';
import { fitWithin, inspect, MAX_COVER_BYTES, shrinkCover } from './cover.ts';
import { copyCover, copyCovers, coverPrefix } from './store.ts';
import { RateLimited } from './types.ts';
import type { Fetcher, IssueDetail, SavedIssue } from './types.ts';

// ---------------------------------------------------------------- query parsing

Deno.test('short search splits series and issue', () => {
  assertEquals(parseShortSearch('hulk 181'), { series: 'hulk', issue: '181', runYear: undefined });
  assertEquals(parseShortSearch('Amazing Spider-Man #300'), { series: 'Amazing Spider-Man', issue: '300', runYear: undefined });
  assertEquals(parseShortSearch('incredible hulk 181 1968'), { series: 'incredible hulk', issue: '181', runYear: 1968 });
  assertEquals(parseShortSearch('Wolverine (2020) 1'), { series: 'Wolverine', issue: '1', runYear: 2020 });
  assertEquals(parseShortSearch('hulk'), null);
});

Deno.test('a year-only title still parses the issue', () => {
  assertEquals(parseShortSearch('1984 3')?.issue, '3');
});

Deno.test('issue numbers are cleaned', () => {
  assertEquals(normalizeIssue('#007'), '7');
  assertEquals(normalizeIssue('0'), '0');
  assertEquals(normalizeIssue('½'), '1/2');
  assertEquals(normalizeIssue('No. 1.MU'), '1.MU');
});

Deno.test('typed fields become a query', () => {
  assertEquals(toSearchQuery({ series: ' Incredible  Hulk ', issue: '#181', run: '1968', publisher: 'Marvel' }), {
    series: 'Incredible Hulk',
    issue: '181',
    runYear: 1968,
    publisher: 'Marvel',
  });
  assertEquals(toSearchQuery({ series: 'X-Men', issue: '1', run: 'Vol. 2' }), { series: 'X-Men', issue: '1', runVolume: 2 });
  assertEquals(typeof toSearchQuery({ series: 'X-Men' }), 'string');
});

Deno.test('a cover year can be a range', () => {
  const years = (year: string) => {
    const q = toSearchQuery({ series: 'Hulk', issue: '1', year });
    return typeof q === 'string' ? q : [q.year, q.yearTo];
  };
  assertEquals(years('1974'), [1974, undefined]);
  assertEquals(years('1974-1980'), [1974, 1980]);
  assertEquals(years('1980 \u2013 1974'), [1974, 1980]);
  assertEquals(years('1974-1974'), [1974, undefined]);
  assertEquals(years('74-80'), [undefined, undefined]);
});

Deno.test('barcodes keep 12 or 17 digits', () => {
  assertEquals(normalizeUpc('7 59606 08954 7 00111'), '75960608954700111');
  assertEquals(normalizeUpc('759606089547'), '759606089547');
  assertEquals(normalizeUpc('12345'), null);
});

Deno.test('title matching ignores case, punctuation and "the"', () => {
  assert(titleMatches('The Incredible Hulk', 'incredible hulk'));
  assert(titleMatches('Amazing Spider-Man', 'amazing spider man'));
  assert(!titleMatches('Hulk', 'incredible hulk'));
});

Deno.test('the closest series names come first', () => {
  const order = (names: string[], q: string) => closestFirst(names.map((series) => ({ series })), q).map((c) => c.series);
  assertEquals(
    order(['Absolute Carnage: Immortal Hulk', 'All New Savage She-Hulk', 'Captain Universe / Hulk', 'Fall of the Hulks: Alpha', 'Hulk', 'Hulk 2099', 'She-Hulk', 'The Incredible Hulk'], 'hulk'),
    ['Hulk', 'The Incredible Hulk', 'Hulk 2099', 'Captain Universe / Hulk', 'Absolute Carnage: Immortal Hulk', 'She-Hulk', 'All New Savage She-Hulk', 'Fall of the Hulks: Alpha'],
  );
  assertEquals(order(['Spider-Man 2099', 'The Amazing Spider-Man', 'Spider-Man'], 'spider man'), ['Spider-Man', 'The Amazing Spider-Man', 'Spider-Man 2099']);
  assertEquals(order(['Marvel Tales', 'The Uncanny X-Men', 'X-Men'], 'The X-Men'), ['X-Men', 'The Uncanny X-Men', 'Marvel Tales']);
  assertEquals(order(['B', 'A'], '?!'), ['B', 'A']);
});

Deno.test('Comic Vine switch', () => {
  assert(comicVineEnabled(undefined, 'key'));
  assert(comicVineEnabled('true', 'key'));
  assert(!comicVineEnabled('false', 'key'));
  assert(!comicVineEnabled('OFF', 'key'));
  assert(!comicVineEnabled(undefined, undefined));
});

// ---------------------------------------------------------------- adapters with canned answers

/** A fetcher that answers from a table of path → body and records what was asked. */
function fakeFetcher(routes: Record<string, unknown>) {
  const asked: { url: URL; rateKey: string; cacheKey: string }[] = [];
  const fetcher: Fetcher = (url, opts) => {
    asked.push({ url, rateKey: opts.rateKey, cacheKey: opts.cacheKey });
    const path = url.pathname.replace(/^\/api\//, '');
    const body = routes[path];
    if (body === undefined) throw new Error(`no route for ${path}`);
    opts.validate?.(body);
    return Promise.resolve(body);
  };
  return { fetcher, asked };
}

const metronHulk = {
  id: 1001,
  number: '181',
  cover_date: '1974-11-01',
  image: 'https://static.metron.cloud/hulk181.jpg',
  upc: '',
  cv_id: 7777,
  publisher: { id: 1, name: 'Marvel' },
  series: { id: 55, name: 'The Incredible Hulk', volume: 1, year_began: 1968, genres: [{ id: 1, name: 'Super-Hero' }] },
  credits: [{ creator: 'Len Wein', role: [{ id: 1, name: 'Writer' }] }],
  characters: [{ id: 9, name: 'Wolverine' }],
  variants: [{ name: 'Mark Jewelers', upc: '75960600000100111', image: 'https://static.metron.cloud/mj.jpg' }],
  resource_url: 'https://metron.cloud/issue/the-incredible-hulk-1968-181/',
};
const metronSeries = {
  id: 55,
  name: 'The Incredible Hulk',
  volume: 1,
  year_began: 1968,
  year_end: 1999,
  issue_count: 474,
  status: 'Completed',
  cv_id: 2406,
  publisher: { id: 1, name: 'Marvel' },
  genres: [{ id: 1, name: 'Super-Hero' }],
};
const listItem = (id: number, year: number) => ({
  id,
  number: '181',
  cover_date: `${year}-01-01`,
  image: null,
  series: { id: id * 10, name: 'Hulk', volume: 1, year_began: year },
});

Deno.test('Metron: one result is fetched in full', async () => {
  const { fetcher, asked } = fakeFetcher({
    'issue/': { count: 1, results: [listItem(1001, 1968)] },
    'issue/1001/': metronHulk,
    'series/55/': metronSeries,
  });
  const metron = metronProvider(fetcher, 'u', 'p');
  const found = await metron.search({ series: 'incredible hulk', issue: '181', runYear: 1968 });
  assertEquals(found.total, 1);
  assertEquals(asked[0].url.searchParams.get('series_name'), 'incredible hulk');
  assertEquals(asked[0].url.searchParams.get('series_year_began'), '1968');
  assertEquals(asked[0].rateKey, 'metron');

  const detail = await metron.getIssue(1001);
  assertEquals(detail.series.title, 'The Incredible Hulk');
  assertEquals(detail.series.otherId, 2406);
  assertEquals(detail.series.totalIssues, 474);
  assertEquals(detail.series.ongoing, false);
  assertEquals(detail.otherId, 7777);
  assertEquals(detail.variant, null);
  assertEquals(detail.creators, [{ name: 'Len Wein', roles: ['Writer'] }]);
  assertEquals(detail.genres, ['Super-Hero']);
  assertEquals(detail.year, 1974);
});

Deno.test('Metron: a common name reads further pages, and keeps what it has if one fails', async () => {
  const asked: (string | null)[] = [];
  const pages = (failOn: string): Fetcher => (url) => {
    const page = url.searchParams.get('page');
    asked.push(page);
    if (page === failOn) return Promise.reject(new RateLimited('metron', 30));
    return Promise.resolve({ count: 9, results: [listItem(Number(page ?? 1) * 10, 1968), listItem(Number(page ?? 1) * 10 + 1, 1999)] });
  };
  const all = await metronProvider(pages('none'), 'u', 'p').search({ series: 'hulk', issue: '1' });
  assertEquals(asked, [null, '2', '3']);
  assertEquals([all.candidates.length, all.total], [6, 9]);
  const some = await metronProvider(pages('3'), 'u', 'p').search({ series: 'hulk', issue: '1' });
  assertEquals([some.candidates.length, some.total], [4, 9]);
});

Deno.test('Metron: a short range asks year by year; a long one reads every year and keeps the ones in it', async () => {
  const asked: (string | null)[] = [];
  const fetcher: Fetcher = (url) => {
    const year = url.searchParams.get('cover_year');
    asked.push(year);
    if (year) return Promise.resolve({ count: 1, results: [listItem(Number(year), Number(year))] });
    if (url.searchParams.get('page')) return Promise.resolve({ count: 9, results: [] });
    return Promise.resolve({ count: 9, results: [1962, 1974, 1980, 1999].map((y) => listItem(y, y)) });
  };
  const metron = metronProvider(fetcher, 'u', 'p');
  const short = await metron.search({ series: 'hulk', issue: '1', year: 1974, yearTo: 1976 });
  assertEquals([asked, short.total], [['1974', '1975', '1976'], 3]);
  const long = await metron.search({ series: 'hulk', issue: '1', year: 1970, yearTo: 1985 });
  assertEquals([long.candidates.map((c) => c.id), long.total, long.partial], [[1974, 1980], 2, true]);
});

Deno.test('Metron: a variant barcode picks the variant cover', async () => {
  const { fetcher } = fakeFetcher({ 'issue/1001/': metronHulk, 'series/55/': metronSeries });
  const detail = await metronProvider(fetcher, 'u', 'p').getIssue(1001, '75960600000100111');
  assertEquals(detail.variant, 'Mark Jewelers');
  assertEquals(detail.image, 'https://static.metron.cloud/mj.jpg');
  assertEquals(detail.upc, '75960600000100111');
});

Deno.test('Metron: a 17-digit barcode falls back to series UPC plus issue number', async () => {
  let calls = 0;
  const fetcher: Fetcher = (url) => {
    calls++;
    if (url.searchParams.get('upc')) return Promise.resolve({ count: 0, results: [] });
    assertEquals(url.searchParams.get('upc_starts_with'), '759606089547');
    assertEquals(url.searchParams.get('number'), '1');
    return Promise.resolve({ count: 1, results: [listItem(5, 2020)] });
  };
  const found = await metronProvider(fetcher, 'u', 'p').searchUpc!('75960608954700111');
  assertEquals(found.total, 1);
  assertEquals(calls, 2);
});

const cvVolumes = {
  status_code: 1,
  error: 'OK',
  number_of_total_results: 3,
  results: [
    { id: 2406, name: 'The Incredible Hulk', start_year: '1968', publisher: { name: 'Marvel' }, count_of_issues: 474 },
    { id: 9000, name: 'Hulk', start_year: '2008', publisher: { name: 'Marvel' }, count_of_issues: 57 },
    { id: 9001, name: 'The Incredible Hulk', start_year: '2000', publisher: { name: 'Marvel' }, count_of_issues: 112 },
  ],
};

Deno.test('Comic Vine: finds runs by title, then the issue in them', async () => {
  const { fetcher, asked } = fakeFetcher({
    'search/': cvVolumes,
    'issues/': {
      status_code: 1,
      error: 'OK',
      results: [
        { id: 2, issue_number: '181', cover_date: '2005-03-01', image: null, volume: { id: 9001, name: 'The Incredible Hulk' } },
        { id: 1, issue_number: '181', cover_date: '1974-11-01', image: { medium_url: 'm.jpg' }, volume: { id: 2406, name: 'The Incredible Hulk' }, site_detail_url: 'https://comicvine.gamespot.com/x/4000-1/' },
      ],
    },
  });
  const cv = comicVineProvider(fetcher, 'SECRET');
  const found = await cv.search({ series: 'incredible hulk', issue: '181' });
  assertEquals(asked[1].url.searchParams.get('filter'), 'volume:2406|9001,issue_number:181');
  assertEquals(found.candidates.map((c) => c.id), [1, 2]); // relevance order of runs
  assertEquals(found.candidates[0].startYear, 1968);
  assertEquals(asked[0].rateKey, 'comicvine:search');
  // The API key is sent but never cached.
  assertEquals(asked[0].url.searchParams.get('api_key'), 'SECRET');
  assert(!asked[0].cacheKey.includes('SECRET'));
});

Deno.test('Comic Vine: the run year narrows the runs', async () => {
  const { fetcher, asked } = fakeFetcher({ 'search/': cvVolumes, 'issues/': { status_code: 1, error: 'OK', results: [] } });
  await comicVineProvider(fetcher, 'k').search({ series: 'incredible hulk', issue: '181', runYear: 1968 });
  assertEquals(asked[1].url.searchParams.get('filter'), 'volume:2406,issue_number:181');
});

Deno.test('Comic Vine: status 107 is a rate limit', async () => {
  const { fetcher } = fakeFetcher({ 'search/': { status_code: 107, error: 'Rate limit', results: [] } });
  let caught: unknown;
  try {
    await comicVineProvider(fetcher, 'k').search({ series: 'hulk', issue: '1' });
  } catch (e) {
    caught = e;
  }
  assert(caught instanceof RateLimited);
});

// ---------------------------------------------------------------- the lookup flow

const saved = (d: IssueDetail): Promise<SavedIssue> =>
  Promise.resolve({ id: 1, issue_number: d.number, series: { title: d.series.title } } as unknown as SavedIssue);

const provider = (source: 'metron' | 'comicvine', total: number) => ({
  source,
  calls: 0,
  search() {
    this.calls++;
    return Promise.resolve({ candidates: Array.from({ length: total }, (_, i) => ({ ...listItemCandidate(source), id: i + 1 })), total });
  },
  findSeries: () => Promise.resolve({ series: ['She-Hulk', 'The Incredible Hulk', 'Hulk'].slice(0, total).map((series, id) => ({ source, id, series, startYear: 1999, endYear: null, publisher: 'Marvel', issues: 10 })), total }),
  seriesIssues: (_id: number, page: number) => Promise.resolve({ candidates: [listItemCandidate(source)], total, next: page < 2 ? page + 1 : null }),
  getIssue(id: number) {
    return Promise.resolve({ source, id, number: '181', series: { title: source } } as unknown as IssueDetail);
  },
});
const listItemCandidate = (source: 'metron' | 'comicvine') => ({
  source,
  id: 0,
  series: 'Hulk',
  startYear: 1968,
  volume: 1,
  publisher: null,
  number: '181',
  coverDate: null,
  image: null,
  url: null,
});

Deno.test('lookup: Metron first; Comic Vine only when Metron has nothing', async () => {
  const metron = provider('metron', 1);
  const comicvine = provider('comicvine', 1);
  const r = await lookup({ q: 'hulk 181' }, { metron, comicvine, save: saved });
  assertEquals(r.status, 'match');
  assertEquals(comicvine.calls, 0);

  const empty = provider('metron', 0);
  const r2 = await lookup({ q: 'hulk 181' }, { metron: empty, comicvine, save: saved });
  assertEquals(r2.status === 'match' && r2.source, 'comicvine');
  assertEquals(r2.status === 'match' && r2.credit.name, 'Comic Vine');
});

Deno.test('lookup: with Comic Vine off, nothing goes to it', async () => {
  const r = await lookup({ q: 'hulk 181' }, { metron: provider('metron', 0), comicvine: null, save: saved });
  assertEquals(r.status, 'none');
  assertEquals(r.status === 'none' && r.searched, ['metron']);
  const pick = await lookup({ pick: { source: 'comicvine', id: 1 } }, { metron: provider('metron', 0), comicvine: null, save: saved });
  assertEquals(pick.status, 'error');
});

Deno.test('lookup: several results are choices', async () => {
  const r = await lookup({ series: 'hulk', issue: '181' }, { metron: provider('metron', 3), comicvine: null, save: saved });
  assertEquals(r.status, 'choices');
  assertEquals(r.status === 'choices' && r.choices.length, 3);
});

Deno.test('lookup: a name without a number lists the series, closest first', async () => {
  const r = await lookup({ find: ' hulk ' }, { metron: provider('metron', 3), comicvine: null, save: saved });
  assertEquals(r.status === 'series' && r.series.map((s) => s.series), ['Hulk', 'The Incredible Hulk', 'She-Hulk']);
  const fallback = await lookup({ find: 'hulk' }, { metron: provider('metron', 0), comicvine: provider('comicvine', 1), save: saved });
  assertEquals(fallback.status === 'series' && fallback.source, 'comicvine');
  assertEquals((await lookup({ find: 'hulk' }, { metron: provider('metron', 0), comicvine: null, save: saved })).status, 'none');
  assertEquals((await lookup({ find: ' ' }, { metron: provider('metron', 1), comicvine: null, save: saved })).status, 'error');
});

Deno.test('lookup: the issues of a series come a page at a time', async () => {
  const deps = { metron: provider('metron', 3), comicvine: null, save: saved };
  const first = await lookup({ browse: { source: 'metron', id: 5 } }, deps);
  assertEquals(first.status === 'issues' && [first.issues.length, first.next], [1, 2]);
  const last = await lookup({ browse: { source: 'metron', id: 5, page: 2 } }, deps);
  assertEquals(last.status === 'issues' && last.next, null);
  assertEquals((await lookup({ browse: { source: 'comicvine', id: 5 } }, deps)).status, 'error');
});

Deno.test('Metron: series and their issues', async () => {
  const { fetcher, asked } = fakeFetcher({
    'series/': { count: 1, next: null, results: [{ id: 5, series: 'Hulk (1999)', year_began: 1999, year_end: 2000, issue_count: 11, volume: 1, publisher: { id: 1, name: 'Marvel' } }] },
    'series/5/issue_list/': { count: 150, next: 'https://metron.cloud/api/series/5/issue_list/?page=2', results: [listItem(1, 1999)] },
  });
  const metron = metronProvider(fetcher, 'u', 'p');
  assertEquals((await metron.findSeries('hulk')).series, [{ source: 'metron', id: 5, series: 'Hulk', startYear: 1999, endYear: 2000, publisher: 'Marvel', issues: 11 }]);
  assertEquals(asked[0].url.searchParams.get('name'), 'hulk');
  const issues = await metron.seriesIssues(5, 1);
  assertEquals([issues.total, issues.next, issues.candidates[0].number], [150, 2, '181']);
});

Deno.test('lookup: a rate limit tells the app when to retry', async () => {
  const metron = { ...provider('metron', 1), search: () => Promise.reject(new RateLimited('metron', 42)) };
  const r = await lookup({ q: 'hulk 181' }, { metron, comicvine: provider('comicvine', 1), save: saved });
  assertEquals(r.status, 'rate_limited');
  assertEquals(r.status === 'rate_limited' && r.retryAfter, 42);
});

Deno.test('lookup: nothing set up', async () => {
  const r = await lookup({ q: 'hulk 181' }, { metron: null, comicvine: null, save: saved });
  assertEquals(r.status, 'error');
});

// ---------------------------------------------------------------- barcode add-on

Deno.test('the add-on gives issue, cover and printing', () => {
  assertEquals(readAddOn('75960608954700111'), { issue: 1, cover: 1, printing: 1 });
  assertEquals(readAddOn('75960608954718123'), { issue: 181, cover: 2, printing: 3 });
  assertEquals(readAddOn('759606089547'), null);
  assertEquals(coverName(1), null);
  assertEquals(coverName(0), null);
  assertEquals(coverName(2), 'Cover B');
});

const detail = (upc: string | null, variant: string | null = null) =>
  ({ source: 'metron', id: 7, number: '1', upc, variant, series: { title: 'Hulk' } }) as unknown as IssueDetail;

Deno.test('withAddOn: a barcode the database lists changes nothing', () => {
  const d = detail('75960608954700111');
  assertEquals(withAddOn(d, '75960608954700111'), d);
  assertEquals(withAddOn(d, undefined), d);
  assertEquals(withAddOn(d, '759606089547'), d);
});

Deno.test('withAddOn: an unlisted cover becomes a variant with stand-in art', () => {
  const d = withAddOn(detail('75960608954700111'), '75960608954700121');
  assertEquals(d.variant, 'Cover B');
  assertEquals(d.variantArtMissing, true);
  assertEquals(d.upc, '75960608954700121');
  assertEquals(d.printing, undefined);
});

Deno.test('withAddOn: a later printing is kept apart; a named variant stays', () => {
  const d = withAddOn(detail('75960608954700111', 'Virgin cover'), '75960608954700122');
  assertEquals(d.variant, 'Virgin cover');
  assertEquals(d.variantArtMissing, undefined);
  assertEquals(d.printing, 2);
});

Deno.test('withAddOn: the main cover of a 12-digit listing just gains the add-on', () => {
  const d = withAddOn(detail('759606089547'), '75960608954700111');
  assertEquals(d.variant, null);
  assertEquals(d.upc, '75960608954700111');
});

Deno.test('lookup: a barcode match passes the add-on to the saved issue', async () => {
  let savedDetail: IssueDetail | undefined;
  const metron = {
    ...provider('metron', 1),
    searchUpc: () => Promise.resolve({ candidates: [{ ...listItemCandidate('metron'), id: 1 }], total: 1 }),
    getIssue: () => Promise.resolve(detail('75960608954718111')),
  };
  const r = await lookup({ upc: '75960608954718131' }, {
    metron,
    comicvine: null,
    save: (d) => {
      savedDetail = d;
      return saved(d);
    },
  });
  assertEquals(r.status, 'match');
  assertEquals(savedDetail?.variant, 'Cover C');
});

// ---------------------------------------------------------------- cover copy

Deno.test('cover paths name the image URL', async () => {
  const a = await coverPrefix(5, 'https://example.com/a.jpg');
  assertEquals(a, await coverPrefix(5, 'https://example.com/a.jpg'));
  assert(a.startsWith('issues/5-'));
  assert(a !== (await coverPrefix(5, 'https://example.com/b.jpg')));
});

/** A stand-in database that notes what is written. rows: what each table's select answers. */
function fakeDb(calls: string[], rows: Record<string, unknown[]> = {}) {
  const ok = Promise.resolve({ error: null });
  return {
    storage: {
      from: (b: string) => ({
        upload: (p: string, _bytes: unknown, o: Record<string, unknown>) => (calls.push(`upload ${b}/${p} ${o.contentType}`), ok),
        remove: (p: string[]) => (calls.push(`remove ${b}/${p}`), ok),
      }),
    },
    from: (t: string) => ({
      update: (f: Record<string, unknown>) => ({ eq: () => (calls.push(`update ${t} ${f.cover_path}`), ok) }),
      select: () => {
        let found = (rows[t] ?? []) as Array<Record<string, unknown>>;
        const q = {
          eq: (c: string, v: unknown) => ((found = found.filter((r) => r[c] === v)), q),
          in: (c: string, v: unknown[]) => ((found = found.filter((r) => v.includes(r[c]))), q),
          then: (done: (r: unknown) => unknown) => done({ data: found, error: null }),
        };
        return q;
      },
    }),
  } as unknown as Parameters<typeof copyCover>[0];
}
const jpeg = () => Promise.resolve(new Response(new Uint8Array([1, 2, 3]), { headers: { 'Content-Type': 'image/jpeg' } }));
const shrink = (bytes: Uint8Array) => Promise.resolve({ bytes });

Deno.test('copyCover uploads the small picture, records its path, then removes the old one', async () => {
  const calls: string[] = [];
  assert(await copyCover(fakeDb(calls), 'issues/5-ab', 'https://x/a.jpg', 5, { fetchImpl: jpeg, shrink, oldPath: 'issues/5-old.jpg' }));
  assertEquals(calls, ['upload covers/issues/5-ab-400.webp image/webp', 'update issues issues/5-ab-400.webp', 'remove covers/issues/5-old.jpg']);
});

Deno.test('copyCover leaves the issue alone when there is no usable picture', async () => {
  const calls: string[] = [];
  const page = () => Promise.resolve(new Response('<html>', { headers: { 'Content-Type': 'text/html' } }));
  assertEquals(await copyCover(fakeDb(calls), 'issues/5-ab', 'https://x/a.jpg', 5, { fetchImpl: page, shrink }), false);
  // Says it is a JPEG but isn't one: the real shrinker refuses it.
  assertEquals(await copyCover(fakeDb(calls), 'issues/5-ab', 'https://x/a.jpg', 5, { fetchImpl: jpeg }), false);
  assertEquals(calls, []);
});

Deno.test('copyCovers only copies covers of comics the caller owns or wants', async () => {
  const issue = (id: number, cover_path: string | null = null) => ({ id, cover_path, cover_image_url: `https://x/${id}.jpg` });
  const rows = {
    copies: [{ user_id: 'me', issue_id: 1 }, { user_id: 'someone', issue_id: 3 }],
    wanted_comics: [{ user_id: 'me', issue_id: 2 }],
    issues: [issue(1), issue(2, 'issues/2-ab-400.webp'), issue(3)],
  };
  const calls: string[] = [];
  assertEquals(await copyCovers(fakeDb(calls, rows), 'me', [1, 2, 3], { fetchImpl: jpeg, shrink }), [1, 2]);
  assertEquals(calls.length, 2); // one upload, one update: 2 had its copy
  calls.length = 0;
  assertEquals(await copyCovers(fakeDb(calls, rows), 'me', [3, 'x', -1], { fetchImpl: jpeg, shrink }), []);
  assertEquals(calls, []);
});

// ---------------------------------------------------------------- small covers

Deno.test('covers fit within 400 x 600 and are never made larger', () => {
  assertEquals(fitWithin(1988, 3056), { width: 390, height: 600 });
  assertEquals(fitWithin(1200, 900), { width: 400, height: 300 });
  assertEquals(fitWithin(300, 460), { width: 300, height: 460 });
});

/** A 900 x 1400 JPEG: a cream circle on red. */
const BIG_JPEG =
  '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';

Deno.test('shrinkCover makes a small WebP out of a big picture', async () => {
  const big = Uint8Array.from(atob(BIG_JPEG), (c) => c.charCodeAt(0));
  assertEquals(inspect(big), { kind: 'jpeg', width: 900, height: 1400 });
  const small = await shrinkCover(big);
  assertEquals([small.width, small.height], [386, 600]);
  assertEquals(inspect(small.bytes), { kind: 'webp', width: 386, height: 600 });
  assert(small.bytes.byteLength <= MAX_COVER_BYTES);
});
