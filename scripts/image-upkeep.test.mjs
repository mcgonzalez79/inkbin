import assert from 'node:assert/strict';
import { test } from 'node:test';
import sharp from 'sharp';
import { describe, shrink, upkeep } from './image-upkeep.mjs';

const NOW = Date.parse('2026-12-22T12:00:00Z');
const days = (n) => NOW - n * 86_400_000;
const picture = (width, height) => sharp({ create: { width, height, channels: 3, background: '#c4291c' } }).jpeg().toBuffer();

/** Storage and database in memory. files: { bucket: { path: [bytes, changed] } } */
function memory(files, { issues = {}, copies = [], wants = [] }) {
  const log = [];
  return {
    files, issues, copies, log,
    list: async (b) => Object.entries(files[b]).map(([path, [bytes, changed]]) => ({ path, size: bytes.length, changed })),
    refs: async () => ({
      comics: copies.length,
      covers: Object.entries(issues).filter(([, p]) => p).map(([id, path]) => ({ id: Number(id), path })),
      photos: copies.map((c) => c.photo).filter(Boolean),
      usedIssues: new Set([...copies.map((c) => c.issue), ...wants]),
    }),
    download: async (b, p) => {
      if (!files[b][p]) throw new Error('not found');
      return files[b][p][0];
    },
    upload: async (b, p, bytes) => (log.push(`upload ${p}`), void (files[b][p] = [bytes, NOW])),
    remove: async (b, paths) => paths.forEach((p) => (log.push(`remove ${p}`), delete files[b][p])),
    setCover: async (id, from, to) => issues[id] === from && (log.push(`save ${to}`), (issues[id] = to), true),
    setPhoto: async (from, to) => (log.push(`save ${to}`), copies.filter((c) => c.photo === from).map((c) => (c.photo = to)).length > 0),
  };
}

const sample = async () => {
  const big = await picture(1000, 1500);
  return memory(
    {
      covers: {
        'issues/1-aa.jpg': [big, days(90)], // owned
        'issues/2-bb.jpg': [big, days(90)], // nobody's
        'issues/3-cc-400.webp': [big, days(5)], // nobody's, but recent
        'issues/4-dd.jpg': [big, days(90)], // wanted
        'issues/9-zz.jpg': [big, days(3)], // no issue points at it
      },
      photos: { 'u/copy-1-1.jpg': [big, days(20)], 'u/copy-8-8.jpg': [big, days(20)], 'u/copy-9-9.jpg': [big, days(0.5)], 'u/copy-2-2-400.webp': [big, days(9)], 'u/copy-2-2-1200.webp': [big, days(9)] },
    },
    { issues: { 1: 'issues/1-aa.jpg', 2: 'issues/2-bb.jpg', 3: 'issues/3-cc-400.webp', 4: 'issues/4-dd.jpg' }, copies: [{ issue: 1, photo: 'u/copy-1-1.jpg' }, { issue: 7, photo: 'u/copy-2-2-400.webp' }], wants: [4] },
  );
};

test('a dry run changes nothing and foretells the real one', async () => {
  const store = await sample();
  const dry = await upkeep(store, { now: NOW });
  assert.deepEqual(store.log, []);
  const real = await upkeep(store, { now: NOW, apply: true });
  assert.deepEqual({ ...dry, apply: true }, real);
  assert.deepEqual(real.errors, []);
  assert.deepEqual([real.covers.unused, real.covers.shrunk, real.photos.unused, real.photos.shrunk], [2, 2, 1, 1]);
  assert.deepEqual(Object.keys(store.files.covers).sort(), ['issues/1-aa-400.webp', 'issues/3-cc-400.webp', 'issues/4-dd-400.webp']);
  assert.deepEqual(Object.keys(store.files.photos).sort(), ['u/copy-1-1-1200.webp', 'u/copy-1-1-400.webp', 'u/copy-2-2-1200.webp', 'u/copy-2-2-400.webp', 'u/copy-9-9.jpg']);
  assert.equal(store.issues[2], null);
  assert.equal(store.copies[0].photo, 'u/copy-1-1-400.webp');
  // What the report says is there is what is there.
  assert.equal(real.covers.after.bytes, Object.values(store.files.covers).reduce((n, [b]) => n + b.length, 0));
  // Nothing left to do the second time.
  store.log.length = 0;
  await upkeep(store, { now: NOW, apply: true });
  assert.deepEqual(store.log, []);
});

test('the old file goes last, after the new one is saved', async () => {
  const store = await sample();
  await upkeep(store, { now: NOW, apply: true, clean: false });
  assert.deepEqual(store.log.slice(0, 3), ['upload issues/1-aa-400.webp', 'save issues/1-aa-400.webp', 'remove issues/1-aa.jpg']);
});

test('a picture that fails is tried again, then kept and reported', async () => {
  const store = await sample();
  let tries = 0;
  const upload = store.upload;
  store.upload = async (b, p, bytes) => {
    if (p.startsWith('issues/1-')) {
      tries++;
      throw new Error('storage is down');
    }
    return upload(b, p, bytes);
  };
  const r = await upkeep(store, { now: NOW, apply: true, pause: 1 });
  assert.equal(tries, 3);
  assert.deepEqual(r.errors, ['Cover of issue 1: storage is down']);
  assert.ok(store.files.covers['issues/1-aa.jpg']);
  assert.equal(store.issues[1], 'issues/1-aa.jpg');
  assert.match(describe(r), /1 problems/);
});

test('with no comics in the database, photos are never removed', async () => {
  const store = await sample();
  store.copies.length = 0;
  const r = await upkeep(store, { now: NOW, apply: true, shrink: false });
  assert.equal(Object.keys(store.files.photos).length, 5);
  assert.equal(r.errors.length, 1);
});

test('photos keep the way the camera was held', async () => {
  const sideways = await sharp({ create: { width: 1500, height: 1000, channels: 3, background: '#1f5aa6' } }).withMetadata({ orientation: 6 }).jpeg().toBuffer();
  const p = await shrink(sideways, { box: { width: 400, height: 600 }, limit: 75 * 1024 });
  assert.deepEqual([p.width, p.height], [400, 600]);
});
