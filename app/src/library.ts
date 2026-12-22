// Loading and saving the owner's collection for the core screens. Runs on the phone under
// row-level security, so every query only ever sees the signed-in user's rows.

import { listBoxes, needsUpdate, paidError } from './collection';
import type { KeyChoice } from './key';
import type { SavedIssue } from './lookup';
import {
  detailsWithRun,
  formFields,
  groupSeries,
  issueFields,
  manualDetails,
  nextYearSource,
  placeComics,
  type Box,
  type BoxType,
  parseValue,
  relinkFields,
  toComic,
  type Comic,
  type ComicFields,
  type CopyRow,
  type DetailKey,
  type Goal,
  type GoalRow,
  type IssueRow,
  type LabelColor,
  type Series,
} from './model';
import { CACHE_SECONDS, largePhoto, photoFiles, photoNames, shrinkPhoto } from './photo';
import { supabase } from './supabase';
import { metWants, type Want, type WantRow } from './tally';

const COPY_COLUMNS =
  'id, issue_id, box_id, photo_path, photo_source, condition, estimated_value, year_source, year_guess, needs_review, ' +
  'found_in_database, notes, added_at, manual_details, ' +
  'issue:issues (id, series_id, issue_number, cover_date, year, variant, printing, genres, characters, cover_image_url, ' +
  'cover_path, variant_art_missing, upc, series:series (id, title, run, publisher, start_year, end_year, total_issues))';

/** Columns added after the first release. One is left out once we learn its migration hasn't been run. */
let extraColumns = ['price_paid', 'is_key', 'key_reason'];

/** Loads copies with every column there is: asks again without a newer one the database doesn't have. */
export async function withExtraColumns<T extends { error: { message: string } | null }>(load: (extra: string) => PromiseLike<T>): Promise<T> {
  for (;;) {
    const r = await load(extraColumns.map((c) => `${c}, `).join(''));
    const absent = r.error && extraColumns.find((c) => r.error!.message.includes(c));
    if (!absent) return r;
    extraColumns = extraColumns.filter((c) => c !== absent);
  }
}

export interface Library {
  comics: Comic[];
  series: Series[];
  goals: Map<string, GoalRow>;
  /** The owner's boxes, inbox bin first, then in their order. */
  boxes: Box[];
  /** Comics picked for the Wanted list and not owned yet. */
  wants: Want[];
  /** How many of the comics are sample comics (Load sample comics). */
  sampleCount?: number;
}

/** Every copy the owner has, a page of 1000 at a time, plus their collecting goals. */
export async function loadLibrary(): Promise<Library> {
  const rows: CopyRow[] = [];
  for (let from = 0; ; from += 1000) {
    const { data, error } = await withExtraColumns((extra) =>
      supabase!
        .from('copies')
        .select(`${extra}${COPY_COLUMNS}`)
        .order('id')
        .range(from, from + 999),
    );
    if (error) throw new Error(`Could not load your comics: ${error.message}`);
    rows.push(...((data ?? []) as unknown as CopyRow[]));
    if (!data || data.length < 1000) break;
  }
  const goals = new Map<string, GoalRow>();
  // "featured" comes with the featured-series migration; until it runs, load without it.
  const goalRows = async (table: 'user_series' | 'user_manual_series', id: string): Promise<{ data: unknown[] | null; error: { message: string } | null }> => {
    const base: string = `${id}, collecting_goal, issue_count_override`;
    const r = await supabase!.from(table).select(`${base}, featured`);
    return r.error && /featured/.test(r.error.message) ? supabase!.from(table).select(base) : r;
  };
  const [db, manual, boxes, wantRows, samples] = await Promise.all([
    goalRows('user_series', 'series_id'),
    goalRows('user_manual_series', 'key'),
    listBoxes(),
    supabase!.from('wanted_comics').select('id, series_key, series_id, issue_id, title, run, issue, variant, note, saved:issues (cover_path, cover_image_url)').order('id'),
    // Missing until the milestone 9 migration runs: then there are no sample comics.
    supabase!.from('copies').select('id', { count: 'exact', head: true }).eq('sample', true),
  ]);
  for (const g of (db.data ?? []) as unknown as Array<GoalRow & { series_id: number }>) goals.set(`s:${g.series_id}`, g);
  // Before the milestone 4 migration runs this table is missing; typed series just have no goal yet.
  if (manual.error) console.warn('Collecting goals for typed series are unavailable', manual.error);
  for (const g of (manual.data ?? []) as unknown as Array<GoalRow & { key: string }>) goals.set(`m:${g.key}`, g);

  const comics = rows.map(toComic);
  placeComics(comics, boxes);
  const series = groupSeries(comics, goals);
  // Until the wanted_comics migration runs there are no picked comics.
  if (wantRows.error) console.warn('Wanted comics are unavailable', wantRows.error);
  let wants = ((wantRows.data ?? []) as Array<Record<string, unknown>>).map(
    (r): Want => ({
      id: r.id as number,
      seriesKey: r.series_key as string,
      seriesId: (r.series_id as number | null) ?? null,
      issueId: (r.issue_id as number | null) ?? null,
      title: r.title as string,
      run: (r.run as string) ?? '',
      issue: r.issue as string,
      variant: (r.variant as string) ?? '',
      note: (r.note as string | null) ?? null,
    }),
  );
  // A picked comic comes off the list once you own it.
  const met = metWants(wants, series);
  if (met.length) {
    const ids = new Set(met.map((w) => w.id));
    wants = wants.filter((w) => !ids.has(w.id));
    void supabase!.from('wanted_comics').delete().in('id', [...ids]).then(({ error }) => {
      if (error) console.warn('Could not clear wanted comics you now own', error);
    });
  }
  const wantedCovers = new Map(((wantRows.data ?? []) as unknown as Array<{ id: number; saved: Pick<IssueRow, 'cover_path' | 'cover_image_url'> | null }>).map((r) => [r.id, r.saved]));
  const toCopy = wants.filter((w) => w.issueId && wantedCovers.get(w.id)?.cover_image_url && !wantedCovers.get(w.id)!.cover_path);
  void copyCovers(comics, toCopy.map((w) => w.issueId!));
  return { comics, series, goals, boxes, wants, sampleCount: samples.error ? 0 : samples.count ?? 0 };
}

/** Sets a series' collecting goal and, for a full run, the owner's issue count (null = use the database's). */
export async function setGoal(s: Series, goal: Goal, count?: number | null) {
  const fields: Record<string, unknown> = { collecting_goal: goal };
  if (count !== undefined) fields.issue_count_override = count;
  const { error } = s.seriesId
    ? await supabase!.from('user_series').upsert({ series_id: s.seriesId, ...fields }, { onConflict: 'user_id,series_id' })
    : await supabase!.from('user_manual_series').upsert({ key: s.key.slice(2), ...fields }, { onConflict: 'user_id,key' });
  if (error) {
    throw new Error(
      /user_manual_series/.test(error.message)
        ? 'Goals for comics typed by hand need the milestone 4 migration (supabase/migrations/20261221000000_core_screens.sql).'
        : `Could not save the goal: ${error.message}`,
    );
  }
}

/** Sets one goal on many series at once (Accept all suggestions, Series with one comic). */
export async function setGoals(changes: Array<{ series: Series; goal: Exclude<Goal, null> }>) {
  const db = changes.filter((c) => c.series.seriesId).map((c) => ({ series_id: c.series.seriesId, collecting_goal: c.goal }));
  const typed = changes.filter((c) => !c.series.seriesId).map((c) => ({ key: c.series.key.slice(2), collecting_goal: c.goal }));
  const results = await Promise.all([
    db.length ? supabase!.from('user_series').upsert(db, { onConflict: 'user_id,series_id' }) : null,
    typed.length ? supabase!.from('user_manual_series').upsert(typed, { onConflict: 'user_id,key' }) : null,
  ]);
  const error = results.find((r) => r?.error)?.error;
  if (error) throw new Error(`Could not save the goals: ${error.message}`);
}

/** "Confirm all as they are": every comic waiting for review is taken as it is. */
export async function confirmAllReviews(): Promise<void> {
  const { error } = await supabase!.from('copies').update({ needs_review: false }).eq('needs_review', true);
  if (error) throw new Error(`Could not confirm them: ${error.message}`);
}

// ---------------------------------------------------------------- pictures

type Bucket = 'covers' | 'photos';
const signed = new Map<string, { url: string; until: number }>();
/**
 * Links to stock covers last a week and are kept on the phone, so covers show without asking
 * for links first. The owner's photos are private: their links last an hour and aren't kept.
 */
const LINK_SECONDS: Record<Bucket, number> = { covers: 7 * 86_400, photos: 3600 };
const LINKS_KEY = 'inkbin.coverLinks';

try {
  const kept = JSON.parse(localStorage.getItem(LINKS_KEY) ?? '[]') as Array<[string, { url: string; until: number }]>;
  for (const [path, link] of kept) if (link.until > Date.now()) signed.set(path, link);
} catch {
  /* nothing kept */
}

let keepTimer = 0;
function keepLinks() {
  clearTimeout(keepTimer);
  keepTimer = window.setTimeout(() => {
    try {
      localStorage.setItem(LINKS_KEY, JSON.stringify([...signed].filter(([path, link]) => path.startsWith('covers/') && link.until > Date.now())));
    } catch {
      /* the phone is full: they are asked for again next time */
    }
  }, 500);
}

/** On sign-out: forgets the links, and the pictures the service worker kept (vite.config.ts). */
export async function forgetPictures() {
  clearTimeout(keepTimer);
  signed.clear();
  askedCovers.clear();
  try {
    localStorage.removeItem(LINKS_KEY);
    await Promise.all(['inkbin-covers', 'inkbin-photos'].map((name) => caches.delete(name)));
  } catch {
    /* nothing was kept */
  }
}

/** Signed URLs for private storage paths, reused for most of the time they last. */
export async function signPaths(bucket: Bucket, paths: string[]): Promise<void> {
  const now = Date.now();
  const need = [...new Set(paths)].filter((p) => {
    const s = signed.get(`${bucket}/${p}`);
    return !s || s.until < now;
  });
  const seconds = LINK_SECONDS[bucket];
  for (let i = 0; i < need.length; i += 100) {
    const { data } = await supabase!.storage.from(bucket).createSignedUrls(need.slice(i, i + 100), seconds);
    for (const d of data ?? []) {
      if (d.signedUrl && d.path) signed.set(`${bucket}/${d.path}`, { url: d.signedUrl, until: now + seconds * 830 });
    }
  }
  if (need.length && bucket === 'covers') keepLinks();
}

/** Signs every thumbnail the given comics need. */
export async function signComics(comics: Comic[]) {
  await Promise.all([
    signPaths('photos', comics.filter((c) => c.ownPhoto).map((c) => c.photoPath!)),
    signPaths('covers', comics.filter((c) => !c.ownPhoto && c.coverPath).map((c) => c.coverPath!)),
  ]);
}

/** The thumbnail to show: the owner's photo, the stored database cover, then the database's own link. */
export function thumbUrl(c: Comic): string | null {
  if (c.ownPhoto) return signed.get(`photos/${c.photoPath}`)?.url ?? null;
  if (c.coverPath) return signed.get(`covers/${c.coverPath}`)?.url ?? c.coverUrl;
  return c.coverUrl;
}

/**
 * The large picture for the full-size view, fetched only when that opens: the larger copy of
 * the owner's photo, or the database's own picture. Null when the thumbnail is all there is.
 */
export async function fullUrl(c: Comic): Promise<string | null> {
  if (!c.ownPhoto) return c.coverUrl;
  const path = largePhoto(c.photoPath!);
  if (!path) return null;
  await signPaths('photos', [path]);
  return signed.get(`photos/${path}`)?.url ?? null;
}

/** "Add my own photo": uploads it under the owner's folder and makes it the comic's thumbnail. */
export async function addOwnPhoto(c: Comic, file: File, userId: string) {
  const { small, large, ext } = await shrinkPhoto(file);
  const names = photoNames(`${userId}/copy-${c.id}-${Date.now()}`, ext);
  const photos = supabase!.storage.from('photos');
  const drop = () => void photos.remove([names.large, names.small]);
  for (const [path, blob] of [[names.large, large], [names.small, small]] as const) {
    const { error } = await photos.upload(path, blob, { contentType: blob.type, cacheControl: CACHE_SECONDS });
    if (error) {
      drop();
      throw new Error(`Could not upload the photo: ${error.message}`);
    }
  }
  const { error: saved } = await supabase!.from('copies').update({ photo_path: names.small, photo_source: 'own_photo' }).eq('id', c.id);
  if (saved) {
    drop();
    throw new Error(`Could not save the photo: ${saved.message}`);
  }
  if (c.ownPhoto && c.photoPath) await photos.remove(photoFiles(c.photoPath));
}

// ---------------------------------------------------------------- copying stock covers (milestone 10.7)

/** Issues whose cover was asked for since the app opened, so one that can't be copied isn't asked for over and over. */
const askedCovers = new Set<number>();
let copyingCovers = false;

/**
 * Asks the lookup function to keep a small copy of the covers of comics that don't have one
 * yet: ones just added, restored or wanted. Runs behind the screen, two at a time; until a
 * copy is there, the database's own picture shows.
 */
async function copyCovers(comics: Comic[], wanted: number[]) {
  if (copyingCovers) return;
  const missing = [...comics.filter((c) => c.issueId && c.coverUrl && !c.coverPath).map((c) => c.issueId!), ...wanted];
  const ids = [...new Set(missing)].filter((id) => !askedCovers.has(id));
  if (!ids.length) return;
  copyingCovers = true;
  try {
    for (let i = 0; i < ids.length; i += 2) {
      const covers = ids.slice(i, i + 2);
      const { data, error } = await supabase!.functions.invoke<{ status: string }>('lookup', { body: { covers } });
      // Offline, signed out, busy, or an older function: leave the rest for the next time comics load.
      if (error || data?.status !== 'covers') return;
      for (const id of covers) askedCovers.add(id);
    }
  } catch (e) {
    console.warn('Could not copy covers', e);
  } finally {
    copyingCovers = false;
  }
}

// ---------------------------------------------------------------- saving a comic

/** A database issue a comic is (or is about to be) linked to. */
export interface LinkedIssue {
  id: number;
  seriesId: number;
  fields: Record<DetailKey, string>;
  hasCover: boolean;
}

export const linkFromLookup = (i: SavedIssue): LinkedIssue => ({
  id: i.id,
  seriesId: i.series_id ?? i.series.id,
  fields: issueFields(i as unknown as IssueRow),
  hasCover: !!(i.cover_path || i.cover_image_url),
});

export const linkFromComic = (c: Comic): LinkedIssue | null =>
  c.issueId && c.seriesId && c.dbFields
    ? { id: c.issueId, seriesId: c.seriesId, fields: c.dbFields as Record<DetailKey, string>, hasCover: !!(c.coverPath || c.coverUrl) }
    : null;

export interface SaveInput {
  /** The comic being edited, or null for Add by hand. */
  comic: Comic | null;
  fields: ComicFields;
  /** The database issue it is linked to now (kept, or found by a lookup), or null for none. */
  issue: LinkedIssue | null;
  yearChecked: boolean;
  /** The box it goes in; null leaves an existing comic where it is and puts a new one in the inbox bin. */
  boxId?: number | null;
  /** The key issue mark, when it changed. */
  key?: KeyChoice;
}

/** A saved comic is confirmed, so the scan's review notes (why, and the choices it found) go. The barcode stays. */
function confirmedDetails(m: Record<string, unknown> | null): Record<string, unknown> | null {
  if (!m) return m;
  const { reason: _reason, choices: _choices, ...rest } = m;
  return Object.keys(rest).length ? rest : null;
}

const keyRow = (k: KeyChoice) => ({ is_key: k.on, key_reason: k.reason || null });
const keyError = (message?: string) => (/is_key|key_reason/.test(message ?? '') ? needsUpdate('Marking key issues') : null);

/** Marks a comic as a key issue, or takes the mark off. */
export async function saveKey(c: Comic, key: KeyChoice) {
  const { error } = await supabase!.from('copies').update(keyRow(key)).eq('id', c.id);
  if (error) throw new Error(keyError(error.message) ?? `Could not save it: ${error.message}`);
}

/** Who made a saved issue, for the issue card. */
export async function issueCreators(issueId: number): Promise<SavedIssue['creators']> {
  const { data } = await supabase!.from('issues').select('creators').eq('id', issueId).maybeSingle();
  return ((data as { creators?: SavedIssue['creators'] } | null)?.creators ?? []) as SavedIssue['creators'];
}

/** Saves the edit sheet. Returns the copy's id. */
export async function saveComic({ comic, fields, issue, yearChecked, boxId, key }: SaveInput): Promise<number> {
  const db = issue?.fields ?? null;
  const before = comic ? formFields(comic) : null;
  const value = parseValue(fields.value);
  const row: Record<string, unknown> = {
    issue_id: issue?.id ?? null,
    manual_details: confirmedDetails(manualDetails(fields, db, comic?.manual ?? {})),
    found_in_database: !!issue,
    condition: fields.condition.trim() || null,
    estimated_value: value,
    notes: fields.notes.trim() || null,
    year_source: nextYearSource(fields, comic, db?.year ?? '', yearChecked),
    needs_review: false,
  };
  if (boxId) row.box_id = boxId;
  if (key) Object.assign(row, keyRow(key));
  if (fields.paid.trim() !== (before?.paid ?? '')) row.price_paid = parseValue(fields.paid);
  if (!row.issue_id && !row.manual_details) throw new Error('Type at least a series or an issue number.');
  if (!before || before.condition !== fields.condition.trim()) row.condition_source = row.condition ? 'owner' : null;
  if (!before || before.value !== fields.value.trim()) {
    row.value_source = value === null ? null : 'owner';
    row.value_updated_at = value === null ? null : new Date().toISOString();
  }
  if (issue && !comic?.ownPhoto) row.photo_source = issue.hasCover ? 'stock_cover' : null;
  if (!issue && !comic?.ownPhoto) row.photo_source = null;

  let id = comic?.id;
  if (id) {
    const { error } = await supabase!.from('copies').update(row).eq('id', id);
    if (error) throw new Error(paidError(error.message) ?? keyError(error.message) ?? `Could not save the comic: ${error.message}`);
  } else {
    const inbox = boxId ? null : (await listBoxes())[0];
    const { data, error } = await supabase!
      .from('copies')
      .insert({ box_id: inbox?.id ?? null, ...row })
      .select('id')
      .single();
    if (error || !data) throw new Error(paidError(error?.message) ?? keyError(error?.message) ?? `Could not save the comic: ${error?.message}`);
    id = data.id as number;
  }
  if (issue) {
    await supabase!
      .from('user_series')
      .upsert({ series_id: issue.seriesId }, { onConflict: 'user_id,series_id', ignoreDuplicates: true });
  }
  return id!;
}

export async function deleteComic(c: Comic) {
  const { error } = await supabase!.from('copies').delete().eq('id', c.id);
  if (error) throw new Error(`Could not delete the comic: ${error.message}`);
  if (c.ownPhoto && c.photoPath) await supabase!.storage.from('photos').remove(photoFiles(c.photoPath));
}

// ---------------------------------------------------------------- runs and years (milestone 6)

/** Saves a change to many copies, a few at a time. Returns how many saved; throws after the rest are tried. */
export async function updateCopies(changes: Array<{ id: number; row: Record<string, unknown> }>): Promise<number> {
  let saved = 0;
  let failure = '';
  for (let i = 0; i < changes.length; i += 6) {
    const results = await Promise.all(
      changes.slice(i, i + 6).map(({ id, row }) => supabase!.from('copies').update(row).eq('id', id)),
    );
    for (const r of results) {
      if (r.error) failure ||= r.error.message;
      else saved++;
    }
  }
  if (failure) throw new Error(`Saved ${saved} of ${changes.length}. The rest failed: ${failure}`);
  return saved;
}

/** Puts comics in other runs, as typed (Sort into runs, or Keep it as typed). */
export async function saveRuns(changes: Array<{ comic: Comic; run: string }>): Promise<number> {
  const rows = changes.map(({ comic, run }) => {
    const manual_details = detailsWithRun(comic, run);
    if (!manual_details && !comic.issueId) throw new Error(`${comic.series || 'A comic'} #${comic.issue} needs a series or a run.`);
    return { id: comic.id, row: { manual_details } };
  });
  return updateCopies(rows);
}

/** Moves a comic to another database issue: the same comic, found in the right run. */
export async function relinkCopy(c: Comic, issue: SavedIssue) {
  const link = linkFromLookup(issue);
  const row: Record<string, unknown> = { issue_id: link.id, found_in_database: true, ...relinkFields(c, link.fields) };
  if (!c.ownPhoto) row.photo_source = link.hasCover ? 'stock_cover' : null;
  const { error } = await supabase!.from('copies').update(row).eq('id', c.id);
  if (error) throw new Error(`Could not move ${c.series} #${c.issue}: ${error.message}`);
  await supabase!
    .from('user_series')
    .upsert({ series_id: link.seriesId }, { onConflict: 'user_id,series_id', ignoreDuplicates: true });
}

// ---------------------------------------------------------------- boxes (milestone 7)

export interface BoxInput {
  name: string;
  type: BoxType;
  location: string;
  notes?: string;
  color?: LabelColor | null;
}

const boxError = (message: string) => (/notes|label_color|pinned|is_default/.test(message) && /column/.test(message) ? needsUpdate('Saving box notes, colors and pins') : null);
/** Only what was filled in, so a plain box still saves before the migration runs. */
const boxDetails = (input: BoxInput, before?: Box) => ({
  ...((input.notes ?? '').trim() === (before?.notes ?? '') ? {} : { notes: (input.notes ?? '').trim() || null }),
  ...((input.color ?? null) === (before?.label_color ?? null) ? {} : { label_color: input.color ?? null }),
});

/** Box names must differ, because a restore from a backup finds boxes by name. */
function checkName(name: string, boxes: Box[], self?: number) {
  const n = name.trim();
  if (!n) throw new Error('Give the box a name.');
  if (n.length > 60) throw new Error('Keep the name under 60 characters.');
  if (boxes.some((b) => b.id !== self && b.name.trim().toLowerCase() === n.toLowerCase())) {
    throw new Error(`You already have a box called \u201c${n}\u201d.`);
  }
  return n;
}

export async function createBox(input: BoxInput, boxes: Box[]): Promise<number> {
  const name = checkName(input.name, boxes);
  if (input.type === 'inbox_bin') throw new Error('You already have an inbox bin.');
  const last = Math.max(0, ...boxes.map((b) => b.sort_order));
  const { data, error } = await supabase!
    .from('boxes')
    .insert({ name, type: input.type, location: input.location.trim() || null, sort_order: last + 1, ...boxDetails(input) })
    .select('id')
    .single();
  if (error || !data) throw new Error(boxError(error?.message ?? '') ?? `Could not make the box: ${error?.message}`);
  return data.id as number;
}

export async function updateBox(box: Box, input: BoxInput, boxes: Box[]) {
  const name = checkName(input.name, boxes, box.id);
  // The inbox bin stays the inbox bin, and no other box can become one.
  const type = box.type === 'inbox_bin' ? 'inbox_bin' : input.type === 'inbox_bin' ? box.type : input.type;
  const { error } = await supabase!
    .from('boxes')
    .update({ name, type, location: input.location.trim() || null, ...boxDetails(input, box) })
    .eq('id', box.id);
  if (error) throw new Error(boxError(error.message) ?? `Could not save the box: ${error.message}`);
}

/** Pins a box under the inbox bin, or unpins it. An unpinned box stops taking new comics. */
export async function pinBox(box: Box, pinned: boolean) {
  const { error } = await supabase!.from('boxes').update(pinned ? { pinned } : { pinned, is_default: false }).eq('id', box.id);
  if (error) throw new Error(boxError(error.message) ?? `Could not save it: ${error.message}`);
}

/** Makes a box the one new scans go into, or puts that back to the inbox bin. */
export async function setDefaultBox(box: Box, on: boolean) {
  // One at a time: the last one first, or the database refuses the second.
  const off = await supabase!.from('boxes').update({ is_default: false }).eq('is_default', true);
  const { error } = off.error || !on ? off : await supabase!.from('boxes').update({ is_default: true, pinned: true }).eq('id', box.id);
  if (error) throw new Error(boxError(error.message) ?? `Could not save it: ${error.message}`);
}

/** Removes a box. Its comics go back to the inbox bin first, so none are left without a box. */
export async function deleteBox(box: Box, boxes: Box[]) {
  if (box.type === 'inbox_bin') throw new Error('The inbox bin can\u2019t be removed.');
  const inbox = boxes.find((b) => b.type === 'inbox_bin');
  if (!inbox) throw new Error('Could not find your inbox bin.');
  const { error: moved } = await supabase!.from('copies').update({ box_id: inbox.id }).eq('box_id', box.id);
  if (moved) throw new Error(`Could not move its comics to the inbox bin: ${moved.message}`);
  const { error } = await supabase!.from('boxes').delete().eq('id', box.id);
  if (error) throw new Error(`Could not remove the box: ${error.message}`);
}

/** Saves new sort orders (Move up, Move down). */
export async function saveBoxOrder(changes: Array<{ id: number; sort_order: number }>) {
  const results = await Promise.all(changes.map((c) => supabase!.from('boxes').update({ sort_order: c.sort_order }).eq('id', c.id)));
  const error = results.find((r) => r.error)?.error;
  if (error) throw new Error(`Could not save the order: ${error.message}`);
}

/** Puts comics in a box, up to 200 per request. */
export async function moveCopies(ids: number[], boxId: number): Promise<void> {
  for (let i = 0; i < ids.length; i += 200) {
    const { error } = await supabase!.from('copies').update({ box_id: boxId }).in('id', ids.slice(i, i + 200));
    if (error) throw new Error(`Could not move ${ids.length === 1 ? 'the comic' : 'the comics'}: ${error.message}`);
  }
}

/** Shows a series in the home screen's long box, or stops showing it there. */
export async function setFeatured(s: Series, featured: boolean) {
  const { error } = s.seriesId
    ? await supabase!.from('user_series').upsert({ series_id: s.seriesId, featured }, { onConflict: 'user_id,series_id' })
    : await supabase!.from('user_manual_series').upsert({ key: s.key.slice(2), featured }, { onConflict: 'user_id,key' });
  if (error) {
    throw new Error(
      /featured/.test(error.message)
        ? 'Featuring a series needs the migration supabase/migrations/20261222000000_featured_series.sql (run it in the Supabase SQL Editor).'
        : `Could not save it: ${error.message}`,
    );
  }
}

/** The newest inbox comic the owner chose to leave there (Leave them there). 0 before the migration runs. */
export async function loadInboxSeen(): Promise<number> {
  const { data, error } = await supabase!.from('user_settings').select('inbox_seen').maybeSingle();
  if (error) return 0;
  return Number((data as { inbox_seen?: number } | null)?.inbox_seen) || 0;
}

export async function saveInboxSeen(userId: string, id: number) {
  const { error } = await supabase!.from('user_settings').update({ inbox_seen: id }).eq('user_id', userId);
  if (error) console.warn('Could not save Leave them there to your account; it is kept on this device', error);
}

// ---------------------------------------------------------------- wanted comics (milestone 8)

const wantError = (message: string) =>
  /wanted_comics/.test(message) && /exist|schema cache/.test(message)
    ? 'The wanted list needs a database update first (supabase/migrations/20261223000000_wanted_comics.sql).'
    : `Could not save it: ${message}`;

/** Adds comics to the Wanted list. Ones already on it are left as they are. */
export async function addWants(rows: Array<Record<string, unknown>>) {
  if (!rows.length) return;
  const { error } = await supabase!
    .from('wanted_comics')
    .upsert(rows, { onConflict: 'user_id,series_key,issue,variant', ignoreDuplicates: true });
  if (error) throw new Error(wantError(error.message));
}

/** Takes a comic off the Wanted list by what it is, when its row id isn't known. */
export async function removeWantRow(row: WantRow) {
  const { error } = await supabase!
    .from('wanted_comics')
    .delete()
    .eq('series_key', row.series_key)
    .eq('issue', row.issue)
    .eq('variant', row.variant);
  if (error) throw new Error(wantError(error.message));
}

export async function removeWant(id: number) {
  const { error } = await supabase!.from('wanted_comics').delete().eq('id', id);
  if (error) throw new Error(wantError(error.message));
}

// ---------------------------------------------------------------- deleting with undo (milestone 10.5)

/** A delete that can still be taken back. */
export interface Deleted {
  /** Puts back everything the delete removed. The comics come back with new ids. */
  undo: () => Promise<void>;
  /** Ends the chance to undo: the owner's own photos are removed from storage. */
  finish: () => void;
}

type Row = Record<string, unknown>;

/** Deletes rows in groups of 200, saving each row first so it can be put back. */
async function takeRows(table: string, column: string, values: Array<number | string>): Promise<Row[]> {
  const saved: Row[] = [];
  for (let i = 0; i < values.length; i += 200) {
    const part = values.slice(i, i + 200);
    const { data, error } = await supabase!.from(table).select('*').in(column, part);
    if (error) throw new Error(`Could not read what to delete: ${error.message}`);
    saved.push(...((data ?? []) as Row[]));
  }
  for (let i = 0; i < values.length; i += 200) {
    const { error } = await supabase!.from(table).delete().in(column, values.slice(i, i + 200));
    if (error) {
      // Put back whatever went in an earlier group, so a failure leaves nothing half done.
      if (i) await putBack(table, saved.filter((r) => values.slice(0, i).includes(r[column] as number | string)));
      throw new Error(`Could not delete: ${error.message}`);
    }
  }
  return saved;
}

/** Inserts saved rows again. Identity ids are made fresh; everything else is as it was. */
async function putBack(table: string, rows: Row[], conflict?: string) {
  if (!rows.length) return;
  const clean = table === 'copies' || table === 'wanted_comics' ? rows.map(({ id: _id, ...rest }) => rest) : rows;
  for (let i = 0; i < clean.length; i += 200) {
    const part = clean.slice(i, i + 200);
    const { error } = conflict
      ? await supabase!.from(table).upsert(part, { onConflict: conflict, ignoreDuplicates: true })
      : await supabase!.from(table).insert(part);
    if (error) throw new Error(`Could not put it back: ${error.message}`);
  }
}

const photosOf = (rows: Row[]) =>
  rows.filter((r) => r.photo_source === 'own_photo' && typeof r.photo_path === 'string').flatMap((r) => photoFiles(r.photo_path as string));

/**
 * Deletes comics, and with a series also its collecting goal and the comics of it on the wanted list.
 * Returns how to undo it. Photos stay in storage until finish(), so Undo brings them back too.
 */
export async function deleteWithUndo(ids: number[], series?: Pick<Series, 'key' | 'seriesId'>): Promise<Deleted> {
  const copies = ids.length ? await takeRows('copies', 'id', ids) : [];
  let goal: Row[] = [];
  let wants: Row[] = [];
  if (series && series.key !== 'm:|') {
    const goalTable = series.seriesId ? 'user_series' : 'user_manual_series';
    const goalKey = series.seriesId ? 'series_id' : 'key';
    const goalValue = series.seriesId ?? series.key.slice(2);
    const g = await supabase!.from(goalTable).select('*').eq(goalKey, goalValue);
    goal = (g.data ?? []) as Row[];
    if (goal.length) await supabase!.from(goalTable).delete().eq(goalKey, goalValue);
    const w = await supabase!.from('wanted_comics').select('*').eq('series_key', series.key);
    wants = (w.data ?? []) as Row[];
    if (wants.length) await supabase!.from('wanted_comics').delete().eq('series_key', series.key);
  }
  let done = false;
  return {
    undo: async () => {
      if (done) throw new Error('It\u2019s too late to undo that.');
      done = true;
      await putBack('copies', copies);
      if (goal.length && series) {
        await putBack(series.seriesId ? 'user_series' : 'user_manual_series', goal, series.seriesId ? 'user_id,series_id' : 'user_id,key');
      }
      await putBack('wanted_comics', wants, 'user_id,series_key,issue,variant');
    },
    finish: () => {
      if (done) return;
      done = true;
      const paths = photosOf(copies);
      if (paths.length) void supabase!.storage.from('photos').remove(paths);
    },
  };
}

// ---------------------------------------------------------------- missing issues (milestone 10.5)

const ISSUE_COLUMNS =
  'id, series_id, issue_number, cover_date, year, variant, printing, upc, genres, characters, creators, cover_image_url, ' +
  'cover_path, variant_art_missing, series:series (id, title, run, publisher, start_year, end_year, total_issues)';

/**
 * An issue of a database series already saved in Inkbin's shared issue table (no outside lookup).
 * Prefers the main cover over variants. Null when it hasn't been looked up by anyone yet.
 */
export async function savedIssue(seriesId: number, issue: string): Promise<SavedIssue | null> {
  const number = issue.trim().replace(/^#/, '');
  const { data, error } = await supabase!
    .from('issues')
    .select(ISSUE_COLUMNS)
    .eq('series_id', seriesId)
    .eq('issue_number', number)
    .order('printing')
    .limit(10);
  if (error || !data?.length) return null;
  const rows = data as unknown as SavedIssue[];
  return rows.find((r) => !r.variant) ?? rows[0];
}

/** Which series this is in Metron, or else in Comic Vine. */
export async function databaseSeries(seriesId: number): Promise<{ source: 'metron' | 'comicvine'; id: number } | null> {
  const { data } = await supabase!.from('series').select('metron_id, comicvine_id').eq('id', seriesId).maybeSingle();
  if (data?.metron_id) return { source: 'metron', id: data.metron_id as number };
  return data?.comicvine_id ? { source: 'comicvine', id: data.comicvine_id as number } : null;
}

/** A cover to show for a saved issue: Inkbin's stored copy (signed), else the database's link. */
export async function issueCover(i: Pick<SavedIssue, 'cover_path' | 'cover_image_url'>): Promise<string | null> {
  if (i.cover_path) {
    await signPaths('covers', [i.cover_path]);
    return signed.get(`covers/${i.cover_path}`)?.url ?? i.cover_image_url;
  }
  return i.cover_image_url;
}
