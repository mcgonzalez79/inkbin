// How a comic's details are laid out, the same on every sheet: the date, publisher and series
// beside the cover, then the creative team, then the rest, with editors and executives folded away.

import { credits, seriesFact } from './credits';
import { h } from './dom';
import type { SavedIssue } from './lookup';

/** A long list of names: the first few, then a Show all button. */
function nameList(names: string[], first = 8): Node {
  const all = names.join(', ');
  if (names.length <= first + 2) return document.createTextNode(all);
  const span = h('span', {}, `${names.slice(0, first).join(', ')}\u2026 `);
  span.append(
    h(
      'button',
      {
        class: 'linkish show-all',
        type: 'button',
        onclick: () => span.replaceChildren(all),
      },
      `Show all ${names.length}`,
    ),
  );
  return span;
}

export type Fact = [label: string, value: Node | string | null | undefined, note?: string];

const filled = (rows: Fact[]) => rows.filter(([, value]) => value);

const rowsOf = (rows: Fact[]) =>
  filled(rows).map(([label, value, note]) => h('div', { class: 'vrow' }, h('span', {}, label), h('span', {}, value, note ? h('small', {}, note) : '')));

/** The few facts that sit beside the cover, under the title. */
export function topFacts(o: { coverDate?: string | null; publisher?: string | null; series?: Parameters<typeof seriesFact>[0] }): Node | string {
  const rows = rowsOf([
    ['Cover date', o.coverDate],
    ['Publisher', o.publisher],
    ['Series', seriesFact(o.series)],
  ]);
  return rows.length ? h('div', { class: 'vrows top-facts' }, ...rows) : '';
}

/** A headed group of rows. Nothing when every row is empty. */
export function detailSection(title: string, rows: Array<Fact | HTMLElement>): Node | string {
  const out = rows.flatMap((r) => (Array.isArray(r) ? rowsOf([r]) : [r]));
  return out.length ? h('section', { class: 'detail-section' }, h('h3', {}, title), h('div', { class: 'vrows' }, ...out)) : '';
}

/** The creative team, the comic's own details (facts, then characters and barcode), and the folded credits. */
export function issueSections(creators: SavedIssue['creators'] | null | undefined, facts: Fact[], characters: string[], barcode?: string | null): Array<Node | string> {
  const { team, others } = credits(creators ?? []);
  return [
    detailSection('Creative team', team),
    detailSection('Comic details', [...facts, ['Characters', characters.length ? nameList(characters) : ''], ['Barcode', barcode]]),
    others.length
      ? h('details', { class: 'more more-credits' }, h('summary', {}, 'Additional editorial and production credits'), h('div', { class: 'vrows' }, ...rowsOf(others)))
      : '',
  ];
}
