// What Shop mode keeps on the phone, so it works in a shop with no signal:
// - a copy of the collection and Wanted list, refreshed every time the collection loads
// - this trip: every comic checked and bought, until the owner finishes the trip
// - comics put on the Wanted list with no signal, sent once there is one
// Purchases go through the barcode queue (queue.ts), which already waits for a connection.

import { addWants, forgetPictures, type Library } from './library';
import type { Candidate, Credit, SavedIssue } from './lookup';
import { groupSeries, type Box, type Comic, type GoalRow } from './model';
import { onQueueChange, queueItems, type QueueItem } from './queue';
import type { Want, WantRow } from './tally';
import { subjectOfIssue, type Purchase, type Subject } from './verdict';

/** The queue session every Shop mode purchase is filed under. */
export const SHOP_SESSION = 'shop';

export interface TripPurchase extends Purchase {
  at: number;
  queueId: string;
  /** The saved copy, once the queue has saved it. */
  copyId: number | null;
  /** Wanted-list picks it met, to put back if the purchase is taken back. */
  wants: WantRow[];
}

export interface TripItem {
  id: string;
  at: number;
  /** The scanned barcode, or empty for a comic given by name. */
  digits: string;
  /** checking: being looked up. waiting: no signal, tried again later. unknown: no database knows it. */
  state: 'checking' | 'known' | 'choices' | 'waiting' | 'unknown';
  subject: Subject | null;
  /** Worked out from the barcode alone and not checked online yet. */
  unverified?: boolean;
  issue?: SavedIssue;
  cover?: string | null;
  /** Where the details came from. */
  credit?: Credit;
  choices?: Candidate[];
  /** What was searched for, once one of the choices is picked, so the results can be gone back to. */
  searched?: Subject | null;
  /** How many matches there are in all; choices holds the closest. */
  choiceTotal?: number;
  /** What the matches were narrowed by. */
  narrow?: { from: string; to: string; publisher: string };
  /** The database had more to check than it could, so some matches may be missing. */
  choicePartial?: boolean;
  message?: string;
  /** The lookup of a typed comic didn't get an answer, so nobody knows yet which comic it is. */
  unchecked?: boolean;
  /** Put on the Wanted list from here, so it can be taken off again. */
  wanted?: WantRow;
  bought?: TripPurchase;
}

export interface Trip {
  startedAt: number;
  /** Newest first. */
  items: TripItem[];
}

function readJson<T>(key: string, fallback: T): T {
  try {
    return (JSON.parse(localStorage.getItem(key) ?? 'null') as T | null) ?? fallback;
  } catch {
    return fallback;
  }
}

function writeJson(key: string, value: unknown) {
  try {
    localStorage.setItem(key, JSON.stringify(value));
  } catch (e) {
    console.warn('Could not save on this phone', e);
  }
}

// ---------------------------------------------------------------- the trip

const tripKey = (userId: string) => `inkbin.shopTrip.${userId}`;
/** Comics looked at but not bought beyond this many are dropped, oldest first. */
const MAX_LOOKED = 200;

let owner = '';
let trip: Trip = { startedAt: 0, items: [] };
const listeners = new Set<() => void>();

export const currentTrip = () => trip;
export const onTripChange = (listener: () => void) => {
  listeners.add(listener);
  return () => void listeners.delete(listener);
};

export function saveTrip() {
  let looked = 0;
  trip.items = trip.items.filter((i) => i.bought || ++looked <= MAX_LOOKED);
  if (owner) writeJson(tripKey(owner), trip);
  for (const l of listeners) l();
}

export function endTrip() {
  trip = { startedAt: 0, items: [] };
  saveTrip();
}

/** Notes which copy a purchase became, once the queue has saved it. */
function settle(q: QueueItem): boolean {
  if (q.session !== SHOP_SESSION || !q.copyIds.length) return false;
  const item = trip.items.find((i) => i.bought?.queueId === q.id);
  if (!item || item.bought!.copyId !== null) return false;
  item.bought!.copyId = q.copyIds[0];
  if (q.issue) {
    item.issue = q.issue;
    item.subject ??= subjectOfIssue(q.issue);
    item.state = 'known';
    item.cover ??= q.issue.cover_image_url;
  }
  return true;
}

let listening = false;

/** Loads this account's trip and keeps it up to date while purchases are saved. Call once signed in. */
export function startTrip(userId: string) {
  if (owner !== userId) {
    owner = userId;
    trip = readJson(tripKey(userId), { startedAt: 0, items: [] });
    // A check cut off by closing the app starts over.
    for (const i of trip.items) if (i.state === 'checking') i.state = 'waiting';
  }
  if (queueItems().map(settle).some(Boolean)) saveTrip();
  if (!listening) {
    listening = true;
    onQueueChange((q) => {
      if (q && settle(q)) saveTrip();
    });
    window.addEventListener('online', () => void sendWants());
  }
  void sendWants();
}

/** On sign-out: forgets the trip in memory and the saved collection. The trip stays saved for next time. */
export function stopTrip() {
  owner = '';
  trip = { startedAt: 0, items: [] };
  void forgetCollection();
  void forgetPictures();
}

// ---------------------------------------------------------------- wants waiting for a signal

const wantsKey = (userId: string) => `inkbin.pendingWants.${userId}`;
const sameWant = (a: WantRow, b: WantRow) => a.series_key === b.series_key && a.issue === b.issue && a.variant === b.variant;

export const waitingWants = (): WantRow[] => (owner ? readJson<WantRow[]>(wantsKey(owner), []) : []);

/** Drops a want that hasn't been sent yet. False when it was sent already. */
export function dropWaitingWant(row: WantRow): boolean {
  const list = waitingWants();
  const rest = list.filter((w) => !sameWant(w, row));
  if (rest.length === list.length) return false;
  writeJson(wantsKey(owner), rest);
  return true;
}

/** Puts comics on the Wanted list, now or as soon as there is a signal. */
export async function wantComics(rows: WantRow[]) {
  if (!owner || !rows.length) return;
  const list = waitingWants();
  writeJson(wantsKey(owner), [...list, ...rows.filter((r) => !list.some((w) => sameWant(w, r)))]);
  await sendWants();
}

let sending = false;
/** Sends waiting wants. They stay saved until the account has them. */
export async function sendWants(): Promise<void> {
  const rows = waitingWants();
  if (!rows.length || sending || !navigator.onLine) return;
  const user = owner;
  sending = true;
  try {
    await addWants(rows);
    if (user === owner) for (const r of rows) dropWaitingWant(r);
  } catch (e) {
    console.warn('Could not send wanted comics yet', e);
  } finally {
    sending = false;
  }
}

/** Waiting wants as they will look on the Wanted list. */
export const asWant = (r: WantRow, i: number): Want => ({
  id: -1 - i,
  seriesKey: r.series_key,
  seriesId: r.series_id,
  issueId: r.issue_id,
  title: r.title,
  run: r.run,
  issue: r.issue,
  variant: r.variant,
  note: null,
});

// ---------------------------------------------------------------- the saved collection

const CACHE = 'inkbin-shop';
const USER_KEY = 'inkbin.shopUser';
const address = (userId: string) => `${import.meta.env.BASE_URL}saved-collection/${userId}`;

interface Saved {
  savedAt: number;
  comics: Comic[];
  goals: Array<[string, GoalRow]>;
  boxes: Box[];
  wants: Want[];
}

let saveTimer = 0;

/** Keeps a copy of the collection on the phone (a moment later, so a run of changes saves once). */
export function saveCollection(userId: string, lib: Library) {
  if (!('caches' in window)) return;
  clearTimeout(saveTimer);
  saveTimer = window.setTimeout(async () => {
    const saved: Saved = { savedAt: Date.now(), comics: lib.comics, goals: [...lib.goals], boxes: lib.boxes, wants: lib.wants };
    try {
      const cache = await caches.open(CACHE);
      await cache.put(address(userId), new Response(JSON.stringify(saved), { headers: { 'Content-Type': 'application/json' } }));
      localStorage.setItem(USER_KEY, userId);
    } catch (e) {
      console.warn('Could not keep the collection on this phone', e);
    }
  }, 800);
}

export async function savedCollection(userId: string): Promise<{ lib: Library; savedAt: number } | null> {
  if (!('caches' in window)) return null;
  try {
    const hit = await (await caches.open(CACHE)).match(address(userId));
    if (!hit) return null;
    const s = (await hit.json()) as Saved;
    const goals = new Map(s.goals);
    return { savedAt: s.savedAt, lib: { comics: s.comics, series: groupSeries(s.comics, goals), goals, boxes: s.boxes, wants: s.wants } };
  } catch (e) {
    console.warn('Could not read the collection saved on this phone', e);
    return null;
  }
}

/** The account whose collection is saved here, for opening Shop mode when signing in can't be checked. */
export const savedUser = (): string | null => {
  try {
    return localStorage.getItem(USER_KEY);
  } catch {
    return null;
  }
};

async function forgetCollection() {
  clearTimeout(saveTimer);
  try {
    localStorage.removeItem(USER_KEY);
    await caches.delete(CACHE);
  } catch {
    /* nothing was saved */
  }
}
