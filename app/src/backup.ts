// Backups and spreadsheet exports. Pure functions, so `npm test` covers them; the network
// side (loading rows, saving restored ones) is in settings.ts.
//
// A backup holds the owner's own rows (copies, boxes, collecting goals) plus, for each copy,
// what the comic was: database ids and the details as shown. That way a restore can link a
// copy back to its database issue, or keep it as typed if the issue isn't there.

import { BOX_TYPES, DETAIL_KEYS, LABEL_COLORS, toComic, type Box, type BoxSummary, type Comic, type CopyRow } from './model.ts';
import { photoFiles } from './photo.ts';

export const BACKUP_FORMAT = 'inkbin-backup';
export const BACKUP_VERSION = 1;

/** A copies row with every column, as loaded for a backup. */
export interface FullCopyRow extends CopyRow {
  condition_source: string | null;
  value_source: string | null;
  value_updated_at: string | null;
  issue: (CopyRow['issue'] & { metron_id?: number | null; comicvine_id?: number | null }) | null;
}

/** Notes, label color and pins since milestone 10.8; older backups have none. */
export type BoxRow = Box;

/** A series' goal as backed up. featured since milestone 10.8. */
interface GoalFields {
  collecting_goal: string | null;
  issue_count_override: number | null;
  notes: string | null;
  featured?: boolean;
}

export interface BackupCopy {
  /** The copy's own fields. */
  copy: {
    id: number;
    issue_id: number | null;
    box_id: number | null;
    photo_path: string | null;
    photo_source: string | null;
    condition: string | null;
    condition_source: string | null;
    estimated_value: number | null;
    /** Since milestone 10.6; older backups have none. */
    price_paid?: number | null;
    /** Since milestone 10.8. */
    is_key?: boolean;
    key_reason?: string | null;
    value_source: string | null;
    value_updated_at: string | null;
    year_source: string | null;
    year_guess: number | null;
    needs_review: boolean;
    found_in_database: boolean;
    notes: string | null;
    added_at: string;
    manual_details: Record<string, unknown> | null;
  };
  /** Which database issue it was, so a restore can find it again. */
  issue: { metron_id: number | null; comicvine_id: number | null; series_id: number } | null;
  /** The comic as shown in the app (database values with the owner's changes on top). */
  details: Record<string, string>;
}

export interface Backup {
  format: typeof BACKUP_FORMAT;
  version: number;
  exported_at: string;
  boxes: BoxRow[];
  copies: BackupCopy[];
  series_goals: Array<GoalFields & { series_id: number }>;
  manual_series_goals: Array<GoalFields & { key: string }>;
  /** Comics picked for the Wanted list (since milestone 8; older backups have none). */
  wanted: WantedRow[];
}

/** A wanted_comics row as backed up. */
export interface WantedRow {
  series_key: string;
  series_id: number | null;
  issue_id: number | null;
  title: string;
  run: string;
  issue: string;
  variant: string;
  note: string | null;
}

export function shownDetails(c: Comic): Record<string, string> {
  return {
    series: c.series,
    run: c.run,
    issue: c.issue,
    publisher: c.publisher,
    year: c.year ? String(c.year) : '',
    cover_date: c.coverDate,
    variant: c.variant,
    genres: c.genres.join(', '),
    characters: c.characters.join(', '),
  };
}

export function buildBackup(
  rows: FullCopyRow[],
  boxes: BoxRow[],
  seriesGoals: Backup['series_goals'],
  manualGoals: Backup['manual_series_goals'],
  now = new Date(),
  wanted: WantedRow[] = [],
): Backup {
  return {
    format: BACKUP_FORMAT,
    version: BACKUP_VERSION,
    exported_at: now.toISOString(),
    boxes,
    copies: rows.map((r) => ({
      copy: {
        id: r.id,
        issue_id: r.issue_id,
        box_id: r.box_id,
        photo_path: r.photo_path,
        photo_source: r.photo_source,
        condition: r.condition,
        condition_source: r.condition_source,
        estimated_value: r.estimated_value === null ? null : Number(r.estimated_value),
        ...(r.price_paid === null || r.price_paid === undefined ? {} : { price_paid: Number(r.price_paid) }),
        ...(typeof r.is_key === 'boolean' ? { is_key: r.is_key, key_reason: r.key_reason ?? null } : {}),
        value_source: r.value_source,
        value_updated_at: r.value_updated_at,
        year_source: r.year_source,
        year_guess: r.year_guess,
        needs_review: r.needs_review,
        found_in_database: r.found_in_database,
        notes: r.notes,
        added_at: r.added_at,
        manual_details: r.manual_details,
      },
      issue: r.issue
        ? { metron_id: r.issue.metron_id ?? null, comicvine_id: r.issue.comicvine_id ?? null, series_id: r.issue.series_id }
        : null,
      details: shownDetails(toComic(r)),
    })),
    series_goals: seriesGoals,
    manual_series_goals: manualGoals,
    wanted,
  };
}

/** Checks a file is an Inkbin backup. Throws a message for the owner when it isn't. */
export function parseBackup(text: string): Backup {
  let data: unknown;
  try {
    data = JSON.parse(text);
  } catch {
    throw new Error('That file isn\u2019t a backup: it isn\u2019t JSON.');
  }
  const b = data as Partial<Backup>;
  if (!b || b.format !== BACKUP_FORMAT || !Array.isArray(b.copies)) {
    throw new Error('That file isn\u2019t an Inkbin backup.');
  }
  if ((b.version ?? 0) > BACKUP_VERSION) {
    throw new Error('That backup was made by a newer version of Inkbin. Reload the app and try again.');
  }
  for (const c of b.copies) {
    if (!c || typeof c !== 'object' || !c.copy || typeof c.copy.added_at !== 'string' || !c.details) {
      throw new Error('That backup is damaged: a comic in it is missing its details.');
    }
  }
  return {
    format: BACKUP_FORMAT,
    version: b.version ?? 1,
    exported_at: String(b.exported_at ?? ''),
    boxes: Array.isArray(b.boxes) ? b.boxes : [],
    copies: b.copies,
    series_goals: Array.isArray(b.series_goals) ? b.series_goals : [],
    manual_series_goals: Array.isArray(b.manual_series_goals) ? b.manual_series_goals : [],
    wanted: Array.isArray(b.wanted) ? b.wanted.filter((w) => w && typeof w.series_key === 'string' && typeof w.title === 'string' && typeof w.issue === 'string') : [],
  };
}

/**
 * Identifies a copy across a backup and a restore: the same comic added at the same moment.
 * Ids can't be used, because a restored copy gets a new one.
 */
export function fingerprint(details: Record<string, string>, addedAt: string): string {
  const t = Date.parse(addedAt);
  const what = ['series', 'run', 'issue', 'variant'].map((k) => (details[k] ?? '').trim().toLowerCase()).join('|');
  return `${what}@${Number.isFinite(t) ? t : addedAt}`;
}

export interface RestorePlan {
  /** Rows to insert into copies (box_id filled in later from boxName). */
  inserts: Array<{ row: Record<string, unknown>; boxName: string | null; seriesId: number | null; unlinked: boolean; photo: { from: string; to: string } | null }>;
  /** Already in the collection. */
  skipped: number;
  /** Boxes the restore needs that the owner doesn't have, by name. */
  newBoxes: BoxRow[];
}

/**
 * Works out what a restore adds. It only ever adds: comics already in the collection are
 * skipped, and nothing is changed or deleted.
 *
 * issueIds maps a backup copy's issue to an issue that exists now (by id, Metron id or
 * Comic Vine id); a copy whose issue is gone keeps everything as typed details.
 */
export function planRestore(
  backup: Backup,
  existingFingerprints: Set<string>,
  findIssue: (c: BackupCopy) => number | null,
  boxNames: Set<string>,
  userId: string,
  /** With a complete backup: where a photo in the file will be stored, or null when the file doesn't have it. */
  photoPath: (path: string) => string | null = () => null,
): RestorePlan {
  const boxesById = new Map(backup.boxes.map((b) => [b.id, b]));
  const seen = new Set(existingFingerprints);
  const plan: RestorePlan = { inserts: [], skipped: 0, newBoxes: [] };
  const wantBoxes = new Map<string, BoxRow>();

  for (const c of backup.copies) {
    const fp = fingerprint(c.details, c.copy.added_at);
    if (seen.has(fp)) {
      plan.skipped++;
      continue;
    }
    seen.add(fp);
    const issueId = c.copy.issue_id === null ? null : findIssue(c);
    let manual = c.copy.manual_details;
    if (c.copy.issue_id !== null && issueId === null) {
      // The database issue isn't here any more: keep the comic as it was shown.
      manual = { ...(manual ?? {}) };
      for (const k of DETAIL_KEYS) if (c.details[k]) manual[k] = c.details[k];
    }
    const photo = c.copy.photo_source === 'own_photo' ? c.copy.photo_path : null;
    const packed = photo ? photoPath(photo) : null;
    const ownPhoto = !!packed || !!photo?.startsWith(`${userId}/`);
    const box = c.copy.box_id === null ? null : boxesById.get(c.copy.box_id) ?? null;
    if (box && box.type !== 'inbox_bin' && !boxNames.has(box.name.toLowerCase())) wantBoxes.set(box.name.toLowerCase(), box);
    plan.inserts.push({
      boxName: box ? (box.type === 'inbox_bin' ? null : box.name) : null,
      unlinked: c.copy.issue_id !== null && issueId === null,
      seriesId: issueId === null ? null : (c.issue?.series_id ?? null),
      photo: photo && packed ? { from: photo, to: packed } : null,
      row: {
        issue_id: issueId,
        manual_details: manual && Object.keys(manual).length ? manual : null,
        // From the complete backup, or one still in this account's storage.
        photo_path: ownPhoto ? (packed ?? photo) : null,
        photo_source: ownPhoto ? 'own_photo' : issueId !== null && c.copy.photo_source === 'stock_cover' ? 'stock_cover' : null,
        condition: c.copy.condition,
        condition_source: c.copy.condition_source,
        estimated_value: c.copy.estimated_value,
        // Left out when there is none, so a restore works before the price_paid migration.
        ...(typeof c.copy.price_paid === 'number' ? { price_paid: c.copy.price_paid } : {}),
        ...(typeof c.copy.is_key === 'boolean' ? { is_key: c.copy.is_key, key_reason: c.copy.is_key ? String(c.copy.key_reason ?? '').slice(0, 200) || null : null } : {}),
        value_source: c.copy.value_source,
        value_updated_at: c.copy.value_updated_at,
        year_source: c.copy.year_source,
        year_guess: c.copy.year_guess,
        needs_review: c.copy.needs_review,
        found_in_database: issueId !== null,
        notes: c.copy.notes,
        added_at: c.copy.added_at,
      },
    });
  }
  plan.newBoxes = [...wantBoxes.values()];
  return plan;
}

/** The boxes row for a box from a backup. Newer details are left out when there are none. */
export function boxInsert(b: BoxRow, hasDefault: boolean): Record<string, unknown> {
  const color = LABEL_COLORS.find((c) => c === b.label_color);
  return {
    name: b.name,
    type: b.type,
    location: b.location,
    sort_order: b.sort_order,
    ...(b.notes ? { notes: String(b.notes).slice(0, 2000) } : {}),
    ...(color ? { label_color: color } : {}),
    ...(b.pinned ? { pinned: true } : {}),
    // Only one box can take new scans; the one chosen now stays.
    ...(b.pinned && b.is_default && !hasDefault ? { is_default: true } : {}),
  };
}

/**
 * The goals a restore saves: a goal where none is set now, and Featured on home for series the
 * account didn't have. What is set now always stays.
 */
export function planGoals<K extends 'series_id' | 'key', T extends GoalFields & Record<K, number | string>>(key: K, backup: T[], now: T[]): Array<GoalFields & Record<K, T[K]>> {
  const have = new Map(now.map((g) => [g[key], g]));
  const featuredKnown = [...backup, ...now].some((g) => typeof g.featured === 'boolean');
  return backup.flatMap((g) => {
    const mine = have.get(g[key]);
    const goal = !!g.collecting_goal && !mine?.collecting_goal;
    if (!goal && !(g.featured && !mine)) return [];
    const from = goal ? g : mine;
    return [
      {
        [key]: g[key],
        collecting_goal: from?.collecting_goal ?? null,
        issue_count_override: from?.issue_count_override ?? null,
        notes: from?.notes ?? null,
        ...(featuredKnown ? { featured: mine ? !!mine.featured : !!g.featured } : {}),
      } as GoalFields & Record<K, T[K]>,
    ];
  });
}

// ---------------------------------------------------------------- the complete backup (ZIP)

export const ZIP_BACKUP = 'inkbin-backup.json';
export const ZIP_SETTINGS = 'inkbin-settings.json';
export const ZIP_PHOTOS = 'photos/';

/** Settings in a complete backup. Never the AI key: that stays in the account's vault. */
export interface SettingsBackup {
  format: 'inkbin-settings';
  version: 1;
  theme: 'device' | 'light' | 'dark';
  /** Series showing their full run although only what you have is collected. */
  show_full_run: string[];
}

export function parseSettings(text: string): Pick<SettingsBackup, 'theme' | 'show_full_run'> | null {
  try {
    const s = JSON.parse(text) as Partial<SettingsBackup> | null;
    if (s?.format !== 'inkbin-settings') return null;
    return {
      theme: s.theme === 'light' || s.theme === 'dark' ? s.theme : 'device',
      show_full_run: Array.isArray(s.show_full_run) ? s.show_full_run.filter((k) => typeof k === 'string' && k.length <= 310) : [],
    };
  } catch {
    return null;
  }
}

/** The last part of a storage path: photos in the ZIP are named after it. */
export const photoName = (path: string) => path.slice(path.lastIndexOf('/') + 1);

/** The photos of the owner's comics, each with its stored files (the small one first). */
export const photosToSave = (rows: Array<Pick<CopyRow, 'photo_path' | 'photo_source'>>): string[][] =>
  [...new Set(rows.filter((r) => r.photo_source === 'own_photo' && r.photo_path).map((r) => r.photo_path!))].map(photoFiles);

/**
 * Sorts out the files of an opened ZIP. A computer that repacked it may have put everything in a
 * folder and added files of its own.
 */
export function sortZip<T>(files: Map<string, T>): { backup: T; settings: T | null; photos: Map<string, T> } {
  const at = [...files.keys()].filter((n) => !n.startsWith('__MACOSX/') && (n === ZIP_BACKUP || n.endsWith(`/${ZIP_BACKUP}`))).sort((a, b) => a.length - b.length)[0];
  if (at === undefined) throw new Error('That ZIP isn\u2019t an Inkbin backup: it has no inkbin-backup.json.');
  const root = at.slice(0, -ZIP_BACKUP.length);
  const photos = new Map<string, T>();
  for (const [name, file] of files) {
    const rest = name.startsWith(root + ZIP_PHOTOS) ? name.slice(root.length + ZIP_PHOTOS.length) : '';
    if (/^[\w-][\w.-]*\.(webp|jpe?g|png|heic)$/i.test(rest)) photos.set(rest, file);
  }
  return { backup: files.get(at)!, settings: files.get(root + ZIP_SETTINGS) ?? null, photos };
}

/** What is in the ZIP, for someone opening it on a computer years from now. */
export const zipReadme = (now: Date, comics: number, photos: number) =>
  [
    `Inkbin complete backup, ${now.toISOString().slice(0, 10)}`,
    `${comics} comics, ${photos} of your own cover photos`,
    '',
    'inkbin-backup.json    Everything: comics, boxes, collecting goals, wanted list. Restore reads this one.',
    'inkbin-comics.csv     The comics as a spreadsheet, one per row.',
    'inkbin-boxes.csv      The boxes: where they are, notes, how many comics.',
    'inkbin-settings.json  Your color setting and which series show their full run.',
    'photos/               Your own cover photos. -400 is the small copy, -1200 the large one.',
    '',
    'To put it back: Inkbin > Settings > Restore from a backup, and pick this ZIP file.',
    'Stock covers are not in here. Inkbin gets them again from the comic database.',
    '',
  ].join('\r\n');

// ---------------------------------------------------------------- CSV

/**
 * One CSV cell. Text that a spreadsheet would run as a formula (starting with = + - @,
 * or a tab or carriage return) gets a leading apostrophe; everything is quoted.
 */
export function csvCell(v: unknown): string {
  let s = v === null || v === undefined ? '' : String(v);
  if (/^[=+\-@\t\r]/.test(s)) s = `'${s}`;
  return `"${s.replace(/"/g, '""')}"`;
}

export const CSV_COLUMNS = [
  'Series',
  'Run',
  'Issue',
  'Variant',
  'Publisher',
  'Year',
  'Year checked',
  'Cover date',
  'Genre',
  'Characters',
  'Condition',
  'Estimated value',
  'Notes',
  'Box',
  'Needs review',
  'In database',
  'Barcode',
  'Added',
  'Price paid',
  'Key issue',
  'Key reason',
];

export function toCsv(comics: Comic[], boxName: (id: number | null) => string, checked: (c: Comic) => boolean): string {
  const lines = [CSV_COLUMNS.map(csvCell).join(',')];
  const sorted = [...comics].sort(
    (a, b) => a.series.localeCompare(b.series) || a.run.localeCompare(b.run) || (a.num ?? 1e9) - (b.num ?? 1e9) || a.id - b.id,
  );
  for (const c of sorted) {
    lines.push(
      [
        c.series,
        c.run,
        c.issue,
        c.variant,
        c.publisher,
        c.year ?? '',
        checked(c) ? 'yes' : 'no',
        c.coverDate,
        c.genres.join(', '),
        c.characters.join(', '),
        c.condition,
        c.value ? c.value.toFixed(2) : '',
        c.notes,
        boxName(c.boxId),
        c.needsReview ? 'yes' : 'no',
        c.foundInDatabase ? 'yes' : 'no',
        typeof c.manual.barcode === 'string' ? c.manual.barcode : '',
        new Date(c.addedAt).toISOString().slice(0, 10),
        c.paid === null ? '' : c.paid.toFixed(2),
        c.isKey ? 'yes' : 'no',
        c.keyReason,
      ]
        .map(csvCell)
        .join(','),
    );
  }
  // A byte-order mark so Excel reads accents correctly; CRLF line ends, as RFC 4180 has them.
  return '\ufeff' + lines.join('\r\n') + '\r\n';
}

export function boxesCsv(sums: BoxSummary[]): string {
  const head = ['Box', 'Kind', 'Location', 'Comics', 'Estimated value', 'Label color', 'Pinned', 'New scans go here', 'Notes'];
  const rows = sums.map(({ box, comics, value }) => [
    box.name,
    BOX_TYPES.find(([t]) => t === box.type)?.[1] ?? '',
    box.location,
    comics.length,
    value ? value.toFixed(2) : '',
    box.label_color,
    box.pinned ? 'yes' : 'no',
    box.is_default ? 'yes' : 'no',
    box.notes,
  ]);
  return '\ufeff' + [head, ...rows].map((r) => r.map(csvCell).join(',')).join('\r\n') + '\r\n';
}

export const backupFileName = (kind: 'backup' | 'comics' | 'complete-backup', ext: string, now = new Date()) =>
  `inkbin-${kind}-${now.toISOString().slice(0, 10)}.${ext}`;
