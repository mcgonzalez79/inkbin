// Key issues, marked by hand (milestone 10.8). No AI: the owner says which comics are keys, and why.

import { h } from './dom';
import type { Comic } from './model';

/** The KEY sticker, for covers and lists. */
export const keySticker = () => h('b', { class: 'mark mark--key' }, 'Key');

const REASONS = ['1st appearance of ', 'Origin of ', 'Death of ', '1st issue', 'Classic cover'];

export interface KeyChoice {
  on: boolean;
  reason: string;
}

/** The checkbox and the reason, for the issue card's sheet and the edit form. */
export function keyFields(c: Pick<Comic, 'isKey' | 'keyReason'> | null, checked = !!c?.isKey): { el: HTMLElement; value: () => KeyChoice; focus: () => void } {
  const box = h('input', { type: 'checkbox', name: 'is_key' }) as HTMLInputElement;
  box.checked = checked;
  const reason = h('input', { name: 'key_reason', maxlength: '200', autocomplete: 'off', placeholder: '1st appearance of Wolverine' }) as HTMLInputElement;
  reason.value = c?.keyReason ?? '';
  const more = h(
    'div',
    { class: 'key-reason' },
    h('label', { class: 'field' }, h('span', {}, 'Why it\u2019s a key ', h('small', {}, 'optional')), reason),
    h(
      'div',
      { class: 'key-chips' },
      ...REASONS.map((text) =>
        h(
          'button',
          {
            class: 'btn btn--small',
            type: 'button',
            onclick: () => {
              reason.value = text;
              reason.focus();
            },
          },
          text.trim(),
        ),
      ),
    ),
  );
  const show = () => (more.hidden = !box.checked);
  box.addEventListener('change', show);
  show();
  return {
    el: h('div', { class: 'key-fields' }, h('label', { class: 'check' }, box, h('span', {}, 'Key issue')), more),
    value: () => ({ on: box.checked, reason: box.checked ? reason.value.trim() : '' }),
    focus: () => reason.focus(),
  };
}
