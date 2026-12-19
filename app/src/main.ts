import '@fontsource/barlow-condensed/600.css';
import '@fontsource/barlow-condensed/800.css';
import '@fontsource/barlow-condensed/800-italic.css';
import '@fontsource/atkinson-hyperlegible/400.css';
import '@fontsource/atkinson-hyperlegible/700.css';
import './styles.css';

import type { Session } from '@supabase/supabase-js';
import { asset, h } from './dom';
import { lookupScreen } from './lookup';
import { photoScanScreen } from './photoscan';
import { onQueueChange, pendingCount, startQueue, stopQueue } from './queue';
import { scanScreen } from './scan';
import { collectionScreen } from './home';
import { money, plural } from './model';
import { configProblem, supabase, supabaseUrl } from './supabase';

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
    option('Barcode photo', 'One photo of 6 to 8 comics laid flat', go.photo),
    option('Type and tap', 'Search by title and issue, then tap the cover', go.type),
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

async function home(session: Session) {
  startQueue(session.user.id);
  current?.stop();
  const goHome = () => void home(session);
  const { data: settings } = await supabase!
    .from('user_settings')
    .select('account_type, theme')
    .eq('user_id', session.user.id)
    .maybeSingle();

  if (settings?.theme === 'light' || settings?.theme === 'dark') {
    document.documentElement.dataset.theme = settings.theme;
  } else {
    delete document.documentElement.dataset.theme;
  }

  // Barcodes still being looked up in the background. Reload the box as they land.
  const queueLine = h('p', { class: 'muted queue-line', 'aria-live': 'polite' });
  let wasPending = pendingCount();
  const showQueue = () => {
    const n = pendingCount();
    queueLine.textContent = n ? `${plural(n, 'barcode')} still to look up. They finish in the background.` : '';
    queueLine.hidden = n === 0;
  };
  showQueue();
  const stopQueueLine = onQueueChange(() => {
    if (!queueLine.isConnected) return stopQueueLine();
    showQueue();
    const n = pendingCount();
    if (n < wasPending) void screen.reload();
    wasPending = n;
  });

  const screen = collectionScreen(root, {
    userId: session.user.id,
    top: (lib) => {
      const total = lib.comics.reduce((s, c) => s + c.value, 0);
      return [
        settings?.account_type === 'demo' ? h('div', { class: 'demo-banner' }, 'Demo account. Changes are reset.') : '',
        h(
          'header',
          { class: 'header' },
          h(
            'div',
            {},
            h('a', { href: '#/', class: 'home-link', 'aria-label': 'Inkbin home' }, lockup('small')),
            h(
              'p',
              { class: 'count' },
              lib.comics.length
                ? `${plural(lib.comics.length, 'comic')} in ${lib.series.length} series`
                : 'Your box is empty. Add your first comics.',
            ),
          ),
          h(
            'div',
            { class: 'header-side' },
            h('div', { class: 'sticker' }, money(total), h('small', {}, 'estimated value')),
            h('button', { class: 'btn btn--small', type: 'button', onclick: () => supabase!.auth.signOut() }, 'Sign out'),
          ),
        ),
        h(
          'div',
          { class: 'actions' },
          h(
            'button',
            {
              class: 'btn btn--primary btn--block btn--big',
              type: 'button',
              onclick: () =>
                addSheet({
                  scan: () => void scanScreen(root, goHome),
                  photo: () => void photoScanScreen(root, goHome),
                  type: () => lookupScreen(root, goHome),
                  hand: () => screen.addByHand(),
                }),
            },
            'Add comics',
          ),
          queueLine,
        ),
      ];
    },
  });
  current = screen;
}

async function start() {
  if (!supabase) return notConfigured();

  const render = (session: Session | null) => (session ? home(session) : signIn());

  const { data } = await supabase.auth.getSession();
  await render(data.session);

  supabase.auth.onAuthStateChange((event, session) => {
    if (event === 'SIGNED_OUT') {
      stopQueue();
      current?.stop();
      current = null;
    }
    if (event === 'SIGNED_IN' || event === 'SIGNED_OUT') void render(session);
  });
}

void start();
