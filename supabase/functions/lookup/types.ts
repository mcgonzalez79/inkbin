export type Source = 'metron' | 'comicvine';

/** What the app sends. One of: a typed search, a short search line, a barcode, or a pick from earlier choices. */
export interface LookupRequest {
  /** Series title, e.g. "Incredible Hulk". */
  series?: string;
  /** Issue number as printed: "181", "1/2", "0". */
  issue?: string;
  /** Run: a start year ("1968") or a volume number ("2"). */
  run?: string;
  /** Cover year ("1974") or a range of them ("1974-1980"). */
  year?: string;
  publisher?: string;
  /** A short search such as "hulk 181". */
  q?: string;
  /** Barcode digits: the 12-digit UPC, optionally followed by the 5-digit add-on. */
  upc?: string;
  /** A series name on its own: answers with the series that match. */
  find?: string;
  /** One of those series: answers with its issues, a page at a time from 1. */
  browse?: { source: Source; id: number; page?: number };
  /** A choice the owner tapped from an earlier "choices" answer. */
  pick?: { source: Source; id: number; upc?: string };
}

/** The typed search, cleaned up. */
export interface SearchQuery {
  series: string;
  issue: string;
  runYear?: number;
  runVolume?: number;
  year?: number;
  /** Last cover year, when a range was asked for. */
  yearTo?: number;
  publisher?: string;
}

/** One possible match, shown with its cover so the owner can tap it. */
export interface Candidate {
  source: Source;
  id: number;
  series: string;
  /** Start year of the run. */
  startYear: number | null;
  volume: number | null;
  publisher: string | null;
  number: string;
  coverDate: string | null;
  image: string | null;
  /** Link to the issue's page on the source site, when known. */
  url: string | null;
}

/** One series a name search found. */
export interface FoundSeries {
  source: Source;
  id: number;
  series: string;
  startYear: number | null;
  endYear: number | null;
  publisher: string | null;
  issues: number | null;
}

export interface Creator {
  name: string;
  roles: string[];
}

export interface SeriesDetail {
  source: Source;
  id: number;
  /** The same series' id in the other database, when the source knows it. */
  otherId: number | null;
  title: string;
  volume: number | null;
  publisher: string | null;
  startYear: number | null;
  endYear: number | null;
  totalIssues: number | null;
  ongoing: boolean | null;
  genres: string[];
}

export interface IssueDetail {
  source: Source;
  id: number;
  otherId: number | null;
  series: SeriesDetail;
  number: string;
  coverDate: string | null;
  year: number | null;
  /** Cover variant name, or null for the main cover. */
  variant: string | null;
  /** Printing, from the barcode add-on. 1 when not known. */
  printing?: number;
  /** The variant came from the barcode add-on and image is the main cover, not the variant's art. */
  variantArtMissing?: boolean;
  upc: string | null;
  genres: string[];
  characters: string[];
  creators: Creator[];
  image: string | null;
  url: string | null;
}

/** An issue as saved in the issues table, with its series. */
export interface SavedIssue {
  id: number;
  series_id: number;
  issue_number: string;
  cover_date: string | null;
  year: number | null;
  variant: string | null;
  printing: number;
  upc: string | null;
  genres: string[];
  characters: string[];
  creators: Creator[];
  cover_image_url: string | null;
  /** The cover copied into the covers storage bucket, when the copy worked. */
  cover_path: string | null;
  variant_art_missing: boolean;
  metron_id: number | null;
  comicvine_id: number | null;
  series: {
    id: number;
    title: string;
    run: string | null;
    publisher: string | null;
    start_year: number | null;
    end_year: number | null;
    total_issues: number | null;
    ongoing: boolean | null;
    metron_id: number | null;
    comicvine_id: number | null;
  };
}

export interface Credit {
  source: Source;
  name: string;
  url: string;
  license?: string;
}

export type LookupResponse =
  | { status: 'match'; source: Source; issue: SavedIssue; credit: Credit }
  | { status: 'choices'; source: Source; choices: Candidate[]; total: number; credit: Credit; /** Send back with the pick. */ upc?: string; /** Not every match could be checked, so some may be missing. */ partial?: boolean }
  | { status: 'series'; source: Source; series: FoundSeries[]; total: number; credit: Credit }
  | { status: 'issues'; source: Source; issues: Candidate[]; total: number; /** The next page to ask for, or null at the end. */ next: number | null; credit: Credit }
  | { status: 'none'; searched: Source[]; message: string; partial?: boolean }
  | { status: 'rate_limited'; source: Source; retryAfter: number; message: string }
  | { status: 'demo_limit'; message: string }
  | { status: 'error'; message: string };

export const CREDITS: Record<Source, Credit> = {
  metron: { source: 'metron', name: 'Metron', url: 'https://metron.cloud/', license: 'CC BY-SA 4.0' },
  comicvine: { source: 'comicvine', name: 'Comic Vine', url: 'https://comicvine.gamespot.com/' },
};

/** Thrown when a service asks us to slow down for longer than a lookup should wait. */
export class RateLimited extends Error {
  constructor(public source: Source, public retryAfter: number) {
    super(`${source} rate limit: retry in ${retryAfter}s`);
  }
}

/** Thrown when the demo account has used today's new lookups. */
export class DemoLimit extends Error {}

/** Thrown for a problem the owner has to fix, such as a wrong password. */
export class ConfigError extends Error {}

/** A GET to an outside API, through the cache and the rate limiter. */
export type Fetcher = (
  url: URL,
  opts: {
    /** Rate-limit bucket, e.g. 'metron' or 'comicvine:issues'. */
    rateKey: string;
    limits: RateLimit[];
    /** Cache key: the request path and query, without any API key. */
    cacheKey: string;
    /** How long a cached answer is good for. Empty answers are kept for a day. */
    ttlDays: number;
    headers: Record<string, string>;
    /** Throws if a 200 answer is really an error, so it isn't cached. */
    validate?: (body: unknown) => void;
  },
) => Promise<unknown>;

/** At most max requests in any window of this many seconds. */
export interface RateLimit {
  seconds: number;
  max: number;
}

/** What each database adapter can do. */
export interface Provider {
  source: Source;
  search(q: SearchQuery): Promise<{ candidates: Candidate[]; total: number; partial?: boolean }>;
  findSeries(name: string): Promise<{ series: FoundSeries[]; total: number }>;
  seriesIssues(id: number, page: number): Promise<{ candidates: Candidate[]; total: number; next: number | null }>;
  searchUpc?(upc: string): Promise<{ candidates: Candidate[]; total: number }>;
  getIssue(id: number, upc?: string): Promise<IssueDetail>;
}
