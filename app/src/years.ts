// Milestone 6: the year review ("Check years"). No AI anywhere.
//
// Steps through series with years still to check: a year field per comic, an "I've checked
// it" box, and one year for all unchecked rows. A year counts as verified when it was printed,
// came from the comic database, or the owner entered or checked it.

import { zoomable } from './cover-view';
import { comicTitle, openSheet, thumb } from './comic';
import { h } from './dom';
import { fullUrl, signComics, updateCopies } from './library';
import { plural, yearChange, yearsToCheck, type Comic, type Series } from './model';

export interface YearSheetOptions {
  /** Series to step through; any with nothing to check are left out. */
  series: Series[];
  /** Reloads the collection once the sheet closes, if anything was saved. */
  changed: () => Promise<void>;
}

export async function checkYears({ series, changed }: YearSheetOptions) {
  const list = series.filter((s) => yearsToCheck(s).length);
  if (!list.length) return;
  const { dialog, close } = openSheet('Check years');
  let index = 0;
  let checked = 0;
  let savedSeries = 0;
  dialog.addEventListener('close', () => {
    if (checked) void changed();
  });

  const render = async () => {
    if (index >= list.length) return done();
    const s = list[index];
    const comics = yearsToCheck(s);
    await signComics(comics);
    const rows = new Map<number, { year: HTMLInputElement; box: HTMLInputElement }>();
    const error = h('p', { class: 'error', role: 'alert' });
    error.hidden = true;

    const row = (c: Comic) => {
      const year = h('input', {
        type: 'text',
        inputmode: 'numeric',
        maxlength: '4',
        autocomplete: 'off',
        placeholder: c.yearGuess ? String(c.yearGuess) : 'year',
        'aria-label': `Year of #${c.issue || '?'}`,
      }) as HTMLInputElement;
      year.value = c.year ? String(c.year) : '';
      const box = h('input', { type: 'checkbox', 'aria-label': `I\u2019ve checked the year of #${c.issue || '?'}` }) as HTMLInputElement;
      // Typing a year is checking it.
      year.addEventListener('input', () => {
        box.checked = /^\d{4}$/.test(year.value.trim());
      });
      rows.set(c.id, { year, box });
      const meta = [c.variant, c.coverDate ? `cover date ${c.coverDate}` : ''].filter(Boolean).join(', ');
      const why = c.year ? 'not checked yet' : c.yearGuess ? 'only a guess' : 'no year yet';
      return h(
        'div',
        { class: 'year-row' },
        zoomable(thumb(c), comicTitle(c), () => fullUrl(c)),
        h('div', {}, h('strong', {}, `#${c.issue || '?'}`), h('div', { class: 'small muted' }, meta || why)),
        year,
        h('label', { class: 'check year-box' }, box, h('span', { class: 'small' }, 'Checked')),
      );
    };

    const allYear = h('input', { type: 'text', inputmode: 'numeric', maxlength: '4', autocomplete: 'off', placeholder: 'year' }) as HTMLInputElement;
    const fillAll = h(
      'button',
      {
        class: 'btn',
        type: 'button',
        onclick: () => {
          const y = allYear.value.trim();
          if (!/^\d{4}$/.test(y)) {
            error.textContent = 'Type a four-digit year first.';
            error.hidden = false;
            return;
          }
          error.hidden = true;
          for (const r of rows.values()) {
            if (r.box.checked) continue;
            r.year.value = y;
            r.box.checked = true;
          }
        },
      },
      'Use for all unchecked',
    );

    const save = h('button', { class: 'btn btn--primary', type: 'button' }, index < list.length - 1 ? 'Save, next series' : 'Save years') as HTMLButtonElement;
    save.addEventListener('click', async () => {
      const bad = comics.find((c) => {
        const v = rows.get(c.id)!.year.value.trim();
        return v && !/^\d{4}$/.test(v);
      });
      if (bad) {
        error.textContent = `#${bad.issue || '?'}: a year has four digits, like 1986.`;
        error.hidden = false;
        return;
      }
      const changes = comics.flatMap((c) => {
        const r = rows.get(c.id)!;
        const row = yearChange(c, r.year.value, r.box.checked);
        return row ? [{ id: c.id, row }] : [];
      });
      save.disabled = true;
      try {
        if (changes.length) {
          checked += await updateCopies(changes);
          savedSeries++;
        }
        index++;
        void render();
      } catch (e) {
        error.textContent = e instanceof Error ? e.message : 'Could not save the years.';
        error.hidden = false;
        save.disabled = false;
      }
    });

    dialog.replaceChildren(
      h('div', { class: 'review-head' }, h('h2', {}, 'Check years'), h('span', { class: 'muted' }, `${index + 1} of ${list.length}`)),
      h('h3', {}, s.name),
      h(
        'p',
        { class: 'muted small' },
        `${plural(comics.length, 'comic')} to check. Look for the year in the small print on the first page (the indicia), then tick Checked. A year you type counts as checked.`,
      ),
      comics.length > 1
        ? h('div', { class: 'run-all' }, h('label', { class: 'field' }, h('span', {}, 'One year for all unchecked'), allYear), fillAll)
        : '',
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
      h('h2', {}, 'Years checked'),
      h('p', {}, checked ? `${plural(checked, 'year')} checked in ${savedSeries} series.` : 'No years were changed.'),
      h('button', { class: 'btn btn--primary btn--block', type: 'button', onclick: close }, 'Close'),
    );
  };

  await render();
  dialog.tabIndex = -1;
  dialog.showModal();
  dialog.focus();
}
