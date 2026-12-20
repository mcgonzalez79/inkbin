// Milestone 8: the stats page (#/stats), the wanted list (#/wanted), the duplicates report
// (#/duplicates) and the Enter values sheet. No AI: values are the ones the owner types in.

import { comicTitle, openSheet, thumb } from './comic';
import { h } from './dom';
import { signComics, updateCopies, type Library } from './library';
import { money, plural, type Comic, type Series } from './model';
import {
  byDecade,
  countBy,
  duplicates,
  price,
  topComicsByValue,
  topSeriesByValue,
  totals,
  unvalued,
  valueChange,
  wanted,
  wantedText,
  type Bar,
} from './tally';

export interface StatsHooks {
  openComic: (c: Comic) => void;
  openSeries: (s: Series) => void;
  openYears: (list: Series[]) => void;
  /** Reloads the collection after values are saved. */
  changed: () => Promise<void>;
}

const go = (hash: string) => {
  location.hash = hash;
  window.scrollTo(0, 0);
};

const back = (label = '\u2190 Home', hash = '#/') => h('a', { class: 'btn back', href: hash }, label);

// ---------------------------------------------------------------- stats

export function statsPage(lib: Library, hooks: StatsHooks): Array<Node | string> {
  const t = totals(lib);
  if (!t.comics) {
    return [back(), h('section', { class: 'section' }, h('h2', {}, 'Stats'), h('p', { class: 'muted' }, 'Add some comics and your stats show up here.'))];
  }
  const needValues = lib.series.filter((s) => s.key !== 'm:|' && unvalued(s).length);
  const comic = (c: Comic | null, extra: string) =>
    c
      ? h('button', { class: 'linkish', type: 'button', onclick: () => hooks.openComic(c) }, comicTitle(c) + (c.variant ? ` (${c.variant})` : ''), h('small', {}, extra))
      : '\u2013';
  const row = (label: string, value: Node | string) => h('div', { class: 'vrow' }, h('span', {}, label), h('span', {}, value));
  const link = (text: string, onclick: () => void) => h('button', { class: 'linkish', type: 'button', onclick }, text);

  const head = h(
    'div',
    { class: 'stats-head' },
    h('div', { class: 'sticker sticker--big' }, money(t.value), h('small', {}, 'estimated value')),
    h(
      'div',
      {},
      h(
        'p',
        { class: 'small' },
        t.valued === t.comics
          ? 'Every comic has a value.'
          : t.valued
            ? `${t.valued} of ${plural(t.comics, 'comic')} have a value. The rest count as nothing until you add one.`
            : 'No values yet. Type what your comics are worth and the totals add up here, per series and per box.',
      ),
      needValues.length
        ? h('button', { class: 'btn btn--small btn--primary', type: 'button', onclick: () => void enterValues({ series: needValues, changed: hooks.changed }) }, 'Enter values')
        : '',
    ),
  );

  const dupes = duplicates(lib.series);
  const rows = h(
    'div',
    { class: 'vrows stats-rows' },
    row('Comics', String(t.comics)),
    row('Series', String(t.series)),
    row('Average value', t.valued ? h('span', {}, price(t.average), h('small', {}, `across ${plural(t.valued, 'comic')} with a value`)) : '\u2013'),
    row('Most valuable', comic(t.mostValuable, t.mostValuable ? price(t.mostValuable.value) : '')),
    row('Missing issues', t.missing ? link(`${t.missing} from full runs`, () => go('#/wanted')) : link('None', () => go('#/wanted'))),
    row(
      'Years to check',
      t.yearsToCheck ? link(plural(t.yearsToCheck, 'comic'), () => hooks.openYears(lib.series.filter((s) => s.yearsToCheck > 0))) : 'None',
    ),
    row('Added this week', String(t.addedThisWeek)),
    row('Oldest comic', comic(t.oldest, t.oldest ? String(t.oldest.year) : '')),
    row('Duplicates', dupes.length ? link(`${plural(dupes.length, 'comic')}, ${t.duplicates} extra ${t.duplicates === 1 ? 'copy' : 'copies'}`, () => go('#/duplicates')) : 'None'),
  );

  const seriesBars = topSeriesByValue(lib.series);
  const comicBars = topComicsByValue(lib.comics);
  const openKey = (b: Bar) => {
    const s = b.key ? lib.series.find((x) => x.key === b.key) : null;
    const c = b.id ? lib.comics.find((x) => x.id === b.id) : null;
    if (s) hooks.openSeries(s);
    else if (c) hooks.openComic(c);
  };
  return [
    back(),
    h('section', { class: 'section' }, h('h2', {}, 'Stats'), head, rows),
    h(
      'section',
      { class: 'section charts' },
      chart('Most valuable series', seriesBars, money, openKey, 'No values yet.'),
      chart('Most valuable comics', comicBars, price, openKey, 'No values yet.'),
      chart('Comics by publisher', countBy(lib.comics, (c) => (c.publisher ? [c.publisher] : []))),
      chart('Comics by decade', byDecade(lib.comics), String, undefined, 'No years yet.'),
      chart('Comics by genre', countBy(lib.comics, (c) => c.genres), String, undefined, 'No genres yet. They come from the comic database.'),
      chart('Most common characters', countBy(lib.comics, (c) => c.characters, 10), String, undefined, 'No characters yet. They come from the comic database.'),
    ),
  ];
}

/** Horizontal bars, one color, each labeled with its value. Bars that open something are buttons. */
function chart(title: string, bars: Bar[], fmt: (n: number) => string = String, open?: (b: Bar) => void, empty = 'Nothing to show yet.') {
  const max = Math.max(...bars.map((b) => b.value), 0);
  return h(
    'figure',
    { class: 'chart' },
    h('figcaption', {}, title),
    bars.length
      ? h(
          'ol',
          { class: 'hbars' },
          ...bars.map((b) => {
            const inner = [
              h('span', { class: 'hbar-label' }, b.label),
              h('span', { class: 'hbar-track', 'aria-hidden': 'true' }, h('i', { style: `width:${Math.max(2, (b.value / max) * 100)}%` })),
              h('span', { class: 'hbar-value' }, fmt(b.value)),
            ];
            return h(
              'li',
              {},
              open
                ? h('button', { class: 'hbar', type: 'button', 'aria-label': `${b.label}, ${fmt(b.value)}. Open`, onclick: () => open(b) }, ...inner)
                : h('div', { class: 'hbar' }, ...inner),
            );
          }),
        )
      : h('p', { class: 'muted small' }, empty),
  );
}

// ---------------------------------------------------------------- wanted list

export function wantedPage(lib: Library, hooks: StatsHooks): Array<Node | string> {
  const list = wanted(lib.series);
  const total = list.reduce((s, w) => s + w.count, 0);
  const note = h('p', { class: 'small muted', 'aria-live': 'polite' });
  const unknownLength = list.filter((w) => !w.series.total).length;
  const fullRuns = lib.series.filter((s) => s.goal === 'full_run').length;
  return [
    back('\u2190 Stats', '#/stats'),
    h(
      'section',
      { class: 'section' },
      h('h2', {}, 'Wanted list'),
      list.length
        ? h('p', {}, `${plural(total, 'issue')} missing from ${list.length} full-run series.`)
        : h(
            'p',
            { class: 'muted' },
            fullRuns
              ? 'Nothing missing. Every full run you\u2019re collecting is complete.'
              : 'No full runs yet. Set a series to \u201cFull run\u201d on its page and its missing issues show up here.',
          ),
      list.length
        ? h(
            'div',
            { class: 'row' },
            h(
              'button',
              {
                class: 'btn btn--primary',
                type: 'button',
                onclick: async () => {
                  try {
                    await navigator.clipboard.writeText(wantedText(list));
                    note.textContent = 'Copied. Paste it into a note or a message to take to the shop.';
                  } catch {
                    note.textContent = 'Could not copy. Select the list below instead.';
                  }
                },
              },
              'Copy list',
            ),
          )
        : '',
      note,
      ...list.map((w) =>
        h(
          'div',
          { class: 'wanted-row' },
          h('button', { class: 'linkish', type: 'button', onclick: () => hooks.openSeries(w.series) }, w.series.name),
          h('span', { class: 'small muted' }, plural(w.count, 'issue')),
          h('p', { class: 'missing-line' }, w.ranges),
        ),
      ),
      unknownLength
        ? h(
            'p',
            { class: 'muted small' },
            `${unknownLength === 1 ? 'One run\u2019s' : `${unknownLength} runs\u2019`} length isn\u2019t known, so only gaps up to your highest issue are listed. Type the length on the series page to count the rest.`,
          )
        : '',
    ),
  ];
}

// ---------------------------------------------------------------- duplicates

export async function duplicatesPage(lib: Library, hooks: StatsHooks): Promise<Array<Node | string>> {
  const list = duplicates(lib.series);
  await signComics(list.map((d) => d.comics[0]));
  const many = lib.boxes.length > 1;
  return [
    back('\u2190 Stats', '#/stats'),
    h(
      'section',
      { class: 'section' },
      h('h2', {}, 'Duplicates'),
      h(
        'p',
        { class: list.length ? '' : 'muted' },
        list.length
          ? `You own more than one copy of ${plural(list.length, 'comic')}. A different cover or printing doesn\u2019t count.`
          : 'No duplicates. You own one copy of every comic.',
      ),
      ...list.map((d) => {
        const where = d.boxes.map(([b, n]) => `${n} in ${b}`).join(', ');
        return h(
          'div',
          { class: 'item dupe' },
          thumb(d.comics[0]),
          h(
            'div',
            {},
            h('strong', {}, `${d.series.name} #${d.issue}${d.variant ? ` (${d.variant})` : ''}`),
            h('div', { class: 'small' }, `${d.comics.length} copies${many && where ? `: ${where}` : ''}`),
            h(
              'div',
              { class: 'dupe-copies' },
              ...d.comics.map((c, i) =>
                h(
                  'button',
                  { class: 'btn btn--small', type: 'button', onclick: () => hooks.openComic(c) },
                  [`Copy ${i + 1}`, many ? c.box : '', c.condition, c.value ? price(c.value) : ''].filter(Boolean).join(', '),
                ),
              ),
            ),
          ),
        );
      }),
    ),
  ];
}

// ---------------------------------------------------------------- enter values

export interface ValueSheetOptions {
  series: Series[];
  /** Show every comic of each series, not only those without a value (the series page). */
  all?: boolean;
  changed: () => Promise<void>;
}

/** Steps through series, a value field per comic. A typed value is the owner's and always wins. */
export async function enterValues({ series, all = false, changed }: ValueSheetOptions) {
  const pick = (s: Series) => (all ? s.comics : unvalued(s));
  const list = series.filter((s) => pick(s).length);
  if (!list.length) return;
  const { dialog, close } = openSheet('Enter values');
  let index = 0;
  let saved = 0;
  let savedSeries = 0;
  dialog.addEventListener('close', () => {
    if (saved) void changed();
  });

  const render = async () => {
    if (index >= list.length) return done();
    const s = list[index];
    const comics = pick(s);
    await signComics(comics);
    const inputs = new Map<number, HTMLInputElement>();
    const error = h('p', { class: 'error', role: 'alert' });
    error.hidden = true;

    const row = (c: Comic) => {
      const input = h('input', {
        type: 'text',
        inputmode: 'decimal',
        autocomplete: 'off',
        placeholder: '$',
        'aria-label': `Value of #${c.issue || '?'}${c.variant ? ` (${c.variant})` : ''}, in dollars`,
      }) as HTMLInputElement;
      input.value = c.value > 0 ? String(c.value) : '';
      inputs.set(c.id, input);
      const meta = [c.variant, c.condition, c.year].filter(Boolean).join(', ');
      return h(
        'div',
        { class: 'year-row value-row' },
        thumb(c),
        h('div', {}, h('strong', {}, `#${c.issue || '?'}`), meta ? h('div', { class: 'small muted' }, meta) : ''),
        input,
      );
    };

    const save = h('button', { class: 'btn btn--primary', type: 'button' }, index < list.length - 1 ? 'Save, next series' : 'Save values') as HTMLButtonElement;
    save.addEventListener('click', async () => {
      const changes: Array<{ id: number; row: Record<string, unknown> }> = [];
      for (const c of comics) {
        try {
          const r = valueChange(c, inputs.get(c.id)!.value);
          if (r) changes.push({ id: c.id, row: r });
        } catch (e) {
          error.textContent = `#${c.issue || '?'}: ${e instanceof Error ? e.message : 'not a value'}`;
          error.hidden = false;
          inputs.get(c.id)!.focus();
          return;
        }
      }
      save.disabled = true;
      try {
        if (changes.length) {
          saved += await updateCopies(changes);
          savedSeries++;
        }
        index++;
        void render();
      } catch (e) {
        error.textContent = e instanceof Error ? e.message : 'Could not save the values.';
        error.hidden = false;
        save.disabled = false;
      }
    });

    dialog.replaceChildren(
      h('div', { class: 'review-head' }, h('h2', {}, 'Enter values'), list.length > 1 ? h('span', { class: 'muted' }, `${index + 1} of ${list.length}`) : ''),
      h('h3', {}, s.name),
      h(
        'p',
        { class: 'muted small' },
        `${all ? plural(comics.length, 'comic') : `${plural(comics.length, 'comic')} without a value`}. Type what each is worth in dollars, from a price guide or recent sales. Leave a box empty to skip it.`,
      ),
      h('div', { class: 'year-rows' }, ...comics.map(row)),
      error,
      h(
        'div',
        { class: 'row' },
        save,
        list.length > 1
          ? h(
              'button',
              {
                class: 'btn',
                type: 'button',
                onclick: () => {
                  index++;
                  void render();
                },
              },
              'Skip this series',
            )
          : '',
        h('button', { class: 'btn', type: 'button', onclick: close }, 'Stop for now'),
      ),
    );
  };

  const done = () => {
    dialog.replaceChildren(
      h('h2', {}, 'Values saved'),
      h('p', {}, saved ? `${plural(saved, 'value')} saved in ${savedSeries} series.` : 'No values were changed.'),
      h('button', { class: 'btn btn--primary btn--block', type: 'button', onclick: close }, 'Close'),
    );
  };

  await render();
  dialog.tabIndex = -1;
  dialog.showModal();
}
