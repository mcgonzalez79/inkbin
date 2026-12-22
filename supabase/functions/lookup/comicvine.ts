// Comic Vine (https://comicvine.gamespot.com/api/): the fallback for issues Metron lacks.
// Free API key, non-commercial use only, and the app links back to Comic Vine where
// its data shows. Limit: 200 requests per resource per hour; we stay a little under.
// Turned off with the COMICVINE_ENABLED=false secret (see docs/SETUP.md).

import { inYears, titleMatches } from './query.ts';
import { RateLimited } from './types.ts';
import type { Candidate, Fetcher, FoundSeries, IssueDetail, Provider, RateLimit, SearchQuery, SeriesDetail } from './types.ts';

const API = 'https://comicvine.gamespot.com/api/';
export const COMICVINE_LIMITS: RateLimit[] = [
  { seconds: 3600, max: 180 },
  { seconds: 60, max: 30 },
];

interface CvImage {
  original_url?: string;
  super_url?: string;
  medium_url?: string;
}
interface CvVolume {
  id: number;
  name: string;
  start_year: string | null;
  publisher: { name: string } | null;
  count_of_issues: number | null;
  site_detail_url?: string;
}
interface CvIssue {
  id: number;
  issue_number: string;
  name: string | null;
  cover_date: string | null;
  image: CvImage | null;
  volume: { id: number; name: string };
  site_detail_url?: string;
  character_credits?: { name: string }[];
  person_credits?: { name: string; role: string }[];
}
interface CvResponse<T> {
  status_code: number;
  error: string;
  number_of_total_results?: number;
  results: T;
}

/** Comic Vine answers HTTP 200 with a status code in the body; 1 is OK. */
export class ComicVineError extends Error {
  constructor(public statusCode: number, message: string) {
    super(message);
  }
}

function checkStatus(body: unknown) {
  const { status_code, error } = body as CvResponse<unknown>;
  if (status_code === 1) return;
  // 107: rate limit exceeded. Comic Vine's window is an hour.
  if (status_code === 107) throw new RateLimited('comicvine', 15 * 60);
  if (status_code === 100) throw new ComicVineError(status_code, 'Comic Vine rejected the API key. Check COMICVINE_API_KEY.');
  throw new ComicVineError(status_code, `Comic Vine: ${error}`);
}

const year = (s: string | null | undefined) => (s && /^\d{4}/.test(s) ? Number(s.slice(0, 4)) : null);
const image = (i: CvImage | null) => i?.original_url || i?.super_url || i?.medium_url || null;

export function comicVineProvider(fetcher: Fetcher, apiKey: string): Provider {
  const headers = { Accept: 'application/json', 'User-Agent': 'Inkbin/0.2 (personal comic catalog)' };

  const get = async <T>(resource: string, path: string, params: Record<string, string | number>, ttlDays: number) => {
    const url = new URL(path, API);
    const sorted = Object.entries({ ...params, format: 'json' }).sort(([a], [b]) => a.localeCompare(b));
    for (const [k, v] of sorted) url.searchParams.set(k, String(v));
    // The key goes on the request but not in the cache key.
    const cacheKey = url.pathname.replace(/^\/api\//, '') + url.search;
    url.searchParams.set('api_key', apiKey);
    return (await fetcher(url, {
      rateKey: `comicvine:${resource}`,
      limits: COMICVINE_LIMITS,
      cacheKey,
      ttlDays,
      headers,
      validate: checkStatus,
    })) as CvResponse<T>;
  };

  const volume = async (id: number): Promise<SeriesDetail> => {
    const { results: v } = await get<CvVolume>(
      'volume',
      `volume/4050-${id}/`,
      { field_list: 'id,name,start_year,publisher,count_of_issues,site_detail_url' },
      7,
    );
    return {
      source: 'comicvine',
      id: v.id,
      otherId: null,
      title: v.name,
      volume: null,
      publisher: v.publisher?.name ?? null,
      startYear: year(v.start_year),
      endYear: null,
      totalIssues: v.count_of_issues ?? null,
      ongoing: null,
      genres: [],
    };
  };

  /** Runs whose title has every word typed. Results come back by relevance. */
  const findVolumes = async (name: string) => {
    const { results } = await get<CvVolume[]>(
      'search',
      'search/',
      { resources: 'volume', query: name, field_list: 'id,name,start_year,publisher,count_of_issues', limit: 50 },
      7,
    );
    return results.filter((v) => titleMatches(v.name, name));
  };

  const toCandidate = (i: CvIssue, v?: CvVolume): Candidate => ({
    source: 'comicvine',
    id: i.id,
    series: i.volume.name,
    startYear: year(v?.start_year),
    volume: null,
    publisher: v?.publisher?.name ?? null,
    number: i.issue_number,
    coverDate: i.cover_date,
    image: i.image?.medium_url || image(i.image),
    url: i.site_detail_url ?? null,
  });

  return {
    source: 'comicvine',

    async findSeries(name: string) {
      const series = (await findVolumes(name)).map(
        (v): FoundSeries => ({
          source: 'comicvine',
          id: v.id,
          series: v.name,
          startYear: year(v.start_year),
          endYear: null,
          publisher: v.publisher?.name ?? null,
          issues: v.count_of_issues ?? null,
        }),
      );
      return { series, total: series.length };
    },

    async seriesIssues(id: number, page: number) {
      const size = 100;
      const { results, number_of_total_results: total = results.length } = await get<CvIssue[]>(
        'issues',
        'issues/',
        {
          filter: `volume:${id}`,
          field_list: 'id,volume,issue_number,name,image,cover_date,site_detail_url',
          sort: 'cover_date:asc',
          limit: size,
          offset: (page - 1) * size,
        },
        7,
      );
      return { candidates: results.map((i) => toCandidate(i)), total, next: results.length && page * size < total ? page + 1 : null };
    },

    async search(q: SearchQuery) {
      // 1. Find the runs.
      const volumes = (await findVolumes(q.series))
        .filter((v) => !q.runYear || year(v.start_year) === q.runYear)
        .filter((v) => !q.publisher || titleMatches(v.publisher?.name ?? '', q.publisher))
        .slice(0, 25);
      if (!volumes.length) return { candidates: [], total: 0 };

      // 2. That issue number in any of those runs.
      const { results: issues } = await get<CvIssue[]>(
        'issues',
        'issues/',
        {
          filter: `volume:${volumes.map((v) => v.id).join('|')},issue_number:${q.issue}`,
          field_list: 'id,volume,issue_number,name,image,cover_date,site_detail_url',
          limit: 50,
        },
        7,
      );
      const byId = new Map(volumes.map((v) => [v.id, v]));
      // Keep Comic Vine's relevance order for the runs.
      const rank = new Map(volumes.map((v, n) => [v.id, n]));
      const candidates: Candidate[] = issues
        .filter((i) => inYears(year(i.cover_date), q))
        .sort((a, b) => (rank.get(a.volume.id) ?? 99) - (rank.get(b.volume.id) ?? 99))
        .map((i) => toCandidate(i, byId.get(i.volume.id)));
      return { candidates, total: candidates.length };
    },

    async getIssue(id: number): Promise<IssueDetail> {
      const { results: i } = await get<CvIssue>(
        'issue',
        `issue/4000-${id}/`,
        { field_list: 'id,volume,issue_number,name,cover_date,image,character_credits,person_credits,site_detail_url' },
        30,
      );
      const series = await volume(i.volume.id);
      return {
        source: 'comicvine',
        id: i.id,
        otherId: null,
        series,
        number: i.issue_number,
        coverDate: i.cover_date,
        year: year(i.cover_date),
        variant: null,
        upc: null,
        genres: [],
        characters: (i.character_credits ?? []).map((c) => c.name),
        creators: (i.person_credits ?? []).map((p) => ({
          name: p.name,
          roles: p.role.split(',').map((r) => r.trim()).filter(Boolean),
        })),
        image: image(i.image),
        url: i.site_detail_url ?? null,
      };
    },
  };
}
