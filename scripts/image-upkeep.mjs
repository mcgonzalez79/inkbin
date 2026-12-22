// Looks after the pictures in Supabase storage. Run by the "Image upkeep" workflow
// (.github/workflows/image-upkeep.yml), or by hand:
//
//   npm run images -- [shrink] [clean] [--apply]
//
//   shrink   makes small copies of covers and photos stored before milestone 10.7, points the
//            database at them, and only then removes the big ones
//   clean    removes photos no comic uses (after a day), and covers of comics nobody owns or
//            wants (after 30 days; one is copied again when somebody adds the comic)
//
// Without --apply it is a dry run: it does everything except upload, save or delete. It
// prints totals, never names or paths, because the logs of a public repository are public.
//
// Needs SUPABASE_PROJECT_REF, and SUPABASE_ACCESS_TOKEN (to ask Supabase for the project's
// secret key) or SUPABASE_SECRET_KEY.

import { appendFileSync } from 'node:fs';
import { pathToFileURL } from 'node:url';
import sharp from 'sharp';
import { CACHE_SECONDS, fitWithin, hasTwoSizes, LARGE_TARGET, photoFiles, photoNames, QUALITIES, SMALL_TARGET } from '../app/src/photo.ts';

/** The same ending as COVER_SUFFIX in supabase/functions/lookup/store.ts. */
const COVER_SUFFIX = '-400.webp';
const DAY = 86_400_000;
const PHOTO_DAYS = 1;
const COVER_DAYS = 30;

/** One size of a picture, as WebP. */
export async function shrink(bytes, target) {
  // rotate() turns the picture the way the camera was held, before that note is dropped.
  const { data, info } = await sharp(bytes).rotate().toColourspace('srgb').raw().toBuffer({ resolveWithObject: true });
  const size = fitWithin(info, target.box);
  for (const q of QUALITIES) {
    const out = await sharp(data, { raw: { width: info.width, height: info.height, channels: info.channels } })
      .resize(size)
      .webp({ quality: Math.round(q * 100) })
      .toBuffer();
    if (out.length <= target.limit || q === QUALITIES.at(-1)) return { bytes: out, ...size };
  }
}

const total = (files) => ({ files: files.length, bytes: files.reduce((n, f) => n + f.size, 0) });

/**
 * Does the work. store reads and writes storage and the database (supabaseStore below).
 * Answers a report with counts only.
 */
export async function upkeep(store, { shrink: doShrink = true, clean = true, apply = false, now = Date.now(), pause = 1000 } = {}) {
  const report = { apply, errors: [], covers: {}, photos: {} };
  const retry = async (what, work) => {
    for (let attempt = 1; ; attempt++) {
      try {
        return await work();
      } catch (e) {
        if (attempt === 3) {
          report.errors.push(`${what}: ${e.message}`);
          return undefined;
        }
        await new Promise((r) => setTimeout(r, pause * attempt));
      }
    }
  };

  // Files first, then what uses them: a file added in between is new, so it is never removed.
  const files = { covers: await store.list('covers'), photos: await store.list('photos') };
  const refs = await store.refs();
  report.covers.before = total(files.covers);
  report.photos.before = total(files.photos);
  const gone = { covers: new Set(), photos: new Set() };
  const added = { covers: [], photos: [] };
  const older = (f, days) => now - f.changed > days * DAY;

  if (clean) {
    // Photos no comic points at. With no comics at all something is more likely wrong than unused.
    const used = new Set(refs.photos.flatMap(photoFiles));
    const loose = files.photos.filter((f) => !used.has(f.path) && older(f, PHOTO_DAYS));
    if (loose.length && !refs.comics) report.errors.push('The database lists no comics, so no photos were removed.');
    else {
      const paths = loose.map((f) => f.path);
      if (!apply || (await retry('Removing unused photos', async () => (await store.remove('photos', paths), true)))) paths.forEach((p) => gone.photos.add(p));
    }

    const issueOf = new Map(refs.covers.map((c) => [c.path, c.id]));
    for (const f of files.covers) {
      const id = issueOf.get(f.path);
      // Left behind by a copy that didn't finish, or not owned or wanted by anyone.
      if (id === undefined ? !older(f, PHOTO_DAYS) : refs.usedIssues.has(id) || !older(f, COVER_DAYS)) continue;
      const removed =
        !apply ||
        (await retry(id === undefined ? 'Removing a leftover cover' : `Removing the unused cover of issue ${id}`, async () => {
          if (id !== undefined && !(await store.setCover(id, f.path, null))) return false; // changed meanwhile
          await store.remove('covers', [f.path]);
          return true;
        }));
      if (removed) gone.covers.add(f.path);
    }
    report.covers.unused = gone.covers.size;
    report.photos.unused = gone.photos.size;
  }

  if (doShrink) {
    /** Uploads a file and reads it back, so nothing old goes before the new one is known to be good. */
    const put = async (bucket, path, pic) => {
      await store.upload(bucket, path, pic.bytes);
      const back = await store.download(bucket, path);
      const meta = await sharp(back).metadata();
      if (back.length !== pic.bytes.length || meta.width !== pic.width || meta.height !== pic.height) throw new Error('the new file did not read back right');
    };
    /** targets: [path, size] pairs. save points the database at the new file; false when it changed meanwhile. */
    const replace = async (bucket, old, targets, save) => {
      const original = await store.download(bucket, old);
      const made = [];
      for (const [path, target] of targets) made.push([path, await shrink(original, target)]);
      if (apply) {
        for (const [path, pic] of made) await put(bucket, path, pic);
        if (!(await save())) return false; // the unused new file goes with a later clean-up
        await store.remove(bucket, [old]);
      }
      gone[bucket].add(old);
      added[bucket].push(...made.map(([path, pic]) => ({ path, size: pic.bytes.length })));
      return true;
    };

    const stored = { covers: new Set(files.covers.map((f) => f.path)), photos: new Set(files.photos.map((f) => f.path)) };
    const count = { covers: 0, photos: 0, missing: 0 };
    for (const { id, path } of refs.covers) {
      if (path.endsWith(COVER_SUFFIX) || gone.covers.has(path)) continue;
      if (!stored.covers.has(path)) {
        // No file: forget it, so the app copies the cover again.
        count.missing++;
        if (apply) await retry(`Clearing the missing cover of issue ${id}`, () => store.setCover(id, path, null));
        continue;
      }
      const next = path.replace(/\.\w+$/, '') + COVER_SUFFIX;
      if (await retry(`Cover of issue ${id}`, () => replace('covers', path, [[next, SMALL_TARGET]], () => store.setCover(id, path, next)))) count.covers++;
    }
    let n = 0;
    for (const path of new Set(refs.photos)) {
      if (hasTwoSizes(path) || !stored.photos.has(path)) continue;
      n++;
      const names = photoNames(path.replace(/\.\w+$/, ''), 'webp');
      const targets = [[names.large, LARGE_TARGET], [names.small, SMALL_TARGET]];
      if (await retry(`Photo ${n}`, () => replace('photos', path, targets, () => store.setPhoto(path, names.small)))) count.photos++;
    }
    report.covers.shrunk = count.covers;
    report.covers.missing = count.missing;
    report.photos.shrunk = count.photos;
  }

  for (const bucket of ['covers', 'photos']) {
    // A second try after a half-finished run replaces a file that was already there.
    const fresh = new Set(added[bucket].map((f) => f.path));
    report[bucket].after = total([...files[bucket].filter((f) => !gone[bucket].has(f.path) && !fresh.has(f.path)), ...added[bucket]]);
  }
  return report;
}

const mb = (bytes) => (bytes >= 1048576 ? `${(bytes / 1048576).toFixed(1)} MB` : `${Math.round(bytes / 1024)} KB`);
const summary = ({ files, bytes }) => `${files} files, ${mb(bytes)}${files ? ` (${Math.round(bytes / files / 1024)} KB each)` : ''}`;

/** The report as Markdown, for the workflow's summary page. */
export function describe(r) {
  const row = (name, b) => `| ${name} | ${summary(b.before)} | ${summary(b.after)} | ${b.shrunk ?? '-'} | ${b.unused ?? '-'} |`;
  return [
    `## Image upkeep: ${r.apply ? 'done' : 'dry run, nothing was changed'}`,
    '',
    `| | Before | ${r.apply ? 'After' : 'Would be'} | Made small | Unused, removed |`,
    '| --- | --- | --- | --- | --- |',
    row('Stock covers', r.covers),
    row('Own photos', r.photos),
    ...(r.covers.missing ? ['', `${r.covers.missing} covers had no file; the app copies them again.`] : []),
    ...(r.errors.length ? ['', `### ${r.errors.length} problems (their old files were kept)`, '', ...r.errors.slice(0, 50).map((e) => `- ${e}`)] : []),
    ...(r.apply ? [] : ['', 'To do it, run the workflow again with **Make the changes** ticked.']),
    '',
  ].join('\n');
}

/** Storage and database access with the project's secret key. */
export function supabaseStore(db) {
  const check = ({ data, error }) => {
    if (error) throw new Error(error.message);
    return data;
  };
  const rows = async (table, columns) => {
    const all = [];
    for (;;) {
      const page = check(await db.from(table).select(columns).order('id').range(all.length, all.length + 999));
      // Until nothing comes back: a project can be set to answer fewer rows than asked for, and
      // a comic missed here would have its photo removed.
      if (!page.length) return all;
      all.push(...page);
    }
  };
  const list = async (bucket, folder = '') => {
    const found = [];
    for (let offset = 0; ; ) {
      const page = check(await db.storage.from(bucket).list(folder, { limit: 100, offset, sortBy: { column: 'name', order: 'asc' } }));
      if (!page.length) return found;
      for (const f of page) {
        const path = folder ? `${folder}/${f.name}` : f.name;
        if (f.id === null) found.push(...(await list(bucket, path)));
        else if (f.name !== '.emptyFolderPlaceholder') found.push({ path, size: f.metadata?.size ?? 0, changed: Math.max(Date.parse(f.created_at) || 0, Date.parse(f.updated_at) || 0) });
      }
      offset += page.length;
    }
  };
  return {
    list,
    refs: async () => {
      const [issues, copies, wants] = [await rows('issues', 'id, cover_path'), await rows('copies', 'id, issue_id, photo_path'), await rows('wanted_comics', 'id, issue_id')];
      return {
        comics: copies.length,
        covers: issues.filter((i) => i.cover_path).map((i) => ({ id: i.id, path: i.cover_path })),
        photos: copies.map((c) => c.photo_path).filter(Boolean),
        usedIssues: new Set([...copies, ...wants].map((r) => r.issue_id).filter(Boolean)),
      };
    },
    download: async (bucket, path) => Buffer.from(await check(await db.storage.from(bucket).download(path)).arrayBuffer()),
    upload: async (bucket, path, bytes) => void check(await db.storage.from(bucket).upload(path, bytes, { contentType: 'image/webp', upsert: true, cacheControl: CACHE_SECONDS })),
    remove: async (bucket, paths) => {
      for (let i = 0; i < paths.length; i += 100) check(await db.storage.from(bucket).remove(paths.slice(i, i + 100)));
    },
    /** Both only change a row that still has the old path, and say whether one did. */
    setCover: async (id, from, to) => check(await db.from('issues').update({ cover_path: to }).eq('id', id).eq('cover_path', from).select('id')).length > 0,
    setPhoto: async (from, to) => check(await db.from('copies').update({ photo_path: to }).eq('photo_path', from).select('id')).length > 0,
  };
}

/** A client whose key works: the one given, or the project's own, asked for with the access token. */
async function connect(env) {
  const { createClient } = await import('@supabase/supabase-js');
  const ref = env.SUPABASE_PROJECT_REF;
  let keys = [env.SUPABASE_SECRET_KEY];
  if (!keys[0]) {
    const res = await fetch(`https://api.supabase.com/v1/projects/${ref}/api-keys?reveal=true`, { headers: { Authorization: `Bearer ${env.SUPABASE_ACCESS_TOKEN}` } });
    if (!res.ok) throw new Error(`Supabase did not give the project's keys (HTTP ${res.status}). Check SUPABASE_ACCESS_TOKEN and SUPABASE_PROJECT_REF.`);
    const all = await res.json();
    keys = all.filter((k) => k.type === 'secret' || k.name === 'service_role').map((k) => k.api_key).filter(Boolean);
    // Never in the log, whatever happens later.
    if (env.GITHUB_ACTIONS) for (const k of keys) console.log(`::add-mask::${k}`);
  }
  let problem = 'no secret key was found';
  for (const key of keys) {
    const db = createClient(`https://${ref}.supabase.co`, key, { auth: { persistSession: false, autoRefreshToken: false } });
    // Older keys may be turned off, so use the first that can read the buckets.
    const { data, error } = await db.storage.listBuckets();
    if (!error && data.some((b) => b.id === 'covers')) return db;
    problem = error?.message ?? 'the storage buckets were not found';
  }
  throw new Error(`Could not connect to Supabase: ${problem}.`);
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const args = process.argv.slice(2);
  const unknown = args.filter((a) => !['shrink', 'clean', '--apply'].includes(a));
  if (unknown.length) throw new Error(`Unknown: ${unknown.join(' ')}. Use: shrink, clean, --apply.`);
  const both = !args.includes('shrink') && !args.includes('clean');
  const report = await upkeep(supabaseStore(await connect(process.env)), {
    shrink: both || args.includes('shrink'),
    clean: both || args.includes('clean'),
    apply: args.includes('--apply'),
  });
  const text = describe(report);
  console.log(text);
  if (process.env.GITHUB_STEP_SUMMARY) appendFileSync(process.env.GITHUB_STEP_SUMMARY, text);
  if (report.errors.length) process.exitCode = 1;
}
