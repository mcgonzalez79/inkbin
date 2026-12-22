// Continuous barcode scan: the main way to catalog in bulk. A full-screen camera keeps
// reading; the owner slides one comic after another past it, with no button per comic.
// Each read beeps, buzzes and shows a toast, and is queued for a background lookup.

import { describeBarcode, parseComicBarcode } from './barcode';
import { beeper, cameraProblem, openCamera, type Camera } from './camera';
import { listBoxes, missingChanges, seriesWithoutGoal, type Box } from './collection';
import type { HomeAction } from './home';
import { defaultBox, plural } from './model';
import { warmUpDecoder } from './decoder';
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
  const usual = defaultBox(boxes);
  if (usual) select.value = String(usual.id);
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
  let setAside = 0;
  const count = h('span', { class: 'scanner-count' }, '0 added');
  const toast = h('div', { class: 'toast', role: 'status' });
  toast.hidden = true;
  const recent = h('ul', { class: 'scan-list scan-list--overlay' });
  const asideBtn = h('button', { class: 'btn', type: 'button' }, 'No barcode') as HTMLButtonElement;

  let toastTimer = 0;
  const showToast = (text: string) => {
    toast.textContent = text;
    toast.hidden = false;
    clearTimeout(toastTimer);
    toastTimer = window.setTimeout(() => (toast.hidden = true), 2200);
  };

  let camera: Camera;
  try {
    camera = await openCamera({
      addLabel: 'Add',
      withoutLabel: 'Add without it',
      onBarcode: (barcode) => {
        sound.beep();
        navigator.vibrate?.(60);
        enqueue(barcode.digits, boxId, session);
        showToast(`${describeBarcode(barcode)} scanned`);
        camera.status.textContent = 'Got it. Next comic.';
      },
    });
  } catch (e) {
    console.error('camera failed', e);
    return failed(cameraProblem(e));
  }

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

  let running = true;
  const finish = () => {
    if (!running) return;
    running = false;
    camera.stop();
    stopListening();
    clearTimeout(toastTimer);
    void summaryScreen(root, session, setAside, back);
  };

  root.replaceChildren(
    h(
      'div',
      { class: 'scanner' },
      camera.video,
      h('div', { class: 'scanner-guide', 'aria-hidden': 'true' }),
      h(
        'div',
        { class: 'scanner-top' },
        count,
        h('div', { class: 'scanner-top-buttons' }, camera.torch, h('button', { class: 'btn btn--primary', type: 'button', onclick: finish }, 'Done')),
      ),
      toast,
      h('div', { class: 'scanner-bottom' }, camera.status, camera.addOnEntry, recent, h('div', { class: 'scanner-buttons' }, asideBtn)),
    ),
  );
  renderRecent();
  camera.start();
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
