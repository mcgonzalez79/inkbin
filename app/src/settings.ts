// Settings: appearance, backup (JSON), spreadsheet export (CSV), restore, and the account.

import {
  backupFileName,
  boxesCsv,
  boxInsert,
  buildBackup,
  fingerprint,
  parseBackup,
  parseSettings,
  photoName,
  photosToSave,
  planGoals,
  planRestore,
  shownDetails,
  sortZip,
  toCsv,
  ZIP_BACKUP,
  ZIP_PHOTOS,
  ZIP_SETTINGS,
  zipReadme,
  type Backup,
  type BackupCopy,
  type BoxRow,
  type FullCopyRow,
  type SettingsBackup,
  type WantedRow,
} from './backup';
import { listBoxes } from './collection';
import { deleteConfirmed, deleteSummary } from './danger';
import { loadSamples, removeSamples, sampleRunning, showSampleProgress } from './samples';
import { h } from './dom';
import { openSheet } from './comic';
import { withExtraColumns, type Library } from './library';
import { boxSummaries, toComic, yearVerified, plural } from './model';
import { CACHE_SECONDS, photoFiles } from './photo';
import { setWholeRuns, wholeRuns } from './prefs';
import { supabase } from './supabase';
import { isZip, readZip, ZipWriter } from './zip';

export type Theme = 'device' | 'light' | 'dark';

export function applyTheme(theme: Theme | null | undefined) {
  if (theme === 'light' || theme === 'dark') document.documentElement.dataset.theme = theme;
  else delete document.documentElement.dataset.theme;
  // Remembered on the phone too, so the next visit starts in the right colors.
  try {
    localStorage.setItem('inkbin.theme', theme ?? 'device');
  } catch {
    /* private browsing */
  }
}

export interface SettingsOptions {
  lib: Library;
  userId: string;
  email: string;
  theme: Theme;
  isDemo: boolean;
  /** Called after a theme change or a restore, to reload and redraw. */
  changed: (theme?: Theme) => Promise<void>;
}

// ---------------------------------------------------------------- loading everything

const FULL_COLUMNS =
  'id, issue_id, box_id, photo_path, photo_source, condition, condition_source, estimated_value, value_source, ' +
  'value_updated_at, year_source, year_guess, needs_review, found_in_database, notes, added_at, manual_details, ' +
  'issue:issues (id, series_id, issue_number, cover_date, year, variant, printing, genres, characters, cover_image_url, ' +
  'cover_path, variant_art_missing, metron_id, comicvine_id, series:series (id, title, run, publisher, start_year, end_year, total_issues))';

async function loadAll(): Promise<{
  rows: FullCopyRow[];
  boxes: BoxRow[];
  seriesGoals: Backup['series_goals'];
  manualGoals: Backup['manual_series_goals'];
  wanted: WantedRow[];
}> {
  const rows: FullCopyRow[] = [];
  for (let from = 0; ; from += 1000) {
    const { data, error } = await withExtraColumns((extra) => supabase!.from('copies').select(`${extra}${FULL_COLUMNS}`).order('id').range(from, from + 999));
    if (error) throw new Error(`Could not read your comics: ${error.message}`);
    rows.push(...((data ?? []) as unknown as FullCopyRow[]));
    if (!data || data.length < 1000) break;
  }
  const [boxes, series, manual, wanted] = await Promise.all([
    listBoxes(),
    supabase!.from('user_series').select('series_id, collecting_goal, issue_count_override, notes, featured'),
    supabase!.from('user_manual_series').select('key, collecting_goal, issue_count_override, notes, featured'),
    // Missing until the wanted_comics migration runs.
    supabase!.from('wanted_comics').select('series_key, series_id, issue_id, title, run, issue, variant, note'),
  ]);
  if (series.error) throw new Error(`Could not read your collecting goals: ${series.error.message}`);
  return {
    rows,
    boxes,
    seriesGoals: (series.data ?? []) as Backup['series_goals'],
    manualGoals: (manual.data ?? []) as Backup['manual_series_goals'],
    wanted: (wanted.data ?? []) as WantedRow[],
  };
}

function download(name: string, type: string, content: string | Blob) {
  const url = URL.createObjectURL(typeof content === 'string' ? new Blob([content], { type }) : content);
  const a = h('a', { href: url, download: name }) as HTMLAnchorElement;
  document.body.append(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 60_000);
}

// ---------------------------------------------------------------- restore

const chunks = <T>(list: T[], size: number) => {
  const out: T[][] = [];
  for (let i = 0; i < list.length; i += size) out.push(list.slice(i, i + size));
  return out;
};

interface RestoreResult {
  added: number;
  skipped: number;
  unlinked: number;
  /** Photos put back from a complete backup, and ones that couldn't be. */
  photos: number;
  photosFailed: number;
}

type ZipFiles = Map<string, () => Promise<Blob>>;

const PHOTO_TYPES: Record<string, string> = { webp: 'image/webp', jpg: 'image/jpeg', jpeg: 'image/jpeg', png: 'image/png', heic: 'image/heic' };

/** Uploads one photo's files from a complete backup. The small copy has to make it; the large one is a bonus. */
async function putPhotoBack(photo: { from: string; to: string }, files: ZipFiles): Promise<boolean> {
  const to = photoFiles(photo.to);
  for (const [i, from] of photoFiles(photo.from).entries()) {
    const file = files.get(photoName(from));
    if (!file) {
      if (i === 0) return false;
      continue;
    }
    try {
      const contentType = PHOTO_TYPES[from.slice(from.lastIndexOf('.') + 1).toLowerCase()] ?? 'image/jpeg';
      const { error } = await supabase!.storage.from('photos').upload(to[i], new Blob([await file()], { type: contentType }), { contentType, cacheControl: CACHE_SECONDS });
      // Still in storage from before: that's the same picture, since a name never gets another one.
      if (error && !/already exists|duplicate/i.test(error.message)) throw error;
    } catch (e) {
      console.warn('Could not put a photo back', e);
      if (i === 0) return false;
    }
  }
  return true;
}

async function restore(backup: Backup, userId: string, progress: (text: string) => void, photoFilesIn: ZipFiles = new Map()): Promise<RestoreResult> {
  progress('Reading your collection\u2026');
  const now = await loadAll();
  const have = new Set(now.rows.map((r) => fingerprint(shownDetails(toComic(r)), r.added_at)));

  // Comics picked for the Wanted list: added where the same one isn't picked already.
  if (backup.wanted.length) {
    progress('Restoring your wanted list\u2026');
    const rows = backup.wanted.map((w) => ({ ...w, series_id: null, issue_id: null, run: w.run ?? '', variant: w.variant ?? '' }));
    for (const part of chunks(rows, 200)) {
      const { error } = await supabase!.from('wanted_comics').upsert(part, { onConflict: 'user_id,series_key,issue,variant', ignoreDuplicates: true });
      if (error) console.warn('Could not restore the wanted list', error);
    }
  }

  // Find each backed-up comic's database issue: by its id, else by its Metron or Comic Vine id.
  progress('Finding the comics in the database\u2026');
  type Found = { id: number; metron_id: number | null; comicvine_id: number | null; variant: string | null };
  const byId = new Map<number, Found>();
  const byMetron = new Map<number, Found[]>();
  const byCv = new Map<number, Found[]>();
  const add = (list: Found[]) => {
    for (const f of list) {
      byId.set(f.id, f);
      if (f.metron_id) byMetron.set(f.metron_id, [...(byMetron.get(f.metron_id) ?? []), f]);
      if (f.comicvine_id) byCv.set(f.comicvine_id, [...(byCv.get(f.comicvine_id) ?? []), f]);
    }
  };
  const cols = 'id, metron_id, comicvine_id, variant';
  const ids = [...new Set(backup.copies.map((c) => c.copy.issue_id).filter((x): x is number => x !== null))];
  for (const part of chunks(ids, 200)) add(((await supabase!.from('issues').select(cols).in('id', part)).data ?? []) as Found[]);
  const lost = backup.copies.filter((c) => c.copy.issue_id !== null && !byId.has(c.copy.issue_id));
  const metronIds = [...new Set(lost.map((c) => c.issue?.metron_id).filter((x): x is number => !!x))];
  const cvIds = [...new Set(lost.map((c) => c.issue?.comicvine_id).filter((x): x is number => !!x))];
  for (const part of chunks(metronIds, 200)) add(((await supabase!.from('issues').select(cols).in('metron_id', part)).data ?? []) as Found[]);
  for (const part of chunks(cvIds, 200)) add(((await supabase!.from('issues').select(cols).in('comicvine_id', part)).data ?? []) as Found[]);
  const findIssue = (c: BackupCopy) => {
    if (c.copy.issue_id !== null && byId.has(c.copy.issue_id)) return c.copy.issue_id;
    const options = [...(c.issue?.metron_id ? byMetron.get(c.issue.metron_id) ?? [] : []), ...(c.issue?.comicvine_id ? byCv.get(c.issue.comicvine_id) ?? [] : [])];
    const variant = (c.details.variant ?? '').toLowerCase();
    return (options.find((o) => (o.variant ?? '').toLowerCase() === variant) ?? options[0])?.id ?? null;
  };

  const boxNames = new Set(now.boxes.map((b) => b.name.toLowerCase()));
  // A photo goes back under its own name, or a new one if a comic you have uses that already.
  const inUse = new Set(now.rows.map((r) => r.photo_path));
  const again = `r${Date.now().toString(36)}-`;
  const photoPath = (path: string) => {
    const name = photoName(path);
    if (!photoFilesIn.has(name)) return null;
    return `${userId}/${inUse.has(`${userId}/${name}`) ? again : ''}${name}`;
  };
  const plan = planRestore(backup, have, findIssue, boxNames, userId, photoPath);
  if (!plan.inserts.length) return { added: 0, skipped: plan.skipped, unlinked: 0, photos: 0, photosFailed: 0 };

  // Boxes the backup had that this account doesn't.
  const boxId = new Map(now.boxes.map((b) => [b.name.toLowerCase(), b.id]));
  const inbox = now.boxes.find((b) => b.type === 'inbox_bin')?.id ?? null;
  let hasDefault = now.boxes.some((b) => b.is_default);
  for (const b of plan.newBoxes) {
    const row = boxInsert(b, hasDefault);
    hasDefault ||= !!row.is_default;
    const { data, error } = await supabase!
      .from('boxes')
      .insert(row)
      .select('id')
      .single();
    if (error) throw new Error(`Could not make the box \u201c${b.name}\u201d: ${error.message}`);
    boxId.set(b.name.toLowerCase(), data.id as number);
  }

  let added = 0;
  let photos = 0;
  let photosFailed = 0;
  const photosAll = plan.inserts.filter((p) => p.photo).length;
  for (const part of chunks(plan.inserts, 200)) {
    // The photos first, so a comic is never saved pointing at a picture that isn't there.
    for (const few of chunks(part.filter((p) => p.photo), 4)) {
      progress(`Putting your photos back: ${photos + photosFailed} of ${photosAll}\u2026`);
      const ok = await Promise.all(few.map((p) => putPhotoBack(p.photo!, photoFilesIn)));
      few.forEach((p, i) => {
        if (ok[i]) return void photos++;
        photosFailed++;
        p.row.photo_path = null;
        p.row.photo_source = p.row.issue_id === null ? null : 'stock_cover';
      });
    }
    progress(`Adding comics: ${added} of ${plan.inserts.length}\u2026`);
    const rows = part.map((p) => ({ ...p.row, box_id: p.boxName ? boxId.get(p.boxName.toLowerCase()) ?? inbox : inbox }));
    const { error } = await supabase!.from('copies').insert(rows);
    if (error) throw new Error(`Restored ${added} comics, then stopped: ${error.message}. Running the restore again carries on where it stopped.`);
    added += part.length;
  }

  // Series show in the long box once followed; goals come back where none is set now.
  progress('Restoring collecting goals\u2026');
  const seriesIds = [...new Set(plan.inserts.map((p) => p.seriesId).filter((x): x is number => x !== null))];
  for (const part of chunks(seriesIds, 200)) {
    await supabase!.from('user_series').upsert(part.map((series_id) => ({ series_id })), { onConflict: 'user_id,series_id', ignoreDuplicates: true });
  }
  const known = new Set<number>();
  const wanted = planGoals('series_id', backup.series_goals, now.seriesGoals);
  for (const part of chunks(wanted.map((g) => g.series_id), 200)) {
    for (const s of (await supabase!.from('series').select('id').in('id', part)).data ?? []) known.add(s.id as number);
  }
  const goals = wanted.filter((g) => known.has(g.series_id));
  if (goals.length) await supabase!.from('user_series').upsert(goals, { onConflict: 'user_id,series_id' });
  const manual = planGoals('key', backup.manual_series_goals, now.manualGoals);
  if (manual.length) await supabase!.from('user_manual_series').upsert(manual, { onConflict: 'user_id,key' });

  return { added, skipped: plan.skipped, unlinked: plan.inserts.filter((p) => p.unlinked).length, photos, photosFailed };
}

// ---------------------------------------------------------------- the screen

/** The last message, kept across redraws (a restore redraws the page when it finishes). */
let lastStatus = { text: '', error: false };
let statusEl: HTMLElement | null = null;

/** Where Close settings goes: the page Settings was opened from, else home. */
let returnTo = '#/';
export function settingsOpenedFrom(hash: string) {
  returnTo = hash && hash !== '#/settings' ? hash : '#/';
}

export function settingsPage(o: SettingsOptions): Array<Node | string> {
  const status = h('p', { class: 'status', role: 'status', 'aria-live': 'polite' });
  statusEl = status;
  const say = (text: string, error = false) => {
    lastStatus = { text, error };
    statusEl!.textContent = text;
    statusEl!.classList.toggle('error', error);
  };
  status.textContent = lastStatus.text;
  status.classList.toggle('error', lastStatus.error);

  const theme = h('select', { id: 'theme', 'aria-label': 'Colors' }) as HTMLSelectElement;
  for (const [v, label] of [
    ['device', 'Match my device'],
    ['light', 'Light'],
    ['dark', 'Dark'],
  ] as const) {
    theme.append(h('option', { value: v }, label));
  }
  theme.value = o.theme;
  theme.addEventListener('change', async () => {
    const value = theme.value as Theme;
    applyTheme(value);
    const { error } = await supabase!.from('user_settings').update({ theme: value }).eq('user_id', o.userId);
    if (error) say(`Couldn\u2019t save the color setting: ${error.message}`, true);
    else await o.changed(value);
  });

  const busy = (b: HTMLButtonElement, run: () => Promise<void>) => async () => {
    b.disabled = true;
    try {
      await run();
    } catch (e) {
      say(e instanceof Error ? e.message : 'Something went wrong.', true);
    } finally {
      b.disabled = false;
    }
  };

  const backupBtn = h('button', { class: 'btn', type: 'button' }, 'Download a backup (JSON)') as HTMLButtonElement;
  backupBtn.addEventListener(
    'click',
    busy(backupBtn, async () => {
      say('Making the backup\u2026');
      const n = await downloadBackup(o.userId);
      say(`Backup downloaded: ${plural(n, 'comic')}. Keep it somewhere other than this phone.`);
    }),
  );

  const zipBtn = h('button', { class: 'btn', type: 'button' }, 'Download everything (ZIP)') as HTMLButtonElement;
  zipBtn.addEventListener(
    'click',
    busy(zipBtn, async () => {
      const r = await downloadEverything(o, (t) => say(t));
      say(everythingSaid(r), r.failed > 0);
    }),
  );

  const csvBtn = h('button', { class: 'btn', type: 'button' }, 'Export a spreadsheet (CSV)') as HTMLButtonElement;
  csvBtn.addEventListener(
    'click',
    busy(csvBtn, async () => {
      const { data } = await supabase!.from('boxes').select('id, name');
      const names = new Map(((data ?? []) as Array<{ id: number; name: string }>).map((b) => [b.id, b.name]));
      download(
        backupFileName('comics', 'csv'),
        'text/csv;charset=utf-8',
        toCsv(o.lib.comics, (id) => (id === null ? '' : names.get(id) ?? ''), yearVerified),
      );
      say(`Spreadsheet downloaded: ${plural(o.lib.comics.length, 'comic')}.`);
    }),
  );

  const file = h('input', { type: 'file', accept: 'application/json,.json,application/zip,application/x-zip-compressed,.zip', hidden: true }) as HTMLInputElement;
  const restoreBtn = h('button', { class: 'btn', type: 'button', onclick: () => file.click() }, 'Restore from a backup') as HTMLButtonElement;
  file.addEventListener('change', async () => {
    const f = file.files?.[0];
    file.value = '';
    if (!f) return;
    restoreBtn.disabled = true;
    try {
      say('Reading the file\u2026');
      const zip = (await isZip(f)) ? sortZip(await readZip(f)) : null;
      const backup = parseBackup(await (zip ? await zip.backup() : f).text());
      const settings = zip?.settings ? parseSettings(await (await zip.settings()).text()) : null;
      const when = backup.exported_at ? new Date(backup.exported_at).toLocaleString() : 'an unknown date';
      say(`Restoring the backup from ${when} (${plural(backup.copies.length, 'comic')})\u2026`);
      const r = await restore(backup, o.userId, (t) => say(t), zip?.photos);
      let theme: Theme | undefined;
      if (settings) {
        setWholeRuns(settings.show_full_run, true);
        // A color chosen here stays; the backup's only fills in when none is.
        if (o.theme === 'device' && settings.theme !== 'device') {
          const { error } = await supabase!.from('user_settings').update({ theme: settings.theme }).eq('user_id', o.userId);
          if (!error) applyTheme((theme = settings.theme));
        }
      }
      await o.changed(theme);
      say(
        r.added
          ? `Restored ${plural(r.added, 'comic')}. ${r.skipped ? `${r.skipped} were already in your collection. ` : ''}${
              r.unlinked ? r.unlinked === 1 ? '1 wasn\u2019t found in the database and was kept as typed. ' : `${r.unlinked} weren\u2019t found in the database and were kept as typed. ` : ''
            }${r.photos ? `${plural(r.photos, 'photo')} put back. ` : ''}${r.photosFailed ? `${plural(r.photosFailed, 'photo')} couldn\u2019t be put back.` : ''}`.trim()
          : `Nothing to restore: all ${plural(r.skipped, 'comic')} in that backup are already in your collection.`,
      );
    } catch (e) {
      say(e instanceof Error ? e.message : 'The restore failed.', true);
    } finally {
      restoreBtn.disabled = false;
    }
  });

  let last = '';
  try {
    const at = localStorage.getItem(`inkbin.lastBackup.${o.userId}`);
    last = at ? `Last backup from this device: ${new Date(at).toLocaleDateString()}.` : 'No backup downloaded on this device yet.';
  } catch {
    /* ignore */
  }

  return [
    h('button', { class: 'btn back', type: 'button', onclick: () => (location.hash = returnTo) }, 'Close settings'),
    h(
      'section',
      { class: 'settings' },
      h('h2', {}, 'Settings'),

      h('h3', {}, 'Appearance'),
      h('label', { class: 'field' }, h('span', {}, 'Colors'), theme),

      h('h3', {}, 'Backup'),
      h(
        'p',
        { class: 'muted small' },
        'Your comics are saved in your Inkbin account, not on this phone. A backup file is a copy you keep yourself, in case something goes wrong. ',
        last,
      ),
      h('div', { class: 'stack' }, zipBtn, backupBtn, csvBtn, restoreBtn, file),
      h(
        'p',
        { class: 'muted small' },
        'The ZIP has the JSON backup, the spreadsheet, your boxes, your own cover photos and your settings. Restoring takes the ZIP or the JSON. It only adds comics from the backup that aren\u2019t in your collection now. It never changes or deletes the ones you have. Only the ZIP has your own cover photos.',
      ),
      status,

      h('h3', {}, 'Account'),
      h('p', {}, `Signed in as ${o.email}${o.isDemo ? ' (demo account)' : ''}.`),
      // This device only: the default also ends the sign-in on your other devices.
      h('button', { class: 'btn', type: 'button', onclick: () => supabase!.auth.signOut({ scope: 'local' }) }, 'Sign out'),

      ...sampleSection(o),

      h('h3', {}, 'About'),
      h(
        'p',
        { class: 'muted small' },
        'Inkbin. Snap it. Bin it. Sort it. Comic data from ',
        h('a', { href: 'https://metron.cloud/', target: '_blank', rel: 'noopener' }, 'Metron'),
        ' (',
        h('a', { href: 'https://creativecommons.org/licenses/by-sa/4.0/', target: '_blank', rel: 'noopener' }, 'CC BY-SA 4.0'),
        ') and ',
        h('a', { href: 'https://comicvine.gamespot.com/', target: '_blank', rel: 'noopener' }, 'Comic Vine'),
        '.',
      ),
      h('p', { class: 'muted small' }, buildLine()),
      ...(o.isDemo ? [] : deleteSection(o)),
    ),
  ];
}

// ---------------------------------------------------------------- backup, shared by Delete all data

/** Downloads a JSON backup of everything; returns how many comics it holds. */
async function downloadBackup(userId: string): Promise<number> {
  const all = await loadAll();
  const backup = buildBackup(all.rows, all.boxes, all.seriesGoals, all.manualGoals, new Date(), all.wanted);
  download(backupFileName('backup', 'json'), 'application/json', JSON.stringify(backup, null, 1));
  noteBackup(userId);
  return all.rows.length;
}

function noteBackup(userId: string) {
  try {
    localStorage.setItem(`inkbin.lastBackup.${userId}`, new Date().toISOString());
  } catch {
    /* ignore */
  }
}

interface Everything {
  comics: number;
  photos: number;
  /** Photos that couldn't be downloaded, so they aren't in the file. */
  failed: number;
}

const everythingSaid = (r: Everything) =>
  `Complete backup downloaded: ${plural(r.comics, 'comic')} and ${r.photos ? plural(r.photos, 'photo') : 'no photos'} of your own. ${
    r.failed ? `${plural(r.failed, 'photo')} couldn\u2019t be downloaded and ${r.failed === 1 ? 'isn\u2019t' : 'aren\u2019t'} in it. Try again with a better signal.` : 'Keep it somewhere other than this phone.'
  }`;

/** One ZIP with everything: the JSON backup, spreadsheets, own cover photos and settings. Made on the phone. */
async function downloadEverything(o: Pick<SettingsOptions, 'userId' | 'theme'>, progress: (text: string) => void): Promise<Everything> {
  progress('Reading your collection\u2026');
  const now = new Date();
  const all = await loadAll();
  const zip = new ZipWriter(now);
  const comics = all.rows.map(toComic);
  const names = new Map(all.boxes.map((b) => [b.id, b.name]));
  await zip.add(ZIP_BACKUP, JSON.stringify(buildBackup(all.rows, all.boxes, all.seriesGoals, all.manualGoals, now, all.wanted), null, 1));
  await zip.add('inkbin-comics.csv', toCsv(comics, (id) => (id === null ? '' : names.get(id) ?? ''), yearVerified));
  await zip.add('inkbin-boxes.csv', boxesCsv(boxSummaries(all.boxes, comics)));
  const settings: SettingsBackup = { format: 'inkbin-settings', version: 1, theme: o.theme, show_full_run: [...wholeRuns] };
  await zip.add(ZIP_SETTINGS, JSON.stringify(settings, null, 1));

  const photos = photosToSave(all.rows);
  const get = async (path: string) => {
    const { data, error } = await supabase!.storage.from('photos').download(path);
    if (error) console.warn('Could not download a photo', path, error);
    return data;
  };
  let failed = 0;
  let done = 0;
  for (const few of chunks(photos, 4)) {
    progress(`Adding your photos: ${done} of ${photos.length}\u2026`);
    const got = await Promise.all(few.map((files) => Promise.all(files.map(get))));
    for (const [i, blobs] of got.entries()) {
      done++;
      // Without the small copy there is nothing to show; without the large one there still is.
      if (!blobs[0]) {
        failed++;
        continue;
      }
      for (const [j, blob] of blobs.entries()) if (blob) await zip.add(ZIP_PHOTOS + photoName(few[i][j]), blob);
    }
  }
  await zip.add('README.txt', zipReadme(now, comics.length, photos.length - failed));
  progress('Finishing the file\u2026');
  download(backupFileName('complete-backup', 'zip', now), 'application/zip', zip.finish());
  if (!failed) noteBackup(o.userId);
  return { comics: comics.length, photos: photos.length - failed, failed };
}

// ---------------------------------------------------------------- sample comics

/** Demo account: Reset demo. Others: Remove sample comics, while there are any. */
function sampleSection(o: SettingsOptions): Array<Node | string> {
  const samples = o.lib.sampleCount ?? 0;
  if (!o.isDemo && !samples) return [];
  const line = h('p', { class: 'status', role: 'status', 'aria-live': 'polite' });
  const label = o.isDemo ? 'Reset demo' : 'Remove sample comics';
  const btn = h('button', { class: 'btn btn--small', type: 'button' }, label) as HTMLButtonElement;
  btn.disabled = sampleRunning();
  showSampleProgress(line);
  let armed = false;
  btn.addEventListener('click', async () => {
    if (!armed) {
      armed = true;
      btn.textContent = o.isDemo ? 'Tap again to reset' : `Tap again to remove ${plural(samples, 'sample comic')}`;
      return;
    }
    armed = false;
    btn.textContent = label;
    btn.disabled = true;
    try {
      if (o.isDemo) {
        const answer = await loadSamples(true);
        if (answer.ok) await o.changed();
      } else {
        const n = await removeSamples();
        lastStatus = { text: `Removed ${plural(n, 'sample comic')}. Your own comics are all still here.`, error: false };
        await o.changed();
      }
    } catch (e) {
      line.textContent = e instanceof Error ? e.message : 'Something went wrong.';
      line.classList.add('error');
    } finally {
      btn.disabled = false;
    }
  });
  return [
    h('h3', {}, o.isDemo ? 'Demo account' : 'Sample comics'),
    h(
      'p',
      { class: 'muted small' },
      o.isDemo
        ? 'Puts this demo account back to the sample collection. Everything changed here goes.'
        : `${plural(samples, 'sample comic')} ${samples === 1 ? 'is' : 'are'} in your collection. Removing them takes away only the samples, their boxes and their wanted comics. Your own comics stay.`,
    ),
    h('div', { class: 'row' }, btn),
    line,
  ];
}

// ---------------------------------------------------------------- delete all data (not on the demo account)

function deleteSection(o: SettingsOptions): Array<Node | string> {
  return [
    h(
      'details',
      { class: 'danger-zone' },
      h('summary', {}, 'Delete all data'),
      h('p', { class: 'muted small' }, 'Removes every comic, box, goal and wanted comic from your account, so you can start again. You can download a backup first.'),
      h('button', { class: 'btn btn--small btn--danger', type: 'button', onclick: () => deleteSheet(o) }, 'Delete all data\u2026'),
    ),
  ];
}

async function deleteEverything(userId: string) {
  const { error } = await supabase!.rpc('delete_my_data');
  if (error) {
    throw new Error(
      /delete_my_data/.test(error.message)
        ? 'Delete all data needs the milestone 9 migration (docs/SETUP.md, section 10).'
        : `Nothing was deleted: ${error.message}`,
    );
  }
  // Own cover photos, now that no comic points at them. Best effort.
  for (let round = 0; round < 50; round++) {
    const { data } = await supabase!.storage.from('photos').list(userId, { limit: 100 });
    const paths = (data ?? []).filter((f) => f.name).map((f) => `${userId}/${f.name}`);
    if (!paths.length) break;
    const { error: gone } = await supabase!.storage.from('photos').remove(paths);
    if (gone) break;
  }
}

function deleteSheet(o: SettingsOptions) {
  const { dialog, close } = openSheet('Delete all data');
  const lib = o.lib;
  const lines = deleteSummary({
    comics: lib.comics.length,
    boxes: lib.boxes.filter((b) => b.type !== 'inbox_bin').length,
    series: lib.series.length,
    wants: lib.wants.length,
    photos: lib.comics.filter((c) => c.ownPhoto).length,
  });
  const error = h('p', { class: 'status error', role: 'alert' });
  const typed = h('input', { autocomplete: 'off', autocapitalize: 'characters', spellcheck: 'false', 'aria-label': 'Type DELETE to confirm' }) as HTMLInputElement;
  const del = h('button', { class: 'btn btn--danger', type: 'submit', disabled: true }, 'Delete everything') as HTMLButtonElement;
  typed.addEventListener('input', () => (del.disabled = !deleteConfirmed(typed.value)));

  const backup = h('button', { class: 'btn', type: 'button' }, 'Download a backup first') as HTMLButtonElement;
  backup.addEventListener('click', async () => {
    backup.disabled = true;
    try {
      // Deleting takes your photos too, so this is the complete one.
      const r = await downloadEverything(o, (t) => (backup.textContent = t));
      backup.textContent = `Backup downloaded (${plural(r.comics, 'comic')}${r.photos ? `, ${plural(r.photos, 'photo')}` : ''})`;
      if (r.failed) error.textContent = `${plural(r.failed, 'photo')} couldn\u2019t be downloaded. Try again before you delete.`;
      backup.disabled = r.failed === 0;
    } catch (e) {
      error.textContent = e instanceof Error ? e.message : 'The backup failed.';
      backup.textContent = 'Download a backup first';
      backup.disabled = false;
    }
  });

  const form = h(
    'form',
    {
      class: 'edit-form',
      onsubmit: async (e: Event) => {
        e.preventDefault();
        if (!deleteConfirmed(typed.value)) return;
        del.disabled = true;
        error.textContent = '';
        try {
          await deleteEverything(o.userId);
          lastStatus = { text: 'All your data was deleted. Your account is ready for new comics.', error: false };
          close();
          await o.changed();
        } catch (err) {
          error.textContent = err instanceof Error ? err.message : 'The delete failed.';
          del.disabled = false;
        }
      },
    },
    h('h2', {}, 'Delete all data'),
    lines.length
      ? h('div', {}, h('p', {}, 'This deletes from your Inkbin account:'), h('ul', { class: 'delete-list' }, ...lines.map((l) => h('li', {}, l))))
      : h('p', {}, 'Your account has no comics, boxes or goals to delete.'),
    h('p', { class: 'muted small' }, 'Your sign-in, your settings and the shared comic details stay. This can\u2019t be undone.'),
    h('div', { class: 'stack' }, backup),
    h('label', { class: 'field' }, h('span', {}, 'Type DELETE to confirm'), typed),
    error,
    h('div', { class: 'row' }, del, h('button', { class: 'btn', type: 'button', onclick: close }, 'Cancel')),
  );
  dialog.append(form);
  dialog.showModal();
}

/** "Version 0.1.0 · build abc1234 · Dec 19, 2026", for the About section. */
function buildLine(): string {
  const built = new Date(__APP_BUILT__).toLocaleDateString(undefined, { year: 'numeric', month: 'short', day: 'numeric' });
  return [`Version ${__APP_VERSION__}`, __APP_COMMIT__ && `build ${__APP_COMMIT__}`, built].filter(Boolean).join(' \u00b7 ');
}
