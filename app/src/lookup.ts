// "Look up a comic": the milestone 2 test screen for the lookup edge function.
// Type a series and issue (or a short search, or a barcode number) and see what
// Metron, then Comic Vine, return. Barcode scanning and Add by hand reuse this later.

import { FunctionsHttpError } from '@supabase/supabase-js';
import { addCopy, listBoxes } from './collection';
import { zoomable } from './cover-view';
import { h } from './dom';
import { addWants } from './library';
import { wantRow } from './tally';
import { renewSession, supabase } from './supabase';

export type Source = 'metron' | 'comicvine';

export interface Credit {
  source: Source;
  name: string;
  url: string;
  license?: string;
}
export interface Candidate {
  source: Source;
  id: number;
  series: string;
  startYear: number | null;
  volume: number | null;
  publisher: string | null;
  number: string;
  coverDate: string | null;
  image: string | null;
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
  creators: { name: string; roles: string[] }[];
  cover_image_url: string | null;
  cover_path: string | null;
  variant_art_missing: boolean;
  series: {
    id: number;
    title: string;
    run: string | null;
    publisher: string | null;
    start_year: number | null;
    end_year: number | null;
    total_issues: number | null;
  };
}
export type LookupResponse =
  | { status: 'match'; source: Source; issue: SavedIssue; credit: Credit }
  | { status: 'choices'; source: Source; choices: Candidate[]; total: number; credit: Credit; upc?: string; /** Not every match could be checked. */ partial?: boolean }
  | { status: 'rate_limited'; retryAfter: number; message: string }
  | { status: 'none' | 'demo_limit'; message: string; partial?: boolean }
  /** transient: worth trying again later (network, overloaded server); otherwise it needs fixing first. */
  | { status: 'error'; message: string; transient?: boolean };

export type LookupRequest =
  | { series: string; issue: string; run?: string; year?: string; publisher?: string }
  | { q: string }
  | { upc: string }
  | { pick: { source: Source; id: number; upc?: string } };

/** What a search for series, or for the issues of one, answers. */
export type SeriesResponse =
  | { status: 'series'; source: Source; series: FoundSeries[]; total: number; credit: Credit }
  | { status: 'issues'; source: Source; issues: Candidate[]; total: number; next: number | null; credit: Credit }
  | Extract<LookupResponse, { message: string }>;
export type SeriesRequest =
  /** A series name without a number: answers with the series that match. */
  | { find: string }
  /** The issues of one of those, a page at a time. */
  | { browse: { source: Source; id: number; page?: number } };

/** HTTP answers that mean "busy, try again shortly" rather than "this is broken". */
const BUSY = new Set([429, 502, 503, 504, 546]);

/** Calls the lookup edge function. Never throws: problems come back as status 'error'. */
export async function runLookup(body: LookupRequest, renewed = false): Promise<LookupResponse> {
  try {
    const { data, error } = await supabase!.functions.invoke<LookupResponse>('lookup', { body });
    if (!error && data) {
      // The function's own errors (for example a failed save) are usually temporary.
      return data.status === 'error' ? { ...data, transient: data.transient ?? true } : data;
    }
    if (error instanceof FunctionsHttpError) {
      const res = error.context as Response;
      if (res.status === 404) {
        return { status: 'error', message: 'The lookup function is not deployed yet (docs/SETUP.md, section 6).' };
      }
      if (BUSY.has(res.status)) {
        const retryAfter = Math.min(300, Math.max(5, Number(res.headers.get('Retry-After')) || 15));
        return { status: 'rate_limited', retryAfter, message: `The lookup is busy. Trying again in ${retryAfter} seconds.` };
      }
      const payload = await res.json().catch(() => null);
      if (res.status === 401) {
        const session = renewed ? 'ended' : await renewSession();
        if (session === 'renewed') return runLookup(body, true);
        if (session === 'unreachable') return { status: 'error', transient: true, message: 'Could not check your sign-in. Try again in a moment.' };
        return { status: 'error', message: 'Your sign-in has ended. Sign in again.' };
      }
      return { status: 'error', transient: res.status >= 500, message: payload?.message ?? `The lookup failed (HTTP ${res.status}).` };
    }
    // An undeployed function's 404 has no CORS headers, so the browser reports it as a failed fetch.
    return {
      status: 'error',
      transient: true,
      message: navigator.onLine
        ? 'Could not reach the lookup. If your connection is fine, the lookup function may not be deployed yet (docs/SETUP.md, section 6).'
        : 'You\u2019re offline.',
    };
  } catch (e) {
    console.error('lookup failed', e);
    return { status: 'error', transient: true, message: 'Could not reach the lookup. Check your connection.' };
  }
}

/** The same lookup, asked for series or a series' issues. */
export const runSeriesLookup = (body: SeriesRequest) => runLookup(body as unknown as LookupRequest) as unknown as Promise<SeriesResponse>;

const runLabel = (start: number | null, volume: number | null) =>
  start ? `(${start})` : volume ? `(Vol. ${volume})` : '';

function creditLine(credit: Credit) {
  return h(
    'p',
    { class: 'credit' },
    'Data from ',
    h('a', { href: credit.url, target: '_blank', rel: 'noopener' }, credit.name),
    credit.license ? `, ${credit.license}` : '',
    '.',
  );
}

function cover(src: string | null, alt: string) {
  return src
    ? h('img', { class: 'cover', src, alt, loading: 'lazy', referrerpolicy: 'no-referrer' })
    : h('div', { class: 'cover cover--none', role: 'img', 'aria-label': 'No cover image' }, 'No cover');
}

function matchCard(r: Extract<LookupResponse, { status: 'match' }>) {
  const { issue } = r;
  const s = issue.series;
  const title = `${s.title} ${s.start_year ? `(${s.start_year}) ` : ''}#${issue.issue_number}`;
  const run =
    s.start_year && s.end_year ? `${s.start_year}\u2013${s.end_year}` : s.start_year ? `${s.start_year}\u2013` : s.run;
  const rows: Array<[string, string | null | undefined]> = [
    ['Publisher', s.publisher],
    ['Cover date', issue.cover_date],
    ['Variant', issue.variant],
    ['Run', [run, s.total_issues ? `${s.total_issues} issues` : null].filter(Boolean).join(', ') || null],
    ['Genre', issue.genres.join(', ')],
    ['Creators', issue.creators.slice(0, 8).map((c) => (c.roles.length ? `${c.name} (${c.roles.join(', ')})` : c.name)).join('; ')],
    ['Characters', issue.characters.slice(0, 12).join(', ') + (issue.characters.length > 12 ? ', \u2026' : '')],
    ['Barcode', issue.upc],
  ];
  return h(
    'article',
    { class: 'card match' },
    zoomable(cover(issue.cover_image_url, `Cover of ${title}`), title, issue.cover_image_url),
    h(
      'div',
      {},
      h('h3', {}, title),
      h('dl', {}, ...rows.filter(([, v]) => v).flatMap(([k, v]) => [h('dt', {}, k), h('dd', {}, v!)])),
      creditLine(r.credit),
      addButton(issue),
      wantButton(issue),
    ),
  );
}

/** Comic lookup: adds the matched comic to the inbox bin. Tapping again adds another copy. */
function addButton(issue: SavedIssue) {
  const note = h('p', { class: 'muted', 'aria-live': 'polite' });
  let copies = 0;
  const button = h('button', { class: 'btn btn--primary', type: 'button' }, 'Add to my comics') as HTMLButtonElement;
  button.addEventListener('click', async () => {
    button.disabled = true;
    try {
      const inbox = (await listBoxes())[0];
      await addCopy(issue, inbox?.id ?? null);
      copies++;
      note.textContent = `${copies === 1 ? 'Added' : `${copies} copies added`} to your ${inbox?.name ?? 'inbox bin'}.`;
      button.textContent = 'Add another copy';
    } catch (e) {
      note.textContent = e instanceof Error ? e.message : 'Could not add it.';
    } finally {
      button.disabled = false;
    }
  });
  return h('div', { class: 'add-row' }, button, note);
}

/** Comic lookup: puts the comic on the wanted list instead (milestone 8). */
function wantButton(issue: SavedIssue) {
  const note = h('p', { class: 'muted', 'aria-live': 'polite' });
  const button = h('button', { class: 'btn', type: 'button' }, 'Want it') as HTMLButtonElement;
  button.addEventListener('click', async () => {
    button.disabled = true;
    try {
      const s = issue.series;
      await addWants([wantRow({ title: s.title, run: s.start_year ? String(s.start_year) : (s.run ?? ''), seriesId: s.id }, issue.issue_number, issue.variant ?? '', issue.id)]);
      note.replaceChildren(
        'On your wanted list. It comes off by itself once you add this comic. ',
        h('button', { class: 'linkish', type: 'button', onclick: () => leaveTo?.('#/wanted') }, 'See the wanted list'),
      );
      button.textContent = 'Wanted';
    } catch (e) {
      note.textContent = e instanceof Error ? e.message : 'Could not add it.';
      button.disabled = false;
    }
  });
  return h('div', { class: 'add-row' }, button, note);
}

/** Leaves the lookup for a page of the collection (set while the lookup screen is open). */
let leaveTo: ((hash: string) => void) | null = null;

export function lookupScreen(root: HTMLElement, back: () => void) {
  leaveTo = (hash) => {
    location.hash = hash;
    back();
  };
  const results = h('section', { class: 'results', 'aria-live': 'polite' });
  const input = (name: string, attrs: Record<string, string> = {}) =>
    h('input', { name, autocomplete: 'off', autocapitalize: 'off', spellcheck: 'false', ...attrs }) as HTMLInputElement;

  const q = input('q', { placeholder: 'hulk 181', enterkeyhint: 'search' });
  const series = input('series', { placeholder: 'Incredible Hulk' });
  const issue = input('issue', { placeholder: '181', inputmode: 'text' });
  const run = input('run', { placeholder: '1968 or 2', inputmode: 'numeric' });
  const year = input('year', { placeholder: '1974', inputmode: 'numeric' });
  const publisher = input('publisher', { placeholder: 'Marvel' });
  const upc = input('upc', { placeholder: '75960608954700111', inputmode: 'numeric' });
  const submit = h('button', { class: 'btn btn--primary btn--block', type: 'submit' }, 'Look up') as HTMLButtonElement;

  const show = async (body: LookupRequest) => {
    submit.disabled = true;
    results.replaceChildren(h('p', { class: 'muted' }, 'Looking up\u2026'));
    const r = await runLookup(body);
    submit.disabled = false;
    render(r);
  };

  const render = (r: LookupResponse) => {
    switch (r.status) {
      case 'match':
        results.replaceChildren(h('h2', {}, 'Match'), matchCard(r));
        break;
      case 'choices':
        results.replaceChildren(
          h('h2', {}, 'Pick one'),
          h(
            'p',
            { class: 'muted' },
            r.total > r.choices.length
              ? `Showing ${r.choices.length} of ${r.total}. Add the run or publisher to narrow it down.`
              : `${r.total} possible matches.`,
          ),
          h(
            'div',
            { class: 'choices' },
            ...r.choices.map((c) => {
              const label = `${c.series} ${runLabel(c.startYear, c.volume)} #${c.number}`;
              return h(
                'button',
                {
                  class: 'choice',
                  type: 'button',
                  onclick: () => show({ pick: { source: c.source, id: c.id, upc: r.upc } }),
                },
                cover(c.image, ''),
                h('span', { class: 'choice-title' }, label),
                h('span', { class: 'muted' }, [c.publisher, c.coverDate].filter(Boolean).join(' \u00b7 ')),
              );
            }),
          ),
          creditLine(r.credit),
        );
        break;
      default:
        results.replaceChildren(h('p', { class: r.status === 'none' ? 'muted' : 'error', role: 'alert' }, r.message));
    }
  };

  const form = h(
    'form',
    {
      class: 'card',
      onsubmit: (event: Event) => {
        event.preventDefault();
        if (upc.value.trim()) return void show({ upc: upc.value });
        if (series.value.trim() || issue.value.trim()) {
          return void show({
            series: series.value,
            issue: issue.value,
            run: run.value,
            year: year.value,
            publisher: publisher.value,
          });
        }
        if (q.value.trim()) return void show({ q: q.value });
        render({ status: 'error', message: 'Type a search, like "hulk 181".' });
      },
    },
    h('label', { class: 'field' }, h('span', {}, 'Quick search'), q),
    h(
      'details',
      { class: 'more' },
      h('summary', {}, 'Series, issue and run'),
      h('label', { class: 'field' }, h('span', {}, 'Series'), series),
      h(
        'div',
        { class: 'field-row' },
        h('label', { class: 'field' }, h('span', {}, 'Issue'), issue),
        h('label', { class: 'field' }, h('span', {}, 'Run (start year or volume)'), run),
      ),
      h(
        'div',
        { class: 'field-row' },
        h('label', { class: 'field' }, h('span', {}, 'Cover year'), year),
        h('label', { class: 'field' }, h('span', {}, 'Publisher'), publisher),
      ),
    ),
    h(
      'details',
      { class: 'more' },
      h('summary', {}, 'Barcode number'),
      h('label', { class: 'field' }, h('span', {}, '12 digits, or 17 with the add-on'), upc),
    ),
    submit,
  );

  root.replaceChildren(
    h(
      'header',
      { class: 'screen-header' },
      h('button', { class: 'btn', type: 'button', onclick: () => back() }, '\u2190 Back'),
      h('h2', {}, 'Comic lookup'),
    ),
    h('main', {}, form, results),
    h(
      'footer',
      { class: 'credits' },
      'Comic data from ',
      h('a', { href: 'https://metron.cloud/', target: '_blank', rel: 'noopener' }, 'Metron'),
      ' (',
      h('a', { href: 'https://creativecommons.org/licenses/by-sa/4.0/', target: '_blank', rel: 'noopener' }, 'CC BY-SA 4.0'),
      ') and ',
      h('a', { href: 'https://comicvine.gamespot.com/', target: '_blank', rel: 'noopener' }, 'Comic Vine'),
      '.',
    ),
  );
  q.focus();
}
