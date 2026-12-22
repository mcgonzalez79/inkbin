// The full-size cover: tap a cover on a card to see it on the whole screen. Pinch, scroll or
// double-tap to zoom, drag to move around, tap or swipe down to close.

import { h } from './dom';

const MAX = 5;
const DOUBLE = 2.5;
const clamp = (n: number, lo: number, hi: number) => Math.min(hi, Math.max(lo, n));

/** The large picture's address, or how to get it. Asked for only when the view opens. */
export type FullPicture = string | null | (() => Promise<string | null>);

/**
 * Makes a cover open full size when tapped. The small picture shows at once and the large one
 * takes its place when it has loaded. onToggle hears when the view opens and closes.
 */
export function zoomable(img: HTMLElement, title: string, full: FullPicture, onToggle?: (open: boolean) => void): HTMLElement {
  if (!(img instanceof HTMLImageElement)) return img;
  img.classList.add('cover--zoom');
  img.tabIndex = 0;
  img.setAttribute('role', 'button');
  img.setAttribute('aria-label', `See the cover of ${title} full size`);
  const open = () => {
    onToggle?.(true);
    openCover(img.currentSrc || img.src, full, title, () => onToggle?.(false));
  };
  img.addEventListener('click', open);
  img.addEventListener('keydown', (e) => {
    if (e.key !== 'Enter' && e.key !== ' ') return;
    e.preventDefault();
    open();
  });
  return img;
}

function openCover(src: string, full: FullPicture, title: string, closed: () => void) {
  let img = h('img', { src, alt: `Cover of ${title}`, draggable: 'false', referrerpolicy: 'no-referrer' }) as HTMLImageElement;
  const stage = h('div', { class: 'cover-stage' }, img);
  const dialog = h('dialog', { class: 'cover-view', 'aria-label': `Cover of ${title}` }) as HTMLDialogElement;
  let closing = 0;
  const close = () => dialog.close();
  dialog.addEventListener('close', () => {
    clearTimeout(closing);
    window.removeEventListener('hashchange', close);
    dialog.remove();
    closed();
  });
  window.addEventListener('hashchange', close);
  /** Neither picture has loaded: the small one failed, and the large one failed or is still coming. */
  let [smallFailed, fullDone] = [false, false];
  const noCover = () => {
    if (smallFailed && fullDone) stage.replaceChildren(h('p', {}, 'The cover can\u2019t be loaded right now.'));
  };
  img.addEventListener('error', () => {
    smallFailed = true;
    noCover();
  });

  let [scale, x, y] = [1, 0, 0];
  const draw = () => {
    // The picture's own size inside the screen, so it can't be dragged out of sight.
    const fit = Math.min(stage.clientWidth / (img.naturalWidth || 1), stage.clientHeight / (img.naturalHeight || 1));
    const roomX = Math.max(0, (img.naturalWidth * fit * scale - stage.clientWidth) / 2);
    const roomY = Math.max(0, (img.naturalHeight * fit * scale - stage.clientHeight) / 2);
    x = clamp(x, -roomX, roomX);
    y = clamp(y, -roomY, roomY);
    img.style.transform = `translate(${x}px, ${y}px) scale(${scale})`;
    dialog.style.opacity = '';
    stage.classList.toggle('zoomed', scale > 1);
  };
  /** Zooms, keeping the point under the fingers or pointer where it is. */
  const zoomAt = (to: number, clientX: number, clientY: number) => {
    const box = stage.getBoundingClientRect();
    const [px, py] = [clientX - box.left - box.width / 2, clientY - box.top - box.height / 2];
    const next = clamp(to, 1, MAX);
    x = px - ((px - x) * next) / scale;
    y = py - ((py - y) * next) / scale;
    scale = next;
    draw();
  };

  const fingers = new Map<number, { x: number; y: number }>();
  let start = { x: 0, y: 0 };
  let moved = false;
  let pinched = false;
  let lastTap = 0;
  const spread = () => {
    const [a, b] = [...fingers.values()];
    return { gap: Math.hypot(a.x - b.x, a.y - b.y) || 1, x: (a.x + b.x) / 2, y: (a.y + b.y) / 2 };
  };

  stage.addEventListener('pointerdown', (e) => {
    if (e.button) return;
    stage.setPointerCapture(e.pointerId);
    fingers.set(e.pointerId, { x: e.clientX, y: e.clientY });
    if (fingers.size === 1) {
      start = { x: e.clientX, y: e.clientY };
      moved = pinched = false;
    } else pinched = true;
  });
  stage.addEventListener('pointermove', (e) => {
    const was = fingers.get(e.pointerId);
    if (!was) return;
    const before = fingers.size === 2 ? spread() : null;
    fingers.set(e.pointerId, { x: e.clientX, y: e.clientY });
    if (before) {
      const now = spread();
      x += now.x - before.x;
      y += now.y - before.y;
      return zoomAt((scale * now.gap) / before.gap, now.x, now.y);
    }
    if (fingers.size > 1) return;
    const down = e.clientY - start.y;
    if (Math.hypot(e.clientX - start.x, down) > 8) moved = true;
    if (!moved) return;
    if (scale > 1) {
      x += e.clientX - was.x;
      y += e.clientY - was.y;
      draw();
    } else if (!pinched) {
      // Not zoomed: the picture follows a swipe down.
      img.style.transform = `translateY(${Math.max(0, down)}px)`;
      dialog.style.opacity = String(1 - clamp(down / 500, 0, 0.6));
    }
  });
  const lift = (e: PointerEvent, cancelled: boolean) => {
    if (!fingers.delete(e.pointerId) || fingers.size) return;
    if (cancelled || pinched) return draw();
    if (moved) {
      if (scale === 1 && e.clientY - start.y > 90) return close();
      return draw();
    }
    // A second tap soon after the first zooms; one tap alone closes.
    clearTimeout(closing);
    if (e.timeStamp - lastTap < 300) {
      lastTap = 0;
      return zoomAt(scale > 1 ? 1 : DOUBLE, e.clientX, e.clientY);
    }
    lastTap = e.timeStamp;
    if (scale === 1) closing = window.setTimeout(close, 300);
  };
  stage.addEventListener('pointerup', (e) => lift(e, false));
  stage.addEventListener('pointercancel', (e) => lift(e, true));
  stage.addEventListener(
    'wheel',
    (e) => {
      e.preventDefault();
      zoomAt(scale * Math.exp(-e.deltaY / 400), e.clientX, e.clientY);
    },
    { passive: false },
  );

  dialog.append(stage, h('button', { class: 'cover-x', type: 'button', 'aria-label': 'Close', onclick: close }, '\u2715'));
  document.body.append(dialog);
  dialog.showModal();

  void (async () => {
    const url = typeof full === 'function' ? await full().catch(() => null) : full;
    if (url && url !== src) {
      const large = h('img', { src: url, alt: img.alt, draggable: 'false', referrerpolicy: 'no-referrer' }) as HTMLImageElement;
      const loaded = await large.decode().then(
        () => true,
        () => false,
      );
      if (loaded) {
        img.replaceWith(large);
        img = large;
        draw();
        return;
      }
    }
    // Without it the small picture stays.
    fullDone = true;
    noCover();
  })();
}
