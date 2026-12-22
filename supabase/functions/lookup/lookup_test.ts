// Run with: cd supabase/functions && deno test lookup/
import { assert, assertEquals } from 'jsr:@std/assert@1';
import { comicVineProvider } from './comicvine.ts';
import { comicVineEnabled, lookup, withAddOn } from './lookup.ts';
import { metronProvider } from './metron.ts';
import { closestFirst, coverName, normalizeIssue, normalizeUpc, parseShortSearch, readAddOn, titleMatches, toSearchQuery } from './query.ts';
import { copyCover, coverPrefix } from './store.ts';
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

Deno.test('copyCover uploads an image and records its path', async () => {
  const calls: string[] = [];
  const db = {
    storage: { from: (b: string) => ({ upload: (p: string) => (calls.push(`upload ${b}/${p}`), Promise.resolve({ error: null })) }) },
    from: (t: string) => ({ update: (f: Record<string, unknown>) => ({ eq: () => (calls.push(`update ${t} ${f.cover_path}`), Promise.resolve({ error: null })) }) }),
  } as unknown as Parameters<typeof copyCover>[0];
  const image = () => Promise.resolve(new Response(new Uint8Array([1, 2, 3]), { headers: { 'Content-Type': 'image/jpeg' } }));
  assert(await copyCover(db, 'issues/5-ab', 'https://x/a.jpg', 5, image));
  assertEquals(calls, ['upload covers/issues/5-ab.jpg', 'update issues issues/5-ab.jpg']);

  const page = () => Promise.resolve(new Response('<html>', { headers: { 'Content-Type': 'text/html' } }));
  assertEquals(await copyCover(db, 'issues/5-ab', 'https://x/a.jpg', 5, page), false);
});
