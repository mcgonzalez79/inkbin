// Shop mode, "Check comics" in the app: standing at a back-issue bin, "should I buy this?". It opens on a page that offers each
// way to check a comic (scan it, or pick its series and type the number), the shopping list and this
// trip. The camera only turns on when asked for. It reads barcodes for now; reading covers belongs in
// the same view, handing what it found to showCard. Either way one big card says want it, have it
// already, or not in the collection.
// Everything you own or want is answered from the phone, with no signal (see trip.ts, verdict.ts).

import { describeBarcode, parseComicBarcode, type ComicBarcode } from './barcode';
import { beeper, cameraProblem, openCamera, type Camera } from './camera';
import { choiceButton, openSheet, sheetHead } from './comic';
import { warmUpDecoder } from './decoder';
import { detailSection, issueSections, topFacts } from './details';
import { zoomable, type FullPicture } from './cover-view';
import { h } from './dom';
import { databaseSeries, fullUrl, issueCover, loadLibrary, removeWantRow, savedIssue, signComics, thumbUrl, type Library } from './library';
import { runLookup, runSeriesLookup, type Candidate, type Credit, type FoundSeries, type LookupRequest, type LookupResponse, type SavedIssue, type SeriesRequest, type SeriesResponse } from './lookup';
import { keySticker } from './key';
import { sameRun } from './missinginfo';
import { boxIdOf, norm, plural, type Comic } from './model';
import { dequeue, enqueue, isPending, onQueueChange, queueItems, retryAll } from './queue';
import { supabase } from './supabase';
import { paidPrice, price, sameIssue, wantRow, type Want, type WantRow } from './tally';
import {
  asWant,
  currentTrip,
  dropWaitingWant,
  endTrip,
  onTripChange,
  savedCollection,
  saveCollection,
  saveTrip,
  SHOP_SESSION,
  waitingWants,
  wantComics,
  type TripItem,
} from './trip';
import {
  judge,
  parsePaid,
  pickList,
  resolveBarcode,
  searchSeries,
  shoppingList,
  subjectName,
  subjectOfIssue,
  tripTotals,
  filingName,
  coverMark,
  findSeries as ownSeries,
  issueOrder,
  issueRange,
  issuesInRange,
  seriesInYears,
  titleYear,
  verdictLines,
  type Bought,
  type PickSeries,
  type ShopLib,
  type Show,
  type Subject,
  type Verdict,
} from './verdict';

/** 'start' is the page Shop opens on. 'scan' is the only one that uses the camera. */
type Tab = 'start' | 'scan' | 'type' | 'list' | 'trip';

export const SHOP = '#/check';
/** The addresses of Check comics' pages: #/check, #/check/list and so on. */
export const isShop = (hash: string) => hash === SHOP || hash.startsWith(`${SHOP}/`);
/** These pages used to be at #/shop. Bookmarks and home-screen shortcuts to them go to the new address. */
export function forwardOldAddress() {
  const old = /^#\/shop(\/.*)?$/.exec(location.hash);
  if (old) history.replaceState(history.state, '', `${SHOP}${old[1] ?? ''}`);
}
const tabOf = (hash: string): Tab => (['scan', 'type', 'list', 'trip'] as const).find((t) => hash === `${SHOP}/${t}`) ?? 'start';

/** A lookup that takes longer than this counts as no signal: shop Wi-Fi often connects and then hangs. */
const PATIENCE = 12_000;
const NO_SIGNAL = 'No signal. It will be checked when you\u2019re back online.';

const icon = (paths: string): Element => {
  const span = h('span', { class: 'shop-icon', 'aria-hidden': 'true' });
  span.innerHTML = `<svg viewBox="0 0 24 24" width="26" height="26" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round">${paths}</svg>`;
  return span;
};
const scanIcon = () => icon('<path d="M3 8V4h4M17 4h4v4M21 16v4h-4M7 20H3v-4"/><path d="M7 12h10"/>');
const keyboardIcon = () => icon('<rect x="3" y="6" width="18" height="12" rx="2"/><path d="M7 10h.01M12 10h.01M17 10h.01M8 14h8"/>');

export const searchIcon = () => icon('<circle cx="10.5" cy="10.5" r="6.5"/><path d="M15.5 15.5L21 21"/>');

const isWant = (w: Want, r: WantRow) => w.seriesKey === r.series_key && w.issue === r.issue && w.variant === r.variant;

const newId = () => `t-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 7)}`;

const lookUp = (req: LookupRequest) => patiently(() => runLookup(req));
const lookUpSeries = (req: SeriesRequest) => patiently(() => runSeriesLookup(req));

async function patiently<T>(ask: () => Promise<T>) {
  const none = { status: 'error', transient: true, message: NO_SIGNAL } as const;
  if (!navigator.onLine) return none;
  let timer = 0;
  const slow = new Promise<typeof none>((resolve) => {
    timer = window.setTimeout(() => resolve(none), PATIENCE);
  });
  const r = await Promise.race([ask(), slow]);
  clearTimeout(timer);
  return r;
}

/** Matches shown at first, and added by each Show more. */
const CHOICES = 8;

const HEADLINE: Record<Verdict['kind'], string> = {
  want: 'You want this',
  have: 'You already have it',
  new: 'Not in your collection',
};

export interface ShopHooks {
  userId: string;
  /** The header every page of the app has. */
  header: (lib: Library | null) => Array<Node | string>;
  /** Leaves Shop mode for home. */
  exit: () => void;
}

/** Opens Shop mode over the whole screen. Returns a function that closes it (camera off, listeners gone). */
export function shopScreen(root: HTMLElement, hooks: ShopHooks): () => void {
  warmUpDecoder();
  const sound = beeper();
  let closed = false;
  let tab: Tab = tabOf(location.hash);
  let lib: Library | null = null;
  /** The last try to reach the account failed, whatever the phone says about its connection. */
  let unreachable = false;
  let camera: Camera | null = null;
  let current: TripItem | null = null;
  /** How many matches the card shows so far. */
  let choicesShown = CHOICES;
  /** How far down the matches one was picked. */
  let choicesScroll = 0;
  /** The card is asking what was paid. */
  let paying = false;
  /** When the card last changed, so a tap meant for the card before it doesn't count. */
  let changedAt = 0;

  const shopLib = (): ShopLib => {
    const base = lib ?? { comics: [], series: [], wants: [] };
    const waiting = waitingWants().filter((r) => !base.wants.some((w) => isWant(w, r)));
    return { comics: base.comics, series: base.series, wants: [...base.wants, ...waiting.map(asWant)] };
  };
  /** Shows a new want right away, then loads the list again once the account has it. */
  const want = (rows: WantRow[]) => {
    if (lib) lib.wants = [...lib.wants, ...rows.filter((r) => !lib!.wants.some((w) => isWant(w, r))).map((r, i) => asWant(r, 1e6 + i))];
    void wantComics(rows).then(() => (waitingWants().length ? undefined : refresh()));
  };
  const bought = (): Bought[] =>
    currentTrip().items.flatMap((i) => (i.bought && i.subject ? [{ subject: i.subject, copyId: i.bought.copyId }] : []));

  // ---------------------------------------------------------------- the frame

  const offline = h('span', { class: 'shop-offline', role: 'status' }, 'No signal');
  offline.hidden = true;
  /** The slim bar over Type it in, which needs the room. Other pages have the app's header, and the camera its own buttons. */
  const top = h('header', { class: 'shop-top' });
  const pane = h('div', { class: 'shop-pane' });
  const card = h('section', { class: 'shop-card', 'aria-live': 'polite' });
  card.hidden = true;
  const screen = h('div', { class: 'shop' }, top, h('div', { class: 'shop-main' }, pane, card));
  // The camera's hints sit just above the card, whatever its height.
  const cardSize = new ResizeObserver(() => {
    screen.style.setProperty('--card-height', `${card.offsetHeight}px`);
    screen.classList.toggle('shop--card', !card.hidden);
  });
  cardSize.observe(card);
  // iPhones only allow sound after a tap.
  screen.addEventListener('pointerdown', () => sound.unlock());

  const go = (t: Tab) => {
    if (t !== tab) closeCard();
    tab = t;
    if (t === 'scan') cameraError = '';
    else stopCamera();
    draw();
    pane.scrollTop = 0;
    if (t === 'scan') void startCamera();
  };

  /** Goes to a page, with an address of its own so the back gesture returns from it. */
  const open = (t: Tab) => {
    // The camera and Type it in take each other's place, so going back never turns the camera on.
    if (tab === 'scan' || tab === 'type') history.replaceState(history.state, '', `${SHOP}/${t}`);
    else if (t !== tab) history.pushState({ fromShop: true }, '', `${SHOP}/${t}`);
    go(t);
  };

  /** Back to the start page. */
  const toStart = () => {
    const back = (history.state as { fromShop?: boolean } | null)?.fromShop;
    if (!back) history.replaceState(null, '', SHOP);
    go('start');
    if (back) history.back();
  };

  const onHash = () => {
    const t = tabOf(location.hash);
    if (t !== tab) go(t);
  };

  /** A page with the app's header, a way back and a title, like Boxes or the wanted list. */
  const page = (title: string, ...body: Array<Node | string>) => {
    const back = tab === 'start'
      ? h('a', { class: 'btn back', href: '#/' }, '\u2190 All series')
      : h('button', { class: 'btn back', type: 'button', onclick: toStart }, '\u2190 Check comics');
    pane.replaceChildren(
      h('div', { class: 'shop-page' }, ...hooks.header(lib), back, h('section', { class: 'section' }, h('div', { class: 'section-head' }, h('h2', {}, title), offline), ...body)),
    );
  };

  const draw = () => {
    if (closed) return;
    offline.hidden = navigator.onLine && !unreachable;
    const slim = tab === 'type';
    top.hidden = !slim;
    if (slim) {
      top.replaceChildren(
        h('h2', {}, 'Type it in'),
        offline,
        h('button', { class: 'btn btn--small', type: 'button', onclick: toStart }, 'Done'),
      );
    }
    pane.className = `shop-pane shop-pane--${tab}`;
    if (tab === 'start') drawStart();
    else if (tab === 'scan') drawScan();
    else if (tab === 'type') drawType();
    else if (tab === 'list') drawList();
    else drawTrip();
    holdCamera();
  };

  // ---------------------------------------------------------------- the start page

  const typeIt = () => {
    typed = blank();
    found = null;
    issues = null;
    allOpen = false;
    open('type');
  };

  function drawStart() {
    const way = (icon: Element, label: string, action: () => void, primary = false) =>
      h('button', { class: `btn btn--big btn--block${primary ? ' btn--primary' : ''}`, type: 'button', onclick: action }, icon, label);
    const link = (t: Tab, title: string, line: string, more: string) =>
      h(
        'div',
        { class: 'box-card' },
        h(
          'a',
          {
            class: 'box-card-main shop-link',
            href: `${SHOP}/${t}`,
            onclick: (e: Event) => {
              e.preventDefault();
              open(t);
            },
          },
          h('strong', {}, title),
          h('span', {}, line),
          more ? h('span', { class: 'small muted' }, more) : '',
        ),
      );

    const rows = shoppingList(shopLib(), bought()).flatMap((g) => g.rows);
    const wanted = rows.reduce((n, r) => n + r.wanted, 0);
    const names = rows.slice(0, 3).map((r) => r.name).join(', ');

    const { checked, facts } = tripSummary();
    const unsaved = queueItems().filter((q) => q.session === SHOP_SESSION && isPending(q)).length;

    page(
      'Check comics',
      // "Scan a comic", not "a barcode": the same camera will read covers too, once there's AI for it.
      h('div', { class: 'shop-ways' }, way(scanIcon(), 'Scan a comic', () => open('scan'), true), way(keyboardIcon(), 'Type it in', typeIt)),
      link(
        'list',
        'Shopping list',
        !lib ? 'Loading\u2026' : wanted ? `${plural(wanted, 'comic')} to look for in ${rows.length} series` : 'Nothing to look for yet',
        rows.length > 3 ? `${names}, and ${rows.length - 3} more` : names,
      ),
      link(
        'trip',
        'This trip',
        checked,
        [...facts, unsaved ? `Still to save: ${unsaved}` : ''].filter(Boolean).map((x) => `${x}.`).join(' '),
      ),
    );
  }

  /** The trip in words, for the start page and the trip page. Plenty of trips are only for looking, so buying comes up only if there was any. */
  const tripSummary = () => {
    const items = currentTrip().items;
    const t = tripTotals(items.flatMap((i) => (i.bought ? [i.bought] : [])));
    const priced = t.count - t.noPrice;
    const kinds = items.map((i) => verdictOf(i)?.kind);
    const n = (kind: Verdict['kind']) => kinds.filter((k) => k === kind).length;
    const facts = t.count
      ? [
          `Bought ${t.count}${priced ? ` for ${paidPrice(t.paid)}` : ''}${priced && t.noPrice ? ` (${t.noPrice} without a price)` : ''}`,
          t.gaps ? `Filled ${plural(t.gaps, 'gap')}` : '',
          t.wants ? `${t.wants} from your wanted list` : '',
        ].filter(Boolean)
      : [[n('want') ? `${n('want')} you want` : '', n('have') ? `${n('have')} you have` : '', n('new') ? `${n('new')} not in your collection` : ''].filter(Boolean).join(', ')].filter(Boolean);
    return { facts, checked: items.length ? `${plural(items.length, 'comic')} checked` : 'No comics checked yet' };
  };

  /** The camera doesn't read while the card is asking something. */
  let viewing = false;
  const holdCamera = () => camera?.pause(paying || viewing || !!closeDetails || current?.state === 'choices');

  // ---------------------------------------------------------------- the camera

  let opening = false;
  let cameraError = '';
  const startCamera = async () => {
    if (camera || opening || closed) return;
    opening = true;
    cameraError = '';
    try {
      const c = await openCamera({
        addLabel: 'Check',
        withoutLabel: 'Skip it',
        onBarcode: scanned,
        onEnded: () => {
          camera?.stop();
          camera = null;
          cameraError = 'The camera was turned off.';
          if (tab === 'scan') draw();
        },
      });
      // Left the camera view while it was starting.
      if (closed || tab !== 'scan') return c.stop();
      camera = c;
      draw();
      c.start();
      holdCamera();
    } catch (e) {
      console.error('camera failed', e);
      cameraError = cameraProblem(e);
      if (tab === 'scan') draw();
    } finally {
      opening = false;
    }
  };

  function stopCamera() {
    camera?.stop();
    camera = null;
  }

  const scanCount = h('span', { class: 'scanner-count' });
  const drawCount = () => (scanCount.textContent = `${currentTrip().items.length} checked`);

  /** Laid out like the Add comics camera: count, Light and Done on top, what to do at the bottom. */
  function drawScan() {
    drawCount();
    // Already showing: leave the video alone, so it doesn't blink.
    if (camera?.video.isConnected) return;
    const button = (label: string, action: () => void, primary = false) =>
      h('button', { class: `btn${primary ? ' btn--primary' : ''}`, type: 'button', onclick: action }, label);
    pane.replaceChildren(
      h(
        'div',
        { class: 'scanner' },
        ...(camera ? [camera.video, h('div', { class: 'scanner-guide', 'aria-hidden': 'true' })] : []),
        h(
          'div',
          { class: 'scanner-top' },
          h('div', { class: 'shop-scan-left' }, scanCount, offline),
          h('div', { class: 'scanner-top-buttons' }, camera?.torch, button('Done', toStart, true)),
        ),
        camera
          ? ''
          : h(
              'div',
              { class: 'shop-message' },
              cameraError ? h('p', { role: 'alert' }, cameraError) : h('p', {}, 'Starting the camera\u2026'),
              cameraError ? button('Turn the camera on', () => open('scan'), true) : '',
            ),
        h('div', { class: 'scanner-bottom' }, camera?.status, camera?.addOnEntry, h('div', { class: 'scanner-buttons' }, button('Type it in', typeIt))),
      ),
    );
    if (camera) void camera.video.play().catch(() => undefined);
  }

  /** Same comic, not bought yet: carry on with it instead of listing it twice. */
  const remember = (item: TripItem): TripItem => {
    const trip = currentTrip();
    if (!trip.startedAt) trip.startedAt = Date.now();
    trip.items = trip.items.filter(
      (i) =>
        i.bought ||
        !(item.digits
          ? i.digits === item.digits
          : !i.digits && i.subject && item.subject && i.subject.seriesKey === item.subject.seriesKey && norm(i.subject.title) === norm(item.subject.title) && sameIssue(i.subject.issue, item.subject.issue) && norm(i.subject.variant) === norm(item.subject.variant)),
    );
    trip.items.unshift(item);
    saveTrip();
    drawCount();
    return item;
  };

  function scanned(b: ComicBarcode) {
    // The comic on the card came back into view.
    if (!card.hidden && current?.digits === b.digits && !current.bought) return;
    navigator.vibrate?.(60);
    const known = resolveBarcode(b, shopLib());
    const item = remember({
      id: newId(),
      at: Date.now(),
      digits: b.digits,
      state: known ? 'known' : 'checking',
      subject: known?.subject ?? null,
      ...(known && !known.exact ? { unverified: true } : {}),
    });
    if (camera) camera.status.textContent = 'Point the camera at the next one';
    showCard(item, true);
    if (!known?.exact) void identify(item);
  }

  /** Asks the databases what a scanned or typed comic is, and updates its card. */
  async function identify(item: TripItem, pick?: LookupRequest, narrow?: TripItem['narrow']) {
    const s = item.subject;
    const barcode = item.digits ? parseComicBarcode(item.digits.slice(0, 12), item.digits.slice(12) || null) : null;
    let r: LookupResponse | { status: 'match'; issue: SavedIssue };
    if (pick) {
      r = await lookUp(pick);
    } else if (barcode) {
      r = await lookUp({ upc: item.digits });
    } else if (s) {
      const saved = s.seriesId && navigator.onLine ? await savedIssue(s.seriesId, s.issue).catch(() => null) : null;
      r = saved ? { status: 'match', issue: saved } : await lookUp({ series: s.title, issue: s.issue, run: s.run, publisher: s.publisher });
      // The year typed after the name may be the comic's, not the one its series began.
      if (r.status === 'none' && s.run && !s.seriesKey) r = await lookUp({ series: s.title, issue: s.issue, publisher: s.publisher });
      const same = r.status === 'choices' ? sameRun(r.choices, s.run) : null;
      if (same) r = await lookUp({ pick: { source: same.source, id: same.id } });
    } else return;
    if (closed || !currentTrip().items.includes(item)) return;

    const before = item.state;
    delete item.message;
    delete item.unchecked;
    if (pick && item.choices && r.status !== 'match' && r.status !== 'choices') {
      // The matches are still there to pick from.
      item.state = 'choices';
      item.message = r.status === 'none' ? `Nothing matches that.${r.partial ? ' Some may have been missed, so try a shorter range of years.' : ' Change it, or clear it to see them all.'}` : r.status === 'error' && r.transient ? NO_SIGNAL : r.message;
      saveTrip();
      if (current === item) drawCard();
      return;
    }
    switch (r.status) {
      case 'match': {
        const found = subjectOfIssue(r.issue);
        // A series picked from your own list stays what you picked; the lookup only adds the cover and details.
        const mismatch = !item.digits && s?.seriesKey && (!sameIssue(found.issue, s.issue) || (s.seriesId !== null && s.seriesId !== found.seriesId));
        if (!mismatch) {
          item.issue = r.issue;
          item.cover = r.issue.cover_image_url;
          if ('credit' in r) item.credit = r.credit;
          item.subject = !item.digits && s?.seriesKey ? { ...s, seriesId: found.seriesId, publisher: s.publisher || found.publisher } : found;
          void issueCover(r.issue)
            .then((url) => {
              if (url && url !== item.cover) {
                item.cover = url;
                if (current === item) drawCard();
              }
            })
            .catch(() => undefined);
        }
        // Picked from the results: keep them, to go back to.
        if (pick && item.choices) item.searched = s;
        else {
          delete item.choices;
          delete item.choiceTotal;
          delete item.choicePartial;
          delete item.narrow;
        }
        delete item.unverified;
        item.state = 'known';
        // Bought before the answer came: note now what it filled.
        if (item.bought && item.subject && !item.bought.gap && !item.bought.want) {
          const v = judge(item.subject, shopLib(), []);
          item.bought.gap = !!v.gap;
          item.bought.want = v.wants.length > 0;
        }
        break;
      }
      case 'choices':
        // Worked out from your own collection already, or picked from it: no need to ask.
        if (item.unverified || s?.seriesKey) item.state = 'known';
        else {
          item.choices = r.choices;
          item.choiceTotal = r.total;
          if (r.partial) item.choicePartial = true;
          else delete item.choicePartial;
          if (narrow) item.narrow = narrow;
          else delete item.narrow;
          item.state = 'choices';
          if (current === item) choicesShown = CHOICES;
        }
        break;
      case 'none':
        item.state = s ? 'known' : 'unknown';
        if (s && !s.seriesKey) item.message = 'No comic database has this one. Check the title and number, or save it as you typed it.';
        break;
      default:
        // No signal, or the database is busy. A comic you own or want has its answer already.
        item.message = r.status === 'error' && r.transient ? NO_SIGNAL : r.message;
        if (s && !s.seriesKey && !item.digits) item.unchecked = true;
        item.state = s ? 'known' : r.status === 'demo_limit' || (r.status === 'error' && !r.transient) ? 'unknown' : 'waiting';
    }
    saveTrip();
    if (current === item) {
      if (paying) return; // don't pull the price box away while typing
      if (before === 'checking' || before === 'waiting') {
        ring(item);
        // The buttons have only just appeared.
        changedAt = Date.now();
      }
      drawCard();
      holdCamera();
    }
    if (tab === 'trip') draw();
  }

  /** Tries comics that had no signal again, one after another. */
  let retrying = false;
  const noSignal = (i: TripItem) => i.message === NO_SIGNAL;
  const retryWaiting = async () => {
    if (retrying || closed || !navigator.onLine) return;
    retrying = true;
    try {
      for (const item of currentTrip().items.filter((i) => !i.bought && (i.state === 'waiting' || i.unverified || noSignal(i)))) {
        if (closed) return;
        await identify(item);
        if (item.state === 'waiting' || noSignal(item)) return; // still no luck: leave the rest for later
      }
    } finally {
      retrying = false;
    }
  };

  // ---------------------------------------------------------------- the verdict card

  /** A series typed by name has no verdict until the lookup says which comic it is. */
  const undecided = (item: TripItem) => !item.digits && !item.subject?.seriesKey && (item.state === 'checking' || item.state === 'choices');
  const verdictOf = (item: TripItem): Verdict | null => (item.subject && !undecided(item) ? judge(item.subject, shopLib(), bought()) : null);

  /** A sound for each answer, so you can listen instead of look: up for want, down for have. */
  const ring = (item: TripItem) => {
    const v = verdictOf(item);
    if (!v) return sound.beep(880, 70);
    if (v.kind === 'want') {
      sound.beep(1320, 110);
      setTimeout(() => sound.beep(1980, 160), 130);
    } else if (v.kind === 'have') {
      sound.beep(660, 110);
      setTimeout(() => sound.beep(440, 180), 130);
    } else sound.beep(1100, 90);
  };

  const showCard = (item: TripItem, audible = false) => {
    current = item;
    choicesShown = CHOICES;
    choicesScroll = 0;
    paying = false;
    changedAt = Date.now();
    card.hidden = false;
    drawCard();
    card.scrollTop = 0;
    holdCamera();
    if (audible) ring(item);
  };

  function closeCard() {
    closeDetails?.();
    current = null;
    paying = false;
    card.hidden = true;
    card.replaceChildren();
    holdCamera();
    // Bought or wanted just now: the stickers on the covers behind follow.
    issues?.redraw?.();
  }

  /** Ignores taps in the moment after a new card replaces the one the finger was aimed at. */
  const tap = (action: (e: Event) => void) => (e: Event) => {
    if (Date.now() - changedAt < 350) return;
    action(e);
  };

  const picture = (src: string | null | undefined, title: string, full: FullPicture) => {
    if (!src) return h('div', { class: 'cover cover--none' }, 'No cover');
    const img = h('img', { class: 'cover', src, alt: '', referrerpolicy: 'no-referrer' });
    // With no signal the picture can't load; the words still do.
    img.addEventListener('error', () => {
      // A saved trip can hold a link to Inkbin's copy that has run out: use the database's picture.
      if (typeof full === 'string' && img.getAttribute('src') !== full) img.setAttribute('src', full);
      else img.replaceWith(h('div', { class: 'cover cover--none' }, 'No cover'));
    });
    // Scanning waits while the big picture is open.
    return zoomable(img, title, full, (open) => {
      viewing = open;
      holdCamera();
    });
  };

  const fullPicture = (item: TripItem, copy: Comic | null): FullPicture => (copy ? () => fullUrl(copy) : (item.issue?.cover_image_url ?? null));

  /** Closes the details sheet, while it is open. */
  let closeDetails: (() => void) | null = null;
  /** Redraws the buttons at the top of the open details, when the card's change. */
  let drawDetailButtons: (() => void) | null = null;

  /** Everything known about the comic on the card: dates, creators, characters. Scanning waits while it's open. */
  function showDetails(item: TripItem, copy: Comic | null) {
    if (closeDetails) return;
    const name = subjectName(item.subject!);
    const { dialog, close } = openSheet(name, { swipe: true });
    const body = h('div', {});
    const fill = (issue: SavedIssue | null) => {
      const s = issue?.series ?? copy?.db;
      const characters = issue?.characters?.length ? issue.characters : (copy?.characters ?? []);
      const key = item.subject ? (verdictOf(item)?.key ?? null) : null;
      const src = (copy && thumbUrl(copy)) || item.cover;
      body.replaceChildren(
        h('div', { class: 'card-top' }, picture(src, name, fullPicture(item, copy)), h(
          'div',
          {},
          h('h2', {}, name),
          key !== null ? h('p', { class: 'key-line' }, keySticker(), key ? ` ${key}` : '') : '',
          topFacts({ coverDate: issue?.cover_date ?? copy?.coverDate, publisher: issue?.series.publisher ?? copy?.publisher, series: s }),
        )),
        detailSection('Your copy', [['Notes', copy?.notes]]),
        ...issueSections(
          issue?.creators,
          [
            ['Variant', issue?.variant ?? copy?.variant],
            ['Printing', issue && issue.printing > 1 ? String(issue.printing) : ''],
            ['Genre', (issue?.genres?.length ? issue.genres : (copy?.genres ?? [])).join(', ')],
          ],
          characters,
          item.digits || issue?.upc || copy?.upc,
        ),
        item.credit
          ? h('p', { class: 'credit' }, 'Data from ', h('a', { href: item.credit.url, target: '_blank', rel: 'noopener' }, item.credit.name), item.credit.license ? `, ${item.credit.license}` : '', '.')
          : '',
      );
    };
    fill(item.issue ?? null);
    const error = h('p', { class: 'error', role: 'alert', hidden: '' });
    const actions = h('div', { class: 'sheet-head-buttons' });
    drawDetailButtons = () => {
      error.hidden = true;
      actions.replaceChildren(
        ...detailButtons(item, verdictOf(item), (e) => {
          error.textContent = e instanceof Error ? e.message : 'Something went wrong.';
          error.hidden = false;
        }),
      );
    };
    drawDetailButtons();
    dialog.append(sheetHead(close, actions), error, body);
    dialog.addEventListener('close', () => {
      closeDetails = null;
      drawDetailButtons = null;
      holdCamera();
    });
    closeDetails = close;
    holdCamera();
    dialog.showModal();
    // A comic you own was recognized without a lookup; its creators are in the database.
    if (!item.issue && copy?.seriesId && navigator.onLine) {
      void savedIssue(copy.seriesId, copy.issue)
        .then((issue) => issue && dialog.open && fill({ ...issue, cover_date: copy.coverDate || issue.cover_date, variant: copy.variant || null, upc: copy.upc || issue.upc }))
        .catch(() => undefined);
    }
  }

  const copyLine = (c: Comic) => {
    const box = lib?.boxes.find((b) => b.id === boxIdOf(c, lib!.boxes));
    return h(
      'li',
      {},
      h('strong', {}, box?.name ?? 'No box'),
      box?.location ? ` (${box.location})` : '',
      ...[c.condition, c.value ? `worth ${price(c.value)}` : 'no value typed in', c.variant].filter(Boolean).map((x) => ` \u00b7 ${x}`),
    );
  };

  function drawCard() {
    const item = current;
    if (!item) return;
    const v = verdictOf(item);
    const error = h('p', { class: 'error', role: 'alert' });
    error.hidden = true;
    const fail = (e: unknown) => {
      error.textContent = e instanceof Error ? e.message : 'Something went wrong.';
      error.hidden = false;
    };

    const p = item.bought;
    /** Only what was typed is known, and it isn't in the collection under that name. */
    const unchecked = !!item.unchecked && v?.kind === 'new';
    const kind = p ? 'bought' : (v?.kind ?? 'none');
    const headline = p
      ? 'Bought'
      : v
        ? unchecked
          ? 'Not checked yet'
          : HEADLINE[v.kind]
        : { checking: 'Looking it up\u2026', waiting: 'Not checked yet', choices: 'Which one is it?', unknown: 'Not found', known: '' }[item.state];
    const barcode = item.digits ? parseComicBarcode(item.digits.slice(0, 12), item.digits.slice(12) || null) : null;
    const title = item.subject ? subjectName(item.subject) : barcode ? describeBarcode(barcode) : item.digits;
    const own = v?.copies.find((c) => thumbUrl(c)) ?? null;
    const details = item.subject && item.state !== 'checking' && (item.issue || v?.copies.length) ? () => showDetails(item, v?.copies[0] ?? null) : null;
    const lines: string[] = [];
    if (p) lines.push(p.paid === null ? 'No price typed in.' : `You paid ${paidPrice(p.paid)}.`, p.copyId !== null ? 'It\u2019s in your inbox.' : navigator.onLine && !unreachable ? 'Going into your inbox.' : 'Safe on this phone. It goes into your inbox once there\u2019s a signal.');
    else if (v && !unchecked) lines.push(...verdictLines(v));
    if (v && !p && !item.issue && !item.subject?.seriesKey && item.message) lines.push(item.message);
    if (item.state === 'choices' && item.message) lines.push(item.message);
    if (!v && item.state === 'waiting') lines.push(item.message ?? NO_SIGNAL);
    if (!v && item.state === 'unknown') lines.push(item.message ?? 'No comic database knows this barcode.');
    if (item.unverified && !p) lines.push('Worked out from the barcode of another issue you own. Check that the title matches.');

    card.className = `shop-card shop-card--${kind}`;
    card.replaceChildren(
      h(
        'div',
        { class: 'shop-verdict' },
        h('h3', {}, headline),
        h('button', { class: 'shop-x', type: 'button', 'aria-label': 'Close', onclick: () => closeCard() }, '\u2715'),
      ),
      h(
        'div',
        { class: 'shop-card-body' },
        item.choices && !p && !paying && item.state !== 'choices' && item.state !== 'checking'
          ? h('button', { class: 'linkish shop-results', type: 'button', onclick: tap(() => backToResults(item)) }, '\u2190 Search results')
          : '',
        h(
          'div',
          { class: 'shop-about' },
          item.state === 'checking' || item.state === 'choices' ? '' : picture(own ? thumbUrl(own) : item.cover, title, fullPicture(item, own)),
          h(
            'div',
            {},
            h('p', { class: 'shop-title' }, title),
            item.subject?.variant ? h('p', { class: 'muted small' }, item.subject.variant) : '',
            ...lines.map((l) => h('p', {}, l)),
            !p && v?.kind !== 'new' && v?.copies.length ? h('ul', { class: 'shop-copies' }, ...v.copies.slice(0, 6).map(copyLine)) : '',
            details ? h('button', { class: 'linkish shop-more', type: 'button', onclick: details }, 'More details') : '',
          ),
        ),
        item.state === 'choices' && item.choices ? narrowForm(item) : '',
        item.state === 'choices' && item.choices
          ? h(
              'div',
              { class: 'choices' },
              ...item.choices.slice(0, choicesShown).map((ch) =>
                choiceButton(
                  ch.image,
                  `${ch.series}${ch.startYear ? ` (${ch.startYear})` : ch.volume ? ` (Vol. ${ch.volume})` : ''} #${ch.number}`,
                  [ch.publisher, ch.coverDate].filter(Boolean).join(' \u00b7 '),
                  tap(() => {
                    choicesScroll = card.scrollTop;
                    item.state = 'checking';
                    drawCard();
                    void identify(item, { pick: { source: ch.source, id: ch.id, ...(item.digits ? { upc: item.digits } : {}) } });
                  }) as unknown as () => void,
                  coverMark(
                    { seriesKey: null, seriesId: null, title: ch.series, run: ch.startYear ? String(ch.startYear) : '', publisher: ch.publisher ?? '', issue: ch.number, variant: '' },
                    shopLib(),
                    bought(),
                  ),
                ),
              ),
            )
          : '',
        item.state === 'choices' && item.choices ? moreChoices(item) : '',
        paying ? payForm(item, fail) : buttons(item, v, fail),
        error,
        item.credit && !paying
          ? h('p', { class: 'credit' }, 'Data from ', h('a', { href: item.credit.url, target: '_blank', rel: 'noopener' }, item.credit.name), item.credit.license ? `, ${item.credit.license}` : '', '.')
          : '',
      ),
    );
    drawDetailButtons?.();
    // Your own copy's stored cover needs a signed link; get it, then draw again.
    if (v?.copies.length && !own && navigator.onLine) {
      void signComics(v.copies)
        .then(() => current === item && !paying && v.copies.some((c) => thumbUrl(c)) && drawCard())
        .catch(() => undefined);
    }
  }

  const button = (label: string, action: (e: Event) => void, primary = false) =>
    h('button', { class: `btn${primary ? ' btn--primary' : ''}`, type: 'button', onclick: tap(action) }, label);

  /** Asks the price on the card, closing the details if they're open. */
  function buyButton(label: string, primary = false) {
    return button(
      label,
      () => {
        closeDetails?.();
        paying = true;
        holdCamera();
        drawCard();
        card.querySelector<HTMLInputElement>('.shop-pay input')?.focus();
      },
      primary,
    );
  }

  /** Bought it, and Want it or Take off wanted list: on the card and at the top of its details. */
  function buyAndWant(item: TripItem, v: Verdict | null, fail: (e: unknown) => void): HTMLElement[] {
    const out = [buyButton(v?.kind === 'have' ? 'Bought another' : 'Bought it', v?.kind !== 'have')];
    if (item.wanted) {
      out.push(
        button('Take off wanted list', async (e) => {
          (e.currentTarget as HTMLButtonElement | null)?.setAttribute('disabled', '');
          try {
            await unwant(item);
            drawCard();
          } catch (err) {
            fail(err);
          }
        }),
      );
    } else if (v?.kind === 'new' && item.subject?.issue) {
      out.push(
        button('Want it', () => {
          const s = item.subject!;
          const row = wantRow({ key: v.series?.key ?? s.seriesKey ?? undefined, title: s.title, run: s.run, seriesId: v.series?.seriesId ?? s.seriesId }, s.issue, s.variant, item.issue?.id ?? null);
          item.wanted = row;
          saveTrip();
          want([row]);
          changedAt = Date.now();
          drawCard();
        }),
      );
    }
    return out;
  }

  function detailButtons(item: TripItem, v: Verdict | null, fail: (e: unknown) => void): HTMLElement[] {
    const out = item.bought ? [button('Undo', () => void unbuy(item).catch(fail))] : buyAndWant(item, v, fail);
    for (const b of out) b.classList.add('btn--small');
    return out;
  }

  function buttons(item: TripItem, v: Verdict | null, fail: (e: unknown) => void): Node {
    if (item.bought) return h('div', { class: 'shop-buttons' }, button('Undo', () => void unbuy(item).catch(fail)), nextButton());
    // Nothing to decide until the answer is in.
    if (item.state === 'checking' && !v) return document.createTextNode('');
    if (item.state === 'choices') {
      // Rare: a comic no database lists. It can still be bought or wanted.
      return h(
        'p',
        { class: 'choices-none' },
        'Not listed? ',
        h(
          'button',
          {
            class: 'linkish',
            type: 'button',
            onclick: tap(() => {
              item.state = item.subject ? 'known' : 'unknown';
              item.message = item.subject ? 'Not matched to a comic database. You can still save it as you typed it.' : 'Not matched to a comic database.';
              saveTrip();
              changedAt = Date.now();
              drawCard();
              holdCamera();
            }),
          },
          item.subject ? 'Keep it as you typed it' : 'Keep it anyway',
        ),
      );
    }

    const out: Node[] = buyAndWant(item, v, fail);
    if (!v) {
      out.push(
        button('Pick the series', () => {
          const b = parseComicBarcode(item.digits.slice(0, 12), item.digits.slice(12) || null);
          found = null;
          issues = null;
          typed = { ...blank(), number: b?.issue ? String(b.issue) : '', digits: item.digits };
          open('type');
        }),
      );
      if (item.state === 'waiting') out.push(button('Try again', () => void (checking(item), identify(item))));
    }
    if (item.unchecked && v) out.push(button('Try again', () => void (checking(item), identify(item))));
    return h('div', { class: 'shop-buttons' }, ...out);
  }

  /** Back to the matches this comic was picked from, or that it wasn't in. */
  function backToResults(item: TripItem) {
    const search: TripItem = {
      id: newId(),
      at: item.at,
      digits: item.digits,
      state: 'choices',
      subject: item.searched !== undefined ? item.searched : item.subject,
      choices: item.choices,
      choiceTotal: item.choiceTotal,
      choicePartial: item.choicePartial,
      narrow: item.narrow,
    };
    // The one that was only looked at makes way; one put on the wanted list stays in the trip.
    if (!item.wanted) currentTrip().items = currentTrip().items.filter((i) => i !== item);
    const [shown, scroll] = [choicesShown, choicesScroll];
    showCard(remember(search));
    choicesShown = shown;
    drawCard();
    card.scrollTop = scroll;
  }

  /** Under the matches: how many are showing, and a way to see the rest. */
  function moreChoices(item: TripItem): Node {
    const here = item.choices!.length;
    const total = Math.max(item.choiceTotal ?? here, here);
    const showing = Math.min(choicesShown, here);
    if (total <= showing) {
      return item.choicePartial ? h('p', { class: 'muted small' }, 'There may be more. Try a shorter range of years.') : document.createTextNode('');
    }
    return h(
      'div',
      { class: 'choices-more' },
      h('p', { class: 'muted small' }, `Showing ${showing} of ${total}.${showing === here ? ' Narrow it down to find the rest.' : ''}`),
      showing < here
        ? h(
            'button',
            {
              class: 'btn btn--small',
              type: 'button',
              onclick: () => {
                choicesShown += CHOICES;
                drawCard();
                card.querySelectorAll<HTMLElement>('.choice')[showing]?.focus({ preventScroll: true });
              },
            },
            'Show more',
          )
        : '',
    );
  }

  /** Above the matches of a typed name: another number, some years or a publisher, for names like Hulk or Batman. */
  function narrowForm(item: TripItem): Node | string {
    const s = item.subject;
    if (item.digits || !s || (!item.narrow && (item.choiceTotal ?? item.choices!.length) <= CHOICES)) return '';
    const box = (value: string, attrs: Record<string, string>) => {
      const input = h('input', { autocomplete: 'off', enterkeyhint: 'search', ...attrs }) as HTMLInputElement;
      input.value = value;
      return input;
    };
    const number = box(s.issue, { maxlength: '20' });
    const publisher = box(item.narrow?.publisher ?? '', { placeholder: 'Marvel' });
    const from = box(item.narrow?.from ?? '', { inputmode: 'numeric', maxlength: '4', placeholder: '1974', 'aria-label': 'Year on the cover' });
    const to = box(item.narrow?.to ?? '', { inputmode: 'numeric', maxlength: '4', placeholder: '1980', 'aria-label': 'Last year, for a range' });
    const again = async (issue: string, narrow?: TripItem['narrow']) => {
      item.subject = { ...s, issue };
      checking(item);
      const year = narrow?.to ? `${narrow.from || '1900'}-${narrow.to}` : narrow?.from;
      await identify(item, { series: s.title, issue, run: s.run, publisher: narrow?.publisher || s.publisher, year }, narrow);
      // Nothing found: the matches still showing are for the number before.
      if (item.state === 'choices' && item.message && issue !== s.issue) {
        item.subject = s;
        saveTrip();
        if (current === item) drawCard();
      }
    };
    const problem = h('p', { class: 'error', role: 'alert', hidden: '' });
    return h(
      'details',
      { class: 'narrow', ...(item.narrow || item.message ? { open: '' } : {}) },
      h('summary', {}, 'Narrow it down'),
      h(
        'form',
        {
          onsubmit: (e: Event) => {
            e.preventDefault();
            const narrow = { from: from.value.trim(), to: to.value.trim(), publisher: publisher.value.trim() };
            const issue = number.value.trim().replace(/^#\s*/, '');
            problem.textContent = !issue
              ? 'Type the issue number.'
              : [narrow.from, narrow.to].some((y) => y && !/^\d{4}$/.test(y))
                ? 'Type years with 4 digits, like 1974.'
                : '';
            problem.hidden = !problem.textContent;
            if (!problem.hidden) return;
            const any = narrow.from || narrow.to || narrow.publisher;
            if (any || item.narrow || issue !== s.issue) void again(issue, any ? narrow : undefined);
          },
        },
        h(
          'div',
          { class: 'narrow-fields' },
          h('label', { class: 'field' }, h('span', {}, 'Number'), number),
          h('label', { class: 'field' }, h('span', {}, 'Publisher'), publisher),
        ),
        h('div', { class: 'field', role: 'group', 'aria-label': 'Years on the cover' }, h('span', {}, 'Years on the cover'), h('div', { class: 'narrow-years' }, from, 'to', to)),
        h('p', { class: 'muted small' }, 'For one year, fill in only the first.'),
        problem,
        h(
          'div',
          { class: 'narrow-buttons' },
          h('button', { class: 'btn btn--small', type: 'submit' }, 'Search again'),
          item.narrow ? h('button', { class: 'linkish', type: 'button', onclick: () => void again(s.issue) }, 'Clear') : '',
        ),
      ),
    );
  }

  const checking = (item: TripItem) => {
    item.state = 'checking';
    drawCard();
  };

  const nextButton = () => h('button', { class: 'btn btn--primary', type: 'button', onclick: () => closeCard() }, 'Next comic');

  async function unwant(item: TripItem) {
    const row = item.wanted!;
    if (!dropWaitingWant(row)) {
      if (!navigator.onLine) throw new Error('It needs a signal to come off the list. Try again when you\u2019re back online.');
      await removeWantRow(row);
    }
    if (lib) lib.wants = lib.wants.filter((w) => !isWant(w, row));
    delete item.wanted;
    changedAt = Date.now();
    saveTrip();
  }

  // ---------------------------------------------------------------- Bought it

  function payForm(item: TripItem, fail: (e: unknown) => void): Node {
    const input = h('input', { inputmode: 'decimal', placeholder: '4.00', autocomplete: 'off', enterkeyhint: 'done', 'aria-label': 'What you paid, in dollars' }) as HTMLInputElement;
    const finish = (paid: number | null) => {
      paying = false;
      buy(item, paid);
      changedAt = Date.now();
      drawCard();
      holdCamera();
    };
    return h(
      'form',
      {
        class: 'shop-pay',
        onsubmit: (e: Event) => {
          e.preventDefault();
          try {
            finish(parsePaid(input.value));
          } catch (err) {
            fail(err);
          }
        },
      },
      h('label', {}, h('span', {}, 'What did you pay? $'), input),
      h(
        'div',
        { class: 'shop-buttons' },
        h('button', { class: 'btn btn--primary', type: 'submit' }, 'Save'),
        h('button', { class: 'btn', type: 'button', onclick: () => finish(null) }, 'Skip the price'),
        h(
          'button',
          {
            class: 'btn',
            type: 'button',
            onclick: () => {
              paying = false;
              drawCard();
              holdCamera();
            },
          },
          'Cancel',
        ),
      ),
    );
  }

  /** Puts the comic in the inbox through the queue, which waits for a signal if there is none. */
  function buy(item: TripItem, paid: number | null) {
    const v = verdictOf(item);
    const s = item.subject;
    const inbox = lib?.boxes.find((b) => b.type === 'inbox_bin')?.id ?? null;
    const wants = (v?.wants ?? []).map(
      (w): WantRow => ({ series_key: w.seriesKey, series_id: w.seriesId, issue_id: w.issueId, title: w.title, run: w.run, issue: w.issue, variant: w.variant }),
    );
    const purchase = { at: Date.now(), queueId: '', copyId: null, paid, gap: !!v?.gap, want: !!v?.wants.length, wants };
    item.bought = purchase;
    const q = enqueue(item.digits, inbox, SHOP_SESSION, {
      paid,
      ...(s && s.title && s.issue ? { typed: { series: s.title, run: s.run, issue: s.issue, publisher: s.publisher, seriesId: s.seriesId } } : {}),
      ...(item.issue && !item.unverified ? { issue: item.issue } : {}),
      ...(s ? { title: subjectName(s) } : {}),
      cover: item.cover ?? null,
    });
    item.bought = { ...purchase, queueId: q.id };
    delete item.wanted;
    saveTrip();
  }

  /** Takes a purchase back: off the queue, or out of the collection. */
  async function unbuy(item: TripItem) {
    const p = item.bought;
    if (!p) return;
    if (!dequeue(p.queueId)) {
      if (p.copyId === null) throw new Error('It\u2019s being saved right now. Try again in a moment.');
      const { error } = await supabase!.from('copies').delete().eq('id', p.copyId);
      if (error) throw new Error(`Could not take it out of your collection: ${error.message}`);
      if (lib) await refresh();
    }
    delete item.bought;
    // Buying it took it off the Wanted list; put it back.
    if (p.wants.length) want(p.wants);
    changedAt = Date.now();
    saveTrip();
    if (current === item) drawCard();
  }

  // ---------------------------------------------------------------- Type it in: series and number

  interface Typed {
    query: string;
    series: PickSeries | null;
    number: string;
    /** The phone shows its letter keyboard for the number, not the number keys. */
    letters: boolean;
    /** A scanned barcode this answers for, or empty. */
    digits: string;
  }
  const blank = (): Typed => ({ query: '', series: null, number: '', letters: false, digits: '' });
  let typed = blank();

  /** What a search by series name alone found. */
  interface Found {
    query: string;
    /** Being asked, or why there's nothing. */
    busy: boolean;
    message: string;
    series: FoundSeries[];
    total: number;
    credit: Credit | null;
    shown: number;
    /** Years typed above the list, to keep only the series coming out then. */
    from: string;
    to: string;
  }
  /** The issues of the series picked from it. */
  interface Issues {
    /** Where the database has it; one of your own series is looked for first. */
    of: Pick<FoundSeries, 'source' | 'id'> | null;
    series: PickSeries;
    busy: boolean;
    message: string;
    list: Candidate[];
    total: number;
    next: number | null;
    credit: Credit | null;
    shown: number;
    /** Issue numbers typed above the covers. */
    from: string;
    to: string;
    /** All its covers, the ones you don't have, or the ones you do. */
    show: Show;
    /** Pages it may still read by itself to find ones you don't have, until Show more is tapped. */
    reads: number;
    /** Redraws only the covers, so the boxes above keep the keyboard. */
    redraw?: () => boolean;
  }
  let found: Found | null = null;
  let issues: Issues | null = null;
  /** Redraws the list under the boxes, while that page is open. */
  let fillTyped: (() => void) | null = null;
  /** Series shown at first, and added by each Show more; and covers of issues. */
  const SERIES = 10;
  const COVERS = 24;

  const problem = (r: SeriesResponse) =>
    r.status === 'error' && r.transient ? (navigator.onLine && r.message !== NO_SIGNAL ? r.message : 'No signal. Searching for a series needs one.') : 'message' in r ? r.message : 'Something went wrong.';

  async function findSeries(query: string) {
    const f: Found = { query, busy: true, message: '', series: [], total: 0, credit: null, shown: SERIES, from: '', to: '' };
    found = f;
    issues = null;
    fillTyped?.();
    const { title, year, maybe } = titleYear(query);
    let r = await lookUpSeries({ find: maybe ? query : title });
    const split = !!year && (!maybe || r.status === 'none');
    if (maybe && split) r = await lookUpSeries({ find: title });
    f.busy = false;
    if (r.status === 'series') {
      f.series = r.series;
      // The year typed: the series that began then first, and only the ones coming out then, if any did.
      if (split) {
        f.series = [...r.series].sort((a, b) => Number(String(b.startYear) === year) - Number(String(a.startYear) === year));
        if (seriesInYears(f.series, year, '').length) f.from = year;
      }
      f.total = r.total;
      f.credit = r.credit;
    } else f.message = problem(r);
    if (found === f && !closed) fillTyped?.();
  }

  const ranged = (i: Issues) => {
    const { lo, hi } = issueRange(i.from, i.to);
    return lo !== null || hi !== null;
  };
  /** An issue of the series whose covers are open. */
  const subjectIn = (s: PickSeries, issue: string): Subject => ({ seriesKey: s.key || null, seriesId: s.seriesId, title: s.title, run: s.run, publisher: s.publisher, issue, variant: '' });
  /** The covers read so far that fit the numbers typed, leaving out the ones you have when only missing ones show. */
  const coversOf = (i: Issues): Candidate[] => {
    const kept = issuesInRange(i.list, i.from, i.to);
    if (i.show !== 'missing') return kept;
    const [mine, got] = [shopLib(), bought()];
    return kept.filter((c) => !coverMark(subjectIn(i.series, c.number), mine, got).have);
  };
  /** Pages read by themselves for Missing: enough for a screenful in most runs, without asking for a whole long run. */
  const READS = 3;
  /** The database has a next page, and what is asked for isn't all here yet. */
  const wantsMore = (i: Issues) => {
    // The ones you have come from your own collection.
    if (!i.next || i.show === 'owned') return false;
    const { hi } = issueRange(i.from, i.to);
    // They come oldest first, so once the last number is here the rest are later.
    if (hi !== null) return !i.list.some((c) => (issueOrder(c.number) ?? 0) >= hi);
    return coversOf(i).length < i.shown;
  };

  const startIssues = (series: PickSeries, of: Issues['of'] = null): Issues => ({ of, series, busy: true, message: '', list: [], total: 0, next: null, credit: null, shown: COVERS, from: '', to: '', show: 'all', reads: READS });

  /** Finds one of your series in the database: by its saved id, else by name and start year. */
  async function placeSeries(s: PickSeries): Promise<Issues['of'] | string> {
    const saved = s.seriesId ? await databaseSeries(s.seriesId).catch(() => null) : null;
    if (saved) return saved;
    const r = await lookUpSeries({ find: s.title });
    if (r.status !== 'series') return r.status === 'none' ? 'The database doesn\u2019t list this series.' : problem(r);
    const same = r.series.filter((x) => filingName(x.series) === filingName(s.title));
    const pick = s.run ? same.find((x) => String(x.startYear) === s.run.slice(0, 4)) : same.length === 1 ? same[0] : undefined;
    return pick ?? 'The database doesn\u2019t list this series.';
  }

  async function loadIssues(i: Issues) {
    const redraw = () => {
      if (!i.redraw?.()) fillTyped?.();
    };
    i.busy = true;
    i.message = '';
    redraw();
    if (!i.of) {
      const place = await placeSeries(i.series);
      if (issues !== i || closed) return;
      if (typeof place === 'string') {
        i.busy = false;
        i.message = `${place} You can still type the issue number.`;
        return redraw();
      }
      i.of = place;
    }
    const r = await lookUpSeries({ browse: { source: i.of!.source, id: i.of!.id, page: i.next ?? 1 } });
    i.busy = false;
    if (r.status === 'issues') {
      i.list.push(...r.issues);
      i.total = r.total;
      i.next = r.next;
      i.credit = r.credit;
    } else i.message = problem(r);
    if (issues !== i || closed) return;
    // A range further on: keep reading until it's here. Missing ones: read a few more pages.
    if (!i.message && wantsMore(i) && (ranged(i) || (i.show === 'missing' && i.reads-- > 0))) void loadIssues(i);
    else redraw();
  }

  /** The verdict for an issue tapped among a series' covers. */
  function checkIssue(s: PickSeries, c: Candidate) {
    const subject = subjectIn(s, c.number);
    const { digits } = typed;
    typed.digits = '';
    const item = remember({ id: newId(), at: Date.now(), digits, state: 'known', subject, cover: c.image });
    const ask = verdictOf(item)?.kind !== 'have';
    if (ask && !s.key) item.state = 'checking';
    showCard(item, !undecided(item));
    if (ask) void identify(item, { pick: { source: c.source, id: c.id, ...(digits ? { upc: digits } : {}) } });
  }

  const checkTyped = (s: PickSeries) => {
    const issue = typed.number.trim().replace(/^#\s*/, '');
    const subject = subjectIn(s, issue);
    checkSubject(subject, typed.digits);
    // Ready for the next one from the same series.
    typed.number = '';
    typed.digits = '';
    drawType();
  };

  const checkSubject = (subject: Subject, digits = '', existing?: TripItem) => {
    const item = existing ?? remember({ id: newId(), at: Date.now(), digits, state: 'known', subject });
    // Own it already: nothing more to look up. Otherwise get the cover and the database's details.
    // A barcode no database knew isn't tried again; the title is what identifies it now.
    const ask = !item.issue && !digits && verdictOf(item)?.kind !== 'have';
    if (ask && !subject.seriesKey) item.state = 'checking';
    showCard(item, !undecided(item));
    if (ask) void identify(item);
  };

  /** "All your series" is unfolded. */
  let allOpen = false;
  /** Your matching series shown before "Show all", so looking up another one stays in view. */
  const FEW = 4;

  function drawType() {
    const list = pickList(shopLib());
    const typing = pane.querySelector('input:focus')?.getAttribute('name');
    const input = h('input', { name: 'series', type: 'search', placeholder: 'Any series', enterkeyhint: 'search', autocomplete: 'off', autocapitalize: 'words', spellcheck: 'false' }) as HTMLInputElement;
    // The phone's number keys, with a way to the letters for numbers like 1/2 or 1.MU.
    const number = h('input', { name: 'number', placeholder: '181', maxlength: '20', enterkeyhint: 'go', autocomplete: 'off', autocapitalize: 'characters', spellcheck: 'false', inputmode: typed.letters ? 'text' : 'numeric' }) as HTMLInputElement;
    number.value = typed.number;
    const letters = h('button', { class: 'type-letters', type: 'button', 'aria-label': 'Type letters in the number too', 'aria-pressed': String(typed.letters) }, 'Abc');
    letters.addEventListener('click', () => {
      typed.letters = !typed.letters;
      letters.setAttribute('aria-pressed', String(typed.letters));
      number.setAttribute('inputmode', typed.letters ? 'text' : 'numeric');
      // The keyboard only changes when the box is entered again.
      number.blur();
      number.focus();
    });
    /** Checks the comic; without a number, shows the series' covers to pick from. */
    const check = (s: PickSeries) => {
      const issue = typed.number.trim().replace(/^#\s*/, '');
      // Already among the covers below: that one, without another search.
      const shown = issue ? issues?.list.filter((c) => sameIssue(c.number, issue)) : [];
      if (shown?.length === 1) {
        checkIssue(s, shown[0]);
        typed.number = '';
        return drawType();
      }
      if (issue) return checkTyped(s);
      if (issues) return;
      input.blur();
      number.blur();
      issues = startIssues(s);
      void loadIssues(issues);
    };
    input.value = typed.series ? typed.series.name : typed.query;
    const results = h('div', { class: 'shop-series' });
    const choose = (s: PickSeries) => {
      typed.series = s;
      issues = null;
      input.value = s.name;
      fill();
      pane.scrollTop = 0;
      check(s);
    };
    const row = (s: PickSeries, sub: string) =>
      h('button', { class: 'sheet-option', type: 'button', onclick: () => choose(s) }, h('strong', {}, s.name), h('span', { class: 'muted' }, sub));
    /** A search by name alone lists the series; with a number it goes straight to the comic. */
    const search = (q: string) => {
      if (typed.number.trim().replace(/^#\s*/, '')) return check(other(q));
      input.blur();
      void findSeries(q);
    };
    const credit = (c: Credit | null) =>
      c ? h('p', { class: 'credit' }, 'Data from ', h('a', { href: c.url, target: '_blank', rel: 'noopener' }, c.name), c.license ? `, ${c.license}` : '', '.') : '';
    const more = (showing: number, total: number, action: () => void) =>
      total > showing
        ? h('div', { class: 'choices-more' }, h('p', { class: 'muted small' }, `Showing ${showing} of ${total}.`), h('button', { class: 'btn btn--small', type: 'button', onclick: action }, 'Show more'))
        : '';
    const years = (s: FoundSeries) => (s.startYear ? (s.endYear && s.endYear !== s.startYear ? `${s.startYear}\u2013${s.endYear}` : String(s.startYear)) : '');

    /** The series a name search found. */
    const foundList = (f: Found): Array<Node | string> => {
      const pick = (s: FoundSeries) => {
        const run = s.startYear ? String(s.startYear) : '';
        // One of yours, under the name the database gives it.
        const mine = list.find((m) => filingName(m.title) === filingName(s.series) && run && m.run.startsWith(run));
        typed.series = mine ?? { ...other(s.series), name: `${s.series}${run ? ` (${run})` : ''}`, run, publisher: s.publisher ?? '' };
        input.value = typed.series.name;
        issues = startIssues(typed.series, s);
        pane.scrollTop = 0;
        void loadIssues(issues);
      };
      const yearBox = (key: 'from' | 'to', attrs: Record<string, string>) => {
        const box = h('input', { inputmode: 'numeric', maxlength: '4', autocomplete: 'off', ...attrs }) as HTMLInputElement;
        box.value = f[key];
        // The list follows as you type; the boxes stay put, so the keyboard does too.
        box.addEventListener('input', () => {
          f[key] = box.value;
          f.shown = SERIES;
          fillList();
        });
        return box;
      };
      const under = h('div', {});
      const fillList = () => {
        const kept = seriesInYears(f.series, f.from, f.to);
        const narrowed = kept !== f.series;
        const partial = f.total > f.series.length ? `the closest ${f.series.length} of ${f.total}` : '';
        under.replaceChildren(
          h('div', { class: 'shop-series' }, ...kept.slice(0, f.shown).map(foundRow)),
          narrowed && !kept.length ? h('p', { class: 'muted', role: 'status' }, 'None of these series came out in those years.') : '',
          f.shown < kept.length
            ? more(f.shown, narrowed ? kept.length : f.total, () => {
                f.shown += SERIES;
                fillList();
              })
            : '',
          partial && (narrowed || f.shown >= kept.length)
            ? h('p', { class: 'muted small' }, `${narrowed ? 'Looking in' : 'Showing'} ${partial}. Type more of the name to find the rest.`)
            : '',
        );
      };
      const foundRow = (s: FoundSeries) =>
        h(
          'button',
          { class: 'sheet-option', type: 'button', onclick: () => pick(s) },
          h('strong', {}, `${s.series}${s.startYear ? ` (${s.startYear})` : ''}`),
          h('span', { class: 'muted' }, [s.publisher, years(s), s.issues ? plural(s.issues, 'issue') : ''].filter(Boolean).join(' \u00b7 ')),
        );
      fillList();
      return [
        h('button', { class: 'linkish shop-results', type: 'button', onclick: () => ((found = null), fill()) }, '\u2190 Back'),
        h('h3', { class: 'shop-publisher shop-found' }, `Series named \u201c${f.query}\u201d`),
        f.busy ? h('p', { class: 'muted' }, 'Looking\u2026') : '',
        f.message ? h('p', { class: 'error' }, f.message) : '',
        f.series.length > SERIES || f.from || f.to
          ? h(
              'div',
              { class: 'field found-years', role: 'group', 'aria-label': 'Only series coming out in these years' },
              h('span', {}, 'Years'),
              yearBox('from', { placeholder: '1974', 'aria-label': 'Year, or first year of a range' }),
              'to',
              yearBox('to', { placeholder: 'optional', 'aria-label': 'Last year of a range, optional' }),
            )
          : '',
        under,
        credit(f.credit),
      ];
    };

    /** The covers of the series picked there. */
    const issueList = (s: PickSeries, i: Issues): Array<Node | string> => {
      /** One cover: from the database, or one of your own comics (then there may be no database entry read yet). */
      interface Cover {
        number: string;
        entry: Candidate | null;
        own: Comic | null;
      }
      const ownComics = () => ownSeries(shopLib(), subjectIn(s, ''))?.comics.filter((c) => c.issue) ?? [];
      /** The ones you have, from your collection, so they show at once and with no signal. */
      const ownCovers = (): Cover[] => {
        const out: Cover[] = [];
        for (const c of ownComics()) {
          const same = out.find((x) => sameIssue(x.number, c.issue));
          if (!same) out.push({ number: c.issue.replace(/^#/, ''), entry: i.list.find((e) => sameIssue(e.number, c.issue)) ?? null, own: c });
          else if (!thumbUrl(same.own!) && thumbUrl(c)) same.own = c;
        }
        // Bought just now, and not in the loaded collection yet.
        const [mine, got] = [shopLib(), bought()];
        for (const e of i.list) if (!out.some((x) => sameIssue(x.number, e.number)) && coverMark(subjectIn(s, e.number), mine, got).have) out.push({ number: e.number, entry: e, own: null });
        return issuesInRange(out, i.from, i.to).sort((a, b) => (issueOrder(a.number) ?? 1e9) - (issueOrder(b.number) ?? 1e9));
      };
      let signing = false;
      const under = h('div', {});
      const fillList = () => {
        const kept: Cover[] = i.show === 'owned' ? ownCovers() : coversOf(i).map((c) => ({ number: c.number, entry: c, own: null }));
        const [mine, got] = [shopLib(), bought()];
        const range = ranged(i);
        const waiting = i.show !== 'owned' && (i.busy || !!i.message);
        const view = kept.slice(0, i.shown);
        const showMore = () => {
          i.shown += COVERS;
          i.reads = READS;
          if (wantsMore(i)) void loadIssues(i);
          else fillList();
        };
        const cover = (c: Cover) =>
          choiceButton(
            (c.own && thumbUrl(c.own)) || c.entry?.image || null,
            `#${c.number}`,
            c.entry?.coverDate ?? c.own?.coverDate ?? '',
            () => (c.entry ? checkIssue(s, c.entry) : checkSubject(subjectIn(s, c.number))),
            coverMark(subjectIn(s, c.number), mine, got),
          );
        const none =
          i.show === 'missing'
            ? i.next
              ? `You have every issue up to #${i.list[i.list.length - 1]?.number ?? ''}.`
              : range
                ? 'You have every issue with those numbers.'
                : 'You have every issue the database lists.'
            : range
              ? i.show === 'owned'
                ? 'You have none with those numbers.'
                : 'The database lists no issues with those numbers.'
              : 'The database lists no issues for it.';
        // From one number on, or without the ones you have, how many there are isn't known until the last page is here.
        const open = i.show !== 'owned' && !!i.next && (i.show === 'missing' || (range && issueRange(i.from, i.to).hi === null));
        const moreButton = (label: string) => h('button', { class: 'btn btn--small', type: 'button', onclick: showMore }, label);
        under.replaceChildren(
          h('div', { class: 'choices shop-issues' }, ...view.map(cover)),
          waiting && i.busy ? h('p', { class: 'muted' }, 'Getting its issues\u2026') : '',
          waiting && i.message ? h('p', { class: 'error' }, i.message, ' ', h('button', { class: 'linkish', type: 'button', onclick: () => void loadIssues(i) }, 'Try again')) : '',
          !waiting && !kept.length ? h('p', { class: 'muted', role: 'status' }, none) : '',
          waiting
            ? ''
            : open
              ? h('div', { class: 'choices-more' }, kept.length ? h('p', { class: 'muted small' }, `Showing ${view.length}.`) : '', moreButton(kept.length ? 'Show more' : 'Look further'))
              : more(view.length, range || i.show !== 'all' ? kept.length : i.total, showMore),
        );
        // Your own covers need signed links; get them, then draw once more.
        const unsigned = view.flatMap((c) => (c.own && !thumbUrl(c.own) && (c.own.ownPhoto || c.own.coverPath) ? [c.own] : []));
        if (unsigned.length && !signing && navigator.onLine) {
          signing = true;
          void signComics(unsigned)
            .then(() => {
              if (issues === i && under.isConnected && unsigned.some((c) => thumbUrl(c))) fillList();
            })
            .catch(() => undefined)
            .finally(() => (signing = false));
        }
      };
      i.redraw = () => {
        // The first covers bring the boxes with them, so that is a whole redraw.
        if (!under.isConnected || (i.total > COVERS && !boxes)) return false;
        fillList();
        return true;
      };
      let wait = 0;
      const numberBox = (key: 'from' | 'to', attrs: Record<string, string>) => {
        const box = h('input', { inputmode: 'numeric', maxlength: '5', autocomplete: 'off', ...attrs }) as HTMLInputElement;
        box.value = i[key];
        box.addEventListener('input', () => {
          i[key] = box.value;
          i.shown = COVERS;
          fillList();
          // Ask for later pages once the typing pauses.
          clearTimeout(wait);
          wait = window.setTimeout(() => {
            if (issues === i && !closed && !i.busy && ranged(i) && wantsMore(i)) void loadIssues(i);
          }, 500);
        });
        return box;
      };
      const boxes =
        i.total > COVERS
          ? h(
              'div',
              { class: 'field found-years', role: 'group', 'aria-label': 'Only these issue numbers' },
              h('span', {}, 'Issues'),
              numberBox('from', { placeholder: 'first', 'aria-label': 'First issue number' }),
              'to',
              numberBox('to', { placeholder: 'last', 'aria-label': 'Last issue number' }),
            )
          : null;
      const pick = (show: Show, label: string) =>
        h(
          'button',
          {
            class: 'btn btn--small',
            type: 'button',
            'aria-pressed': String(i.show === show),
            onclick: (e: Event) => {
              i.show = show;
              i.shown = COVERS;
              i.reads = READS;
              for (const b of (e.currentTarget as HTMLElement).parentElement!.children) b.setAttribute('aria-pressed', String(b === e.currentTarget));
              if (!i.busy && !i.message && wantsMore(i)) void loadIssues(i);
              else fillList();
            },
          },
          label,
        );
      // With none of the series, every issue is a missing one.
      const showing = ownComics().length
        ? h('div', { class: 'show-row' }, h('span', { id: 'show-label' }, 'Show'), h('div', { class: 'seg', role: 'group', 'aria-labelledby': 'show-label' }, pick('all', 'All'), pick('missing', 'Missing'), pick('owned', 'Owned')))
        : '';
      fillList();
      return [boxes ?? '', showing, under, credit(i.credit)];
    };

    const other = (q: string): PickSeries => {
      const { title, year, maybe } = titleYear(q);
      return { key: '', name: q, title: maybe ? q : title, run: maybe ? '' : year, publisher: '', seriesId: null, owned: 0, wanted: 0 };
    };
    const fill = () => {
      const s = typed.series;
      if (s) {
        const go = h('button', { class: 'btn btn--primary btn--big btn--block', type: 'button', onclick: () => check(s) }, typed.number.trim() ? 'Check it' : 'Show its issues');
        // The name again, because a long one doesn't fit the box.
        results.replaceChildren(h('p', { class: 'shop-title' }, s.name), h('p', { class: 'muted' }, [s.publisher, s.owned ? `${s.owned} owned` : '', s.wanted ? `${s.wanted} wanted` : ''].filter(Boolean).join(' \u00b7 ')), go);
        if (issues) {
          // Its covers, and the way back to the list it was picked from.
          const back = h(
            'button',
            {
              class: 'linkish shop-results',
              type: 'button',
              onclick: () => {
                fresh();
                typed.series = null;
                issues = null;
                input.value = typed.query;
                fill();
              },
            },
            found ? '\u2190 Search results' : '\u2190 Back',
          );
          if (!typed.number.trim()) go.remove();
          results.prepend(back);
          results.append(...issueList(s, issues));
        }
        return;
      }
      typed.query = input.value;
      if (found && !typed.number.trim()) return results.replaceChildren(...foundList(found));
      const hits = searchSeries(list, input.value);
      const q = input.value.trim();
      const issue = typed.number.trim().replace(/^#\s*/, '');
      const mine = (s: PickSeries) => row(s, [s.publisher, s.owned ? `${s.owned} owned` : '', s.wanted ? `${s.wanted} wanted` : ''].filter(Boolean).join(' \u00b7 '));
      if (!q) {
        // Before anything is typed: the featured series, and the rest folded away.
        const featured = list.filter((s) => s.featured);
        const all = h(
          'details',
          { class: 'more shop-all', open: allOpen, ontoggle: (e: Event) => (allOpen = (e.currentTarget as HTMLDetailsElement).open) },
          h('summary', {}, `All your series (${list.length})`),
          h('div', { class: 'shop-series' }, ...list.map(mine)),
        );
        results.replaceChildren(
          ...(featured.length ? [h('h3', { class: 'shop-publisher' }, 'Your featured series'), ...featured.map(mine)] : []),
          list.length ? all : '',
        );
        return;
      }
      // Two parts, so it's plain which are yours and that any other series can be looked up too.
      const some = hits.length > FEW + 1 ? hits.slice(0, FEW) : hits;
      const yours = h('div', { class: 'shop-series' }, ...some.map(mine));
      if (some.length < hits.length) {
        yours.append(h('button', { class: 'linkish shop-more', type: 'button', onclick: () => yours.replaceChildren(...hits.map(mine)) }, `Show all ${hits.length}`));
      }
      results.replaceChildren(
        h('h3', { class: 'shop-publisher' }, 'Your series'),
        hits.length ? yours : h('p', { class: 'muted' }, 'None of yours match.'),
        h('h3', { class: 'shop-publisher shop-other' }, 'Not in your collection'),
        h('p', { class: 'muted' }, 'Look up any comic, even from a series you don\u2019t own. Needs a signal.'),
        h('button', { class: 'btn btn--block shop-find', type: 'button', onclick: () => search(q) }, searchIcon(), h('span', {}, `Look up \u201c${q}\u201d${issue ? ` #${issue}` : ''}`)),
      );
    };
    // Typing the next comic puts the last answer away.
    const fresh = () => {
      if (!card.hidden) closeCard();
    };
    input.addEventListener('input', () => {
      fresh();
      typed.series = null;
      found = null;
      issues = null;
      fill();
    });
    number.addEventListener('input', () => {
      fresh();
      typed.number = number.value;
      fill();
    });
    // Enter goes straight on when there is only one way to go, otherwise it puts the keyboard away.
    const enter = (e: Event) => {
      const q = input.value.trim();
      if ((e as KeyboardEvent).key !== 'Enter' || !q) return;
      e.preventDefault();
      if (typed.series) check(typed.series);
      else if (searchSeries(list, q).length) (e.currentTarget as HTMLElement).blur();
      else search(q);
    };
    input.addEventListener('keydown', enter);
    number.addEventListener('keydown', enter);
    fillTyped = fill;
    fill();
    pane.replaceChildren(
      h(
        'div',
        { class: 'shop-page' },
        typed.digits ? h('p', {}, 'Pick the series this barcode belongs to.') : '',
        h(
          'div',
          { class: 'type-row' },
          h('label', { class: 'field' }, h('span', {}, 'Series'), input),
          h('div', { class: 'field type-number' }, h('label', { for: 'type-number' }, h('span', {}, 'Number ', h('small', {}, 'optional'))), number, letters),
        ),
        results,
      ),
    );
    number.id = 'type-number';
    // Redrawn because the collection arrived while someone was typing.
    if (typing === 'series') input.focus();
    if (typing === 'number') number.focus();
  }

  // ---------------------------------------------------------------- the shopping list

  let listQuery = '';
  function drawList() {
    const groups = shoppingList(shopLib(), bought());
    const total = groups.reduce((n, g) => n + g.rows.reduce((m, r) => m + r.wanted, 0), 0);
    const input = h('input', { type: 'search', placeholder: 'Find a series', autocomplete: 'off', spellcheck: 'false', 'aria-label': 'Find a series on the list' }) as HTMLInputElement;
    input.value = listQuery;
    const body = h('div', {});
    const fill = () => {
      listQuery = input.value;
      const parts = groups.flatMap((g) => {
        const keep = new Set(searchSeries(g.rows, listQuery));
        const rows = g.rows.filter((r) => keep.has(r));
        if (!rows.length) return [];
        return [
          h('h3', { class: 'shop-publisher' }, g.publisher || 'Other'),
          ...rows.map((r) =>
            h(
              'div',
              { class: 'shop-row' },
              h('strong', {}, r.name),
              h('span', { class: 'muted small' }, plural(r.wanted, 'comic')),
              h(
                'div',
                { class: 'shop-chips' },
                ...r.entries.map((e) =>
                  h(
                    'button',
                    {
                      class: 'shop-chip',
                      type: 'button',
                      onclick: () => checkSubject({ seriesKey: r.key, seriesId: r.seriesId, title: r.title, run: r.run, publisher: r.publisher, issue: e.issue, variant: e.variant }),
                    },
                    `#${e.issue.replace(/^#/, '')}${e.variant ? ` ${e.variant}` : ''}`,
                  ),
                ),
                r.ranges ? h('span', {}, r.ranges) : '',
              ),
            ),
          ),
        ];
      });
      body.replaceChildren(...(parts.length ? parts : [h('p', { class: 'muted' }, 'Nothing on the list matches.')]));
    };
    input.addEventListener('input', fill);
    if (total) fill();
    page(
      'Shopping list',
      total
        ? h('p', {}, `${plural(total, 'comic')} to look for, sorted like the bins: publisher, series, number. Tap one when you find it.`)
        : h('p', { class: 'muted' }, lib ? 'Nothing to look for. Set a series to \u201cFull run\u201d or tap Want it on a comic, and it shows up here.' : 'Your collection hasn\u2019t loaded yet.'),
      total ? input : '',
      body,
    );
  }

  // ---------------------------------------------------------------- the trip

  function drawTrip() {
    const trip = currentTrip();
    const got = trip.items.filter((i) => i.bought);
    const looked = trip.items.filter((i) => !i.bought);
    const { checked, facts } = tripSummary();
    const waiting = queueItems().filter((q) => q.session === SHOP_SESSION && isPending(q));
    const failed = waiting.filter((q) => q.state === 'failed');
    const saving = waiting.length;
    const connected = navigator.onLine && !unreachable;
    const row = (i: TripItem) => {
      const v = i.bought ? null : verdictOf(i);
      const barcode = i.digits ? parseComicBarcode(i.digits.slice(0, 12), i.digits.slice(12) || null) : null;
      const sub = i.bought
        ? i.bought.paid === null
          ? 'No price'
          : paidPrice(i.bought.paid)
        : v
          ? HEADLINE[v.kind]
          : { checking: 'Looking it up\u2026', waiting: 'Waiting for a signal', choices: 'Several matches', unknown: 'Not found', known: '' }[i.state];
      return h(
        'li',
        {},
        h(
          'button',
          { class: `shop-item shop-item--${i.bought ? 'bought' : (v?.kind ?? 'none')}`, type: 'button', onclick: () => showCard(i) },
          h('strong', {}, i.subject ? subjectName(i.subject) : barcode ? describeBarcode(barcode) : i.digits),
          h('span', {}, sub),
        ),
      );
    };
    page(
      'This trip',
      trip.startedAt ? h('p', { class: 'muted' }, `Trip started ${new Date(trip.startedAt).toLocaleDateString('en-US', { weekday: 'long', month: 'long', day: 'numeric' })}`) : '',
      h('p', { class: 'trip-total' }, checked),
      facts.length ? h('p', {}, `${facts.join('. ')}.`) : '',
      saving > failed.length
        ? h('p', { class: 'muted' }, `Still to save: ${saving - failed.length}. ${connected ? 'That finishes in the background.' : 'Safe on this phone until there\u2019s a signal.'}`)
        : '',
      failed.length
        ? h(
            'p',
            { class: 'error' },
            `Not saved yet: ${failed.length}. ${failed[0].message ?? ''} `,
            h('button', { class: 'btn btn--small', type: 'button', onclick: () => (retryAll(), draw()) }, 'Retry'),
          )
        : '',
      got.length ? h('h3', { class: 'shop-publisher' }, 'Bought') : '',
      got.length ? h('ul', { class: 'shop-items' }, ...got.map(row)) : '',
      got.length && looked.length ? h('h3', { class: 'shop-publisher' }, 'Also checked') : '',
      looked.length ? h('ul', { class: 'shop-items' }, ...looked.map(row)) : '',
      trip.items.length
        ? h(
            'div',
            { class: 'actions' },
            h(
              'button',
              {
                class: 'btn btn--primary btn--block',
                type: 'button',
                onclick: () => {
                  endTrip();
                  hooks.exit();
                },
              },
              'Finish trip',
            ),
            h('p', { class: 'muted small' }, `Finishing clears this page.${got.length ? ` What you bought ${saving ? 'still goes' : 'stays'} in your inbox.` : ''}`),
          )
        : h('p', { class: 'muted' }, 'Comics you check are listed here until you finish the trip.'),
    );
  }

  // ---------------------------------------------------------------- keeping up to date

  let loading: Promise<void> | null = null;
  function refresh(): Promise<void> {
    loading ??= (async () => {
      let first = false;
      try {
        const fresh = await loadLibrary();
        if (closed) return;
        first = !lib;
        lib = fresh;
        unreachable = false;
        saveCollection(hooks.userId, fresh);
      } catch (e) {
        unreachable = true;
        console.warn('Could not refresh the collection; using the one saved on this phone', e);
      } finally {
        loading = null;
      }
      if (closed) return;
      offline.hidden = navigator.onLine && !unreachable;
      if (current && !paying) drawCard();
      if (tab === 'start' || tab === 'list' || tab === 'trip') draw();
      // Don't redraw a page someone is typing on.
      else if (tab === 'type' && !typed.series && !typed.number && (first || !typed.query)) draw();
    })();
    return loading;
  }

  const onOnline = () => {
    offline.hidden = !unreachable;
    void refresh().then(retryWaiting);
  };
  const onOffline = () => (offline.hidden = false);
  window.addEventListener('hashchange', onHash);
  window.addEventListener('online', onOnline);
  window.addEventListener('offline', onOffline);
  // Signal can come back without the phone saying so.
  const timer = window.setInterval(() => {
    if (document.visibilityState !== 'visible') return;
    if (unreachable) void refresh();
    void retryWaiting();
  }, 30_000);
  const stopTripListener = onTripChange(() => {
    if (tab === 'start' || tab === 'trip') draw();
    if (current?.bought && !paying) drawCard();
  });
  // Once purchases are saved, load the collection again so the next verdict counts them.
  let saved = 0;
  const stopQueueListener = onQueueChange((q) => {
    if (q?.session === SHOP_SESSION && (tab === 'start' || tab === 'trip')) draw();
    if (!q || q.session !== SHOP_SESSION || isPending(q)) return;
    clearTimeout(saved);
    saved = window.setTimeout(() => void refresh(), 1500);
  });

  const close = () => {
    if (closed) return;
    closed = true;
    closeDetails?.();
    cardSize.disconnect();
    stopCamera();
    clearInterval(timer);
    clearTimeout(saved);
    window.removeEventListener('hashchange', onHash);
    window.removeEventListener('online', onOnline);
    window.removeEventListener('offline', onOffline);
    stopTripListener();
    stopQueueListener();
  };

  root.replaceChildren(screen);
  // Opening the app at the camera's address doesn't turn the camera on.
  if (tab === 'scan') {
    history.replaceState(null, '', SHOP);
    tab = 'start';
  }
  draw();
  void savedCollection(hooks.userId).then((s) => {
    if (s && !lib && !closed) {
      lib = s.lib;
      if (tab !== 'scan' && !(tab === 'type' && typed.series)) draw();
    }
    void refresh().then(retryWaiting);
  });
  return close;
}
