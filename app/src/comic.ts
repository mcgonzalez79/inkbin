// The read-only issue card, and the edit sheet behind its Edit button (also used for Add by hand).

import { zoomable } from './cover-view';
import { detailSection, issueSections, topFacts, type Fact } from './details';
import { h } from './dom';
import { keyFields, keySticker } from './key';
import { showMessage, showUndo } from './undo';
import {
  addOwnPhoto,
  issueCreators,
  saveKey,
  deleteComic,
  deleteWithUndo,
  linkFromComic,
  linkFromLookup,
  saveComic,
  fullUrl,
  signComics,
  thumbUrl,
  updateCopies,
  type LinkedIssue,
} from './library';
import { paidPrice } from './tally';
import { runLookup, type Candidate, type Credit, type LookupRequest, type SavedIssue } from './lookup';
import {
  boxIdOf,
  DETAIL_KEYS,
  formFields,
  money,
  seriesName,
  yearNote,
  yearVerified,
  type Box,
  type Comic,
  type ComicFields,
  type DetailKey,
  type Series,
} from './model';

/** Opens a bottom sheet; returns it and a close function that removes it. */
export function openSheet(label: string, opts: { swipe?: boolean } = {}): { dialog: HTMLDialogElement; close: () => void } {
  const dialog = h('dialog', { class: 'sheet sheet--tall', 'aria-label': label }) as HTMLDialogElement;
  const close = () => {
    dialog.close();
    dialog.remove();
  };
  dialog.addEventListener('click', (e) => {
    if (e.target === dialog) close();
  });
  dialog.addEventListener('close', () => dialog.remove());
  if (opts.swipe) swipeToClose(dialog, close);
  document.body.append(dialog);
  return { dialog, close };
}

/** Dragging the sheet down from its top (while it is scrolled to the top) closes it. */
function swipeToClose(dialog: HTMLDialogElement, close: () => void) {
  let y0: number | null = null;
  let dy = 0;
  dialog.addEventListener(
    'touchstart',
    (e) => {
      const t = e.target as HTMLElement;
      y0 = dialog.scrollTop <= 0 && e.touches.length === 1 && !t.closest('input, textarea, select') ? e.touches[0].clientY : null;
      dy = 0;
    },
    { passive: true },
  );
  dialog.addEventListener(
    'touchmove',
    (e) => {
      if (y0 === null) return;
      dy = e.touches[0].clientY - y0;
      if (dy < 0 || dialog.scrollTop > 0) {
        y0 = null;
        dialog.style.transform = '';
        return;
      }
      dialog.style.transform = `translateY(${dy}px)`;
    },
    { passive: true },
  );
  const end = () => {
    if (y0 === null) return;
    y0 = null;
    if (dy > 90) close();
    else dialog.style.transform = '';
  };
  dialog.addEventListener('touchend', end);
  dialog.addEventListener('touchcancel', () => {
    y0 = null;
    dialog.style.transform = '';
  });
}

/** The row at the top of a sheet that stays put while it scrolls: a grabber, buttons, and close. */
export function sheetHead(close: () => void, ...buttons: Node[]): HTMLElement {
  return h(
    'div',
    { class: 'sheet-head' },
    h('span', { class: 'grabber', 'aria-hidden': 'true' }),
    h('div', { class: 'sheet-head-buttons' }, ...buttons),
    h('button', { class: 'btn btn--small btn--icon sheet-x', type: 'button', 'aria-label': 'Close', onclick: close }, '\u2715'),
  );
}

/** Deletes comics (and, with a series, its goal and wanted picks), then offers Undo. */
export async function deleteAndOffer(comics: Comic[], ctx: Pick<ComicContext, 'changed'>, what: string, series?: Pick<Series, 'key' | 'seriesId'>) {
  const deleted = await deleteWithUndo(
    comics.map((c) => c.id),
    series,
  );
  await ctx.changed();
  showUndo(`Deleted ${what}.`, deleted, ctx.changed);
}

export const comicTitle = (c: Pick<Comic, 'series' | 'run' | 'issue'>) =>
  `${seriesName(c.series, c.run)} #${c.issue || '?'}`;

export function thumb(c: Comic | null, cls = 'thumb'): HTMLElement {
  const src = c ? thumbUrl(c) : null;
  return src
    ? h('img', { class: cls, src, alt: '', loading: 'lazy', decoding: 'async', referrerpolicy: 'no-referrer' })
    : h('div', { class: `${cls} thumb--none`, 'aria-hidden': 'true' }, '?');
}

export interface ComicContext {
  userId: string;
  /** Reloads the collection and redraws the screen. */
  changed: () => Promise<void>;
  /** Fresh copy of a comic after a reload, if it still exists. */
  find: (id: number) => Comic | undefined;
  /** The owner's boxes, for the Box line and the edit sheet's box picker. */
  boxes?: () => Box[];
  /** Opens the sheet to move a comic to another box. */
  moveComic?: (c: Comic) => void;
}

// ---------------------------------------------------------------- the issue card

export async function showComic(c: Comic, ctx: ComicContext) {
  await signComics([c]);
  const { dialog, close } = openSheet(comicTitle(c), { swipe: true });
  // Where it is comes first: that's what a quick look is usually for.
  const rows: Array<HTMLElement | Fact> = [];
  const boxes = ctx.boxes?.() ?? [];
  const inBox = boxes.find((b) => b.id === boxIdOf(c, boxes));
  if (inBox) {
    rows.push(
      h(
        'div',
        { class: 'vrow vrow--box' },
        h('span', {}, 'Box'),
        h(
          'span',
          { class: 'box-line' },
          h(
            'span',
            {},
            h('a', { href: `#/box/${inBox.id}`, onclick: () => close() }, inBox.name),
            inBox.location ? h('small', {}, inBox.location) : '',
          ),
          ctx.moveComic
            ? h(
                'button',
                {
                  class: 'btn btn--small',
                  type: 'button',
                  onclick: () => {
                    close();
                    ctx.moveComic!(ctx.find(c.id) ?? c);
                  },
                },
                'Move',
              )
            : '',
        ),
      ),
    );
  }
  rows.push(
    ['Condition', c.condition],
    ['Estimated value', c.value ? money(c.value) : ''],
    ['Price paid', c.paid === null ? '' : paidPrice(c.paid)],
    ['Notes', c.notes],
  );
  const about = h('div', {});
  const fillAbout = (creators: SavedIssue['creators']) =>
    about.replaceChildren(
      ...issueSections(
        creators,
        [
          ['Year', c.year ? String(c.year) : '\u2013', yearNote(c)],
          ['Variant', c.variant],
          ['Genre', c.genres.join(', ')],
        ],
        c.characters,
        c.upc,
      ),
    );
  fillAbout([]);

  const photoNote = h('p', { class: 'muted small', role: 'status' });
  const file = h('input', { type: 'file', accept: 'image/*', capture: 'environment', hidden: true }) as HTMLInputElement;
  file.addEventListener('change', async () => {
    const f = file.files?.[0];
    file.value = '';
    if (!f) return;
    photoNote.textContent = 'Uploading your photo\u2026';
    try {
      await addOwnPhoto(c, f, ctx.userId);
      await ctx.changed();
      close();
      const fresh = ctx.find(c.id);
      if (fresh) void showComic(fresh, ctx);
    } catch (e) {
      photoNote.textContent = e instanceof Error ? e.message : 'Could not add the photo.';
    }
  });
  const hasArt = !!thumbUrl(c);
  const coverLabel = c.ownPhoto
    ? 'Your photo'
    : hasArt
      ? c.variantArtMissing
        ? 'Stock cover (variant art not available)'
        : 'Stock cover'
      : '';

  const del = h('button', { class: 'btn btn--small btn--danger', type: 'button' }, 'Delete') as HTMLButtonElement;
  let armed = false;
  del.addEventListener('click', async () => {
    if (!armed) {
      armed = true;
      del.textContent = 'Tap again to delete';
      return;
    }
    del.disabled = true;
    try {
      close();
      await deleteAndOffer([c], ctx, comicTitle(c));
    } catch (e) {
      showMessage(e instanceof Error ? e.message : 'Could not delete it.');
    }
  });

  const right = h('button', { class: 'btn btn--small btn--look', type: 'button' }, 'Yes, they\u2019re right') as HTMLButtonElement;
  right.addEventListener('click', async () => {
    right.disabled = true;
    try {
      await updateCopies([{ id: c.id, row: { needs_review: false } }]);
      close();
      await ctx.changed();
    } catch (e) {
      right.disabled = false;
      photoNote.textContent = e instanceof Error ? e.message : 'Could not save it.';
    }
  });

  dialog.append(
    sheetHead(
      close,
      h(
        'button',
        {
          class: 'btn btn--small btn--primary',
          type: 'button',
          onclick: () => {
            close();
            editComic(ctx.find(c.id) ?? c, ctx);
          },
        },
        'Edit',
      ),
      del,
    ),
    h(
      'div',
      { class: 'card-top' },
      h('div', { class: 'card-cover' }, zoomable(thumb(c, 'cover'), comicTitle(c), () => fullUrl(c)), coverLabel ? h('p', { class: 'muted small' }, coverLabel) : ''),
      h(
        'div',
        {},
        h('h2', {}, comicTitle(c)),
        c.isKey ? h('p', { class: 'key-line' }, keySticker(), c.keyReason ? ` ${c.keyReason}` : '') : '',
        topFacts({ coverDate: c.coverDate, publisher: c.publisher, series: c.db }),
        c.needsReview
          ? h(
              'div',
              { class: 'note note--look' },
              h('p', {}, h('strong', {}, 'To review. '), 'Are these details right? If not, tap Edit to correct them.'),
              right,
            )
          : yearVerified(c)
            ? ''
            : h('p', { class: 'note note--look' }, h('strong', {}, 'Year to check. '), 'Compare it with the year printed in the comic, then tap Edit to confirm or correct it.'),
        h(
          'div',
          { class: 'card-buttons' },
          c.ownPhoto
            ? ''
            : h(
                'button',
                { class: 'btn btn--small', type: 'button', onclick: () => file.click() },
                'Add my own photo',
              ),
          h(
            'button',
            {
              class: 'btn btn--small',
              type: 'button',
              onclick: () => {
                close();
                keySheet(ctx.find(c.id) ?? c, ctx);
              },
            },
            c.isKey ? 'Edit key' : 'Mark as key',
          ),
        ),
        file,
        photoNote,
      ),
    ),
    detailSection('Your copy', rows),
    about,
  );
  dialog.showModal();
  // Who made it is in the database, not in the loaded collection.
  if (c.issueId && navigator.onLine) {
    void issueCreators(c.issueId)
      .then((creators) => creators.length && dialog.open && fillAbout(creators))
      .catch(() => undefined);
  }
}

/** Marks a comic as a key issue with a short reason, or takes the mark off. Goes back to its card. */
function keySheet(c: Comic, ctx: ComicContext) {
  const { dialog, close } = openSheet(`Key issue: ${comicTitle(c)}`);
  const key = keyFields(c, true);
  const save = h('button', { class: 'btn btn--primary', type: 'submit' }, 'Save') as HTMLButtonElement;
  const error = h('p', { class: 'error', role: 'alert' });
  error.hidden = true;
  const back = () => {
    close();
    void showComic(ctx.find(c.id) ?? c, ctx);
  };
  dialog.append(
    h(
      'form',
      {
        class: 'edit-form',
        onsubmit: async (e: Event) => {
          e.preventDefault();
          save.disabled = true;
          error.hidden = true;
          try {
            await saveKey(c, key.value());
            await ctx.changed();
            back();
          } catch (err) {
            error.textContent = err instanceof Error ? err.message : 'Could not save it.';
            error.hidden = false;
            save.disabled = false;
          }
        },
      },
      h('h2', {}, comicTitle(c)),
      h('p', { class: 'muted small' }, 'A key issue gets a sticker on its cover, and you can filter by it.'),
      key.el,
      error,
      h('div', { class: 'row' }, save, h('button', { class: 'btn', type: 'button', onclick: back }, 'Cancel')),
    ),
  );
  dialog.showModal();
  key.focus();
}

// ---------------------------------------------------------------- the edit sheet

const LABELS: Array<[keyof ComicFields, string, Record<string, string>?]> = [
  ['series', 'Series', { autocapitalize: 'words' }],
  ['run', 'Run (start year or volume)', { inputmode: 'numeric', placeholder: 'for example 2024' }],
  ['issue', 'Issue number', { inputmode: 'text' }],
  ['publisher', 'Publisher', { autocapitalize: 'words' }],
  ['year', 'Year', { inputmode: 'numeric', maxlength: '4' }],
  ['cover_date', 'Cover date as printed', { placeholder: 'OCT 1986' }],
  ['variant', 'Variant or printing'],
  ['genres', 'Genre'],
  ['characters', 'Characters (comma separated)'],
  ['condition', 'Condition', { placeholder: 'VF 8.0' }],
  ['value', 'Estimated value (USD)', { inputmode: 'decimal' }],
  ['paid', 'Price paid (USD)', { inputmode: 'decimal' }],
  ['notes', 'Notes'],
];

/** How a review step ended. */
export type ReviewOutcome = 'confirmed' | 'skipped' | 'deleted' | 'stop';

/** The review queue drives the edit sheet one comic at a time. */
export interface ReviewStep {
  /** "3 of 12" */
  position: string;
  /** Called once, after the sheet has closed (and, for confirmed or deleted, after the reload). */
  done: (outcome: ReviewOutcome) => void;
}

/** What a scanned comic waiting for review kept from its barcode scan. */
interface ReviewNote {
  barcode?: string;
  reason?: 'not_found' | 'several_matches';
  choices?: Array<{ source: Candidate['source']; id: number; label: string; image: string | null }>;
}

/** What the stickers on a cover say. */
export interface Marks {
  have: number;
  want: boolean;
  key: boolean;
}

function stickers(m: Marks | undefined): Node | string {
  if (!m || (!m.have && !m.want && !m.key)) return '';
  return h(
    'span',
    { class: 'marks' },
    m.have ? h('b', { class: 'mark mark--have' }, `Have${m.have > 1 ? ` \u00d7${m.have}` : ''}`) : '',
    m.want ? h('b', { class: 'mark mark--want' }, 'Want') : '',
    m.key ? keySticker() : '',
  );
}

export function choiceButton(image: string | null, title: string, sub: string, onclick: () => void, marks?: Marks) {
  return h(
    'button',
    { class: `choice${marks?.have ? ' choice--have' : ''}`, type: 'button', onclick },
    h(
      'span',
      { class: 'choice-art' },
      image
        ? h('img', { class: 'cover', src: image, alt: '', loading: 'lazy', decoding: 'async', referrerpolicy: 'no-referrer' })
        : h('span', { class: 'cover cover--none' }, 'No cover'),
      stickers(marks),
    ),
    h('span', { class: 'choice-title' }, title),
    sub ? h('span', { class: 'muted' }, sub) : '',
  );
}

/** A database issue to start Add by hand from (I have this, on a missing issue). */
export interface Prefill {
  issue?: SavedIssue;
  credit?: Credit;
  /** Typed fields to start from, when the issue wasn't found. */
  fields?: Partial<ComicFields>;
}

/**
 * Edit an existing comic, or add one by hand when c is null. With review, it is one step of the review queue.
 * With prefill, Add by hand starts already matched to that issue.
 */
export function editComic(c: Comic | null, ctx: ComicContext, review?: ReviewStep, prefill?: Prefill) {
  const { dialog, close } = openSheet(review ? `Review ${review.position}` : c ? `Edit ${comicTitle(c)}` : 'Add by hand');
  // A review step reports back exactly once, however the sheet closes (a button, Esc, or a tap outside).
  let outcome: ReviewOutcome | null = null;
  const finish = (o: ReviewOutcome) => {
    if (outcome) return;
    outcome = o;
    review?.done(o);
  };
  dialog.addEventListener('close', () => {
    if (!outcome) finish('stop');
  });
  let linked: LinkedIssue | null = c ? linkFromComic(c) : null;
  let armed = false;
  let lastLookup = '';

  const inputs = {} as Record<keyof ComicFields, HTMLInputElement | HTMLTextAreaElement>;
  const hints = {} as Record<string, HTMLElement>;
  const start = { ...formFields(c), ...(c ? {} : (prefill?.fields ?? {})) };
  const fields = LABELS.map(([key, label, attrs]) => {
    const input = (
      key === 'notes'
        ? h('textarea', { name: key, rows: '2' })
        : h('input', { name: key, autocomplete: 'off', spellcheck: 'false', ...(attrs ?? {}) })
    ) as HTMLInputElement;
    input.value = start[key];
    inputs[key] = input;
    hints[key] = h('div', { class: 'hint' });
    hints[key].hidden = true;
    const field = h('label', { class: 'field' }, h('span', {}, label), input);
    return [field, hints[key]];
  });

  const yearChecked = h('input', { type: 'checkbox' }) as HTMLInputElement;
  yearChecked.checked = !!c && yearVerified(c);
  const yearBox = h(
    'div',
    { class: 'year-check' },
    h('p', { class: 'muted small' }, c ? yearNote(c) : 'A year from the database, or one you type, counts as checked.'),
    h('label', { class: 'check' }, yearChecked, h('span', {}, 'I\u2019ve checked this year')),
  );

  // Which box it's in. Shown once there is more than the inbox bin.
  const boxList = ctx.boxes?.() ?? [];
  const boxSelect = h(
    'select',
    { name: 'box' },
    ...boxList.map((b) => h('option', { value: String(b.id) }, `${b.name}${b.type === 'inbox_bin' ? ' (inbox bin)' : ''}${b.location ? `, ${b.location}` : ''}`)),
  ) as HTMLSelectElement;
  const startBox = c ? boxIdOf(c, boxList) : (boxList.find((b) => b.type === 'inbox_bin')?.id ?? null);
  if (startBox !== null) boxSelect.value = String(startBox);
  const boxField = boxList.length > 1 ? h('label', { class: 'field' }, h('span', {}, 'Box'), boxSelect) : '';

  const key = keyFields(c);

  const cover = h('div', { class: 'edit-cover' }, zoomable(thumb(c, 'cover'), c ? comicTitle(c) : 'this comic', c ? () => fullUrl(c) : null));
  const lookupArea = h('div', { class: 'lookup-area', 'aria-live': 'polite' });
  const message = h('p', { class: 'error', role: 'alert' });
  message.hidden = true;

  const lookupButton = h('button', { class: 'btn', type: 'button' }, 'Look up details') as HTMLButtonElement;
  const save = h('button', { class: 'btn btn--primary', type: 'submit' }, 'Save comic') as HTMLButtonElement;
  const del = h('button', { class: 'btn btn--danger', type: 'button' }, 'Delete') as HTMLButtonElement;
  del.hidden = !c;
  if (review) save.textContent = 'Confirm and next';

  const values = (): ComicFields => {
    const out = {} as ComicFields;
    for (const [k] of LABELS) out[k] = inputs[k].value.trim();
    return out;
  };

  const showLinked = (source: string | null, credit?: Credit) => {
    if (!linked) return;
    const name = `${seriesName(linked.fields.series, linked.fields.run)} #${linked.fields.issue}`;
    lookupArea.replaceChildren(
      h(
        'p',
        { class: 'matched' },
        source
          ? `Matched ${name} in ${source}. Empty fields were filled in; where yours differ, the database\u2019s value is shown under the field.`
          : `Found in the comic database as ${name}.`,
      ),
      credit
        ? h(
            'p',
            { class: 'credit' },
            'Data from ',
            h('a', { href: credit.url, target: '_blank', rel: 'noopener' }, credit.name),
            credit.license ? `, ${credit.license}` : '',
            '.',
          )
        : '',
    );
  };

  /** Fills empty fields from the match; typed fields stay, with the database value offered under them. */
  const applyMatch = (issue: SavedIssue, credit: Credit) => {
    linked = linkFromLookup(issue);
    for (const k of DETAIL_KEYS) {
      const dbValue = linked.fields[k as DetailKey];
      const input = inputs[k];
      const hint = hints[k];
      hint.hidden = true;
      if (!dbValue) continue;
      if (!input.value.trim()) {
        input.value = dbValue;
      } else if (input.value.trim().toLowerCase() !== dbValue.toLowerCase()) {
        hint.replaceChildren(
          h('span', {}, `Database: ${dbValue}`),
          h(
            'button',
            {
              class: 'btn btn--small',
              type: 'button',
              onclick: () => {
                input.value = dbValue;
                hint.hidden = true;
              },
            },
            'Use',
          ),
        );
        hint.hidden = false;
      }
    }
    if (inputs.year.value === linked.fields.year) yearChecked.checked = true;
    const art = issue.cover_image_url;
    cover.replaceChildren(
      art ? zoomable(h('img', { class: 'cover', src: art, alt: '', referrerpolicy: 'no-referrer' }), `${issue.series.title} #${issue.issue_number}`, art) : thumb(null, 'cover'),
    );
    showLinked(credit.name, credit);
  };

  const lookup = async (body: LookupRequest & { retried?: boolean }) => {
    lookupButton.disabled = true;
    lookupArea.replaceChildren(h('p', { class: 'muted' }, 'Looking it up\u2026'));
    const { retried: _retried, ...request } = body;
    const r = await runLookup(request as LookupRequest);
    lookupButton.disabled = false;
    switch (r.status) {
      case 'match':
        applyMatch(r.issue, r.credit);
        break;
      case 'choices':
        lookupArea.replaceChildren(
          h('p', { class: 'matched' }, r.total > r.choices.length ? `Pick one. Showing ${r.choices.length} of ${r.total}; add the run or publisher to narrow it down.` : 'Pick the right one.'),
          h(
            'div',
            { class: 'choices' },
            ...r.choices.map((ch: Candidate) =>
              choiceButton(
                ch.image,
                `${ch.series}${ch.startYear ? ` (${ch.startYear})` : ch.volume ? ` (Vol. ${ch.volume})` : ''} #${ch.number}`,
                [ch.publisher, ch.coverDate].filter(Boolean).join(' \u00b7 '),
                () => void lookup({ pick: { source: ch.source, id: ch.id } }),
              ),
            ),
          ),
        );
        break;
      case 'rate_limited':
        // Wait it out and try once more, as long as the sheet is still open.
        if (r.retryAfter <= 90 && !body.retried) {
          lookupArea.replaceChildren(h('p', { class: 'muted' }, `${r.message.replace(/ Try(ing)? again.*$/, '')} Trying again in ${r.retryAfter} s\u2026`));
          lookupButton.disabled = true;
          setTimeout(() => {
            if (dialog.open) void lookup({ ...body, retried: true });
          }, r.retryAfter * 1000);
        } else {
          lookupArea.replaceChildren(h('p', { class: 'error' }, `${r.message} You can still save it as typed.`));
        }
        break;
      case 'none':
        lookupArea.replaceChildren(
          h('p', { class: 'muted' }, 'Not found in Metron or Comic Vine. It will be saved as you typed it, and you can look it up again later.'),
        );
        break;
      default:
        lookupArea.replaceChildren(h('p', { class: 'error' }, `${r.message} You can still save it as typed.`));
    }
  };

  const lookupTyped = (auto: boolean) => {
    const f = values();
    if (!f.series || !f.issue) {
      if (!auto) lookupArea.replaceChildren(h('p', { class: 'error' }, 'Type a series and an issue number first.'));
      return;
    }
    const sig = [f.series, f.issue, f.run, f.publisher].join('|').toLowerCase();
    if (auto && sig === lastLookup) return;
    lastLookup = sig;
    void lookup({ series: f.series, issue: f.issue, run: f.run, year: f.year, publisher: f.publisher });
  };
  lookupButton.addEventListener('click', () => lookupTyped(false));
  // Add by hand: the lookup runs once a series and an issue number are typed.
  if (!c) {
    for (const k of ['series', 'issue', 'run'] as const) inputs[k].addEventListener('change', () => lookupTyped(true));
  }
  if (c && linked) showLinked(null);

  // A scanned comic waiting for review: say why, and offer the matches the barcode found.
  const note = (c?.manual ?? {}) as ReviewNote;
  const why: Node[] = [];
  if (review && !linked) {
    if (note.reason === 'several_matches' && note.choices?.length) {
      why.push(h('p', { class: 'note' }, `Barcode ${note.barcode ?? ''} fits more than one comic. Tap the right one, or type the details.`));
      lookupArea.replaceChildren(
        h(
          'div',
          { class: 'choices' },
          ...note.choices.map((ch) => choiceButton(ch.image, ch.label, '', () => void lookup({ pick: { source: ch.source, id: ch.id } }))),
        ),
      );
    } else if (note.barcode) {
      why.push(
        h(
          'p',
          { class: 'note' },
          `Neither Metron nor Comic Vine knew barcode ${note.barcode}. Type the series (and the issue number, if it\u2019s wrong), then Look up details. Or confirm it as it is.`,
        ),
      );
    } else {
      why.push(h('p', { class: 'note' }, 'These details are guesses until you confirm them.'));
    }
  }

  del.addEventListener('click', async () => {
    if (!c) return;
    if (!armed) {
      armed = true;
      del.textContent = 'Tap again to delete';
      return;
    }
    del.disabled = true;
    try {
      if (!review) {
        close();
        await deleteAndOffer([c], ctx, comicTitle(c));
        return;
      }
      await deleteComic(c);
      outcome = 'deleted';
      close();
      await ctx.changed();
      review.done('deleted');
    } catch (e) {
      message.textContent = e instanceof Error ? e.message : 'Could not delete it.';
      message.hidden = false;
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
        message.hidden = true;
        try {
          const chosen = boxList.length > 1 ? Number(boxSelect.value) || null : null;
          const k = key.value();
          const id = await saveComic({
            comic: c,
            fields: values(),
            issue: linked,
            yearChecked: yearChecked.checked,
            key: k.on === !!c?.isKey && k.reason === (c?.keyReason ?? '') ? undefined : k,
            boxId: chosen !== null && chosen !== startBox ? chosen : !c ? chosen : null,
          });
          if (review) outcome = 'confirmed';
          close();
          await ctx.changed();
          if (review) return review.done('confirmed');
          const fresh = ctx.find(id);
          if (fresh && !c) void showComic(fresh, ctx);
        } catch (err) {
          message.textContent = err instanceof Error ? err.message : 'Could not save it.';
          message.hidden = false;
          save.disabled = false;
        }
      },
    },
    review
      ? h('div', { class: 'review-head' }, h('h2', {}, 'Review'), h('span', { class: 'muted' }, review.position))
      : h('h2', {}, c ? 'Edit comic' : prefill?.issue ? 'Add to your comics' : 'Add by hand'),
    ...why,
    c || prefill?.issue ? '' : h('p', { class: 'muted small' }, 'Type the series and issue number. The rest is filled in from Metron or Comic Vine when they know it.'),
    h(
      'div',
      { class: 'edit-top' },
      cover,
      h(
        'div',
        { class: 'edit-lookup' },
        lookupButton,
        h('p', { class: 'muted' }, 'Fills empty fields from Metron or Comic Vine. Nothing you typed is replaced.'),
      ),
    ),
    lookupArea,
    ...fields.slice(0, 5).flat(),
    yearBox,
    ...fields.slice(5).flat(),
    key.el,
    boxField,
    message,
    review
      ? h(
          'div',
          { class: 'row' },
          save,
          h(
            'button',
            {
              class: 'btn',
              type: 'button',
              onclick: () => {
                outcome = 'skipped';
                close();
                review.done('skipped');
              },
            },
            'Skip',
          ),
          del,
          h('button', { class: 'btn', type: 'button', onclick: close }, 'Stop'),
        )
      : h(
          'div',
          { class: 'row' },
          save,
          h('button', { class: 'btn', type: 'button', onclick: close }, 'Cancel'),
          del,
        ),
  );
  dialog.append(form);
  dialog.showModal();
  if (!c && prefill?.issue) {
    applyMatch(prefill.issue, prefill.credit ?? { source: 'metron', name: 'the comic database', url: '' });
    if (!prefill.credit) showLinked(null);
    lastLookup = [inputs.series.value, inputs.issue.value, inputs.run.value, inputs.publisher.value].join('|').toLowerCase();
  } else if (!c) inputs.series.focus();
}
