// The Undo bar shown after a delete. One at a time: a new delete ends the chance to undo the last one.

import { h } from './dom';
import type { Deleted } from './library';

const SECONDS = 10;

let current: { bar: HTMLElement; timer: number; end: () => void } | null = null;

function dismiss() {
  if (!current) return;
  const c = current;
  current = null;
  clearTimeout(c.timer);
  c.end();
  c.bar.remove();
}

// Leaving the app ends the chance to undo.
window.addEventListener('pagehide', dismiss);

/** Shows "<text> Undo" at the bottom of the screen. refresh reloads the collection after an undo. */
export function showUndo(text: string, deleted: Deleted, refresh: () => Promise<void>) {
  dismiss();
  const label = h('span', {}, text);
  const button = h('button', { class: 'btn btn--small', type: 'button' }, 'Undo') as HTMLButtonElement;
  const bar = h('div', { class: 'undo-bar', role: 'status' }, label, button);
  const entry = { bar, timer: 0, end: () => deleted.finish() };
  const later = (ms: number) => {
    clearTimeout(entry.timer);
    entry.timer = window.setTimeout(() => current === entry && dismiss(), ms);
  };
  button.addEventListener('click', async () => {
    button.disabled = true;
    clearTimeout(entry.timer);
    try {
      await deleted.undo();
      entry.end = () => {};
      label.textContent = 'Put back.';
      button.remove();
      await refresh();
      later(2000);
    } catch (e) {
      label.textContent = e instanceof Error ? e.message : 'Could not undo it.';
      button.remove();
      later(6000);
    }
  });
  document.body.append(bar);
  current = entry;
  later(SECONDS * 1000);
}

/** A short message in the same place, for a delete that failed. */
export function showMessage(text: string) {
  dismiss();
  const bar = h('div', { class: 'undo-bar', role: 'alert' }, h('span', {}, text));
  document.body.append(bar);
  current = { bar, timer: window.setTimeout(() => current?.bar === bar && dismiss(), 6000), end: () => {} };
}
