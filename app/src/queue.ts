// The barcode queue. Scanning never waits on the network: each barcode is queued on the
// phone (in localStorage, so a closed tab or a dead signal loses nothing) and looked up
// in the background, one at a time, which also keeps us under Metron's rate limit.

import { parseComicBarcode } from './barcode';
import { addCopy, addForReview, issueTitle, type ReviewDetails } from './collection';
import { savedIssue } from './library';
import { runLookup, type LookupResponse, type SavedIssue } from './lookup';
import { sameRun } from './missinginfo';

export type ItemState =
  | 'queued' // waiting its turn
  | 'looking' // lookup running
  | 'waiting' // rate-limited or offline; retries by itself
  | 'added' // matched and saved
  | 'review' // saved to the review queue (several matches)
  | 'unknown' // saved to the review queue (no database knows it)
  | 'failed'; // needs a Retry tap (for example the demo account's daily cap)

/** A comic named by series and issue instead of a barcode (Shop mode). */
export interface TypedComic {
  series: string;
  run: string;
  issue: string;
  publisher: string;
  /** The database series, when it is known. */
  seriesId: number | null;
}

/** What Shop mode already knows about a comic it bought. */
export interface EnqueueExtra {
  /** What the owner paid. */
  paid?: number | null;
  /** The comic by name: looked up when there is no barcode, or no database knows the barcode. */
  typed?: TypedComic;
  /** Already looked up: only saving is left. */
  issue?: SavedIssue;
  title?: string;
  cover?: string | null;
}

export interface QueueItem extends EnqueueExtra {
  id: string;
  /** UPC plus add-on, as sent to the lookup. Empty for a comic given by name (see typed). */
  digits: string;
  boxId: number | null;
  /** The scanning session (or photo) it came from. */
  session: string;
  at: number;
  state: ItemState;
  attempts: number;
  /** Don't try again before this time (ms). */
  notBefore: number;
  message?: string;
  /** "Incredible Hulk (1968) #181", once known. */
  title?: string;
  review?: ReviewDetails;
  copyIds: number[];
}

const PENDING: ItemState[] = ['queued', 'looking', 'waiting', 'failed'];
export const isPending = (item: QueueItem) => PENDING.includes(item.state);

type Listener = (item: QueueItem | null) => void;

let storageKey: string | null = null;
let items: QueueItem[] = [];
const listeners = new Set<Listener>();
let running = false;
let wake: (() => void) | null = null;
/** The whole queue holds off until this time after "slow down" or a run of failures. */
let pausedUntil = 0;
let pauseReason = '';
/** Lookups in a row that failed to reach the lookup function; reset by any answer. */
let failStreak = 0;

/** Why the queue is holding off, and until when (ms), or null when it isn't. */
export function queuePause(): { until: number; reason: string } | null {
  return pausedUntil > Date.now() && items.some((i) => i.state === 'queued' || i.state === 'waiting')
    ? { until: pausedUntil, reason: pauseReason }
    : null;
}

function pause(seconds: number, reason: string) {
  pausedUntil = Math.max(pausedUntil, Date.now() + seconds * 1000);
  pauseReason = reason;
}

const newId = () => (crypto.randomUUID ? crypto.randomUUID() : `${Date.now()}-${Math.random()}`);

function persist() {
  if (!storageKey) return;
  // Only unfinished work is kept; finished items live in memory for this visit's lists.
  const pending = items.filter(isPending).map((i) => ({ ...i, state: i.state === 'looking' ? 'queued' : i.state }));
  try {
    localStorage.setItem(storageKey, JSON.stringify(pending));
  } catch (e) {
    console.warn('Could not save the scan queue', e);
  }
}

function emit(item: QueueItem | null) {
  for (const l of listeners) l(item);
}

function update(item: QueueItem, changes: Partial<QueueItem>) {
  Object.assign(item, changes);
  persist();
  emit(item);
}

/** Loads this user's unfinished barcodes and starts working through them. */
export function startQueue(userId: string) {
  const key = `inkbin.scanQueue.${userId}`;
  if (storageKey === key) return kick();
  storageKey = key;
  try {
    items = (JSON.parse(localStorage.getItem(key) ?? '[]') as QueueItem[]).map((i) => ({
      ...i,
      copyIds: i.copyIds ?? [],
      // Opening the app again is a fresh try, whatever went wrong last time.
      state: 'queued' as const,
      attempts: 0,
      notBefore: 0,
    }));
  } catch {
    items = [];
  }
  emit(null);
  kick();
}

/** Forgets the queue in memory (on sign-out). What is unfinished stays saved for next time. */
export function stopQueue() {
  storageKey = null;
  items = [];
  emit(null);
}

/** Listens for changes. Returns a function that stops listening. */
export function onQueueChange(listener: Listener): () => void {
  listeners.add(listener);
  return () => listeners.delete(listener);
}

export const queueItems = () => items;
export const sessionItems = (session: string) => items.filter((i) => i.session === session);
export const pendingCount = () => items.filter(isPending).length;

/** Adds a barcode (UPC plus add-on) to the queue, or, with extra.typed and no digits, a comic by name. */
export function enqueue(digits: string, boxId: number | null, session: string, extra: EnqueueExtra = {}): QueueItem {
  const item: QueueItem = {
    ...extra,
    id: newId(),
    digits,
    boxId,
    session,
    at: Date.now(),
    state: 'queued',
    attempts: 0,
    notBefore: 0,
    copyIds: [],
  };
  items.push(item);
  persist();
  emit(item);
  kick();
  return item;
}

/** Takes an item off the queue before it is saved. False when it is too late (or being looked up right now). */
export function dequeue(id: string): boolean {
  const item = items.find((i) => i.id === id);
  if (!item || !isPending(item) || item.state === 'looking') return false;
  items = items.filter((i) => i !== item);
  persist();
  emit(null);
  return true;
}

/** "+1 copy": another copy of the same comic, without scanning it again. */
export async function addAnotherCopy(item: QueueItem): Promise<void> {
  if (item.state === 'added' && item.issue) {
    const copyId = await addCopy(item.issue, item.boxId, item.digits);
    update(item, { copyIds: [...item.copyIds, copyId] });
  } else if ((item.state === 'review' || item.state === 'unknown') && item.review) {
    const copyId = await addForReview(item.review, item.boxId);
    update(item, { copyIds: [...item.copyIds, copyId] });
  } else {
    enqueue(item.digits, item.boxId, item.session);
  }
}

/** Tries failed and waiting items now. */
export function retryAll() {
  pausedUntil = 0;
  failStreak = 0;
  for (const item of items) {
    if (item.state === 'failed' || item.state === 'waiting') update(item, { state: 'queued', notBefore: 0 });
  }
  kick();
}

/** Starts the worker loop if it isn't running, or wakes it from a wait. */
function kick() {
  if (wake) wake();
  if (running || !storageKey) return;
  running = true;
  void work().finally(() => {
    running = false;
  });
}

const sleep = (ms: number) =>
  new Promise<void>((resolve) => {
    const t = setTimeout(done, ms);
    function done() {
      clearTimeout(t);
      wake = null;
      resolve();
    }
    wake = done;
  });

async function work() {
  for (;;) {
    const now = Date.now();
    if (pausedUntil > now && items.some((i) => i.state === 'queued' || i.state === 'waiting')) {
      emit(null);
      await sleep(pausedUntil - now);
      continue;
    }
    const ready = items.find((i) => (i.state === 'queued' || i.state === 'waiting') && i.notBefore <= now);
    if (ready) {
      await process(ready);
      continue;
    }
    const later = items.filter((i) => i.state === 'waiting').map((i) => i.notBefore);
    if (!later.length) return;
    await sleep(Math.max(500, Math.min(...later) - now));
  }
}

/** Seconds to wait after the nth failure to reach the lookup: 5, 15, 45, then every 2 minutes. */
const backoff = (attempts: number) => Math.min(120, 5 * 3 ** Math.max(0, attempts - 1));

/** Finds a comic by series and issue: Inkbin's own saved issues first, then the databases. */
async function lookUpTyped(t: TypedComic): Promise<LookupResponse | { status: 'match'; issue: SavedIssue }> {
  const saved = t.seriesId ? await savedIssue(t.seriesId, t.issue) : null;
  if (saved) return { status: 'match', issue: saved };
  const r = await runLookup({ series: t.series, issue: t.issue, run: t.run, publisher: t.publisher });
  const same = r.status === 'choices' ? sameRun(r.choices, t.run) : null;
  return same ? runLookup({ pick: { source: same.source, id: same.id } }) : r;
}

async function find(item: QueueItem): Promise<LookupResponse | { status: 'match'; issue: SavedIssue }> {
  if (item.issue) return { status: 'match', issue: item.issue };
  if (!item.digits && item.typed) return lookUpTyped(item.typed);
  const r = await runLookup({ upc: item.digits });
  return r.status === 'none' && item.typed ? lookUpTyped(item.typed) : r;
}

async function process(item: QueueItem) {
  update(item, { state: 'looking', attempts: item.attempts + 1, message: undefined });
  if (!navigator.onLine) {
    return update(item, { state: 'waiting', notBefore: Date.now() + 5000, message: 'Offline. Will look it up when you\u2019re back online.' });
  }
  const r = await find(item);
  if (r.status !== 'error' || !r.transient) failStreak = 0;
  const barcode = parseComicBarcode(item.digits.slice(0, 12), item.digits.slice(12) || null);
  const issueNumber = barcode?.issue != null ? String(barcode.issue) : undefined;
  // What a comic that needs review keeps: its barcode, and what the owner said it was.
  const known: Omit<ReviewDetails, 'reason'> = {
    ...(item.digits ? { barcode: item.digits, issue_number: issueNumber } : {}),
    ...(item.typed ? { series: item.typed.series, run: item.typed.run, issue: item.typed.issue, publisher: item.typed.publisher } : {}),
  };
  try {
    switch (r.status) {
      case 'match': {
        const copyId = await addCopy(r.issue, item.boxId, item.digits || undefined, item.paid ?? null);
        return update(item, {
          state: 'added',
          title: issueTitle(r.issue),
          cover: r.issue.cover_image_url,
          issue: r.issue,
          copyIds: [copyId],
        });
      }
      case 'choices': {
        const review: ReviewDetails = {
          ...known,
          reason: 'several_matches',
          choices: r.choices.slice(0, 8).map((c) => ({
            source: c.source,
            id: c.id,
            label: `${c.series}${c.startYear ? ` (${c.startYear})` : ''} #${c.number}`,
            image: c.image,
          })),
        };
        const copyId = await addForReview(review, item.boxId, item.paid ?? null);
        return update(item, {
          state: 'review',
          title: item.typed ? item.title : `${r.total} possible matches`,
          cover: r.choices[0]?.image ?? null,
          review,
          copyIds: [copyId],
        });
      }
      case 'none': {
        const review: ReviewDetails = { ...known, reason: 'not_found' };
        const copyId = await addForReview(review, item.boxId, item.paid ?? null);
        return update(item, { state: 'unknown', title: item.typed ? item.title : 'Not in Metron or Comic Vine', review, copyIds: [copyId] });
      }
      case 'rate_limited': {
        // Everything else in the queue would get the same answer, so the whole queue waits.
        const wait = Math.max(5, r.retryAfter);
        pause(wait, 'The comic database asked us to slow down.');
        return update(item, {
          state: 'waiting',
          attempts: item.attempts - 1, // being told to wait is not a failed try
          notBefore: Date.now() + wait * 1000,
          message: `The comic database asked us to slow down. Trying again in ${wait} s.`,
        });
      }
      case 'demo_limit':
        // The cap is per day, so the rest of today's barcodes would fail too.
        for (const other of items) {
          if (other !== item && (other.state === 'queued' || other.state === 'waiting')) {
            update(other, { state: 'failed', message: r.message });
          }
        }
        return update(item, { state: 'failed', message: r.message });
      default:
        if (!r.transient) return update(item, { state: 'failed', message: r.message });
        failStreak++;
        pause(backoff(failStreak), r.message);
        return retryLater(item, r.message);
    }
  } catch (e) {
    // Saving to Supabase failed (offline, or signed out). The lookup is cached, so a retry is cheap.
    return retryLater(item, e instanceof Error ? e.message : 'Saving failed.');
  }
}

function retryLater(item: QueueItem, message: string) {
  // A purchase from Shop mode keeps trying: a shop can have no signal for hours.
  if (item.attempts >= 6 && item.session !== 'shop') return update(item, { state: 'failed', message });
  const wait = backoff(item.attempts);
  update(item, { state: 'waiting', notBefore: Date.now() + wait * 1000, message: `${message} Trying again in ${wait} s.` });
}

addEventListener('online', () => {
  if (pauseReason !== 'The comic database asked us to slow down.') pausedUntil = 0;
  for (const item of items) if (item.state === 'waiting' && item.notBefore > pausedUntil) item.notBefore = 0;
  kick();
});
