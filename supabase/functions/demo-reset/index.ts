// demo-reset: wipes the demo account and loads the sample collection again.
//
// Called by the owner from Settings (signed in, account type owner), or by the nightly
// GitHub workflow with the DEMO_RESET_KEY secret in an x-demo-reset-key header.
//
// The work is split into steps so no call runs long, and so the first reset, which looks
// every sample comic up in Metron, can wait out Metron's rate limit between calls:
//   POST { step: 'start' }            wipe every demo account, make the sample boxes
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

  // The owner, or the nightly job.
  const resetKey = env('DEMO_RESET_KEY');
  const givenKey = request.headers.get('x-demo-reset-key');
  if (!(resetKey && givenKey && givenKey === resetKey)) {
    const token = request.headers.get('Authorization')?.replace(/^Bearer\s+/i, '');
    const { data: auth } = token ? await db.auth.getUser(token) : { data: { user: null } };
    if (!auth.user) return fail('Sign in first.', 401);
    const { data: me } = await db.from('user_settings').select('account_type').eq('user_id', auth.user.id).maybeSingle();
    if (me?.account_type !== 'owner') return fail('Only the owner can reset the demo account.', 403);
  }

  let body: { step?: string; from?: number };
  try {
    body = await request.json();
  } catch {
    return fail('Send the step as JSON.', 400);
  }

  const { data: demos, error: demoError } = await db.from('user_settings').select('user_id').eq('account_type', 'demo');
  if (demoError) return fail(`Could not find the demo account: ${demoError.message}`);
  const demoIds = (demos ?? []).map((d) => d.user_id as string);
  if (!demoIds.length) return fail('There is no demo account. Mark one with account_type = \u2018demo\u2019 (docs/SETUP.md, section 2).');

  const total = SAMPLE_COMICS.length;
  try {
    if (body.step === 'start') {
      for (const id of demoIds) await wipe(db, id);
      return json({ ok: true, next: 0, total, done: false, skipped: [] });
    }
    if (body.step === 'seed') {
      const from = Math.max(0, Math.min(total, Math.floor(Number(body.from) || 0)));
      return json(await seed(db, demoIds, from));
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

  const { data: inbox } = await db.from('boxes').select('id').eq('user_id', userId).eq('type', 'inbox_bin').maybeSingle();
  if (!inbox) throw new Error('The demo account has no inbox bin.');
  const rows = SAMPLE_BOXES.map((b, i) => ({ user_id: userId, name: b.name, type: b.type, location: b.location, sort_order: i + 1 }));
  const { error: boxError } = await db.from('boxes').insert(rows);
  if (boxError) throw new Error(`Could not make the sample boxes: ${boxError.message}`);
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

async function seed(db: SupabaseClient, demoIds: string[], from: number) {
  const started = Date.now();
  const now = new Date();
  const total = SAMPLE_COMICS.length;
  const ask = lookupWith(db);
  const deps = { fromDatabase: (s: SampleSeries, issue: string) => fromDatabase(db, s, issue), lookup: ask };
  const boxesFor = new Map<string, Awaited<ReturnType<typeof boxIds>>>();
  for (const id of demoIds) boxesFor.set(id, await boxIds(db, id));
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
    for (const userId of demoIds) {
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
      });
      if (error) throw new Error(`Could not add ${sampleLabel(c)}: ${error.message}`);
      const { error: followError } = await db
        .from('user_series')
        .upsert(
          { user_id: userId, series_id: found.seriesId, collecting_goal: s.goal, featured: !!s.featured },
          { onConflict: 'user_id,series_id' },
        );
      if (followError) throw new Error(`Could not add ${s.title} to the demo list: ${followError.message}`);
    }
  }

  if (i < total) return { ok: true, next: i, total, done: false, skipped };
  await finish(db, demoIds, boxesFor, now);
  return { ok: true, next: total, total, done: true, skipped };
}

/** The comic no database knows, and the hand-picked wants. */
async function finish(
  db: SupabaseClient,
  demoIds: string[],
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
  for (const userId of demoIds) {
    const box = boxesFor.get(userId)!;
    const manual = SAMPLE_MANUAL.map((m, j) => ({
      user_id: userId,
      manual_details: m.details,
      box_id: box(m.box),
      year_source: m.unverifiedYear ? 'unverified' : 'owner',
      needs_review: m.needsReview,
      found_in_database: false,
      added_at: new Date(now.getTime() - m.daysAgo * 86_400_000 + (SAMPLE_COMICS.length + j) * 60_000).toISOString(),
    }));
    if (manual.length) {
      const { error } = await db.from('copies').insert(manual);
      if (error) throw new Error(`Could not add the typed sample comic: ${error.message}`);
    }
    if (wants.length) {
      const { error } = await db.from('wanted_comics').insert(wants.map((w) => ({ ...w, user_id: userId })));
      if (error) throw new Error(`Could not add the sample wanted list: ${error.message}`);
    }
  }
}
