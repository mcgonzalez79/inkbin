// demo-reset: loads the sample collection into an account.
//
// Who can call it, and what it does:
// - The demo account, for itself (Settings > Reset demo): wipes the account, then loads the sample.
// - Any other signed-in account, for itself (Load sample comics on an empty home screen): adds the
//   sample next to whatever is there. Every sample row is marked sample = true, so Settings >
//   Remove sample comics (remove_my_sample_data) can take it away without touching the owner's comics.
// - The nightly GitHub workflow, with the DEMO_RESET_KEY secret in an x-demo-reset-key header:
//   resets every demo account.
//
// The work is split into steps so no call runs long, and so the first load, which looks every
// sample comic up in Metron, can wait out Metron's rate limit between calls:
//   POST { step: 'start' }            clear (demo) or check (others), and make the sample boxes
//   POST { step: 'seed', from: n }    add sample comics from n on, until time runs short
// Each answers { ok: true, next, total, done, waitSeconds?, message?, skipped }. Call
// 'seed' with from: next until done is true, waiting waitSeconds first when it is given.
// Errors answer { ok: false, message }.
//
// Secrets: the lookup's (METRON_USERNAME, METRON_PASSWORD, COMICVINE_API_KEY, COMICVINE_ENABLED),
// and optionally DEMO_RESET_KEY for the nightly reset.

import { createClient } from 'npm:@supabase/supabase-js@2';
import type { SupabaseClient } from 'npm:@supabase/supabase-js@2';
import { comicVineProvider } from '../lookup/comicvine.ts';
import { comicVineEnabled, lookup } from '../lookup/lookup.ts';
import { metronProvider } from '../lookup/metron.ts';
import { titleMatches } from '../lookup/query.ts';
import { makeFetcher, saveIssue } from '../lookup/store.ts';
import type { LookupRequest } from '../lookup/types.ts';
import { SAMPLE_BOXES, SAMPLE_COMICS, SAMPLE_MANUAL, SAMPLE_SERIES, SAMPLE_WANTS, sampleLabel } from './sample.ts';
import type { SampleSeries } from './sample.ts';
import { addedAt, resolve } from './seed.ts';

const env = (name: string) => Deno.env.get(name)?.trim() || undefined;

const cors = {
  'Access-Control-Allow-Origin': '*',
  'Access-Control-Allow-Headers': 'authorization, x-client-info, apikey, content-type, x-demo-reset-key',
  'Access-Control-Allow-Methods': 'POST, OPTIONS',
};

const json = (body: unknown, status = 200) =>
  new Response(JSON.stringify(body), { status, headers: { ...cors, 'Content-Type': 'application/json' } });
const fail = (message: string, status = 200) => json({ ok: false, message }, status);

/** Stop starting new comics after this long, so a call never comes near the function's time limit. */
const BUDGET_MS = 25_000;

Deno.serve(async (request) => {
  if (request.method === 'OPTIONS') return new Response('ok', { headers: cors });
  if (request.method !== 'POST') return fail('Use POST.', 405);

  let serviceKey = env('SUPABASE_SERVICE_ROLE_KEY');
  if (!serviceKey) {
    try {
      serviceKey = JSON.parse(env('SUPABASE_SECRET_KEYS') ?? '{}').default;
    } catch {
      serviceKey = undefined;
    }
  }
  const url = env('SUPABASE_URL');
  if (!url || !serviceKey) return fail('The function is missing its Supabase settings.', 500);
  const db = createClient(url, serviceKey, { auth: { persistSession: false, autoRefreshToken: false } });

  let body: { step?: string; from?: number };
  try {
    body = await request.json();
  } catch {
    return fail('Send the step as JSON.', 400);
  }

  // Whose account: every demo account for the nightly job, else the caller's own.
  let targets: string[];
  let isDemo: boolean;
  const resetKey = env('DEMO_RESET_KEY');
  const givenKey = request.headers.get('x-demo-reset-key');
  if (resetKey && givenKey && givenKey === resetKey) {
    const { data: demos, error } = await db.from('user_settings').select('user_id').eq('account_type', 'demo');
    if (error) return fail(`Could not find the demo account: ${error.message}`);
    targets = (demos ?? []).map((d) => d.user_id as string);
    if (!targets.length) return fail('There is no demo account. Mark one with account_type = \u2018demo\u2019 (docs/SETUP.md, section 2).');
    isDemo = true;
  } else {
    const token = request.headers.get('Authorization')?.replace(/^Bearer\s+/i, '');
    const { data: auth } = token ? await db.auth.getUser(token) : { data: { user: null } };
    if (!auth.user) return fail('Sign in first.', 401);
    const { data: me } = await db.from('user_settings').select('account_type').eq('user_id', auth.user.id).maybeSingle();
    targets = [auth.user.id];
    isDemo = me?.account_type === 'demo';
  }

  const total = SAMPLE_COMICS.length;
  try {
    if (body.step === 'start') {
      for (const id of targets) {
        if (isDemo) await wipe(db, id);
        else {
          const { count, error } = await db.from('copies').select('id', { count: 'exact', head: true }).eq('user_id', id).eq('sample', true);
          if (error) throw new Error(`Could not check for sample comics: ${error.message}. Has the milestone 9 migration been run?`);
          if (count) return fail('The sample comics are already in your collection. Remove them in Settings first to load them again.');
        }
        await makeBoxes(db, id);
      }
      return json({ ok: true, next: 0, total, done: false, skipped: [] });
    }
    if (body.step === 'seed') {
      const from = Math.max(0, Math.min(total, Math.floor(Number(body.from) || 0)));
      return json(await seed(db, targets, from));
    }
    return fail('Unknown step. Send { step: "start" } first, then { step: "seed", from: 0 }.', 400);
  } catch (e) {
    console.error('demo reset failed', e);
    return fail(e instanceof Error ? e.message : 'The reset failed.');
  }
});

async function wipe(db: SupabaseClient, userId: string) {
  // Own photos first: the database function can't reach storage.
  for (;;) {
    const { data: files } = await db.storage.from('photos').list(userId, { limit: 100 });
    const paths = (files ?? []).filter((f) => f.name).map((f) => `${userId}/${f.name}`);
    if (!paths.length) break;
    const { error } = await db.storage.from('photos').remove(paths);
    if (error) throw new Error(`Could not remove the demo account\u2019s photos: ${error.message}`);
  }
  const { error } = await db.rpc('wipe_user_data', { p_user: userId, p_settings: true });
  if (error) throw new Error(`Could not clear the demo account: ${error.message}. Has the milestone 9 migration been run?`);
}

/** The sample boxes, after the account's own. A box with the same name is used as it is. */
async function makeBoxes(db: SupabaseClient, userId: string) {
  const { data: have } = await db.from('boxes').select('name, sort_order').eq('user_id', userId);
  const names = new Set((have ?? []).map((b) => String(b.name).toLowerCase()));
  const last = Math.max(0, ...(have ?? []).map((b) => Number(b.sort_order) || 0));
  const rows = SAMPLE_BOXES.filter((b) => !names.has(b.name.toLowerCase())).map((b, i) => ({
    user_id: userId,
    name: b.name,
    type: b.type,
    location: b.location,
    sort_order: last + i + 1,
    sample: true,
  }));
  if (!rows.length) return;
  const { error } = await db.from('boxes').insert(rows);
  if (error) throw new Error(`Could not make the sample boxes: ${error.message}`);
}

/** The issue already in the shared tables: this run of the title, main cover, first printing. */
async function fromDatabase(db: SupabaseClient, s: SampleSeries, issue: string) {
  const { data: series } = await db
    .from('series')
    .select('id, title')
    .eq('start_year', s.run)
    .ilike('title', `%${s.title.replace(/[%_\\]/g, '')}%`);
  const ids = (series ?? []).filter((r) => titleMatches(r.title, s.title)).map((r) => r.id as number);
  if (!ids.length) return null;
  const { data } = await db
    .from('issues')
    .select('id, series_id')
    .in('series_id', ids)
    .eq('issue_number', issue)
    .is('variant', null)
    .eq('printing', 1)
    .order('id')
    .limit(1);
  const row = data?.[0];
  return row ? { issueId: row.id as number, seriesId: row.series_id as number } : null;
}

function lookupWith(db: SupabaseClient) {
  const metronUser = env('METRON_USERNAME');
  const metronPass = env('METRON_PASSWORD');
  const cvKey = env('COMICVINE_API_KEY');
  const deps = {
    metron: metronUser && metronPass ? metronProvider(makeFetcher({ db, source: 'metron' }), metronUser, metronPass) : null,
    comicvine: comicVineEnabled(env('COMICVINE_ENABLED'), cvKey) ? comicVineProvider(makeFetcher({ db, source: 'comicvine' }), cvKey!) : null,
    save: (detail: Parameters<typeof saveIssue>[1]) => saveIssue(db, detail),
  };
  return (req: LookupRequest) => lookup(req, deps);
}

async function boxIds(db: SupabaseClient, userId: string) {
  const { data } = await db.from('boxes').select('id, name, type').eq('user_id', userId);
  const byName = new Map<string, number>();
  let inbox: number | null = null;
  for (const b of data ?? []) {
    if (b.type === 'inbox_bin') inbox = b.id;
    else byName.set(String(b.name).toLowerCase(), b.id);
  }
  return (name: string | null) => (name ? byName.get(name.toLowerCase()) ?? inbox : inbox);
}

async function seed(db: SupabaseClient, targets: string[], from: number) {
  const started = Date.now();
  const now = new Date();
  const total = SAMPLE_COMICS.length;
  const ask = lookupWith(db);
  const deps = { fromDatabase: (s: SampleSeries, issue: string) => fromDatabase(db, s, issue), lookup: ask };
  const boxesFor = new Map<string, Awaited<ReturnType<typeof boxIds>>>();
  for (const id of targets) boxesFor.set(id, await boxIds(db, id));
  const skipped: string[] = [];

  let i = from;
  for (; i < total; i++) {
    if (Date.now() - started > BUDGET_MS) break;
    const c = SAMPLE_COMICS[i];
    const s = SAMPLE_SERIES.find((x) => x.key === c.series)!;
    const found = await resolve(c, s, deps);
    if (found.status === 'wait') {
      return { ok: true, next: i, total, done: false, waitSeconds: found.seconds, message: found.message, skipped };
    }
    if (found.status === 'error') throw new Error(found.message);
    if (found.status === 'missing') {
      skipped.push(sampleLabel(c));
      continue;
    }
    for (const userId of targets) {
      const box = boxesFor.get(userId)!;
      const value = c.value ?? null;
      const { error } = await db.from('copies').insert({
        user_id: userId,
        issue_id: found.issueId,
        box_id: box(c.box),
        photo_source: 'stock_cover',
        condition: c.condition ?? null,
        condition_source: c.condition ? 'owner' : null,
        estimated_value: value,
        value_source: value === null ? null : 'owner',
        value_updated_at: value === null ? null : now.toISOString(),
        year_source: c.unverifiedYear ? 'unverified' : 'database',
        needs_review: !!c.needsReview,
        found_in_database: true,
        notes: c.notes ?? null,
        added_at: addedAt(c, i, now),
        sample: true,
      });
      if (error) throw new Error(`Could not add ${sampleLabel(c)}: ${error.message}`);
      const { error: followError } = await db
        .from('user_series')
        .upsert(
          { user_id: userId, series_id: found.seriesId, collecting_goal: s.goal, featured: !!s.featured },
          // A goal the owner already set stays.
          { onConflict: 'user_id,series_id', ignoreDuplicates: true },
        );
      if (followError) throw new Error(`Could not add ${s.title} to the demo list: ${followError.message}`);
    }
  }

  if (i < total) return { ok: true, next: i, total, done: false, skipped };
  await finish(db, targets, boxesFor, now);
  return { ok: true, next: total, total, done: true, skipped };
}

/** The comic no database knows, and the hand-picked wants. */
async function finish(
  db: SupabaseClient,
  targets: string[],
  boxesFor: Map<string, (name: string | null) => number | null>,
  now: Date,
) {
  const wants: Array<Record<string, unknown>> = [];
  for (const w of SAMPLE_WANTS) {
    const s = SAMPLE_SERIES.find((x) => x.key === w.series)!;
    const owned = SAMPLE_COMICS.find((c) => c.series === w.series)!;
    const have = await fromDatabase(db, s, owned.issue);
    if (!have) continue;
    const { data: series } = await db.from('series').select('title, run').eq('id', have.seriesId).single();
    wants.push({
      series_key: `s:${have.seriesId}`,
      series_id: have.seriesId,
      title: series?.title ?? s.title,
      run: series?.run ?? String(s.run),
      issue: w.issue,
      variant: '',
      note: w.note ?? null,
    });
  }
  for (const userId of targets) {
    const box = boxesFor.get(userId)!;
    const manual = SAMPLE_MANUAL.map((m, j) => ({
      user_id: userId,
      manual_details: m.details,
      box_id: box(m.box),
      year_source: m.unverifiedYear ? 'unverified' : 'owner',
      needs_review: m.needsReview,
      found_in_database: false,
      added_at: new Date(now.getTime() - m.daysAgo * 86_400_000 + (SAMPLE_COMICS.length + j) * 60_000).toISOString(),
      sample: true,
    }));
    if (manual.length) {
      const { error } = await db.from('copies').insert(manual);
      if (error) throw new Error(`Could not add the typed sample comic: ${error.message}`);
      const { error: goalError } = await db.from('user_manual_series').upsert(
        // The app's key for a typed series: name and run, lower-cased.
        SAMPLE_MANUAL.map((m) => ({ user_id: userId, key: `${m.details.series}|${m.details.run ?? ''}`.toLowerCase(), collecting_goal: m.goal })),
        { onConflict: 'user_id,key', ignoreDuplicates: true },
      );
      if (goalError) throw new Error(`Could not set the typed sample comic\u2019s goal: ${goalError.message}`);
    }
    if (wants.length) {
      const { error } = await db
        .from('wanted_comics')
        .upsert(wants.map((w) => ({ ...w, user_id: userId, sample: true })), { onConflict: 'user_id,series_key,issue,variant', ignoreDuplicates: true });
      if (error) throw new Error(`Could not add the sample wanted list: ${error.message}`);
    }
  }
}
