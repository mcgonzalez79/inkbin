// The core screens: the long box home (spines, search, filter and sort, all series)
// and the series page (collecting goal, run map, issue grid). Routes live in the URL hash
// so the phone's back gesture works: #/ for home, #/series/<key> for a series.

import { boxesPage, boxPage, moveSheet, signBox, type BoxHooks } from './boxes';
import { comicTitle, deleteAndOffer, editComic, showComic, thumb, type ComicContext } from './comic';
import { showMissing, type MissingHooks } from './missing';
import { showMessage } from './undo';
import { h } from './dom';
import { addWants, confirmAllReviews, loadInboxSeen, removeWant, loadLibrary, saveInboxSeen, setFeatured, setGoal, setGoals, signComics, type Library } from './library';
import { goalSheet, startReview } from './review';
import { loadSamples, removeSamples, sampleRunning, showSampleProgress } from './samples';
import { settingsOpenedFrom } from './settings';
import { changeRun, sortIntoRuns } from './runs';
import { duplicatesPage, enterValues, statsPage, wantedPage, type StatsHooks } from './stats';
import { parseIssueList, sameIssue, unvalued, wanted, wantKey, wantLabel, wantRow, type Want } from './tally';
import { checkYears } from './years';
import {
  filterOptions,
  filtersActive,
  FILTER_FIELDS,
  homeSpines,
  issueGrid,
  issueNames,
  lookCounts,
  matches,
  money,
  NO_FILTERS,
  plural,
  rangeText,
  runHint,
  runMap,
  wholeRunGaps,
  yearsToCheck,
  yearVerified,
  searchTokens,
  seriesBoxes,
  seriesYears,
  shelfRows,
  sortComics,
  sortSeries,
  SORTS,
  type Comic,
  type Era,
  type Filters,
  type Series,
  type SortKey,
} from './model';

export const ERA_LABELS: Array<[Era, string]> = [
  ['golden', 'Golden, before 1956'],
  ['silver', 'Silver, before 1970'],
  ['bronze', 'Bronze, before 1985'],
  ['modern', 'Modern, or no year yet'],
];
const eraVar = (e: Era) => `var(--era-${e})`;
const PAGE = 5;

/** Something to open once home has loaded, for example after a scan. */
export type HomeAction = { review: true } | { goals: string[] };

export interface HomeHooks {
  /** Opens the review queue or the goal sheet as soon as the collection loads. */
  next?: HomeAction;
  userId: string;
  /** The header, the Add comics button and anything else drawn above the screen. */
  top: (lib: Library) => Array<Node | string>;
  /** The settings page, at #/settings. */
  settings: (lib: Library, changed: () => Promise<void>) => Array<Node | string>;
  /** Called with the collection every time it loads. */
  loaded?: (lib: Library) => void;
  /** Shown under the message when the collection can't be loaded (no signal). */
  failed?: () => Node | null;
  /** The demo account: Load sample comics resets it rather than adding to it. */
  isDemo?: boolean;
}

interface State {
  query: string;
  filters: Filters;
  sort: SortKey;
  page: number;
  /** Where the last list page started, so a change of search starts at page 1. */
  sig: string;
}

export function collectionScreen(root: HTMLElement, hooks: HomeHooks) {
  let lib: Library | null = null;
  const state: State = { query: '', filters: { ...NO_FILTERS }, sort: 'name', page: 0, sig: '' };

  const ctx: ComicContext = {
    userId: hooks.userId,
    changed: async () => {
      await reload();
    },
    find: (id) => lib?.comics.find((c) => c.id === id),
    boxes: () => lib?.boxes ?? [],
    moveComic: (c) => moveSheet({ comics: [c], boxes: lib?.boxes ?? [], hooks: boxHooks }),
  };
  const boxHooks: BoxHooks = {
    changed: () => reload(),
    redraw: () => void draw(),
    openComic: (c) => void showComic(c, ctx),
  };
  const missingHooks: MissingHooks = {
    ctx,
    changed: () => reload(),
    findWant: (m) => lib?.wants.find((w) => w.seriesKey === m.key && !w.variant && sameIssue(w.issue, m.issue)) ?? null,
  };
  /** Opens the look-up sheet for an issue you don't have, in a series you own (s) or only want. */
  const openMissing = (issue: string, s: Series | null, w?: Want) => {
    const n = Number(issue);
    const key = s?.key ?? w!.seriesKey;
    void showMissing(
      {
        key,
        title: s?.title ?? w!.title,
        run: s?.run ?? w!.run,
        publisher: s?.publisher ?? '',
        seriesId: s?.seriesId ?? w?.seriesId ?? null,
        issue,
        goal: s?.goal ?? null,
        inFullRun: !!s && s.goal === 'full_run' && !w?.variant && s.missing.some(([a, b]) => n >= a && n <= b),
        want: w ?? lib?.wants.find((x) => x.seriesKey === key && !x.variant && sameIssue(x.issue, issue)) ?? null,
      },
      missingHooks,
    );
  };
  const statsHooks: StatsHooks = {
    openMissing: (issue, s, w) => openMissing(issue, s, w),
    openComic: (c) => void showComic(c, ctx),
    openSeries: (s) => openSeries(s),
    openYears: (list) => void openYears(list),
    changed: () => reload(),
  };

  const route = () => {
    const none = { series: null as string | null, settings: false, boxes: false, shelf: false, box: null as number | null, page: '' };
    if (location.hash === '#/settings') return { ...none, settings: true };
    if (['#/stats', '#/wanted', '#/duplicates'].includes(location.hash)) return { ...none, page: location.hash.slice(2) };
    if (location.hash === '#/boxes') return { ...none, boxes: true };
    if (location.hash === '#/shelf') return { ...none, shelf: true };
    const b = /^#\/box\/(\d+)$/.exec(location.hash);
    if (b) return { ...none, box: Number(b[1]) };
    const m = /^#\/series\/(.+)$/.exec(location.hash);
    return m ? { ...none, series: decodeURIComponent(m[1]) } : none;
  };

  async function reload() {
    if (stopped) return;
    try {
      [lib, accountSeen] = await Promise.all([loadLibrary(), loadInboxSeen()]);
    } catch (e) {
      if (stopped) return;
      root.replaceChildren(h('p', { class: 'error', role: 'alert' }, e instanceof Error ? e.message : 'Could not load your comics.'), hooks.failed?.() ?? '');
      return;
    }
    // Another screen (Shop mode) took over while this was loading.
    if (stopped) return;
    hooks.loaded?.(lib);
    await draw();
    if (pending) {
      const action = pending;
      pending = null;
      if ('review' in action) openReview();
      else void openGoals(lib.series.filter((s) => action.goals.includes(s.key)), 'These series came in with your scan and have no collecting goal yet.');
    }
  }
  let pending: HomeAction | null = hooks.next ?? null;

  const openReview = () => startReview(ctx, () => lib?.comics ?? []);
  /** Review only one series' comics. By id, since a correction can move a comic to another series. */
  const reviewSeries = (s: Series) => {
    const ids = new Set(s.comics.map((c) => c.id));
    startReview(ctx, () => (lib?.comics ?? []).filter((c) => ids.has(c.id)));
  };
  const openGoals = (list: Series[], intro?: string) =>
    goalSheet({ series: list, changed: reload, intro, latest: () => lib?.series ?? [] });
  const openYears = (list: Series[]) => checkYears({ series: list, changed: reload });

  /** Just what I have series showing their whole run. Kept on this device; hidden by default. */
  const WHOLE_KEY = 'inkbin-whole-run';
  const wholeRuns = new Set<string>(
    (() => {
      try {
        return JSON.parse(localStorage.getItem(WHOLE_KEY) ?? '[]') as string[];
      } catch {
        return [];
      }
    })(),
  );
  const setWholeRun = (key: string, on: boolean) => {
    if (on) wholeRuns.add(key);
    else wholeRuns.delete(key);
    try {
      localStorage.setItem(WHOLE_KEY, JSON.stringify([...wholeRuns]));
    } catch {
      // Private browsing: it lasts until the page reloads.
    }
  };

  let stopped = false;
  /** Select mode on a series page. */
  let sel: { key: string; ids: Set<number>; armed: boolean } | null = null;
  async function draw() {
    if (!lib || stopped) return;
    const r = route();
    const s = r.series ? lib.series.find((x) => x.key === r.series) : null;
    if (r.box !== null) await signBox(lib, r.box);
    const body = r.settings
      ? hooks.settings(lib, reload)
      : r.page === 'stats'
        ? statsPage(lib, statsHooks)
      : r.page === 'wanted'
        ? wantedPage(lib, statsHooks)
      : r.page === 'duplicates'
        ? await duplicatesPage(lib, statsHooks)
      : r.boxes
        ? boxesPage(lib, boxHooks)
        : r.shelf
          ? shelfPage(lib)
        : r.box !== null
          ? boxPage(lib, r.box, boxHooks)
          : s
            ? await seriesPage(s)
            : await homeView(lib);
    if (stopped) return;
    // Keep the search box focused while typing.
    const active = document.activeElement as HTMLElement | null;
    const activeId = active?.id;
    const caret = active instanceof HTMLInputElement ? active.selectionStart : null;
    root.replaceChildren(...hooks.top(lib), ...body);
    if (activeId) {
      const again = document.getElementById(activeId);
      if (again instanceof HTMLInputElement) {
        again.focus();
        if (caret !== null) again.setSelectionRange(caret, caret);
      }
    }
  }

  const openSeries = (s: Series) => {
    location.hash = `#/series/${encodeURIComponent(s.key)}`;
    window.scrollTo(0, 0);
  };

  // ---------------------------------------------------------------- home

  async function homeView(lib: Library): Promise<Array<Node | string>> {
    const tokens = searchTokens(state.query);
    const searching = tokens.length > 0 || filtersActive(state.filters);
    const sig = [state.query, JSON.stringify(state.filters), state.sort].join('|');
    if (sig !== state.sig) {
      state.sig = sig;
      state.page = 0;
    }

    const out: Array<Node | string> = [];
    if (!lib.comics.length) {
      out.push(
        h(
          'section',
          { class: 'section' },
          h('div', { class: 'longbox longbox--empty' }, h('p', { class: 'muted' }, 'Your long box is empty. Scanned comics will stand here as spines, one per series.')),
          legend(),
        ),
        sampleOffer(),
      );
      return out;
    }

    const sorted = sortSeries(lib.series, state.sort);
    if (!searching) out.push(tray(lib), longBox(sorted));
    out.push(searchBar(lib));

    if (searching) {
      const found = sortComics(lib.comics.filter((c) => matches(c, tokens, state.filters)), state.sort);
      const { items, nav } = paged(found);
      await signComics(items);
      out.push(
        h(
          'section',
          { class: 'section', 'aria-live': 'polite' },
          h(
            'div',
            { class: 'result-head' },
            h('p', {}, `${found.length} of ${plural(lib.comics.length, 'comic')} match, about ${money(found.reduce((s, c) => s + c.value, 0))}`),
            h('button', { class: 'btn btn--small', type: 'button', onclick: clearSearch }, 'Clear search'),
          ),
          ...(found.length ? items.map(comicRow) : [h('p', { class: 'muted' }, 'Nothing matches. Check the spelling or clear a filter.')]),
          nav,
        ),
      );
    } else {
      const { items, nav } = paged(sorted);
      await signComics(items.map((s) => s.cover).filter((c): c is Comic => !!c));
      const want = wanted(lib.series, lib.wants).reduce((n, w) => n + w.count, 0);
      out.push(
        h(
          'section',
          { class: 'section' },
          h(
            'div',
            { class: 'section-head' },
            h('h2', {}, 'All series'),
            h('a', { class: 'btn btn--small wanted-btn', href: '#/wanted' }, 'Wanted list', want ? h('span', { class: 'count-badge' }, String(want)) : ''),
          ),
          ...items.map(seriesCard),
          nav,
        ),
      );
    }
    return out;
  }

  // ---------------------------------------------------------------- needs a look

  let confirmArmed = false;
  /** On an empty home screen: try Inkbin with the sample comics first. */
  function sampleOffer(): Node {
    const status = h('p', { class: 'status', role: 'status', 'aria-live': 'polite' });
    const btn = h('button', { class: 'btn', type: 'button' }, hooks.isDemo ? 'Load the sample collection' : 'Load sample comics') as HTMLButtonElement;
    btn.disabled = sampleRunning();
    showSampleProgress(status);
    btn.addEventListener('click', async () => {
      btn.disabled = true;
      const answer = await loadSamples(!!hooks.isDemo);
      if (answer.ok) await reload();
      else btn.disabled = false;
    });
    return h(
      'section',
      { class: 'section sample-offer' },
      h('h2', {}, 'Just looking?'),
      h(
        'p',
        { class: 'muted' },
        hooks.isDemo
          ? 'Put the demo account back to its sample collection: about 40 comics in 6 series.'
          : 'Load about 40 sample comics in 6 series to see how Inkbin works. They\u2019re marked as samples, and you can remove them any time without touching your own comics.',
      ),
      h('div', { class: 'stack' }, btn),
      status,
    );
  }

  /** Once your own comics arrive, offer to take the sample comics away. */
  const sampleKey = `inkbin.keepSamples.${hooks.userId}`;
  function sampleLine(lib: Library, line: (text: string, ...buttons: Node[]) => Node, button: (label: string, onclick: (e: Event) => void, primary?: boolean) => Node, fail: (e: unknown) => void): Node | null {
    const samples = lib.sampleCount ?? 0;
    if (hooks.isDemo || !samples || lib.comics.length <= samples) return null;
    try {
      if (localStorage.getItem(sampleKey)) return null;
    } catch {
      /* private browsing */
    }
    return line(
      `You\u2019ve added your own comics. ${plural(samples, 'sample comic')} ${samples === 1 ? 'is' : 'are'} still here.`,
      button('Remove sample comics', async (e) => {
        (e.currentTarget as HTMLButtonElement).disabled = true;
        try {
          await removeSamples();
          await reload();
        } catch (err) {
          fail(err);
        }
      }),
      button('Keep them', () => {
        try {
          localStorage.setItem(sampleKey, '1');
        } catch {
          /* ignore */
        }
        void draw();
      }),
    );
  }

  function tray(lib: Library): Node | string {
    const n = lookCounts(lib);
    // Comics waiting in the inbox bin, once there are boxes to put them in.
    const inbox = lib.boxes.find((b) => b.type === 'inbox_bin');
    // "Leave them there" hides the line until newer comics arrive (ids only grow). Kept on the account.
    const inInbox = inbox && lib.boxes.length > 1 ? lib.comics.filter((c) => c.box === inbox.name) : [];
    const seen = inboxSeen();
    const toPutAway = inInbox.filter((c) => c.id > seen).length;
    const error = h('p', { class: 'error', role: 'alert' });
    error.hidden = true;
    const fail = (e: unknown) => {
      error.textContent = e instanceof Error ? e.message : 'Something went wrong.';
      error.hidden = false;
    };
    const line = (text: string, ...buttons: Node[]) =>
      h('div', { class: 'tray-line' }, h('span', {}, text), h('div', { class: 'tray-buttons' }, ...buttons));
    const button = (label: string, onclick: (e: Event) => void, primary = false) =>
      h('button', { class: `btn btn--small${primary ? ' btn--primary' : ''}`, type: 'button', onclick }, label);

    const lines: Node[] = [];
    const samples = sampleLine(lib, line, button, fail);
    if (samples) lines.push(samples);
    if (!n.review && !n.noGoal && !n.years && !toPutAway && !samples) return '';
    if (n.review) {
      const confirm = button(confirmArmed ? `Tap again to confirm all ${n.review}` : 'Confirm all as they are', async (e) => {
        if (!confirmArmed) {
          confirmArmed = true;
          (e.currentTarget as HTMLButtonElement).textContent = `Tap again to confirm all ${n.review}`;
          return;
        }
        confirmArmed = false;
        (e.currentTarget as HTMLButtonElement).disabled = true;
        try {
          await confirmAllReviews();
          await reload();
        } catch (err) {
          fail(err);
        }
      });
      lines.push(line(`${plural(n.review, 'comic')} to review`, button('Review', openReview, true), confirm));
    }
    if (n.noGoal) {
      const named = lib.series.filter((s) => !s.goal && s.key !== 'm:|');
      const buttons = [button('Choose goals', () => void openGoals(named), true)];
      if (n.singles) {
        buttons.push(
          button(`${n.singles === 1 ? 'Series' : `${n.singles} series`} with one comic: just what I have`, async (e) => {
            (e.currentTarget as HTMLButtonElement).disabled = true;
            try {
              await setGoals(named.filter((s) => s.comics.length === 1).map((s) => ({ series: s, goal: 'just_what_i_have' as const })));
              await reload();
            } catch (err) {
              fail(err);
            }
          }),
        );
      }
      lines.push(
        line(
          `${n.noGoal} series without a collecting goal${n.suggested ? `, ${n.suggested} with a suggestion ready` : ''}`,
          ...buttons,
        ),
      );
    }
    if (n.years) {
      lines.push(
        line(
          `${n.years} series with years to check`,
          button('Check years', () => void openYears(lib.series.filter((s) => s.yearsToCheck > 0)), true),
          button('Show them', () => {
            state.filters = { ...NO_FILTERS, years: true };
            filtersOpen = true;
            void draw();
          }),
        ),
      );
    }
    if (toPutAway && inbox) {
      lines.push(
        line(
          `${plural(toPutAway, 'comic')} in the inbox bin to put away`,
          button('Put away', () => {
            location.hash = `#/box/${inbox.id}`;
            window.scrollTo(0, 0);
          }, true),
          button('Leave them there', () => {
            setInboxSeen(Math.max(...inInbox.map((c) => c.id)));
            void draw();
          }),
        ),
      );
    }
    return h('section', { class: 'section tray', 'aria-label': 'Needs a look' }, h('h2', {}, 'Needs a look'), ...lines, error);
  }

  // Saved on the account, and on this device in case the account can't be reached.
  const seenKey = `inkbin.inboxSeen.${hooks.userId}`;
  let accountSeen = 0;
  function inboxSeen(): number {
    let local = 0;
    try {
      local = Number(localStorage.getItem(seenKey)) || 0;
    } catch {
      /* private browsing */
    }
    return Math.max(local, accountSeen);
  }
  function setInboxSeen(id: number) {
    accountSeen = Math.max(accountSeen, id);
    try {
      localStorage.setItem(seenKey, String(id));
    } catch {
      /* private browsing */
    }
    void saveInboxSeen(hooks.userId, id);
  }

  function clearSearch() {
    state.query = '';
    state.filters = { ...NO_FILTERS };
    void draw();
  }

  function legend() {
    return h(
      'p',
      { class: 'legend' },
      'Spine width is how many you own. Color is the era:',
      ...ERA_LABELS.map(([e, label]) => h('span', {}, h('i', { style: `background:${eraVar(e)}` }), label)),
    );
  }

  /** One spine. count overrides how many comics set its width (a box holds only some of a series). */
  function spine(s: Series, label: string, count = s.comics.length) {
    let hash = 0;
    for (const ch of s.key) hash = (hash * 31 + ch.charCodeAt(0)) % 997;
    const flag = s.reviewCount > 0 || s.yearsToCheck > 0;
    const width = Math.min(84, 32 + count * 10);
    const height = Math.min(232, Math.max(190 + (hash % 36), 44 + label.length * 11));
    return h(
      'button',
      {
        class: `spine${s.featured ? ' spine--featured' : ''}`,
        type: 'button',
        style: `width:${width}px;height:${height}px;background:${eraVar(s.era)}`,
        'aria-label': `${s.name}, ${plural(count, 'comic')}${s.featured ? ', featured' : ''}${flag ? ', needs a look' : ''}. Open`,
        onclick: () => openSeries(s),
      },
      flag ? h('i', { 'aria-hidden': 'true' }) : '',
      h('span', {}, label),
    );
  }

  /** Spines show the title, like a real spine; the run only when two runs of a title are owned. */
  function spineLabels(all: Series[]) {
    const titles = new Map<string, number>();
    for (const s of all) titles.set(s.title.toLowerCase(), (titles.get(s.title.toLowerCase()) ?? 0) + 1);
    return (s: Series) => (s.key === 'm:|' || (titles.get(s.title.toLowerCase()) ?? 0) > 1 ? s.name : s.title);
  }

  function longBox(list: Series[]) {
    const label = spineLabels(list);
    const shown = homeSpines(list);
    const more = list.length - shown.length;
    // The divider card at the end of the box opens the whole shelf.
    const divider = h(
      'a',
      { class: 'divider-card', href: '#/shelf', 'aria-label': `See all ${`${list.length} series`} on the shelf` },
      h('strong', {}, more ? `All ${list.length}` : 'Shelf'),
      h('span', {}, more ? 'series \u2192' : 'by box \u2192'),
    );
    return h(
      'section',
      { class: 'section', 'aria-label': 'Your long box' },
      h('div', { class: 'longbox' }, ...shown.map((s) => spine(s, label(s))), divider),
      legend(),
      more
        ? h('p', { class: 'muted small' }, `Showing ${shown.length} of ${list.length} series: your featured ones, then the newest. Feature a series from its page.`)
        : '',
    );
  }

  // ---------------------------------------------------------------- the shelf: every box, as spines

  function shelfPage(lib: Library): Array<Node | string> {
    const label = spineLabels(lib.series);
    const rows = shelfRows(lib.boxes, sortSeries(lib.series, 'name'));
    return [
      h('a', { class: 'btn back', href: '#/' }, '\u2190 All series'),
      h(
        'section',
        { class: 'section' },
        h('h2', {}, 'Your shelf'),
        h('p', { class: 'muted small' }, `All ${`${lib.series.length} series`}, box by box. A series split across boxes stands in each of them.`),
        ...(rows.length
          ? rows.map((r) =>
              h(
                'div',
                { class: 'shelf-row' },
                h(
                  'div',
                  { class: 'shelf-head' },
                  h('a', { href: `#/box/${r.box.id}` }, r.box.name),
                  h('span', { class: 'small muted' }, [r.box.location, plural(r.spines.reduce((n, x) => n + x.count, 0), 'comic')].filter(Boolean).join(', ')),
                ),
                h('div', { class: 'longbox longbox--shelf' }, ...r.spines.map((x) => spine(x.series, label(x.series), x.count))),
              ),
            )
          : [h('p', { class: 'muted' }, 'Nothing on the shelf yet.')]),
        legend(),
      ),
    ];
  }

  function searchBar(lib: Library) {
    const find = h('input', {
      id: 'find',
      type: 'search',
      class: 'search',
      placeholder: 'Search: hulk 181, wolverine, marvel',
      'aria-label': 'Search your comics',
      autocomplete: 'off',
      enterkeyhint: 'search',
    }) as HTMLInputElement;
    find.value = state.query;
    find.addEventListener('input', () => {
      state.query = find.value;
      void draw();
    });

    const sort = h('select', { id: 'sort', 'aria-label': 'Sort' }) as HTMLSelectElement;
    for (const [k, label] of SORTS) sort.append(h('option', { value: k }, label));
    sort.value = state.sort;
    sort.addEventListener('change', () => {
      state.sort = sort.value as SortKey;
      void draw();
    });

    const opts = filterOptions(lib.comics);
    const selects = FILTER_FIELDS.map(([k, label]) => {
      const sel = h('select', { id: `flt-${k}`, 'aria-label': `Filter by ${label.toLowerCase()}` }) as HTMLSelectElement;
      sel.append(h('option', { value: '' }, `Any ${label.toLowerCase()}`));
      for (const [key, text, n] of opts[k]) sel.append(h('option', { value: key }, `${text} (${n})`));
      sel.value = state.filters[k] as string;
      sel.addEventListener('change', () => {
        (state.filters[k] as string) = sel.value;
        void draw();
      });
      return sel;
    });
    const check = (k: 'review' | 'years', label: string) => {
      const box = h('input', { type: 'checkbox', id: `flt-${k}` }) as HTMLInputElement;
      box.checked = state.filters[k];
      box.addEventListener('change', () => {
        state.filters[k] = box.checked;
        void draw();
      });
      return h('label', { class: 'check' }, box, h('span', {}, label));
    };

    const details = h(
      'details',
      { class: 'more filters' },
      h('summary', {}, filtersActive(state.filters) ? 'Filter and sort (filtered)' : 'Filter and sort'),
      h('label', { class: 'field' }, h('span', {}, 'Sort'), sort),
      h('div', { class: 'filter-grid' }, ...selects),
      h('div', { class: 'filter-checks' }, check('review', 'Needs review'), check('years', 'Year not verified')),
    ) as HTMLDetailsElement;
    details.open = filtersOpen;
    details.addEventListener('toggle', () => (filtersOpen = details.open));
    return h('section', { class: 'section search-bar' }, find, details);
  }

  function paged<T>(list: T[]) {
    const pages = Math.max(1, Math.ceil(list.length / PAGE));
    state.page = Math.min(state.page, pages - 1);
    const go = (n: number) => {
      state.page = n;
      void draw().then(() => document.querySelector('.pager')?.closest('section')?.scrollIntoView());
    };
    const nav =
      pages > 1
        ? h(
            'nav',
            { class: 'pager', 'aria-label': 'Pages' },
            h('button', { class: 'btn', type: 'button', disabled: state.page === 0, onclick: () => go(state.page - 1) }, 'Previous'),
            h('span', {}, `Page ${state.page + 1} of ${pages}`),
            h('button', { class: 'btn', type: 'button', disabled: state.page >= pages - 1, onclick: () => go(state.page + 1) }, 'Next'),
          )
        : '';
    return { items: list.slice(state.page * PAGE, state.page * PAGE + PAGE), nav };
  }

  function seriesCard(s: Series) {
    const sub = [s.publisher, seriesYears(s)].filter(Boolean).join(', ');
    const state =
      s.goal === 'just_what_i_have'
        ? ', just what you have'
        : s.missingCount
          ? `, ${s.missingCount} missing`
          : s.goal === 'full_run' && s.span
            ? ', complete'
            : '';
    const bar = s.span > 1
      ? h(
          'div',
          { class: 'bar', 'aria-hidden': 'true' },
          h('i', { class: s.missingCount ? '' : 'full', style: `width:${Math.round(((s.span - s.missingCount) / s.span) * 100)}%` }),
        )
      : '';
    return h(
      'button',
      { class: 'item', type: 'button', onclick: () => openSeries(s) },
      thumb(s.cover),
      h(
        'div',
        {},
        h('strong', {}, s.name),
        sub ? h('div', { class: 'small muted' }, sub) : '',
        h('div', { class: 'small' }, plural(s.comics.length, 'comic') + state + (s.reviewCount ? `, ${s.reviewCount} to review` : '')),
        bar,
      ),
      h('div', { class: 'val' }, s.value ? money(s.value) : ''),
    );
  }

  function comicRow(c: Comic) {
    const meta = [c.publisher, c.year, c.genres.slice(0, 2).join(', ')].filter(Boolean).join(', ');
    return h(
      'button',
      { class: 'item', type: 'button', onclick: () => void showComic(c, ctx) },
      thumb(c),
      h(
        'div',
        {},
        h('strong', {}, comicTitle(c) + (c.variant ? ` (${c.variant})` : '') + (c.needsReview ? ' (check)' : '')),
        meta ? h('div', { class: 'small muted' }, meta) : '',
        c.characters.length ? h('div', { class: 'small muted' }, c.characters.slice(0, 6).join(', ')) : '',
        lib && lib.boxes.length > 1 && c.box ? h('div', { class: 'small box-tag' }, `In ${c.box}`) : '',
      ),
      h('div', { class: 'val' }, c.value ? money(c.value) : ''),
    );
  }

  // ---------------------------------------------------------------- series page

  async function seriesPage(s: Series): Promise<Array<Node | string>> {
    // Show the whole run: a Just what I have series can still show the issues it doesn't have.
    const whole = s.goal === 'just_what_i_have' && wholeRuns.has(s.key);
    if (sel && sel.key !== s.key) sel = null;
    if (sel) for (const id of [...sel.ids]) if (!s.comics.some((c) => c.id === id)) sel.ids.delete(id);
    await signComics(s.comics);
    const goalNote = h('p', { class: 'error', role: 'alert' });
    goalNote.hidden = true;
    const saveGoal = async (goal: Series['goal'], count?: number | null) => {
      try {
        await setGoal(s, goal, count);
        await reload();
      } catch (e) {
        goalNote.textContent = e instanceof Error ? e.message : 'Could not save the goal.';
        goalNote.hidden = false;
      }
    };
    const pressed = (label: string, on: boolean, goal: Series['goal']) =>
      h('button', { class: 'btn', type: 'button', 'aria-pressed': on ? 'true' : 'false', onclick: () => void saveGoal(goal) }, label);

    const goal: Node[] = [];
    if (s.key !== 'm:|') {
      goal.push(
        h(
          'button',
          {
            class: 'btn btn--small feature-toggle',
            type: 'button',
            'aria-pressed': s.featured ? 'true' : 'false',
            onclick: async (e: Event) => {
              const btn = e.currentTarget as HTMLButtonElement;
              btn.disabled = true;
              try {
                await setFeatured(s, !s.featured);
                await reload();
              } catch (err) {
                goalNote.textContent = err instanceof Error ? err.message : 'Could not save it.';
                goalNote.hidden = false;
                btn.disabled = false;
              }
            },
          },
          s.featured ? '\u2605 Featured on home' : '\u2606 Feature on home',
        ),
      );
      goal.push(
        h('p', { class: 'goal-q' }, s.goal ? 'Collecting:' : 'Do you want the full run of this series?'),
        h(
          'div',
          { class: 'goal-row' },
          h(
            'div',
            { class: `seg${s.goal ? '' : ' seg--look'}`, role: 'group', 'aria-label': 'What are you collecting?' },
            pressed('Full run', s.goal === 'full_run', 'full_run'),
            pressed('Just what I have', s.goal === 'just_what_i_have', 'just_what_i_have'),
          ),
          s.goal === 'just_what_i_have' && s.owned.length
            ? h(
                'button',
                {
                  class: 'switch',
                  type: 'button',
                  role: 'switch',
                  'aria-checked': whole ? 'true' : 'false',
                  onclick: () => {
                    setWholeRun(s.key, !whole);
                    void draw();
                  },
                },
                h('span', { class: 'switch-track', 'aria-hidden': 'true' }, h('span', { class: 'switch-knob' })),
                h('span', { class: 'switch-label' }, h('span', {}, 'Show '), h('span', {}, 'full run')),
              )
            : '',
        ),
      );
      if (s.goal === 'full_run') {
        const count = h('input', {
          type: 'number',
          min: '1',
          max: '5000',
          inputmode: 'numeric',
          placeholder: s.dbTotal ? String(s.dbTotal) : 'not known',
        }) as HTMLInputElement;
        count.value = s.total && s.total !== s.dbTotal ? String(s.total) : '';
        count.addEventListener('change', () => {
          const n = parseInt(count.value, 10);
          void saveGoal('full_run', n > 0 ? n : null);
        });
        goal.push(
          h(
            'label',
            { class: 'field' },
            h('span', {}, 'Issues in the full run'),
            count,
            h(
              'small',
              { class: 'muted' },
              s.dbTotal
                ? `The database says ${s.dbTotal}. Type a number only if that is wrong.`
                : 'The database doesn\u2019t know this run\u2019s length. Type it if you know it.',
            ),
          ),
        );
      }
      goal.push(goalNote);
    }

    const hi = s.owned[s.owned.length - 1];
    const missingLine =
      s.goal === 'just_what_i_have'
        ? 'You\u2019re only collecting the issues you have, so nothing is listed as missing.'
        : s.missingCount
          ? `Missing ${s.goal === 'full_run' ? 'from the full run' : `between #${s.owned[0]} and #${hi}`}: ${rangeText(s.missing)}.`
          : s.span > 1
            ? s.goal === 'full_run'
              ? 'You have every issue in the run.'
              : `No gaps between #${s.owned[0]} and #${hi}.`
            : '';
    const note =
      whole && !s.total && hi
        ? `The length of the run isn\u2019t known, so the run is shown up to your highest, #${hi}.`
        : whole
          ? 'The empty slots are issues you don\u2019t have. They aren\u2019t counted as missing. Tap one to look it up.'
      : s.goal === 'full_run' && !s.total && hi
        ? `The length of the run isn\u2019t known, so issues are only counted up to your highest, #${hi}.`
        : s.goal || s.key === 'm:|'
          ? ''
          : 'Until you choose, gaps are found only between the lowest and highest issue you own.';

    const back = h(
      'button',
      {
        class: 'btn back',
        type: 'button',
        onclick: () => {
          location.hash = '#/';
        },
      },
      '\u2190 All series',
    );

    return [
      back,
      h(
        'div',
        { class: 'pulled', style: `background:${eraVar(s.era)}` },
        h('h2', {}, s.name),
        h('p', {}, [s.publisher, seriesYears(s)].filter(Boolean).join(', ') || '\u00a0'),
        s.value ? h('div', { class: 'sticker' }, money(s.value), h('small', {}, 'estimated value')) : '',
      ),
      h('p', {}, `You own ${plural(s.comics.length, 'comic')}${s.value ? `, worth about ${money(s.value)}` : ''}.`),
      seriesLook(s),
      whereTheyAre(s),
      runsAndYears(s),
      ...goal,
      missingLine ? h('p', { class: 'missing-line' }, missingLine) : '',
      (s.goal === 'full_run' && s.missingCount) || seriesWants(s).length ? h('p', { class: 'small' }, h('a', { href: '#/wanted' }, 'See the whole wanted list \u2192')) : '',
      wantedHere(s),
      runMapView(s, whole),
      note ? h('p', { class: 'muted small' }, note) : '',
      selectBar(s),
      h(
        'div',
        { class: 'grid' },
        ...issueGrid(s, whole ? wholeRunGaps(s) : s.missing)
          .filter((cell) => !sel || cell.kind === 'comic')
          .map((cell) => (cell.kind === 'comic' ? coverCell(cell.comic) : gapCell(cell.from, cell.to, s))),
      ),
      deleteSeriesFold(s),
    ];
  }

  /** Select mode on a series page: tick comics to delete or move several at once. */
  function selectBar(s: Series): Node | string {
    const pick = sel;
    if (!pick) return '';
    const chosen = s.comics.filter((c) => pick.ids.has(c.id));
    const n = chosen.length;
    const all = n === s.comics.length;
    const what = n === 1 ? comicTitle(chosen[0]) : plural(n, 'comic');
    return h(
      'div',
      { class: 'pick-bar' },
      h(
        'button',
        {
          class: 'btn btn--small btn--danger',
          type: 'button',
          disabled: !n,
          onclick: async (e: Event) => {
            const btn = e.currentTarget as HTMLButtonElement;
            if (!pick.armed) {
              pick.armed = true;
              btn.textContent = `Tap again to delete ${plural(n, 'comic')}`;
              return;
            }
            btn.disabled = true;
            sel = null;
            try {
              await deleteAndOffer(chosen, ctx, what);
            } catch (err) {
              showMessage(err instanceof Error ? err.message : 'Could not delete them.');
              void draw();
            }
          },
        },
        n ? `Delete ${plural(n, 'comic')}` : 'Tick comics',
      ),
      lib && lib.boxes.length > 1
        ? h(
            'button',
            {
              class: 'btn btn--small',
              type: 'button',
              disabled: !n,
              onclick: () =>
                moveSheet({
                  comics: chosen,
                  boxes: lib!.boxes,
                  hooks: boxHooks,
                  what: n === 1 ? undefined : plural(n, 'comic'),
                  done: () => {
                    sel = null;
                  },
                }),
            },
            'Move\u2026',
          )
        : '',
      h(
        'button',
        {
          class: 'btn btn--small',
          type: 'button',
          onclick: () => {
            pick.ids = all ? new Set() : new Set(s.comics.map((c) => c.id));
            pick.armed = false;
            void draw();
          },
        },
        all ? 'Untick all' : 'Tick all',
      ),
      h(
        'button',
        {
          class: 'btn btn--small',
          type: 'button',
          onclick: () => {
            sel = null;
            void draw();
          },
        },
        'Done',
      ),
    );
  }

  /** Delete series, folded away at the end of the page. */
  function deleteSeriesFold(s: Series): Node | string {
    if (sel || !s.comics.length) return '';
    let armed = false;
    const goes = [plural(s.comics.length, 'comic')];
    if (s.goal || s.featured) goes.push('its collecting goal');
    if (seriesWants(s).length) goes.push('its comics on your wanted list');
    const text = goes.length > 1 ? `${goes.slice(0, -1).join(', ')} and ${goes[goes.length - 1]}` : goes[0];
    return h(
      'details',
      { class: 'more danger-fold' },
      h('summary', {}, 'Delete this series'),
      h('p', { class: 'small' }, `Deletes ${text}. You can undo it for a few seconds afterwards.`),
      h(
        'button',
        {
          class: 'btn btn--danger',
          type: 'button',
          onclick: async (e: Event) => {
            const btn = e.currentTarget as HTMLButtonElement;
            if (!armed) {
              armed = true;
              btn.textContent = `Tap again to delete ${plural(s.comics.length, 'comic')}`;
              return;
            }
            btn.disabled = true;
            location.hash = '#/';
            try {
              await deleteAndOffer(s.comics, ctx, s.name, s);
            } catch (err) {
              showMessage(err instanceof Error ? err.message : 'Could not delete the series.');
            }
          },
        },
        s.comics.length === 1 ? 'Delete series and its comic' : `Delete series and its ${s.comics.length} comics`,
      ),
    );
  }

  /** Which boxes the series is in, with a button to move all of it into one box. */
  function whereTheyAre(s: Series): Node | string {
    if (!lib || lib.boxes.length < 2) return '';
    const where = seriesBoxes(s, lib.boxes);
    const parts: Array<Node | string> = [where.length === 1 && s.comics.length > 1 ? 'All in ' : 'In '];
    where.forEach(([b, n], i) => {
      if (i) parts.push(i === where.length - 1 ? ' and ' : ', ');
      parts.push(h('a', { href: `#/box/${b.id}` }, b.name));
      if (where.length > 1) parts.push(` (${n})`);
    });
    parts.push('. ');
    return h(
      'p',
      { class: 'where' },
      ...parts,
      h(
        'button',
        {
          class: 'btn btn--small',
          type: 'button',
          onclick: () => moveSheet({ comics: s.comics, boxes: lib!.boxes, hooks: boxHooks, what: s.comics.length === 1 ? undefined : `all of ${s.name}` }),
        },
        s.comics.length === 1 ? 'Move' : where.length > 1 ? 'Put them together' : 'Move series',
      ),
    );
  }

  /** What this series' red dot is about: which comics, what to do, and a red-edged button for each. */
  function seriesLook(s: Series): Node | string {
    if (sel) return '';
    const line = (comics: Comic[], what: string, why: string, label: string, onclick: () => void) =>
      h(
        'div',
        { class: 'tray-line' },
        h('span', {}, `${issueNames(comics) || plural(comics.length, 'comic')} ${what}`),
        h('p', { class: 'small muted' }, why),
        h('div', { class: 'tray-buttons' }, h('button', { class: 'btn btn--small btn--look', type: 'button', onclick }, label)),
      );
    const review = s.comics.filter((c) => c.needsReview);
    const years = yearsToCheck(s);
    if (!review.length && !years.length) return '';
    return h(
      'section',
      { class: 'section tray', 'aria-label': 'Needs a look' },
      h('h2', {}, 'Needs a look'),
      review.length
        ? line(
            review,
            'to review',
            `Check that the details are right, then confirm ${review.length === 1 ? 'it' : 'them'}.`,
            review.length === 1 ? 'Review it' : `Review ${review.length} comics`,
            () => reviewSeries(s),
          )
        : '',
      years.length
        ? line(
            years,
            years.length === 1 ? 'has a year to check' : 'have years to check',
            'Compare the year with the one printed in the comic.',
            years.length === 1 ? 'Check the year' : `Check ${years.length} years`,
            () => void openYears([s]),
          )
        : '',
    );
  }

  /** Sort into runs (when two runs look mixed together), Change run and Enter values. */
  function runsAndYears(s: Series): Node | string {
    if (!lib) return '';
    const all = lib.series;
    const hint = runHint(s, all);
    const named = s.key !== 'm:|' && !!s.title;
    const buttons: Node[] = [];
    if (hint) {
      buttons.push(
        h('button', { class: 'btn btn--small btn--primary', type: 'button', onclick: () => void sortIntoRuns({ series: s, all, changed: reload }) }, 'Sort into runs'),
      );
    }
    if (named) {
      buttons.push(
        h('button', { class: 'btn btn--small', type: 'button', onclick: () => void changeRun({ series: s, all, changed: reload, done: () => followMoved(s) }) }, 'Change run'),
      );
    }
    if (named) {
      const blank = unvalued(s).length;
      buttons.push(
        h(
          'button',
          { class: 'btn btn--small', type: 'button', onclick: () => void enterValues({ series: [s], all: true, changed: reload }) },
          blank === s.comics.length ? 'Enter values' : 'Edit values',
        ),
      );
    }
    if (s.comics.length && !sel) {
      buttons.push(
        h(
          'button',
          {
            class: 'btn btn--small',
            type: 'button',
            onclick: () => {
              sel = { key: s.key, ids: new Set(), armed: false };
              void draw();
            },
          },
          'Select',
        ),
      );
    }
    if (!buttons.length) return '';
    return h(
      'div',
      { class: 'series-tools' },
      hint ? h('p', { class: 'note' }, `This may be more than one run. ${hint}`) : '',
      h('div', { class: 'tray-buttons' }, ...buttons),
    );
  }

  /** After a run change the series has a new key: follow its comics to their new page. */
  function followMoved(s: Series) {
    const ids = new Set(s.comics.map((c) => c.id));
    const now = lib?.series.find((x) => x.comics.some((c) => ids.has(c.id)));
    if (now && now.key !== s.key) openSeries(now);
  }

  function runMapView(s: Series, whole = false) {
    const map = runMap(s, whole);
    if (!map) return '';
    const cells: Node[] = [];
    for (let r = 1; r <= map.end; r += 10) {
      cells.push(h('span', { class: 'rl', 'aria-hidden': 'true' }, `${r}\u2013${Math.min(r + 9, map.end)}`));
      for (let n = r; n < r + 10; n++) {
        cells.push(
          n > map.end
            ? h('span', { class: 'mk none', 'aria-hidden': 'true' })
            : h('span', {
                class: `mk ${map.owned.has(n) ? 'own' : 'miss'}${map.faded ? ' off' : ''}`,
                title: `#${n} ${map.owned.has(n) ? 'owned' : 'missing'}`,
                'aria-hidden': 'true',
              }),
        );
      }
    }
    let missing = 0;
    for (let n = 1; n <= map.end; n++) if (!map.owned.has(n)) missing++;
    return h(
      'div',
      { class: 'runmap', style: `--era:${eraVar(s.era)}` },
      h(
        'div',
        { class: 'rmap', role: 'img', 'aria-label': `You own ${map.owned.size} of ${map.end} issues${missing ? `. Missing ${missing}` : ''}.` },
        ...cells,
      ),
      h(
        'div',
        { class: 'rkey' },
        h('span', {}, h('b', {}), 'Owned'),
        h('span', {}, h('b', { class: 'm' }), map.faded ? 'Not owned yet' : 'Missing'),
      ),
      map.faded && !whole ? h('p', { class: 'muted small' }, 'Choose \u201cFull run\u201d above to count the faded squares as missing.') : '',
    );
  }

  function coverCell(c: Comic) {
    const cap = [c.year, c.variant, c.value ? money(c.value) : ''].filter(Boolean).join(', ');
    const pick = sel;
    if (pick) {
      const on = pick.ids.has(c.id);
      return h(
        'div',
        { class: 'cell' },
        h(
          'button',
          {
            class: `slot slot--pick${on ? ' picked' : ''}`,
            type: 'button',
            'aria-pressed': on ? 'true' : 'false',
            'aria-label': `Tick ${comicTitle(c)}`,
            onclick: () => {
              if (on) pick.ids.delete(c.id);
              else pick.ids.add(c.id);
              pick.armed = false;
              void draw();
            },
          },
          thumb(c, 'slot-img'),
          h('span', {}, `#${c.issue || '?'}`),
          h('b', { class: 'tick', 'aria-hidden': 'true' }, on ? '\u2713' : ''),
        ),
        h('div', { class: 'cap' }, cap),
      );
    }
    const look = c.needsReview ? 'To review' : yearVerified(c) ? '' : 'Check year';
    return h(
      'div',
      { class: 'cell' },
      h(
        'button',
        { class: `slot${look ? ' slot--look' : ''}`, type: 'button', 'aria-label': `Open ${comicTitle(c)}${look ? `. ${look}` : ''}`, onclick: () => void showComic(c, ctx) },
        thumb(c, 'slot-img'),
        h('span', {}, `#${c.issue || '?'}`),
      ),
      h('div', { class: 'cap' }, look ? h('b', { class: 'cap-look' }, look) : '', cap),
    );
  }

  function gapCell(a: number, b: number, s: Series) {
    const label = a === b ? `#${a}` : `#${a}\u2013${b}`;
    // A long run of gaps is one cell; the unidentified pile has no series to look up.
    if (a !== b || s.key === 'm:|' || !s.title) {
      return h(
        'div',
        { class: 'cell' },
        h('div', { class: 'slot gap', title: 'Missing' }, label),
        h('div', { class: 'cap' }, s.goal === 'full_run' ? 'wanted' : 'missing'),
      );
    }
    const want = seriesWants(s).find((w) => w.issue === String(a) && !w.variant);
    const wantedNow = s.goal === 'full_run' || !!want;
    return h(
      'div',
      { class: 'cell' },
      h(
        'button',
        {
          class: `slot gap${want ? ' gap--wanted' : ''}`,
          type: 'button',
          'aria-label': `${label} is missing${wantedNow ? ' and on your wanted list' : ''}. Look it up`,
          onclick: () => openMissing(String(a), s, want),
        },
        label,
      ),
      h('div', { class: 'cap' }, want ? '\u2605 wanted' : s.goal === 'full_run' ? 'wanted' : 'tap to look up'),
    );
  }

  /** Comics of this series picked for the wanted list. */
  const seriesWants = (s: Series): Want[] => (lib?.wants ?? []).filter((w) => w.seriesKey === s.key);

  let wantNote: HTMLElement | null = null;
  const alertLine = (e: unknown) => {
    if (!wantNote) return;
    wantNote.textContent = e instanceof Error ? e.message : 'Something went wrong.';
    wantNote.hidden = false;
  };

  /** Comics of this series on the wanted list, and a box to want more by issue number. */
  function wantedHere(s: Series): Node | string {
    if (s.key === 'm:|' || !s.title) return '';
    if (s.goal === 'full_run' && !seriesWants(s).length) return '';
    const picks = seriesWants(s).sort((a, b) => wantKey(a).localeCompare(wantKey(b), undefined, { numeric: true }));
    const note = h('p', { class: 'error', role: 'alert' });
    note.hidden = true;
    wantNote = note;
    const input = h('input', { type: 'text', autocomplete: 'off', placeholder: '12, 15\u201317', 'aria-label': `Issues of ${s.name} you want` }) as HTMLInputElement;
    const add = async (e: Event) => {
      e.preventDefault();
      note.hidden = true;
      try {
        const numbers = parseIssueList(input.value);
        if (!numbers.length) throw new Error('Type an issue number first.');
        const owned = new Set(s.comics.map((c) => c.issue.replace(/^#/, '').toLowerCase()));
        const fresh = numbers.filter((n) => !owned.has(n.toLowerCase()));
        if (!fresh.length) throw new Error(numbers.length === 1 ? 'You own that one already.' : 'You own those already.');
        await addWants(fresh.map((n) => wantRow({ key: s.key, title: s.title, run: s.run, seriesId: s.seriesId }, n)));
        await reload();
      } catch (err) {
        alertLine(err);
      }
    };
    return h(
      'div',
      { class: 'want-here' },
      picks.length
        ? h(
            'div',
            { class: 'want-chips' },
            h('span', { class: 'small' }, 'On your wanted list:'),
            ...picks.map((w) =>
              h(
                'span',
                { class: 'want-chip' },
                h('button', { class: 'want-look', type: 'button', 'aria-label': `Look up ${wantLabel(w)}`, onclick: () => openMissing(w.issue, s, w) }, wantLabel(w)),
                h(
                  'button',
                  {
                    type: 'button',
                    'aria-label': `Take ${wantLabel(w)} off the list`,
                    onclick: async (e: Event) => {
                      (e.currentTarget as HTMLButtonElement).disabled = true;
                      try {
                        await removeWant(w.id);
                        await reload();
                      } catch (err) {
                        alertLine(err);
                      }
                    },
                  },
                  '\u00d7',
                ),
              ),
            ),
          )
        : '',
      // Gaps in a full run are wanted already.
      s.goal === 'full_run'
        ? ''
        : h(
            'form',
            { class: 'want-add', onsubmit: add },
            h('label', { class: 'small', for: `want-${s.key}` }, 'Hunting for issues of this series?'),
            Object.assign(input, { id: `want-${s.key}` }),
            h('button', { class: 'btn btn--small', type: 'submit' }, 'Add to wanted'),
          ),
      note,
    );
  }

  let filtersOpen = false;
  let lastHash = location.hash;
  const onHash = () => {
    if (!root.isConnected) return window.removeEventListener('hashchange', onHash);
    if (location.hash === '#/settings') settingsOpenedFrom(lastHash);
    lastHash = location.hash;
    sel = null;
    void draw();
  };
  window.addEventListener('hashchange', onHash);
  void reload();

  return {
    reload,
    addByHand: () => editComic(null, ctx),
    stop: () => {
      stopped = true;
      window.removeEventListener('hashchange', onHash);
    },
  };
}
