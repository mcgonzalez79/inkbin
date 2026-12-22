// Milestone 7: boxes. No AI anywhere.
//
// The owner's physical boxes (long boxes, short boxes, and the one inbox bin that new comics
// land in). Pages at #/boxes and #/box/<id>, a sheet to make or edit a box, and a sheet to move
// comics into a box, used from the issue card, the series page and a box's own page.

import { comicTitle, deleteAndOffer, openSheet, thumb } from './comic';
import { showMessage } from './undo';
import { h } from './dom';
import { createBox, deleteBox, moveCopies, pinBox, saveBoxOrder, setDefaultBox, signComics, updateBox, type Library } from './library';
import {
  BOX_HOLDS,
  BOX_TYPES,
  boxIdOf,
  boxMatches,
  boxSummaries,
  boxTypeLabel,
  labelText,
  filterOptions,
  filtersActive,
  FILTER_FIELDS,
  matches,
  money,
  placeBox,
  LABEL_COLORS,
  defaultBox,
  NO_FILTERS,
  searchTokens,
  sortComics,
  SORTS,
  type Filters,
  type SortKey,
  nextBoxName,
  plural,
  sortBoxes,
  type Box,
  type BoxSummary,
  type BoxType,
  type Comic,
  type LabelColor,
} from './model';
import { keySticker } from './key';

export interface BoxHooks {
  /** Reloads the collection and redraws. */
  changed: () => Promise<void>;
  /** Redraws the page without reloading (ticking, typing a search). */
  redraw: () => void;
  openComic: (c: Comic) => void;
}

const boxHref = (b: Box) => `#/box/${b.id}`;
const sub = (b: Box) => [boxTypeLabel(b.type), b.location].filter(Boolean).join(', ');

function fullness(s: BoxSummary): Node | string {
  if (s.full === null) return '';
  const pct = Math.min(100, Math.round(s.full * 100));
  return h(
    'div',
    { class: 'box-full' },
    h('div', { class: 'bar', 'aria-hidden': 'true' }, h('i', { class: s.full > 1 ? 'over' : '', style: `width:${pct}%` })),
    h(
      'span',
      { class: 'small muted' },
      s.full > 1
        ? `Over full: a ${boxTypeLabel(s.box.type).toLowerCase()} holds about ${BOX_HOLDS[s.box.type]}`
        : `About ${pct}% full (holds about ${BOX_HOLDS[s.box.type]})`,
    ),
  );
}

function errorLine() {
  const p = h('p', { class: 'error', role: 'alert' });
  p.hidden = true;
  return {
    el: p,
    show: (e: unknown) => {
      p.textContent = e instanceof Error ? e.message : 'Something went wrong.';
      p.hidden = false;
    },
    hide: () => (p.hidden = true),
  };
}

// ---------------------------------------------------------------- all boxes

/** What is typed in the Boxes search, and whether boxes are being arranged. Kept across redraws. */
const list = { query: '', arranging: false };
/** Leaving the page ends arranging. */
export const stopArranging = () => void (list.arranging = false);

const colorClass = (b: Box) => (b.label_color ? ` label--${b.label_color}` : '');

/** "Pinned" and "New scans go here", under a box's name. */
const boxTags = (b: Box): Node | string =>
  b.pinned || b.is_default
    ? h('span', { class: 'box-tags' }, b.pinned ? h('b', { class: 'mark mark--pin' }, 'Pinned') : '', b.is_default ? h('b', { class: 'mark mark--want' }, 'New scans go here') : '')
    : '';

export function boxesPage(lib: Library, hooks: BoxHooks): Array<Node | string> {
  const sums = boxSummaries(lib.boxes, lib.comics);
  const movable = sums.filter((s) => s.box.type !== 'inbox_bin');
  if (movable.length < 2) list.arranging = false;
  if (list.arranging) return arrangePage(lib, sums, hooks);

  const card = (s: BoxSummary) =>
    h(
      'div',
      { class: `box-card${s.box.type === 'inbox_bin' ? ' box-card--inbox' : ''}${colorClass(s.box)}` },
      h(
        'a',
        { class: 'box-card-main', href: boxHref(s.box) },
        h('strong', {}, s.box.name),
        boxTags(s.box),
        h('span', { class: 'small muted' }, sub(s.box)),
        h('span', { class: 'small' }, `${plural(s.comics.length, 'comic')}${s.value ? '' : ', no values yet'}`),
        s.lines.length
          ? h('span', { class: 'small muted box-peek' }, s.lines.slice(0, 3).map((l) => l.name).join(', ') + (s.lines.length > 3 ? `, and ${s.lines.length - 3} more` : ''))
          : '',
        s.box.notes ? h('span', { class: 'small box-peek' }, `Notes: ${s.box.notes.replace(/\s+/g, ' ')}`) : '',
        fullness(s),
      ),
      s.value ? h('div', { class: 'box-side' }, h('div', { class: 'val' }, money(s.value))) : '',
    );

  const find = h('input', {
    id: 'boxes-find',
    type: 'search',
    class: 'search',
    placeholder: 'Search boxes: closet, saga, for sale',
    'aria-label': 'Search your boxes by name, place, notes or series',
    autocomplete: 'off',
    enterkeyhint: 'search',
  }) as HTMLInputElement;
  find.value = list.query;
  find.addEventListener('input', () => {
    list.query = find.value;
    hooks.redraw();
  });
  const tokens = movable.length > 1 ? searchTokens(list.query) : [];
  const shown = tokens.length ? sums.filter((s) => boxMatches(s, tokens)) : sums;

  const inbox = sums.find((s) => s.box.type === 'inbox_bin');
  return [
    h('a', { class: 'btn back', href: '#/' }, '\u2190 All series'),
    h(
      'section',
      { class: 'section' },
      h(
        'div',
        { class: 'result-head' },
        h('h2', {}, 'Your boxes'),
        h(
          'div',
          { class: 'tray-buttons' },
          movable.length > 1
            ? h(
                'button',
                {
                  class: 'btn btn--small',
                  type: 'button',
                  onclick: () => {
                    list.arranging = true;
                    list.query = '';
                    hooks.redraw();
                  },
                },
                'Arrange',
              )
            : '',
          h('button', { class: 'btn btn--primary btn--small', type: 'button', onclick: () => boxSheet(null, lib.boxes, hooks) }, 'New box'),
        ),
      ),
      movable.length
        ? h('p', { class: 'muted small' }, 'Open a box to see what\u2019s inside, move comics, or pin it to the top while you\u2019re filling it.')
        : h(
            'p',
            { class: 'note' },
            `Everything is in your inbox bin${inbox?.comics.length ? ` (${plural(inbox.comics.length, 'comic')})` : ''}. Make a box for each long box or short box on your shelf, then put comics away into them.`,
          ),
      movable.length > 1 ? h('div', { class: 'box-find search-bar' }, find) : '',
      tokens.length && !shown.length ? h('p', { class: 'muted', role: 'status' }, 'No box matches.') : '',
      ...shown.map(card),
    ),
  ];
}

/** Arranging boxes: drag one by its handle, or use the arrows. Every move is saved as it is made. */
function arrangePage(lib: Library, sums: BoxSummary[], hooks: BoxHooks): Array<Node | string> {
  const error = errorLine();
  const said = h('p', { class: 'visually-hidden', role: 'status' });
  let saving: Promise<void> = Promise.resolve();

  /** Saves the box's new place. Moves made while one is saving wait their turn. */
  const place = (b: Box, to: number) => {
    const changes = placeBox(lib.boxes, b.id, to);
    if (!changes.length) return;
    for (const c of changes) lib.boxes.find((x) => x.id === c.id)!.sort_order = c.sort_order;
    lib.boxes = sortBoxes(lib.boxes);
    error.hide();
    saving = saving
      .then(() => saveBoxOrder(changes))
      .catch(async (e) => {
        // Show the order the account really has.
        await hooks.changed();
        showMessage(e instanceof Error ? e.message : 'Could not save the order.');
      });
  };

  /** A group of boxes that move among themselves: the pinned ones, or the rest. */
  const group = (boxes: BoxSummary[]) => {
    const el = h('ol', { class: 'arrange' });
    const rows = () => [...el.children] as HTMLElement[];
    const arrowsNow = () =>
      rows().forEach((r, i, all) => {
        (r.querySelector('.arrange-up') as HTMLButtonElement).disabled = i === 0;
        (r.querySelector('.arrange-down') as HTMLButtonElement).disabled = i === all.length - 1;
      });
    for (const { box, comics } of boxes) {
      const step = (by: -1 | 1) => (e: Event) => {
        const all = rows();
        const to = all.indexOf(row) + by;
        if (to < 0 || to >= all.length) return;
        if (by < 0) all[to].before(row);
        else all[to].after(row);
        arrowsNow();
        place(box, to);
        said.textContent = `${box.name} is now ${to + 1} of ${all.length}.`;
        // Moving a row drops the keyboard's place in it.
        const btn = e.currentTarget as HTMLButtonElement;
        (btn.disabled ? (row.querySelector('.arrange-buttons button:not(:disabled)') as HTMLButtonElement | null) : btn)?.focus();
      };
      const handle = h('span', { class: 'arrange-handle', 'aria-hidden': 'true' }, '\u2261');
      const row = h(
        'li',
        { class: `arrange-row${colorClass(box)}` },
        handle,
        h('span', { class: 'arrange-name' }, h('strong', {}, box.name), h('small', { class: 'muted' }, [box.location, plural(comics.length, 'comic')].filter(Boolean).join(', '))),
        h(
          'span',
          { class: 'arrange-buttons' },
          h('button', { class: 'btn btn--small arrange-up', type: 'button', 'aria-label': `Move ${box.name} up`, onclick: step(-1) }, '\u2191'),
          h('button', { class: 'btn btn--small arrange-down', type: 'button', 'aria-label': `Move ${box.name} down`, onclick: step(1) }, '\u2193'),
        ),
      );
      handle.addEventListener('pointerdown', (down) => {
        if (down.button !== 0) return;
        down.preventDefault();
        const from = rows().indexOf(row);
        row.classList.add('dragging');
        // Listening on the window: a row moved in the page loses a captured pointer in some browsers.
        const move = (e: PointerEvent) => {
          if (e.pointerId !== down.pointerId) return;
          const others = rows().filter((r) => r !== row);
          const next = others.find((r) => {
            const at = r.getBoundingClientRect();
            return e.clientY < at.top + at.height / 2;
          });
          if (next ? row.nextElementSibling !== next : el.lastElementChild !== row) {
            if (next) next.before(row);
            else el.append(row);
          }
          // Near the edge of the screen, the page follows.
          const edge = 70;
          if (e.clientY < edge) window.scrollBy(0, -12);
          else if (e.clientY > window.innerHeight - edge) window.scrollBy(0, 12);
        };
        const end = (e: PointerEvent) => {
          if (e.pointerId !== down.pointerId) return;
          window.removeEventListener('pointermove', move);
          window.removeEventListener('pointerup', end);
          window.removeEventListener('pointercancel', end);
          row.classList.remove('dragging');
          arrowsNow();
          const to = rows().indexOf(row);
          if (to !== from) place(box, to);
        };
        window.addEventListener('pointermove', move);
        window.addEventListener('pointerup', end);
        window.addEventListener('pointercancel', end);
      });
      el.append(row);
    }
    arrowsNow();
    return el;
  };

  const inbox = sums.find((s) => s.box.type === 'inbox_bin');
  const pinned = sums.filter((s) => s.box.type !== 'inbox_bin' && s.box.pinned);
  const rest = sums.filter((s) => s.box.type !== 'inbox_bin' && !s.box.pinned);
  return [
    h(
      'section',
      { class: 'section' },
      h(
        'div',
        { class: 'result-head' },
        h('h2', {}, 'Arrange boxes'),
        h(
          'button',
          {
            class: 'btn btn--primary btn--small',
            type: 'button',
            onclick: async () => {
              await saving;
              list.arranging = false;
              hooks.redraw();
            },
          },
          'Done',
        ),
      ),
      h('p', { class: 'muted small' }, `Drag a box by its handle, or use the arrows.${inbox ? ` ${inbox.box.name} always stays first.` : ''}`),
      error.el,
      said,
      pinned.length ? h('h3', { class: 'arrange-head' }, 'Pinned') : '',
      pinned.length ? group(pinned) : '',
      pinned.length && rest.length ? h('h3', { class: 'arrange-head' }, 'Other boxes') : '',
      rest.length ? group(rest) : '',
    ),
  ];
}

// ---------------------------------------------------------------- one box

/** Ticked comics on a box page, kept across redraws. */
let picking: { boxId: number; ids: Set<number>; armed?: boolean } | null = null;
/** What is typed in a box page's search, kept across redraws. */
let finding: { boxId: number; query: string; filters: Filters; sort: SortKey; open: boolean } = {
  boxId: 0,
  query: '',
  filters: { ...NO_FILTERS },
  sort: 'name',
  open: false,
};

export function boxPage(lib: Library, id: number, hooks: BoxHooks): Array<Node | string> {
  const s = boxSummaries(lib.boxes, lib.comics).find((x) => x.box.id === id);
  if (!s) {
    return [h('a', { class: 'btn back', href: '#/boxes' }, '\u2190 Boxes'), h('p', { class: 'muted' }, 'That box isn\u2019t there any more.')];
  }
  const b = s.box;
  if (picking && picking.boxId !== b.id) picking = null;
  const pick = picking;
  if (pick) for (const cid of [...pick.ids]) if (!s.comics.some((c) => c.id === cid)) pick.ids.delete(cid);
  const redraw = hooks.redraw;
  if (finding.boxId !== b.id) finding = { boxId: b.id, query: '', filters: { ...NO_FILTERS }, sort: 'name', open: false };
  const f = finding;
  const tokens = searchTokens(f.query);
  const searching = tokens.length > 0 || filtersActive(f.filters);
  // Name order is the box's filing order.
  const shown = (() => {
    const list = searching ? s.comics.filter((c) => matches(c, tokens, f.filters)) : s.comics;
    return f.sort === 'name' ? list : sortComics(list, f.sort);
  })();

  const find = h('input', {
    id: 'box-find',
    type: 'search',
    class: 'search',
    placeholder: 'Search this box: hulk 181, saga',
    'aria-label': `Search ${b.name}`,
    autocomplete: 'off',
    enterkeyhint: 'search',
  }) as HTMLInputElement;
  find.value = f.query;
  find.addEventListener('input', () => {
    f.query = find.value;
    redraw();
  });

  const sort = h('select', { id: 'box-sort', 'aria-label': 'Sort' }) as HTMLSelectElement;
  for (const [k, label] of SORTS) if (k !== 'missing') sort.append(h('option', { value: k }, k === 'name' ? 'Filing order (series, issue)' : label));
  sort.value = f.sort;
  sort.addEventListener('change', () => {
    f.sort = sort.value as SortKey;
    redraw();
  });
  const opts = filterOptions(s.comics);
  const selects = FILTER_FIELDS.filter(([k]) => k !== 'box').map(([k, label]) => {
    const sel = h('select', { id: `box-flt-${k}`, 'aria-label': `Filter by ${label.toLowerCase()}` }) as HTMLSelectElement;
    sel.append(h('option', { value: '' }, `Any ${label.toLowerCase()}`));
    for (const [key, text, n] of opts[k]) sel.append(h('option', { value: key }, `${text} (${n})`));
    sel.value = f.filters[k] as string;
    sel.addEventListener('change', () => {
      (f.filters[k] as string) = sel.value;
      redraw();
    });
    return sel;
  });
  const check = (k: 'review' | 'years' | 'keys', label: string) => {
    const box = h('input', { type: 'checkbox', id: `box-flt-${k}` }) as HTMLInputElement;
    box.checked = f.filters[k];
    box.addEventListener('change', () => {
      f.filters[k] = box.checked;
      redraw();
    });
    return h('label', { class: 'check' }, box, h('span', {}, label));
  };
  const details = h(
    'details',
    { class: 'more filters' },
    h('summary', {}, filtersActive(f.filters) ? 'Filter and sort (filtered)' : 'Filter and sort'),
    h('label', { class: 'field' }, h('span', {}, 'Sort'), sort),
    h('div', { class: 'filter-grid' }, ...selects),
    h('div', { class: 'filter-checks' }, check('review', 'Needs review'), check('years', 'Year not verified'), check('keys', 'Key issues')),
  ) as HTMLDetailsElement;
  details.open = f.open;
  details.addEventListener('toggle', () => (f.open = details.open));

  const findArea =
    s.comics.length > 1
      ? h(
          'div',
          { class: 'box-find search-bar' },
          find,
          details,
          searching
            ? h(
                'div',
                { class: 'result-head', 'aria-live': 'polite' },
                h('p', { class: 'small muted' }, shown.length ? `${shown.length} of ${plural(s.comics.length, 'comic')} match.` : 'Nothing in this box matches.'),
                h(
                  'button',
                  {
                    class: 'btn btn--small',
                    type: 'button',
                    onclick: () => {
                      f.query = '';
                      f.filters = { ...NO_FILTERS };
                      redraw();
                    },
                  },
                  'Clear search',
                ),
              )
            : '',
        )
      : '';
  const copyNote = h('span', { class: 'small muted', role: 'status' });
  const toggle = (label: string, save: () => Promise<void>) =>
    h(
      'button',
      {
        class: 'btn btn--small',
        type: 'button',
        onclick: async (e: Event) => {
          const btn = e.currentTarget as HTMLButtonElement;
          btn.disabled = true;
          try {
            await save();
            await hooks.changed();
          } catch (err) {
            copyNote.textContent = err instanceof Error ? err.message : 'Could not save it.';
            btn.disabled = false;
          }
        },
      },
      label,
    );

  const tools = h(
    'div',
    { class: 'tray-buttons' },
    h('button', { class: 'btn btn--small', type: 'button', onclick: () => boxSheet(b, lib.boxes, hooks, s.comics.length) }, 'Edit box'),
    b.type === 'inbox_bin' ? '' : toggle(b.pinned ? 'Unpin' : 'Pin to top', () => pinBox(b, !b.pinned)),
    b.pinned && b.type !== 'inbox_bin' ? toggle(b.is_default ? 'Stop putting scans here' : 'Put new scans here', () => setDefaultBox(b, !b.is_default)) : '',
    s.comics.length
      ? h(
          'button',
          {
            class: 'btn btn--small',
            type: 'button',
            onclick: async () => {
              try {
                await navigator.clipboard.writeText(labelText(s));
                copyNote.textContent = 'Label copied.';
              } catch {
                copyNote.textContent = 'Could not copy. Select the list below instead.';
              }
            },
          },
          'Copy label',
        )
      : '',
    s.comics.length && !pick
      ? h(
          'button',
          {
            class: 'btn btn--small btn--primary',
            type: 'button',
            onclick: () => {
              picking = { boxId: b.id, ids: new Set() };
              redraw();
            },
          },
          b.type === 'inbox_bin' ? 'Put comics away' : 'Select',
        )
      : '',
    copyNote,
  );

  const lines = s.lines.length
    ? h(
        'details',
        { class: 'more box-lines', open: s.lines.length <= 8 },
        h('summary', {}, `What\u2019s inside: ${s.lines.length} series`),
        h('ul', {}, ...s.lines.map((l) => h('li', {}, h('strong', {}, l.name), ' ', h('span', {}, l.issues || plural(l.count, 'comic'))))),
      )
    : h('p', { class: 'muted' }, b.type === 'inbox_bin' ? 'The inbox bin is empty. Everything has been put away.' : 'This box is empty. Move comics into it from the inbox bin, a series page or a comic\u2019s card.');

  // Ticking comics to move.
  let bar: Node | string = '';
  if (pick) {
    const count = pick.ids.size;
    // Putting comics away: the box being filled is one tap, any other is behind Another box.
    const usual = b.type === 'inbox_bin' ? defaultBox(lib.boxes) : null;
    const usualBtn = usual
      ? h(
          'button',
          {
            class: 'btn btn--primary btn--small',
            type: 'button',
            disabled: count === 0,
            onclick: async (e: Event) => {
              (e.currentTarget as HTMLButtonElement).disabled = true;
              const ids = [...pick.ids];
              try {
                await moveCopies(ids, usual.id);
                picking = null;
                await hooks.changed();
                showMessage(`${plural(ids.length, 'comic')} now in ${usual.name}.`);
              } catch (err) {
                showMessage(err instanceof Error ? err.message : 'Could not move them.');
                redraw();
              }
            },
          },
          count ? `Move ${count} to ${usual.name}` : 'Tick comics',
        )
      : '';
    const moveBtn = h(
      'button',
      {
        class: `btn btn--small${usual ? '' : ' btn--primary'}`,
        type: 'button',
        disabled: count === 0,
        onclick: () =>
          moveSheet({
            comics: s.comics.filter((c) => pick.ids.has(c.id)),
            boxes: lib.boxes,
            hooks,
            done: () => {
              picking = null;
            },
          }),
      },
      usual ? 'Another box\u2026' : count ? `Move ${plural(count, 'comic')}\u2026` : 'Tick comics',
    );
    const chosen = s.comics.filter((c) => pick.ids.has(c.id));
    const deleteBtn = h(
      'button',
      {
        class: 'btn btn--small btn--danger',
        type: 'button',
        disabled: count === 0,
        onclick: async (e: Event) => {
          const btn = e.currentTarget as HTMLButtonElement;
          if (!pick.armed) {
            pick.armed = true;
            btn.textContent = `Tap again to delete ${plural(count, 'comic')}`;
            return;
          }
          btn.disabled = true;
          picking = null;
          try {
            await deleteAndOffer(chosen, { changed: hooks.changed }, count === 1 ? comicTitle(chosen[0]) : plural(count, 'comic'));
          } catch (err) {
            showMessage(err instanceof Error ? err.message : 'Could not delete them.');
            redraw();
          }
        },
      },
      count ? `Delete ${plural(count, 'comic')}` : 'Delete',
    );
    const all = shown.length > 0 && shown.every((c) => pick.ids.has(c.id));
    bar = h(
      'div',
      { class: 'pick-bar' },
      usualBtn,
      moveBtn,
      deleteBtn,
      h(
        'button',
        {
          class: 'btn btn--small',
          type: 'button',
          onclick: () => {
            for (const c of shown) {
              if (all) pick.ids.delete(c.id);
              else pick.ids.add(c.id);
            }
            pick.armed = false;
            redraw();
          },
        },
        `${all ? 'Untick' : 'Tick'} ${searching ? 'these' : 'all'}`,
      ),
      h(
        'button',
        {
          class: 'btn btn--small',
          type: 'button',
          onclick: () => {
            picking = null;
            redraw();
          },
        },
        'Done',
      ),
    );
  }

  const row = (c: Comic) => {
    const meta = [c.publisher, c.year, c.variant].filter(Boolean).join(', ');
    const body = [
      thumb(c),
      h('div', {}, h('strong', {}, comicTitle(c) + (c.needsReview ? ' (check)' : '')), c.isKey ? h('div', { class: 'small key-line' }, keySticker(), c.keyReason ? ` ${c.keyReason}` : '') : '', meta ? h('div', { class: 'small muted' }, meta) : ''),
      h('div', { class: 'val' }, c.value ? money(c.value) : ''),
    ];
    if (!pick) return h('button', { class: 'item', type: 'button', onclick: () => hooks.openComic(c) }, ...body);
    const tick = h('input', { type: 'checkbox', 'aria-label': `Tick ${comicTitle(c)}` }) as HTMLInputElement;
    tick.checked = pick.ids.has(c.id);
    tick.addEventListener('change', () => {
      if (tick.checked) pick.ids.add(c.id);
      else pick.ids.delete(c.id);
      pick.armed = false;
      redraw();
    });
    return h('label', { class: `item item--pick${tick.checked ? ' picked' : ''}` }, tick, ...body);
  };

  return [
    h(
      'div',
      { class: 'back-row' },
      h('a', { class: 'btn back', href: '#/boxes' }, '\u2190 Boxes'),
      h('a', { class: 'btn back', href: '#/' }, '\u2190 All series'),
    ),
    h(
      'div',
      { class: `pulled pulled--box${colorClass(b)}` },
      h('h2', {}, b.name),
      boxTags(b),
      h('p', {}, sub(b)),
      h('div', { class: 'sticker' }, money(s.value), h('small', {}, s.value ? 'estimated value' : 'no values yet')),
    ),
    h('p', {}, `${plural(s.comics.length, 'comic')} in this ${b.type === 'inbox_bin' ? 'bin' : 'box'}.`),
    fullness(s),
    b.notes ? h('div', { class: 'note box-notes' }, b.notes) : '',
    tools,
    lines,
    findArea,
    bar,
    h('section', { class: 'section' }, ...shown.map(row)),
  ];
}

/** Signs the thumbnails a box page shows. */
export async function signBox(lib: Library, id: number) {
  await signComics(lib.comics.filter((c) => boxIdOf(c, lib.boxes) === id));
}

// ---------------------------------------------------------------- make or edit a box

export function boxSheet(box: Box | null, boxes: Box[], hooks: BoxHooks & { opened?: (id: number) => void }, count = 0) {
  const { dialog, close } = openSheet(box ? `Edit ${box.name}` : 'New box');
  let type: BoxType = box?.type ?? 'long_box';
  const name = h('input', { name: 'name', autocomplete: 'off', maxlength: '60', autocapitalize: 'words' }) as HTMLInputElement;
  name.value = box?.name ?? nextBoxName(type, boxes);
  let typedName = !!box;
  name.addEventListener('input', () => (typedName = true));
  const location = h('input', { name: 'location', autocomplete: 'off', maxlength: '80', placeholder: 'for example Closet shelf 2' }) as HTMLInputElement;
  location.value = box?.location ?? '';
  const notes = h('textarea', { name: 'notes', rows: '4', maxlength: '2000', placeholder: 'for example: bagged and boarded, for sale, needs new dividers' }) as HTMLTextAreaElement;
  notes.value = box?.notes ?? '';
  let color: LabelColor | null = box?.label_color ?? null;
  const swatches = [null, ...LABEL_COLORS].map((c) => {
    const btn = h('button', { class: `swatch${c ? ` label--${c}` : ' swatch--none'}`, type: 'button', 'aria-label': c ?? 'No color', title: c ?? 'No color', 'aria-pressed': String(c === color) });
    btn.addEventListener('click', () => {
      color = c;
      for (const other of swatches) other.setAttribute('aria-pressed', String(other === btn));
    });
    return btn;
  });
  const error = errorLine();

  const typeButtons = BOX_TYPES.filter(([k]) => k !== 'inbox_bin').map(([k, label]) => {
    const btn = h('button', { class: 'btn', type: 'button', 'aria-pressed': k === type ? 'true' : 'false' }, label) as HTMLButtonElement;
    btn.addEventListener('click', () => {
      type = k;
      for (const other of typeButtons) other.setAttribute('aria-pressed', other === btn ? 'true' : 'false');
      if (!typedName) name.value = nextBoxName(type, boxes);
    });
    return btn;
  });
  const typeField =
    box?.type === 'inbox_bin'
      ? h('p', { class: 'muted small' }, 'This is your inbox bin. New comics land here until you put them away.')
      : h('div', { class: 'field' }, h('span', {}, 'Kind of box'), h('div', { class: 'seg', role: 'group', 'aria-label': 'Kind of box' }, ...typeButtons));

  const save = h('button', { class: 'btn btn--primary', type: 'submit' }, box ? 'Save box' : 'Make box') as HTMLButtonElement;
  const del = h('button', { class: 'btn btn--danger', type: 'button' }, 'Remove box') as HTMLButtonElement;
  del.hidden = !box || box.type === 'inbox_bin';
  let armed = false;
  del.addEventListener('click', async () => {
    if (!box) return;
    if (!armed) {
      armed = true;
      del.textContent = count ? `Tap again: ${plural(count, 'comic')} go to the inbox bin` : 'Tap again to remove';
      return;
    }
    del.disabled = true;
    try {
      await deleteBox(box, boxes);
      close();
      window.location.hash = '#/boxes';
      await hooks.changed();
    } catch (e) {
      error.show(e);
      del.disabled = false;
    }
  });

  const form = h(
    'form',
    {
      class: 'edit-form',
      onsubmit: async (e: Event) => {
        e.preventDefault();
        save.disabled = true;
        error.hide();
        const input = { name: name.value, type, location: location.value, notes: notes.value, color };
        try {
          if (box) {
            await updateBox(box, input, boxes);
            close();
            await hooks.changed();
          } else {
            const id = await createBox(input, boxes);
            close();
            if (hooks.opened) hooks.opened(id);
            else window.location.hash = `#/box/${id}`;
            await hooks.changed();
          }
        } catch (err) {
          error.show(err);
          save.disabled = false;
        }
      },
    },
    h('h2', {}, box ? 'Edit box' : 'New box'),
    typeField,
    h('label', { class: 'field' }, h('span', {}, 'Name'), name),
    h('label', { class: 'field' }, h('span', {}, 'Shelf or location'), location, h('small', { class: 'muted' }, 'Optional. Where the box lives, so you can find it.')),
    h('div', { class: 'field' }, h('span', {}, 'Label color'), h('div', { class: 'swatches', role: 'group', 'aria-label': 'Label color' }, ...swatches)),
    h('label', { class: 'field' }, h('span', {}, 'Notes'), notes, h('small', { class: 'muted' }, 'Optional. You can search your boxes by what you write here.')),
    error.el,
    h('div', { class: 'row' }, save, h('button', { class: 'btn', type: 'button', onclick: close }, 'Cancel'), del),
  );
  dialog.append(form);
  dialog.showModal();
  if (!box) name.select();
}

// ---------------------------------------------------------------- move comics into a box

export interface MoveOptions {
  comics: Comic[];
  boxes: Box[];
  hooks: BoxHooks;
  /** What is being moved, for the heading. Defaults to the number of comics. */
  what?: string;
  /** Runs after a move, before the reload. */
  done?: () => void;
}

export function moveSheet({ comics, boxes, hooks, what, done }: MoveOptions) {
  if (!comics.length) return;
  const label = what ?? (comics.length === 1 ? comicTitle(comics[0]) : plural(comics.length, 'comic'));
  const { dialog, close } = openSheet(`Move ${label}`);
  const error = errorLine();
  const here = new Set(comics.map((c) => boxIdOf(c, boxes)));
  const counts = new Map<number, number>();
  for (const c of comics) {
    const id = boxIdOf(c, boxes);
    if (id !== null) counts.set(id, (counts.get(id) ?? 0) + 1);
  }

  const moveTo = async (boxId: number, btn?: HTMLButtonElement) => {
    if (btn) btn.disabled = true;
    error.hide();
    try {
      const ids = comics.filter((c) => boxIdOf(c, boxes) !== boxId).map((c) => c.id);
      await moveCopies(ids, boxId);
      close();
      done?.();
      await hooks.changed();
    } catch (e) {
      error.show(e);
      if (btn) btn.disabled = false;
    }
  };

  const choices = sortBoxes(boxes).map((b) => {
    const all = here.size === 1 && here.has(b.id);
    const some = counts.get(b.id) ?? 0;
    const btn = h(
      'button',
      { class: 'sheet-option', type: 'button', disabled: all },
      h('strong', {}, b.name + (all ? ' (it\u2019s here now)' : '')),
      h('span', { class: 'muted' }, [sub(b), some && !all ? `${some} already here` : ''].filter(Boolean).join(', ')),
    ) as HTMLButtonElement;
    btn.addEventListener('click', () => void moveTo(b.id, btn));
    return btn;
  });

  // A new box, made and filled in one go.
  const newName = h('input', { autocomplete: 'off', maxlength: '60', 'aria-label': 'New box name' }) as HTMLInputElement;
  newName.value = nextBoxName('long_box', boxes);
  const kind = h('select', { 'aria-label': 'Kind of box' }, ...BOX_TYPES.filter(([k]) => k !== 'inbox_bin').map(([k, l]) => h('option', { value: k }, l))) as HTMLSelectElement;
  let typedName = false;
  newName.addEventListener('input', () => (typedName = true));
  kind.addEventListener('change', () => {
    if (!typedName) newName.value = nextBoxName(kind.value as BoxType, boxes);
  });
  const make = h('button', { class: 'btn', type: 'button' }, 'Make it and move') as HTMLButtonElement;
  make.addEventListener('click', async () => {
    make.disabled = true;
    error.hide();
    try {
      const id = await createBox({ name: newName.value, type: kind.value as BoxType, location: '' }, boxes);
      await moveTo(id);
    } catch (e) {
      error.show(e);
      make.disabled = false;
    }
  });

  dialog.append(
    h('h2', {}, `Move ${label}`),
    h('p', { class: 'muted small' }, comics.length === 1 ? 'Pick the box it goes in.' : 'Pick the box they go in.'),
    ...choices,
    h(
      'details',
      { class: 'more' },
      h('summary', {}, 'Into a new box'),
      h('div', { class: 'new-box' }, kind, newName, make),
    ),
    error.el,
    h('button', { class: 'btn btn--block', type: 'button', onclick: close }, 'Cancel'),
  );
  dialog.showModal();
}
