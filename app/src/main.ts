import '@fontsource/barlow-condensed/600.css';
import '@fontsource/barlow-condensed/800.css';
import '@fontsource/atkinson-hyperlegible/400.css';
import '@fontsource/atkinson-hyperlegible/700.css';
import './styles.css';

import type { Session } from '@supabase/supabase-js';
import { asset, h } from './dom';
import { supabase } from './supabase';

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
        h('p', {}, 'Set VITE_SUPABASE_URL and VITE_SUPABASE_ANON_KEY, as described in docs/SETUP.md, then rebuild.'),
      ),
    ),
  );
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
        const { error: err } = await supabase!.auth.signInWithPassword({ email: email.value.trim(), password: password.value });
        submit.disabled = false;
        if (err) {
          error.textContent = 'That email and password did not match an account.';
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

const ERAS: Array<[string, string]> = [
  ['Golden, before 1956', 'var(--era-golden)'],
  ['Silver, before 1970', 'var(--era-silver)'],
  ['Bronze, before 1985', 'var(--era-bronze)'],
  ['Modern', 'var(--era-modern)'],
];

async function home(session: Session) {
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

  const { count: copyCount } = await supabase!.from('copies').select('id', { count: 'exact', head: true });
  const { count: seriesCount } = await supabase!.from('user_series').select('series_id', { count: 'exact', head: true });
  const comics = copyCount ?? 0;
  const series = seriesCount ?? 0;

  const plural = (n: number, word: string) => `${n} ${word}${n === 1 ? '' : 's'}`;

  show(
    settings?.account_type === 'demo' ? h('div', { class: 'demo-banner' }, 'Demo account. Changes are reset.') : '',
    h(
      'header',
      { class: 'header' },
      h('div', {}, lockup('small'), h('p', { class: 'count' }, `${plural(comics, 'comic')} in ${series} series`)),
      h(
        'div',
        { class: 'header-side' },
        h('div', { class: 'sticker' }, '$0', h('small', {}, 'estimated value')),
        h('button', { class: 'btn', type: 'button', onclick: () => supabase!.auth.signOut() }, 'Sign out'),
      ),
    ),
    h(
      'main',
      {},
      h(
        'div',
        { class: 'actions' },
        h('button', { class: 'btn btn--primary btn--block', type: 'button', disabled: true, title: 'Coming in the barcode scanning milestone' }, 'Add comics'),
      ),
      h(
        'section',
        { class: 'section', 'aria-labelledby': 'longbox-heading' },
        h('h2', { id: 'longbox-heading' }, 'Long box'),
        h(
          'div',
          { class: 'longbox longbox--empty' },
          h('p', { class: 'muted' }, 'Your long box is empty. Scanned comics will stand here as spines, one per series.'),
        ),
        h(
          'p',
          { class: 'legend' },
          'Wider spines mean more comics.',
          ...ERAS.map(([label, color]) => h('span', {}, h('i', { style: `background:${color}` }), label)),
        ),
      ),
    ),
  );
}

async function start() {
  if (!supabase) return notConfigured();

  const render = (session: Session | null) => (session ? home(session) : signIn());

  const { data } = await supabase.auth.getSession();
  await render(data.session);

  supabase.auth.onAuthStateChange((event, session) => {
    if (event === 'SIGNED_IN' || event === 'SIGNED_OUT') void render(session);
  });
}

void start();
