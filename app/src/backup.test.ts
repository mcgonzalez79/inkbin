import assert from 'node:assert/strict';
import test from 'node:test';
import { boxesCsv, boxInsert, buildBackup, csvCell, fingerprint, parseBackup, parseSettings, photosToSave, planGoals, planRestore, sortZip, toCsv, type FullCopyRow } from './backup.ts';
import { boxSummaries, toComic } from './model.ts';

const series = { id: 7, title: 'Incredible Hulk', run: null, publisher: 'Marvel', start_year: 1968, end_year: null, total_issues: 474 };
function row(id: number, extra: Partial<FullCopyRow> = {}): FullCopyRow {
  return {
    id,
    issue_id: 181,
    box_id: 1,
    photo_path: null,
    photo_source: 'stock_cover',
    condition: 'VF',
    condition_source: 'owner',
    estimated_value: '1200.00',
    value_source: 'owner',
    value_updated_at: null,
    year_source: 'database',
    year_guess: null,
    needs_review: false,
    found_in_database: true,
    notes: null,
    added_at: '2026-12-19T10:00:00+00:00',
    manual_details: null,
    issue: {
      id: 181, series_id: 7, issue_number: '181', cover_date: 'NOV 1974', year: 1974, variant: null, printing: 1,
      genres: ['Superhero'], characters: ['Hulk', 'Wolverine'], cover_image_url: null, cover_path: null,
      variant_art_missing: false, series, metron_id: 555, comicvine_id: null,
    },
    ...extra,
  };
}
const boxes = [
  { id: 1, name: 'Inbox', type: 'inbox_bin' as const, location: null, sort_order: 0 },
  { id: 2, name: 'Marvel 1', type: 'long_box' as const, location: 'Shelf A', sort_order: 1 },
];

test('CSV cells are quoted and formulas defused', () => {
  assert.equal(csvCell('Hulk'), '"Hulk"');
  assert.equal(csvCell('=HYPERLINK("x")'), `"'=HYPERLINK(""x"")"`);
  assert.equal(csvCell('+1'), `"'+1"`);
  assert.equal(csvCell('-5'), `"'-5"`);
  assert.equal(csvCell('@SUM(A1)'), `"'@SUM(A1)"`);
  assert.equal(csvCell(null), '""');
  const csv = toCsv([toComic(row(1))], () => 'Inbox', () => true);
  const lines = csv.split('\r\n');
  assert.ok(lines[0].startsWith('\ufeff"Series","Run","Issue"'));
  assert.ok(lines[1].startsWith('"Incredible Hulk","1968","181","","Marvel","1974","yes","NOV 1974","Superhero","Hulk, Wolverine","VF","1200.00"'));
});

test('a backup round-trips, and restore only adds what is missing', () => {
  const b = buildBackup(
    [row(1), row(2, { issue_id: null, issue: null, box_id: 2, manual_details: { series: 'Hero Squad', issue: '2' }, added_at: '2026-12-18T09:00:00Z' })],
    boxes,
    [{ series_id: 7, collecting_goal: 'full_run', issue_count_override: null, notes: null }],
    [],
  );
  const back = parseBackup(JSON.stringify(b));
  assert.equal(back.copies.length, 2);
  assert.equal(back.copies[0].details.series, 'Incredible Hulk');
  assert.equal(back.copies[0].issue?.metron_id, 555);

  // Hulk #181 is still in the collection; Hero Squad #2 was lost.
  const have = new Set([fingerprint(back.copies[0].details, '2026-12-19T10:00:00Z')]);
  const plan = planRestore(back, have, () => 181, new Set(['inbox']), 'u1');
  assert.equal(plan.skipped, 1);
  assert.equal(plan.inserts.length, 1);
  assert.deepEqual(plan.inserts[0].row.manual_details, { series: 'Hero Squad', issue: '2' });
  assert.equal(plan.inserts[0].boxName, 'Marvel 1');
  assert.deepEqual(plan.newBoxes.map((x) => x.name), ['Marvel 1']);
});

test('a copy whose database issue is gone keeps its details as typed', () => {
  const b = buildBackup([row(1, { manual_details: { publisher: 'Marvel Comics' } })], boxes, [], []);
  const plan = planRestore(b, new Set(), () => null, new Set(), 'u1');
  const r = plan.inserts[0].row;
  assert.equal(r.issue_id, null);
  assert.equal(r.found_in_database, false);
  assert.equal((r.manual_details as Record<string, string>).series, 'Incredible Hulk');
  assert.equal((r.manual_details as Record<string, string>).publisher, 'Marvel Comics');
  assert.equal(r.photo_source, null);
  assert.equal(plan.inserts[0].boxName, null); // the inbox bin
});

test('bad files are refused with a reason', () => {
  assert.throws(() => parseBackup('nope'), /isn.t JSON/);
  assert.throws(() => parseBackup('{"format":"other"}'), /isn.t an Inkbin backup/);
  assert.throws(() => parseBackup('{"format":"inkbin-backup","version":99,"copies":[]}'), /newer version/);
});

test('key marks and box details survive a backup', () => {
  const b = parseBackup(
    JSON.stringify(
      buildBackup([row(1, { is_key: true, key_reason: '1st Wolverine', box_id: 2 }), row(2, { added_at: '2026-12-01T00:00:00Z' })], [boxes[0], { ...boxes[1], notes: 'For sale', label_color: 'blue', pinned: true, is_default: true }], [], []),
    ),
  );
  const plan = planRestore(b, new Set(), () => 181, new Set(), 'u1');
  assert.equal(plan.inserts[0].row.is_key, true);
  assert.equal(plan.inserts[0].row.key_reason, '1st Wolverine');
  assert.ok(!('is_key' in plan.inserts[1].row));
  assert.deepEqual(boxInsert(plan.newBoxes[0], false), { name: 'Marvel 1', type: 'long_box', location: 'Shelf A', sort_order: 1, notes: 'For sale', label_color: 'blue', pinned: true, is_default: true });
  // Another box takes new scans now: that stays. A box from an older backup has no details.
  assert.ok(!('is_default' in boxInsert(plan.newBoxes[0], true)));
  assert.deepEqual(boxInsert(boxes[1], false), { name: 'Marvel 1', type: 'long_box', location: 'Shelf A', sort_order: 1 });
  assert.match(boxesCsv(boxSummaries(b.boxes, [])), /"Marvel 1","Long box","Shelf A","0","","blue","yes","yes","For sale"/);
});

test('photos: from the ZIP when it has them, else only ones in this account', () => {
  const own = (id: number, path: string) => row(id, { photo_source: 'own_photo', photo_path: path, added_at: `2026-12-0${id}T00:00:00Z` });
  const rows = [own(1, 'u1/a-400.webp'), own(2, 'u1/b-400.webp'), own(3, 'old/c.jpg')];
  assert.deepEqual(photosToSave([...rows, rows[0], row(4)]), [['u1/a-400.webp', 'u1/a-1200.webp'], ['u1/b-400.webp', 'u1/b-1200.webp'], ['old/c.jpg']]);
  const b = buildBackup(rows, boxes, [], []);
  const zip = planRestore(b, new Set(), () => 181, new Set(), 'u2', (p) => (p.includes('b-') ? null : `u2/${p.split('/')[1]}`));
  assert.deepEqual(zip.inserts.map((i) => [i.row.photo_path, i.row.photo_source]), [['u2/a-400.webp', 'own_photo'], [null, null], ['u2/c.jpg', 'own_photo']]);
  assert.deepEqual(zip.inserts[0].photo, { from: 'u1/a-400.webp', to: 'u2/a-400.webp' });
  const json = planRestore(b, new Set(), () => 181, new Set(), 'u1');
  assert.deepEqual(json.inserts.map((i) => i.row.photo_path), ['u1/a-400.webp', 'u1/b-400.webp', null]);
  assert.equal(json.inserts[0].photo, null);
});

test('goals come back only where none is set, and featured only for series that are new here', () => {
  const g = (series_id: number, collecting_goal: string | null, featured: boolean) => ({ series_id, collecting_goal, issue_count_override: null, notes: null, featured });
  const out = planGoals('series_id', [g(1, 'full_run', true), g(2, 'full_run', false), g(3, null, true), g(4, null, true), g(5, null, false)], [g(1, 'just_what_i_have', false), g(2, null, true), g(4, null, false)]);
  assert.deepEqual(out, [g(2, 'full_run', true), g(3, null, true)]);
});

test('a repacked ZIP is still understood, and stray files are left out', () => {
  const files = new Map(['__MACOSX/x/inkbin-backup.json', 'x/inkbin-backup.json', 'x/inkbin-settings.json', 'x/photos/a-400.webp', 'x/photos/../evil.webp', 'x/photos/.DS_Store', 'photos/b.jpg'].map((n) => [n, n]));
  const s = sortZip(files);
  assert.equal(s.backup, 'x/inkbin-backup.json');
  assert.equal(s.settings, 'x/inkbin-settings.json');
  assert.deepEqual([...s.photos.keys()], ['a-400.webp']);
  assert.throws(() => sortZip(new Map([['a.txt', 1]])), /isn.t an Inkbin backup/);
});

test('settings from a file are checked', () => {
  assert.equal(parseSettings('nope'), null);
  assert.deepEqual(parseSettings('{"format":"inkbin-settings","theme":"pink","show_full_run":["s:1",5]}'), { theme: 'device', show_full_run: ['s:1'] });
});
