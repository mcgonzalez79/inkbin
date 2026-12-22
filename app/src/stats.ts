// Milestone 8: the stats page (#/stats), the wanted list (#/wanted), the duplicates report
// (#/duplicates) and the Enter values sheet. No AI: values are the ones the owner types in.

import { zoomable } from './cover-view';
import { comicTitle, openSheet, thumb } from './comic';
import { h } from './dom';
import { addWants, fullUrl, removeWant, signComics, updateCopies, type Library } from './library';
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
  parseIssueList,
  wanted,
  wantedText,
  wantLabel,
  wantRow,
  type Bar,
  type Want,
  type Wanted,
} from './tally';

export interface StatsHooks {
  openComic: (c: Comic) => void;
  openSeries: (s: Series) => void;
  openYears: (list: Series[]) => void;
  /** Shows the comics marked as key issues. */
  openKeys: () => void;
  /** Looks up a comic you don't have (a gap in a full run, or a picked comic). */
  openMissing?: (issue: string, series: Series | null, want?: Want) => void;
  /** Reloads the collection after values are saved. */
  changed: () => Promise<void>;
}

const go = (hash: string) => {
  location.hash = hash;
  window.scrollTo(0, 0);
};

const back = (label = '\u2190 All series', hash = '#/') => h('a', { class: 'btn back', href: hash }, label);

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
    row('Key issues', t.keys ? link(plural(t.keys, 'comic'), hooks.openKeys) : 'None marked yet'),
    row(
      'Wanted',
      link(
        t.wanted ? `${plural(t.wanted, 'comic')}${t.missing && t.missing < t.wanted ? `, ${t.missing} from full runs` : ''}` : 'Nothing yet',
        () => go('#/wanted'),
      ),
    ),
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
  const list = wanted(lib.series, lib.wants);
  const total = list.reduce((s, w) => s + w.count, 0);
  const gaps = list.reduce((s, w) => s + w.gapCount, 0);
  const note = h('p', { class: 'small muted', 'aria-live': 'polite' });
  const error = h('p', { class: 'error', role: 'alert' });
  error.hidden = true;
  const fail = (e: unknown) => {
    error.textContent = e instanceof Error ? e.message : 'Something went wrong.';
    error.hidden = false;
  };
  const unknownLength = list.filter((w) => w.gapCount && w.series && !w.series.total).length;
  const fullRuns = lib.series.filter((s) => s.goal === 'full_run').length;

  const pick = (w: Want) =>
    h(
      'span',
      { class: 'want-chip' },
      hooks.openMissing
        ? h('button', { class: 'want-look', type: 'button', 'aria-label': `Look up ${wantLabel(w)}`, onclick: () => hooks.openMissing!(w.issue, list.find((x) => x.key === w.seriesKey)?.series ?? null, w) }, wantLabel(w))
        : wantLabel(w),
      h(
        'button',
        {
          type: 'button',
          'aria-label': `Take ${wantLabel(w)} off the list`,
          onclick: async (e: Event) => {
            (e.currentTarget as HTMLButtonElement).disabled = true;
            try {
              await removeWant(w.id);
              await hooks.changed();
            } catch (err) {
              fail(err);
            }
          },
        },
        '\u00d7',
      ),
    );

  return [
    back(),
    h(
      'section',
      { class: 'section' },
      h('h2', {}, 'Wanted list'),
      list.length
        ? h(
            'p',
            {},
            `${plural(total, 'comic')} from ${list.length} series` +
              (gaps && gaps < total ? `: ${gaps} missing from full runs, ${total - gaps} picked by you.` : gaps ? ', all missing from full runs.' : ', all picked by you.'),
          )
        : h(
            'p',
            { class: 'muted' },
            fullRuns
              ? 'Nothing wanted. Every full run you\u2019re collecting is complete.'
              : 'Nothing here yet. Set a series to \u201cFull run\u201d and its missing issues show up here, or pick single comics below.',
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
      error,
      ...list.map((w) =>
        h(
          'div',
          { class: 'wanted-row' },
          w.series
            ? h('button', { class: 'linkish', type: 'button', onclick: () => hooks.openSeries(w.series!) }, w.name)
            : h('strong', {}, w.name),
          h('span', { class: 'small muted' }, plural(w.count, 'comic')),
          w.ranges ? gapLine(w, hooks) : '',
          w.picks.length ? h('div', { class: 'want-chips' }, ...w.picks.map(pick)) : '',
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
    wantForm(lib, hooks),
  ];
}

/** Pick comics by hand: a series (yours or a new one) and issue numbers. */
function wantForm(lib: Library, hooks: StatsHooks) {
  const named = lib.series.filter((s) => s.key !== 'm:|');
  const series = h('input', { type: 'text', list: 'want-series', autocomplete: 'off', placeholder: 'Amazing Spider-Man' }) as HTMLInputElement;
  const run = h('input', { type: 'text', autocomplete: 'off', placeholder: 'year or volume' }) as HTMLInputElement;
  const issues = h('input', { type: 'text', autocomplete: 'off', inputmode: 'text', placeholder: '129, 300\u2013302' }) as HTMLInputElement;
  const variant = h('input', { type: 'text', autocomplete: 'off', placeholder: 'any cover' }) as HTMLInputElement;
  const error = h('p', { class: 'error', role: 'alert' });
  error.hidden = true;
  const datalist = h('datalist', { id: 'want-series' }, ...named.map((s) => h('option', { value: s.name })));
  const submit = h('button', { class: 'btn btn--primary', type: 'submit' }, 'Add to wanted') as HTMLButtonElement;
  return h(
    'form',
    {
      class: 'section card want-form',
      onsubmit: async (e: Event) => {
        e.preventDefault();
        error.hidden = true;
        const name = series.value.trim();
        if (!name) {
          error.textContent = 'Type the series first.';
          error.hidden = false;
          return;
        }
        let numbers: string[];
        try {
          numbers = parseIssueList(issues.value);
        } catch (err) {
          error.textContent = err instanceof Error ? err.message : 'Check the issue numbers.';
          error.hidden = false;
          return;
        }
        if (!numbers.length) {
          error.textContent = 'Type at least one issue number.';
          error.hidden = false;
          return;
        }
        // A series you own, picked by its name as shown or by title and run; else a new one, as typed.
        const own =
          named.find((s) => s.name.toLowerCase() === name.toLowerCase() && !run.value.trim()) ??
          named.find((s) => s.title.toLowerCase() === name.toLowerCase() && s.run.toLowerCase() === run.value.trim().toLowerCase()) ??
          (run.value.trim() ? undefined : named.filter((s) => s.title.toLowerCase() === name.toLowerCase()).length === 1 ? named.find((s) => s.title.toLowerCase() === name.toLowerCase()) : undefined);
        const target = own ? { key: own.key, title: own.title, run: own.run, seriesId: own.seriesId } : { title: name, run: run.value };
        submit.disabled = true;
        try {
          await addWants(numbers.map((n) => wantRow(target, n, variant.value)));
          await hooks.changed();
        } catch (err) {
          error.textContent = err instanceof Error ? err.message : 'Could not add them.';
          error.hidden = false;
          submit.disabled = false;
        }
      },
    },
    h('h3', {}, 'Want a comic'),
    h('p', { class: 'small muted' }, 'For single comics you\u2019re hunting for, from any series. Each comes off the list once you add it to your collection.'),
    datalist,
    h('label', { class: 'field' }, h('span', {}, 'Series'), series),
    h('div', { class: 'want-grid' }, h('label', { class: 'field' }, h('span', {}, 'Run (optional)'), run), h('label', { class: 'field' }, h('span', {}, 'Variant (optional)'), variant)),
    h('label', { class: 'field' }, h('span', {}, 'Issues'), issues, h('small', { class: 'muted' }, 'One or several: 129, 300\u2013302')),
    error,
    submit,
  );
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
          zoomable(thumb(d.comics[0]), comicTitle(d.comics[0]), () => fullUrl(d.comics[0])),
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
        zoomable(thumb(c), comicTitle(c), () => fullUrl(c)),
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
        `${all ? plural(comics.length, 'comic') : `${plural(comics.length, 'comic')} without a value`}. Type what each is worth in dollars, from a price guide or recent sales. It\u2019s fine to save with some or all of them blank.`,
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
      h('h2', {}, saved ? 'Values saved' : 'All set'),
      h('p', {}, saved ? `${plural(saved, 'value')} saved in ${savedSeries} series.` : 'Nothing changed. Blank values are fine, and you can add them any time.'),
      h('button', { class: 'btn btn--primary btn--block', type: 'button', onclick: close }, 'Close'),
    );
  };

  await render();
  dialog.tabIndex = -1;
  dialog.showModal();
}

/** Gaps in a full run: each issue tappable to look it up, while there are few enough to list. */
function gapLine(w: Wanted, hooks: StatsHooks): Node {
  const s = w.series;
  if (!s || !hooks.openMissing || w.gapCount > 24) {
    return h(
      'p',
      { class: 'missing-line' },
      w.ranges,
      h('small', { class: 'muted' }, s && hooks.openMissing ? ' gaps in the full run. Tap one on the series page to look it up.' : ' gaps in the full run'),
    );
  }
  const numbers: number[] = [];
  for (const [a, b] of s.missing) for (let n = a; n <= b; n++) numbers.push(n);
  return h(
    'div',
    { class: 'want-chips' },
    h('span', { class: 'small muted' }, 'Gaps in the full run:'),
    ...numbers.map((n) =>
      h(
        'span',
        { class: 'want-chip want-chip--gap' },
        h('button', { class: 'want-look', type: 'button', 'aria-label': `Look up #${n}`, onclick: () => hooks.openMissing!(String(n), s) }, `#${n}`),
      ),
    ),
  );
}
