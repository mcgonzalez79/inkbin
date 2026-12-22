// lookup: find a comic in Metron, then Comic Vine, save it to series and issues, and return it.
//
// POST with the signed-in user's token (supabase.functions.invoke('lookup', { body })).
// Body: { series, issue, run?, year?, publisher? } | { q: "hulk 181" } | { upc } | { find: "hulk" } | { browse: { source, id, page? } } | { pick: { source, id, upc? } }
// Or { covers: [issue ids] }: copies the covers of comics the caller has saved or wants, a few per call.
// Answers { status: 'covers', done: [issue ids] }.
// Answers 200 with { status: 'match' | 'choices' | 'series' | 'issues' | 'none' | 'rate_limited' | 'demo_limit' | 'error', ... }.
//
// Secrets (Supabase, Edge Functions, Secrets): METRON_USERNAME, METRON_PASSWORD,
// COMICVINE_API_KEY, and optionally COMICVINE_ENABLED=false and DEMO_DAILY_LOOKUPS.

import { createClient } from 'npm:@supabase/supabase-js@2';
import { comicVineProvider } from './comicvine.ts';
import { comicVineEnabled, lookup } from './lookup.ts';
import { metronProvider } from './metron.ts';
import { copyCovers, makeFetcher, saveIssue } from './store.ts';
import { DemoLimit } from './types.ts';
import type { LookupRequest } from './types.ts';

const env = (name: string) => Deno.env.get(name)?.trim() || undefined;

const cors = {
  'Access-Control-Allow-Origin': '*',
  'Access-Control-Allow-Headers': 'authorization, x-client-info, apikey, content-type',
  'Access-Control-Allow-Methods': 'POST, OPTIONS',
};

const json = (body: unknown, status = 200) =>
  new Response(JSON.stringify(body), { status, headers: { ...cors, 'Content-Type': 'application/json' } });

Deno.serve(async (request) => {
  if (request.method === 'OPTIONS') return new Response('ok', { headers: cors });
  if (request.method !== 'POST') return json({ status: 'error', message: 'Use POST.' }, 405);

  // Projects on the newer API keys get SUPABASE_SECRET_KEYS ({"default": "sb_secret_..."}).
  let serviceKey = env('SUPABASE_SERVICE_ROLE_KEY');
  if (!serviceKey) {
    try {
      serviceKey = JSON.parse(env('SUPABASE_SECRET_KEYS') ?? '{}').default;
    } catch {
      serviceKey = undefined;
    }
  }
  const url = env('SUPABASE_URL');
  if (!url || !serviceKey) return json({ status: 'error', message: 'The function is missing its Supabase settings.' }, 500);
  const db = createClient(url, serviceKey, { auth: { persistSession: false, autoRefreshToken: false } });

  // Signed-in users only.
  const token = request.headers.get('Authorization')?.replace(/^Bearer\s+/i, '');
  const { data: auth } = token ? await db.auth.getUser(token) : { data: { user: null } };
  if (!auth.user) return json({ status: 'error', message: 'Sign in first.' }, 401);
  const userId = auth.user.id;

  let body: LookupRequest & { covers?: unknown };
  try {
    body = await request.json();
  } catch {
    return json({ status: 'error', message: 'Send the search as JSON.' }, 400);
  }

  // Not a lookup: nothing here asks Metron's or Comic Vine's API, so no limits apply.
  if (Array.isArray(body.covers)) {
    try {
      return json({ status: 'covers', done: await copyCovers(db, userId, body.covers) });
    } catch (e) {
      console.error('copying covers failed', e);
      return json({ status: 'error', message: 'Could not copy the covers.' });
    }
  }

  // The demo account gets a daily cap on lookups that reach Metron or Comic Vine.
  const { data: settings } = await db.from('user_settings').select('account_type').eq('user_id', userId).maybeSingle();
  const isDemo = settings?.account_type === 'demo';
  const cap = Number(env('DEMO_DAILY_LOOKUPS') ?? 25);
  let counted = false;
  const beforeNetwork = async () => {
    if (!isDemo || counted) return;
    counted = true;
    const { data: ok } = await db.rpc('count_new_lookup', { p_user: userId, p_cap: cap });
    if (!ok) throw new DemoLimit();
  };

  const metronUser = env('METRON_USERNAME');
  const metronPass = env('METRON_PASSWORD');
  const cvKey = env('COMICVINE_API_KEY');

  const result = await lookup(body, {
    metron:
      metronUser && metronPass
        ? metronProvider(makeFetcher({ db, source: 'metron', beforeNetwork }), metronUser, metronPass)
        : null,
    comicvine: comicVineEnabled(env('COMICVINE_ENABLED'), cvKey)
      ? comicVineProvider(makeFetcher({ db, source: 'comicvine', beforeNetwork }), cvKey!)
      : null,
    save: (detail) => saveIssue(db, detail),
  });
  return json(result);
});
