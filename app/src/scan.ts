// Continuous barcode scan: the main way to catalog in bulk. A full-screen camera keeps
// reading; the owner slides one comic after another past it, with no button per comic.
// Each read beeps, buzzes and shows a toast, and is queued for a background lookup.

import { DuplicateGuard, describeBarcode, parseComicBarcode, type ComicBarcode } from './barcode';
import { listBoxes, missingChanges, seriesWithoutGoal, type Box } from './collection';
import type { HomeAction } from './home';
import { plural } from './model';
import { decode, readAddOnNear, warmUpDecoder } from './decoder';
import { h } from './dom';
import {
  addAnotherCopy,
  enqueue,
  isPending,
  onQueueChange,
  retryAll,
  sessionItems,
  type QueueItem,
} from './queue';

const newSession = () => `s-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 7)}`;

/** Box picker for the start of a session. Hidden when the inbox bin is the only box. */
export async function boxPicker(): Promise<{ el: HTMLElement; value: () => number | null }> {
  let boxes: Box[] = [];
  try {
    boxes = await listBoxes();
  } catch (e) {
    console.error(e);
  }
  if (boxes.length <= 1) {
    const only = boxes[0];
    return {
      el: h('p', { class: 'muted' }, `Comics go into your ${only ? only.name : 'inbox bin'}.`),
      value: () => only?.id ?? null,
    };
  }
  const select = h(
    'select',
    { name: 'box' },
    ...boxes.map((b) =>
      h('option', { value: String(b.id) }, `${b.name}${b.type === 'inbox_bin' ? ' (inbox bin)' : ''}${b.location ? `, ${b.location}` : ''}`),
    ),
  ) as HTMLSelectElement;
  return {
    el: h('label', { class: 'field' }, h('span', {}, 'Scan into'), select),
    value: () => Number(select.value) || null,
  };
}

const STATE_TEXT: Record<QueueItem['state'], string> = {
  queued: 'Waiting to look up',
  looking: 'Looking up\u2026',
  waiting: 'Will retry',
  added: 'Added',
  review: 'Needs review',
  unknown: 'Unknown barcode, saved for review',
  failed: 'Not looked up',
};

/** One line in a list of scanned comics. */
export function itemRow(item: QueueItem, opts: { plusOne?: boolean } = {}): HTMLElement {
  const barcode = parseComicBarcode(item.digits.slice(0, 12), item.digits.slice(12) || null);
  const title = item.title ?? (barcode ? describeBarcode(barcode) : item.digits);
  const copies = item.copyIds.length > 1 ? ` \u00d7${item.copyIds.length}` : '';
  const plus = opts.plusOne
    ? (h(
        'button',
        {
          class: 'btn btn--small',
          type: 'button',
          onclick: async (e: Event) => {
            const b = e.currentTarget as HTMLButtonElement;
            b.disabled = true;
            try {
              await addAnotherCopy(item);
            } catch (err) {
              alertLine(b.parentElement!, err instanceof Error ? err.message : 'Could not add the copy.');
            } finally {
              b.disabled = false;
            }
          },
        },
        '+1 copy',
      ) as HTMLButtonElement)
    : null;
  return h(
    'li',
    { class: `scan-item scan-item--${item.state}` },
    item.cover
      ? h('img', { class: 'scan-thumb', src: item.cover, alt: '', loading: 'lazy', referrerpolicy: 'no-referrer' })
      : h('span', { class: 'scan-thumb scan-thumb--none', 'aria-hidden': 'true' }),
    h(
      'span',
      { class: 'scan-text' },
      h('strong', {}, title + copies),
      h('span', {}, item.message && isPending(item) ? item.message : STATE_TEXT[item.state]),
    ),
    plus,
  );
}

function alertLine(parent: HTMLElement, text: string) {
  parent.append(h('span', { class: 'error', role: 'alert' }, text));
}

/** A short beep, made on the spot so there is no sound file to load. */
function beeper() {
  let ctx: AudioContext | null = null;
  return {
    /** Call from a tap, so the browser lets the page make sound. */
    unlock() {
      try {
        ctx ??= new AudioContext();
        void ctx.resume();
      } catch {
        ctx = null;
      }
    },
    beep(freq = 1760, ms = 90) {
      if (!ctx) return;
      const osc = ctx.createOscillator();
      const gain = ctx.createGain();
      osc.frequency.value = freq;
      gain.gain.setValueAtTime(0.18, ctx.currentTime);
      gain.gain.exponentialRampToValueAtTime(0.001, ctx.currentTime + ms / 1000);
      osc.connect(gain).connect(ctx.destination);
      osc.start();
      osc.stop(ctx.currentTime + ms / 1000);
    },
  };
}

function cameraProblem(e: unknown): string {
  const name = (e as { name?: string })?.name;
  if (!window.isSecureContext) return 'The camera only works over HTTPS. Open the app from its https:// address.';
  if (!navigator.mediaDevices?.getUserMedia) return 'This browser can\u2019t use the camera. Try Safari or Chrome.';
  if (name === 'NotAllowedError') return 'Camera access was refused. Allow the camera for this site in your browser\u2019s settings, then try again.';
  if (name === 'NotFoundError' || name === 'OverconstrainedError') return 'No camera was found.';
  if (name === 'NotReadableError') return 'The camera is busy in another app. Close it and try again.';
  return `The camera could not start${e instanceof Error ? `: ${e.message}` : '.'}`;
}

/** Back to home, optionally opening the review queue or the goal sheet there. */
export type Back = (next?: HomeAction) => void;

export async function scanScreen(root: HTMLElement, back: Back) {
  warmUpDecoder();
  const sound = beeper();
  const picker = await boxPicker();
  const error = h('p', { class: 'error', role: 'alert' });
  error.hidden = true;

  const start = h(
    'button',
    {
      class: 'btn btn--primary btn--block',
      type: 'button',
      onclick: () => {
        sound.unlock();
        void runSession(root, picker.value(), sound, back, (message) => {
          setup();
          error.textContent = message;
          error.hidden = false;
        });
      },
    },
    'Start scanning',
  );

  const setup = () =>
    root.replaceChildren(
      h(
        'header',
        { class: 'screen-header' },
        h('button', { class: 'btn', type: 'button', onclick: () => back() }, '\u2190 Back'),
        h('h2', {}, 'Scan barcodes'),
      ),
      h(
        'main',
        {},
        h(
          'div',
          { class: 'card' },
          error,
          h(
            'p',
            {},
            'Slide one comic after another under the camera, barcode up. Each one is added as soon as both the barcode and the small 5-digit code beside it are read.',
          ),
          h(
            'ul',
            { class: 'tips' },
            h('li', {}, 'Bagged comics are fine. Tilt them a little if glare hides the bars.'),
            h('li', {}, 'Lookups run in the background, so a slow connection never holds you up.'),
            h('li', {}, 'Set comics with no barcode aside for a cover photo or Comic lookup later.'),
          ),
          picker.el,
          start,
        ),
      ),
    );
  setup();
}

async function runSession(
  root: HTMLElement,
  boxId: number | null,
  sound: ReturnType<typeof beeper>,
  back: Back,
  failed: (message: string) => void,
) {
  const session = newSession();
  const guard = new DuplicateGuard(4000);
  let setAside = 0;
  let stream: MediaStream;
  try {
    stream = await navigator.mediaDevices.getUserMedia({
      audio: false,
      video: { facingMode: { ideal: 'environment' }, width: { ideal: 1920 }, height: { ideal: 1080 } },
    });
  } catch (e) {
    console.error('camera failed', e);
    return failed(cameraProblem(e));
  }

  const video = h('video', { class: 'scanner-video', playsinline: true, muted: true, autoplay: true }) as HTMLVideoElement;
  video.muted = true;
  video.srcObject = stream;
  const track = stream.getVideoTracks()[0];

  let wakeLock: { release(): Promise<void> } | null = null;
  const lockScreen = async () => {
    try {
      wakeLock = await (navigator as Navigator & { wakeLock?: { request(t: 'screen'): Promise<{ release(): Promise<void> }> } })
        .wakeLock?.request('screen') ?? null;
    } catch {
      wakeLock = null;
    }
  };
  void lockScreen();

  const count = h('span', { class: 'scanner-count' }, '0 added');
  const status = h('p', { class: 'scanner-status', 'aria-live': 'polite' }, 'Point the camera at a barcode');
  const toast = h('div', { class: 'toast', role: 'status' });
  toast.hidden = true;
  const recent = h('ul', { class: 'scan-list scan-list--overlay' });
  const asideBtn = h('button', { class: 'btn', type: 'button' }, 'No barcode') as HTMLButtonElement;
  // Shown when the barcode is read but its 5-digit code isn't: type it, or add the comic without it.
  const addOnInput = h('input', {
    inputmode: 'numeric',
    pattern: '[0-9]*',
    maxlength: '5',
    placeholder: '00111',
    autocomplete: 'off',
    'aria-label': 'The 5-digit code beside the barcode',
  }) as HTMLInputElement;
  const addTyped = h('button', { class: 'btn btn--primary', type: 'button' }, 'Add') as HTMLButtonElement;
  const addWithout = h('button', { class: 'btn', type: 'button' }, 'Add without it') as HTMLButtonElement;
  const noAddOn = h(
    'div',
    { class: 'scanner-addon' },
    h('p', { class: 'scanner-status' }, 'Can\u2019t read the small 5-digit code? Type it:'),
    h('div', { class: 'addon-entry' }, addOnInput, addTyped, addWithout),
  );
  noAddOn.hidden = true;

  let torchOn = false;
  const caps = (track.getCapabilities?.() ?? {}) as MediaTrackCapabilities & { torch?: boolean };
  const torchBtn = caps.torch
    ? (h(
        'button',
        {
          class: 'btn',
          type: 'button',
          'aria-pressed': 'false',
          onclick: async () => {
            torchOn = !torchOn;
            try {
              await track.applyConstraints({ advanced: [{ torch: torchOn } as MediaTrackConstraintSet] });
              torchBtn!.setAttribute('aria-pressed', String(torchOn));
              torchBtn!.textContent = torchOn ? 'Light off' : 'Light';
            } catch {
              torchOn = false;
            }
          },
        },
        'Light',
      ) as HTMLButtonElement)
    : null;

  let running = true;
  let toastTimer = 0;
  const showToast = (text: string) => {
    toast.textContent = text;
    toast.hidden = false;
    clearTimeout(toastTimer);
    toastTimer = window.setTimeout(() => (toast.hidden = true), 2200);
  };

  const added = () => sessionItems(session).reduce((n, i) => n + i.copyIds.length + (isPending(i) ? 1 : 0), 0);
  const renderRecent = () => {
    const mine = sessionItems(session).slice(-3).reverse();
    recent.replaceChildren(...mine.map((item, i) => itemRow(item, { plusOne: i === 0 })));
    count.textContent = `${added()} scanned${setAside ? `, ${setAside} set aside` : ''}`;
  };
  const stopListening = onQueueChange((item) => {
    if (item && item.session === session && !isPending(item)) {
      if (item.state === 'added') showToast(`${item.title} added`);
      else if (item.state === 'unknown') showToast('Unknown barcode, saved for review');
      else if (item.state === 'review') showToast('Several matches, saved for review');
    }
    renderRecent();
  });

  asideBtn.addEventListener('click', () => {
    setAside++;
    renderRecent();
    showToast('Set aside for a cover photo or Comic lookup');
  });

  // A UPC read without its add-on: say "Hold steady", and after a few seconds offer to add it anyway.
  let holding: { barcode: ComicBarcode; since: number } | null = null;
  const closeNoAddOn = () => {
    holding = null;
    addOnInput.value = '';
    addOnInput.blur();
    noAddOn.hidden = true;
  };
  const typing = () => document.activeElement === addOnInput || addOnInput.value !== '';
  addOnInput.addEventListener('input', () => (addOnInput.value = addOnInput.value.replace(/\D/g, '').slice(0, 5)));
  addOnInput.addEventListener('keydown', (e) => {
    if (e.key === 'Enter') addTyped.click();
  });
  addTyped.addEventListener('click', () => {
    if (!holding) return;
    const typed = parseComicBarcode(holding.barcode.upc, addOnInput.value);
    if (!typed?.addOn) {
      status.textContent = 'Type all 5 digits of the small code.';
      return;
    }
    accept(typed, true);
    closeNoAddOn();
  });
  addWithout.addEventListener('click', () => {
    if (!holding) return;
    accept(holding.barcode, true);
    closeNoAddOn();
  });

  const accept = (barcode: ComicBarcode, force = false) => {
    if (!guard.accept(barcode.digits) && !force) return;
    sound.beep();
    navigator.vibrate?.(60);
    enqueue(barcode.digits, boxId, session);
    showToast(`${describeBarcode(barcode)} scanned`);
    status.textContent = 'Got it. Next comic.';
  };

  const finish = () => {
    if (!running) return;
    running = false;
    stream.getTracks().forEach((t) => t.stop());
    void wakeLock?.release().catch(() => undefined);
    document.removeEventListener('visibilitychange', onVisible);
    stopListening();
    clearTimeout(toastTimer);
    void summaryScreen(root, session, setAside, back);
  };
  const onVisible = () => {
    if (document.visibilityState === 'visible') void lockScreen();
  };
  document.addEventListener('visibilitychange', onVisible);

  root.replaceChildren(
    h(
      'div',
      { class: 'scanner' },
      video,
      h('div', { class: 'scanner-guide', 'aria-hidden': 'true' }),
      h(
        'div',
        { class: 'scanner-top' },
        count,
        h('div', { class: 'scanner-top-buttons' }, torchBtn, h('button', { class: 'btn btn--primary', type: 'button', onclick: finish }, 'Done')),
      ),
      toast,
      h('div', { class: 'scanner-bottom' }, status, noAddOn, recent, h('div', { class: 'scanner-buttons' }, asideBtn)),
    ),
  );
  renderRecent();

  // Read frames as fast as the reader keeps up, at most about 8 a second.
  const canvas = document.createElement('canvas');
  const ctx = canvas.getContext('2d', { willReadFrequently: true })!;
  const MAX_SIDE = 1280;
  let lastNoAddOn = 0;
  let lastCloser = 0;
  while (running) {
    const started = performance.now();
    if (video.readyState >= 2 && document.visibilityState === 'visible' && video.videoWidth) {
      const scale = Math.min(1, MAX_SIDE / Math.max(video.videoWidth, video.videoHeight));
      canvas.width = Math.round(video.videoWidth * scale);
      canvas.height = Math.round(video.videoHeight * scale);
      ctx.drawImage(video, 0, 0, canvas.width, canvas.height);
      try {
        const codes = await decode(ctx.getImageData(0, 0, canvas.width, canvas.height));
        if (!running) break;
        const parsed = codes.map((c) => ({ code: c, barcode: parseComicBarcode(c.text, c.addOn) }));
        let full = parsed.flatMap((p) => (p.barcode?.addOn ? [p.barcode] : []));
        const bareHit = parsed.find((p) => p.barcode && !p.barcode.addOn);
        // Only the UPC: look again, closer, at full camera resolution, for the small code.
        if (!full.length && bareHit && performance.now() - lastCloser > 350) {
          lastCloser = performance.now();
          const near = await readAddOnNear(
            video,
            video.videoWidth,
            video.videoHeight,
            bareHit.code.box.map((p) => ({ x: p.x / scale, y: p.y / scale })),
          ).catch(() => null);
          if (!running) break;
          const closer = near && parseComicBarcode(near.text, near.addOn);
          if (closer?.addOn && closer.upc === bareHit.barcode!.upc) full = [closer];
        }
        const bare = bareHit?.barcode ?? null;
        if (full.length) {
          full.forEach((b) => accept(b));
          if (!typing()) closeNoAddOn();
        } else if (bare) {
          // Only the UPC: keep that comic from counting twice, and wait for the add-on.
          if (guard.touchUpc(bare.upc)) {
            // Just counted; it's still in view.
            lastNoAddOn = Date.now();
          } else {
            if (!holding || holding.barcode.upc !== bare.upc) {
              if (!typing()) holding = { barcode: bare, since: Date.now() };
            }
            lastNoAddOn = Date.now();
            status.textContent = 'Hold steady\u2026 reading the small 5-digit code';
            if (holding && Date.now() - holding.since > 3000) noAddOn.hidden = false;
          }
        } else if (codes.length && parsed.every((b) => !b)) {
          status.textContent = 'That isn\u2019t a comic\u2019s barcode';
        } else if (Date.now() - lastNoAddOn > 2500) {
          status.textContent = 'Point the camera at a barcode';
          if (holding && Date.now() - lastNoAddOn > 6000 && !typing()) closeNoAddOn();
        }
      } catch (e) {
        console.error('barcode reader failed', e);
        status.textContent = 'The barcode reader failed to load. Check your connection and try again.';
        await new Promise((r) => setTimeout(r, 2000));
      }
    }
    const spent = performance.now() - started;
    await new Promise((r) => setTimeout(r, Math.max(16, 120 - spent)));
  }
}

/** End of a session: what was added, what needs review, and how missing counts changed. */
export async function summaryScreen(root: HTMLElement, session: string, setAside: number, back: Back) {
  const body = h('div', { class: 'card summary' });
  const list = h('ul', { class: 'scan-list' });
  const missing = h('div', {});
  // Once every lookup is in: review what needs it, then goals for series that came in without one.
  const next = h('div', { class: 'summary-next' });
  let missingDone = false;
  let noGoal: string[] = [];
  const leave = (action?: HomeAction) => {
    stop();
    back(action);
  };
  const drawNext = (toReview: number) => {
    const parts: Node[] = [];
    if (toReview) {
      parts.push(
        h(
          'button',
          { class: 'btn btn--primary btn--block', type: 'button', onclick: () => leave({ review: true }) },
          `Review ${plural(toReview, 'comic')} now`,
        ),
      );
    }
    if (noGoal.length) {
      parts.push(
        h(
          'button',
          { class: `btn btn--block${toReview ? '' : ' btn--primary'}`, type: 'button', onclick: () => leave({ goals: noGoal }) },
          `Choose goals for ${noGoal.length} new series`,
        ),
      );
    }
    next.replaceChildren(...parts);
  };

  const render = () => {
    const mine = sessionItems(session);
    const copies = (state: QueueItem['state']) => mine.filter((i) => i.state === state).reduce((n, i) => n + i.copyIds.length, 0);
    const pending = mine.filter(isPending);
    const failed = pending.filter((i) => i.state === 'failed');
    body.replaceChildren(
      h(
        'dl',
        { class: 'summary-counts' },
        h('dt', {}, 'Added'),
        h('dd', {}, String(copies('added'))),
        h('dt', {}, 'Need review'),
        h('dd', {}, String(copies('review'))),
        h('dt', {}, 'Unknown barcodes'),
        h('dd', {}, String(copies('unknown'))),
        setAside ? h('dt', {}, 'Set aside, no barcode') : null,
        setAside ? h('dd', {}, String(setAside)) : null,
      ),
      pending.length
        ? h(
            'p',
            { class: 'muted' },
            `${pending.length} still to look up. They carry on in the background, and wait for a connection if there isn\u2019t one.`,
          )
        : '',
      failed.length
        ? h('button', { class: 'btn', type: 'button', onclick: () => retryAll() }, `Retry ${failed.length} not looked up`)
        : '',
      missing,
    );
    if (!pending.length) drawNext(copies('review') + copies('unknown'));
    list.replaceChildren(...mine.slice().reverse().map((i) => itemRow(i)));

    if (!pending.length && !missingDone) {
      missingDone = true;
      const seriesIds = [...new Set(mine.flatMap((i) => (i.issue ? [i.issue.series_id ?? i.issue.series.id] : [])))];
      const newCopies = new Set(mine.filter((i) => i.state === 'added').flatMap((i) => i.copyIds));
      void missingChanges(seriesIds, newCopies)
        .then((changes) => {
          const moved = changes.filter((c) => c.before !== c.after);
          if (!moved.length) return;
          missing.replaceChildren(
            h('h3', {}, 'Full runs'),
            h('ul', { class: 'tips' }, ...moved.map((c) => h('li', {}, `${c.title}: ${c.after} missing, was ${c.before}`))),
          );
        })
        .catch((e) => console.warn('missing counts failed', e));
      void seriesWithoutGoal(seriesIds)
        .then((ids) => {
          noGoal = ids.map((id) => `s:${id}`);
          drawNext(copies('review') + copies('unknown'));
        })
        .catch((e) => console.warn('goal check failed', e));
    }
  };
  const stop = onQueueChange(() => {
    if (!body.isConnected) return stop();
    render();
  });

  root.replaceChildren(
    h('header', { class: 'screen-header' }, h('h2', {}, 'Scan finished')),
    h(
      'main',
      {},
      body,
      next,
      h(
        'div',
        { class: 'actions' },
        h(
          'button',
          {
            class: 'btn btn--block',
            type: 'button',
            onclick: () => {
              stop();
              void scanScreen(root, back);
            },
          },
          'Scan more',
        ),
        h(
          'button',
          {
            class: 'btn btn--block',
            type: 'button',
            onclick: () => leave(),
          },
          'Done',
        ),
      ),
      h('section', { class: 'section' }, h('h2', {}, 'This session'), list),
    ),
  );
  render();
}
