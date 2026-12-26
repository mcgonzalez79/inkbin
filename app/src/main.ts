import '@fontsource/barlow-condensed/600.css';
import '@fontsource/barlow-condensed/800.css';
import '@fontsource/barlow-condensed/800-italic.css';
import '@fontsource/atkinson-hyperlegible/400.css';
import '@fontsource/atkinson-hyperlegible/700.css';
import './styles.css';

import { isAuthRetryableFetchError, type Session } from '@supabase/supabase-js';
import { asset, h } from './dom';
import { lookupScreen } from './lookup';
import { photoScanScreen } from './photoscan';
import { onQueueChange, pendingCount, queueItems, queuePause, retryAll, startQueue, stopQueue } from './queue';
import { scanScreen } from './scan';
import { collectionScreen, type HomeAction } from './home';
import { money, plural } from './model';
import { applyTheme, settingsOpenedFrom, settingsPage, type Theme } from './settings';
import type { Library } from './library';
import { forwardOldAddress, isShop, searchIcon, SHOP, shopScreen } from './shop';
import { saveCollection, savedCollection, savedUser, startTrip, stopTrip } from './trip';
import { configProblem, supabase, supabaseUrl, takeEndedMessage } from './supabase';

const root = document.getElementById('app')!;

function show(...nodes: Array<Node | string>) {
  root.replaceChildren(...nodes);
}

/** Mark plus INKBIN with the tagline under it. Large = sign-in/splash, small = app header. */
function lockup(size: 'large' | 'small') {
  return h(
    'div',
    { class: `lockup lockup--${size}` },
    h('img', { class: 'mark-light', src: asset('brand/inkbin-mark.svg'), alt: '' }),
    h('img', { class: 'mark-dark', src: asset('brand/inkbin-mark-dark.svg'), alt: '' }),
    h('div', {}, h('h1', { class: 'wordmark' }, 'Inkbin'), h('span', { class: 'tagline' }, 'Snap it. Bin it. Sort it.')),
  );
}

/** Which header button's section the page is in, so that button can be colored. */
function headerSection(hash: string): 'stats' | 'boxes' | 'settings' | null {
  if (hash === '#/settings') return 'settings';
  if (hash === '#/stats' || hash === '#/duplicates') return 'stats';
  if (hash === '#/boxes' || /^#\/box\/\d+$/.test(hash)) return 'boxes';
  return null;
}

/** aria-current on the button for the section we are in (styled in CSS). */
function current_(section: 'stats' | 'boxes' | 'settings') {
  return headerSection(location.hash) === section ? { 'aria-current': 'page' } : {};
}

/** Settings as a gear, so Stats, Boxes and Settings fit on one line. */
function settingsButton() {
  const a = h('a', { class: 'btn btn--small btn--icon', href: '#/settings', 'aria-label': 'Settings', title: 'Settings', ...current_('settings') });
  a.innerHTML =
    '<svg viewBox="0 0 24 24" width="22" height="22" aria-hidden="true" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round">' +
    '<circle cx="12" cy="12" r="3"/>' +
    '<path d="M19.4 15a1.65 1.65 0 0 0 .33 1.82l.06.06a2 2 0 1 1-2.83 2.83l-.06-.06a1.65 1.65 0 0 0-1.82-.33 1.65 1.65 0 0 0-1 1.51V21a2 2 0 1 1-4 0v-.09A1.65 1.65 0 0 0 9 19.4a1.65 1.65 0 0 0-1.82.33l-.06.06a2 2 0 1 1-2.83-2.83l.06-.06A1.65 1.65 0 0 0 4.68 15a1.65 1.65 0 0 0-1.51-1H3a2 2 0 1 1 0-4h.09A1.65 1.65 0 0 0 4.6 9a1.65 1.65 0 0 0-.33-1.82l-.06-.06a2 2 0 1 1 2.83-2.83l.06.06A1.65 1.65 0 0 0 9 4.68a1.65 1.65 0 0 0 1-1.51V3a2 2 0 1 1 4 0v.09a1.65 1.65 0 0 0 1 1.51 1.65 1.65 0 0 0 1.82-.33l.06-.06a2 2 0 1 1 2.83 2.83l-.06.06A1.65 1.65 0 0 0 19.4 9a1.65 1.65 0 0 0 1.51 1H21a2 2 0 1 1 0 4h-.09a1.65 1.65 0 0 0-1.51 1z"/>' +
    '</svg>';
  return a;
}

function notConfigured() {
  show(
    h(
      'main',
      { class: 'signin' },
      lockup('large'),
      h(
        'div',
        { class: 'card' },
        h('p', { class: 'error' }, 'Supabase is not set up yet.'),
        h('p', {}, configProblem ?? ''),
      ),
    ),
  );
}

/** Signs in and returns a message to show, or null on success. */
async function trySignIn(email: string, password: string): Promise<string | null> {
  try {
    const { error } = await supabase!.auth.signInWithPassword({ email, password });
    if (!error) return null;
    console.error('Sign-in failed', error);
    switch (error.code) {
      case 'invalid_credentials':
        return 'That email and password did not match an account.';
      case 'email_not_confirmed':
        return 'This account has not been confirmed yet. Confirm it in the Supabase dashboard.';
      case 'email_provider_disabled':
        return 'Email sign-in is turned off in Supabase (Authentication, Sign In / Providers, Email).';
      default:
        if (error.status === 401 || /api key/i.test(error.message)) {
          return `Supabase rejected the app's key. Check VITE_SUPABASE_ANON_KEY. (${error.message})`;
        }
        if (error.status === 0 || error.name === 'AuthRetryableFetchError') {
          return `Could not reach Supabase at ${supabaseUrl}. Check VITE_SUPABASE_URL and your connection.`;
        }
        return `Sign-in failed: ${error.message}${error.code ? ` (${error.code})` : ''}`;
    }
  } catch (thrown) {
    console.error('Sign-in failed', thrown);
    return `Could not reach Supabase at ${supabaseUrl}. Check VITE_SUPABASE_URL and your connection.`;
  }
}

function signIn(message?: string) {
  // Signing in always starts at home, not at the page you signed out from (Settings).
  if (location.hash && location.hash !== '#/') history.replaceState(null, '', `${location.pathname}${location.search}`);
  const error = h('p', { class: 'error', role: 'alert' }, message ?? '');
  if (!message) error.hidden = true;
  const email = h('input', { type: 'email', name: 'email', autocomplete: 'username', required: true }) as HTMLInputElement;
  const password = h('input', { type: 'password', name: 'password', autocomplete: 'current-password', required: true }) as HTMLInputElement;
  const submit = h('button', { class: 'btn btn--primary btn--block', type: 'submit' }, 'Sign in') as HTMLButtonElement;

  const form = h(
    'form',
    {
      class: 'card',
      onsubmit: async (event: Event) => {
        event.preventDefault();
        submit.disabled = true;
        error.hidden = true;
        const message = await trySignIn(email.value.trim(), password.value);
        submit.disabled = false;
        if (message) {
          error.textContent = message;
          error.hidden = false;
        }
      },
    },
    error,
    h('label', { class: 'field' }, h('span', {}, 'Email'), email),
    h('label', { class: 'field' }, h('span', {}, 'Password'), password),
    submit,
  );

  show(h('main', { class: 'signin' }, lockup('large'), form));
}

/** The Add comics sheet. Photographing covers (AI) comes in a later milestone. */
function addSheet(go: Record<'scan' | 'photo' | 'type' | 'hand', () => void>) {
  const dialog = h('dialog', { class: 'sheet', 'aria-labelledby': 'add-heading' }) as HTMLDialogElement;
  const close = () => {
    dialog.close();
    dialog.remove();
  };
  const option = (title: string, detail: string, action: () => void) =>
    h(
      'button',
      {
        class: 'sheet-option',
        type: 'button',
        onclick: () => {
          close();
          action();
        },
      },
      h('strong', {}, title),
      h('span', { class: 'muted' }, detail),
    );
  dialog.append(
    h('h2', { id: 'add-heading' }, 'Add comics'),
    option('Scan barcodes', 'Slide comics past the camera, one after another', go.scan),
    option('Barcode photo', 'One photo of up to 8 comics laid flat', go.photo),
    option('Comic lookup', 'Search by title and issue, then tap the cover', go.type),
    option('Add by hand', 'Type the details; the rest is filled in from the database', go.hand),
    h('button', { class: 'btn btn--block', type: 'button', onclick: close }, 'Cancel'),
  );
  dialog.addEventListener('click', (e) => {
    if (e.target === dialog) close();
  });
  document.body.append(dialog);
  dialog.showModal();
}

let current: ReturnType<typeof collectionScreen> | null = null;
/** The account whose screens are showing. */
let shownUser: string | null = null;

/** The signed-in account is the demo one. */
let demo = false;

/** The top of every page: logo, value, count, and the Stats, Boxes and Settings buttons. */
function appHeader(lib: Library | null): Array<Node | string> {
  const total = (lib?.comics ?? []).reduce((s, c) => s + c.value, 0);
  return [
    demo ? h('div', { class: 'demo-banner' }, 'Demo account. Changes are reset.') : '',
    h(
      'header',
      { class: 'header' },
      // Two rows, each sharing out its own width: the logo and the sticker, then the count and the buttons.
      h(
        'div',
        { class: 'header-top' },
        h('a', { href: '#/', class: 'home-link', 'aria-label': 'Inkbin home' }, lockup('small')),
        lib ? h('a', { class: 'sticker', href: '#/stats', 'aria-label': `${money(total)} estimated value. Open stats` }, money(total), h('small', {}, 'estimated value')) : '',
      ),
      h(
        'div',
        { class: 'header-bottom' },
        h(
          'p',
          { class: 'count' },
          !lib
            ? ''
            : lib.comics.length
              ? `${plural(lib.comics.length, 'comic')} in ${lib.series.length} series`
              : 'Your box is empty. Add your first comics.',
        ),
        h(
          'div',
          { class: 'header-links' },
          h('a', { class: 'btn btn--small', href: '#/stats', ...current_('stats') }, 'Stats'),
          h('a', { class: 'btn btn--small', href: '#/boxes', ...current_('boxes') }, 'Boxes'),
          settingsButton(),
        ),
      ),
    ),
  ];
}

// ---------------------------------------------------------------- Shop mode (#/check)

let closeShop: (() => void) | null = null;

/** Opens Shop mode. Its pages have their own addresses, so the phone's back gesture works in it. */
function openShop(userId: string) {
  current?.stop();
  current = null;
  closeShop?.();
  clearTimeout(slowLoad);
  shownUser = userId;
  startQueue(userId);
  startTrip(userId);
  closeShop = shopScreen(root, {
    userId,
    header: appHeader,
    exit: () => {
      history.replaceState(null, '', `${location.pathname}${location.search}#/`);
      leaveShop();
    },
  });
}

function leaveShop() {
  closeShop?.();
  closeShop = null;
  void begin();
}

window.addEventListener('hashchange', () => {
  forwardOldAddress();
  if (closeShop && !isShop(location.hash)) {
    if (location.hash === '#/settings') settingsOpenedFrom(SHOP);
    leaveShop();
  }
  // Only from the collection's own pages: a scan in progress keeps the screen.
  else if (!closeShop && isShop(location.hash) && current && shownUser) openShop(shownUser);
});

/**
 * No signal when the app opens: signing in can't be checked and the collection can't load,
 * but Shop mode works from the copy saved on this phone.
 */
function offlineScreen(userId: string, stillLoading = false) {
  if (!stillLoading) {
    current?.stop();
    current = null;
  }
  shownUser = userId;
  show(
    h(
      'main',
      { class: 'signin' },
      lockup('large'),
      h(
        'div',
        { class: 'card' },
        h('h2', {}, stillLoading ? 'Weak signal' : 'No signal'),
        h('p', {}, `${stillLoading ? 'Your collection is taking a while to load.' : 'Your collection can\u2019t load right now.'} Check comics still works, from the copy saved on this phone.`),
        h('div', { class: 'actions' }, shopButton(() => openShop(userId)), h('button', { class: 'btn btn--block', type: 'button', onclick: () => void begin() }, 'Try again')),
      ),
    ),
  );
}

function shopButton(onclick?: () => void) {
  return h(
    'a',
    {
      class: 'btn btn--big btn--shop',
      href: SHOP,
      ...(onclick
        ? {
            onclick: (e: Event) => {
              e.preventDefault();
              history.pushState(null, '', SHOP);
              onclick();
            },
          }
        : {}),
    },
    searchIcon(),
    'Check comics',
  );
}

/** Runs out when the collection hasn't loaded after a while. */
let slowLoad = 0;

async function home(session: Session, next?: HomeAction) {
  startQueue(session.user.id);
  startTrip(session.user.id);
  if (isShop(location.hash)) return openShop(session.user.id);
  shownUser = session.user.id;
  current?.stop();
  // Shop Wi-Fi often connects and then hangs. The collection still shows if it does arrive.
  clearTimeout(slowLoad);
  if (savedUser() === session.user.id) {
    slowLoad = window.setTimeout(() => !closeShop && shownUser === session.user.id && offlineScreen(session.user.id, true), 8000);
  }
  // Screens hand back an action (review, goals) or nothing; a stray click event counts as nothing.
  const goHome = (action?: HomeAction) =>
    void home(session, action && typeof action === 'object' && ('review' in action || 'goals' in action) ? action : undefined);
  const { data: settings } = await supabase!
    .from('user_settings')
    .select('account_type, theme')
    .eq('user_id', session.user.id)
    .maybeSingle();

  // Shop mode was opened, or someone signed out, while this was loading.
  if (closeShop || shownUser !== session.user.id) return;

  demo = settings?.account_type === 'demo';
  let theme = (settings?.theme ?? 'device') as Theme;
  applyTheme(theme);

  // Barcodes still being looked up in the background. Reload the box as they land.
  const queueLine = h('div', { class: 'muted queue-line', 'aria-live': 'polite' });
  let wasPending = pendingCount();
  let ticker: ReturnType<typeof setInterval> | null = null;
  const showQueue = () => {
    const n = pendingCount();
    const failed = queueItems().filter((i) => i.state === 'failed');
    const pause = queuePause();
    const parts: Array<Node | string> = [];
    if (n > failed.length) {
      parts.push(
        pause
          ? `${plural(n - failed.length, 'comic')} waiting. ${pause.reason} Carrying on in ${Math.max(1, Math.ceil((pause.until - Date.now()) / 1000))} s.`
          : `${plural(n - failed.length, 'comic')} still to look up. They finish in the background.`,
      );
    }
    if (failed.length) {
      parts.push(
        h(
          'span',
          { class: 'queue-failed' },
          `${plural(failed.length, 'comic')} couldn\u2019t be looked up${failed[0].message ? `: ${failed[0].message}` : '.'} `,
          h('button', { class: 'btn btn--small', type: 'button', onclick: () => retryAll() }, 'Retry'),
        ),
      );
    }
    queueLine.replaceChildren(...parts);
    queueLine.hidden = n === 0;
    // Count down while paused.
    if (pause && !ticker) ticker = setInterval(showQueue, 1000);
    if (!pause && ticker) {
      clearInterval(ticker);
      ticker = null;
    }
  };
  showQueue();
  const stopQueueLine = onQueueChange(() => {
    // Stop once this home screen has been replaced (a new one, or signed out).
    if (current !== screen) {
      if (ticker) clearInterval(ticker);
      return stopQueueLine();
    }
    showQueue();
    const n = pendingCount();
    if (n < wasPending) void screen.reload();
    wasPending = n;
  });

  /** Hands the screen to scanning or lookup; coming back builds a fresh home. */
  const leave = (open: () => void) => {
    screen.stop();
    current = null;
    if (ticker) clearInterval(ticker);
    open();
  };

  const screen = collectionScreen(root, {
    userId: session.user.id,
    isDemo: settings?.account_type === 'demo',
    next,
    loaded: (lib) => {
      clearTimeout(slowLoad);
      saveCollection(session.user.id, lib);
    },
    failed: () => {
      clearTimeout(slowLoad);
      const box = h('div', { class: 'actions' }, h('button', { class: 'btn btn--block', type: 'button', onclick: () => void begin() }, 'Try again'));
      void savedCollection(session.user.id).then((s) => s && box.prepend(h('p', {}, 'Check comics still works, from the copy saved on this phone.'), shopButton()));
      return box;
    },
    settings: (lib, changed) =>
      settingsPage({
        lib,
        userId: session.user.id,
        email: session.user.email ?? '',
        theme,
        isDemo: settings?.account_type === 'demo',
        changed: async (t) => {
          if (t) theme = t;
          await changed();
        },
      }),
    top: (lib) => {
      return [
        ...appHeader(lib),
        // Settings is about the account, and stats are a report: no Add comics there.
        ['#/settings', '#/stats', '#/wanted', '#/duplicates'].includes(location.hash)
          ? ''
          : h(
              'div',
              { class: 'actions' },
              h(
                'div',
                { class: 'home-buttons' },
                h(
                  'button',
                  {
                    class: 'btn btn--primary btn--block btn--big',
                    type: 'button',
                    onclick: () =>
                      addSheet({
                        scan: () => leave(() => void scanScreen(root, goHome)),
                        photo: () => leave(() => void photoScanScreen(root, goHome)),
                        type: () => leave(() => lookupScreen(root, goHome)),
                        hand: () => screen.addByHand(),
                      }),
                  },
                  'Add comics',
                ),
                shopButton(),
              ),
              queueLine,
            ),
      ];
    },
  });
  current = screen;
}

/** How long to wait for the sign-in check before offering the saved collection. */
const SIGN_IN_PATIENCE = 6000;

/** Works out who is signed in and shows their home, Shop mode, or the sign-in page. */
async function begin() {
  const saved = savedUser();
  const check = supabase!.auth.getSession();
  const slow = new Promise<'slow'>((resolve) => setTimeout(() => resolve('slow'), SIGN_IN_PATIENCE));
  const answer = saved ? await Promise.race([check, slow]) : await check;
  if (answer !== 'slow' && answer.data.session) return home(answer.data.session);
  // Not signed out, just out of reach: an expired sign-in can't be renewed without a signal.
  const outOfReach = answer === 'slow' || (answer.error && isAuthRetryableFetchError(answer.error)) || !navigator.onLine;
  if (saved && outOfReach) return isShop(location.hash) ? openShop(saved) : offlineScreen(saved);
  signIn();
}

async function start() {
  forwardOldAddress();
  // The last color setting, until the account's own loads.
  try {
    applyTheme((localStorage.getItem('inkbin.theme') as Theme | null) ?? 'device');
  } catch {
    /* private browsing */
  }
  if (!supabase) return notConfigured();

  await begin();

  supabase.auth.onAuthStateChange((event, session) => {
    if (event === 'SIGNED_OUT') {
      stopQueue();
      closeShop?.();
      closeShop = null;
      stopTrip();
      demo = false;
      current?.stop();
      current = null;
      shownUser = null;
      clearTimeout(slowLoad);
      signIn(takeEndedMessage());
    }
    // Coming back to the app reports a sign-in too. For the same account that must not take
    // the screen away from Shop mode or a scan; only the offline page has something new to show.
    const waiting = !current && !closeShop && root.querySelector('.signin');
    if (session && (event === 'SIGNED_IN' || event === 'TOKEN_REFRESHED') && (session.user.id !== shownUser || waiting)) void home(session);
  });
}

void start();
