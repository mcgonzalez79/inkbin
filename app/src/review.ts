// Milestone 5: the review queue and the collecting goal sheet. No AI anywhere.
//
// Review queue: steps through comics waiting for review, oldest first, each in the edit
// sheet (Confirm and next, Skip, Delete, Stop).
// Goal sheet: steps through series with no collecting goal, with a suggested answer
// pre-selected and an "Accept all suggestions" button. A goal the owner set is never changed.

import { zoomable } from './cover-view';
import { editComic, openSheet, thumb, type ComicContext, type ReviewOutcome } from './comic';
import { h } from './dom';
import { fullUrl, setGoal, setGoals, signComics } from './library';
import { changeRun } from './runs';
import {
  missingFor,
  ownedRanges,
  plural,
  rangeText,
  reviewOrder,
  seriesYears,
  suggestGoal,
  type Comic,
  type Goal,
  type Series,
} from './model';

// ---------------------------------------------------------------- review queue

export function startReview(ctx: ComicContext, comics: () => Comic[]) {
  const skipped = new Set<number>();
  const counts: Record<Exclude<ReviewOutcome, 'stop'>, number> = { confirmed: 0, skipped: 0, deleted: 0 };
  let handled = 0;

  const step = async () => {
    const left = reviewOrder(comics()).filter((c) => !skipped.has(c.id));
    if (!left.length) return summary(true);
    const c = left[0];
    await signComics([c]);
    editComic(c, ctx, {
      position: `${handled + 1} of ${handled + left.length}`,
      done: (outcome) => {
        if (outcome === 'stop') return summary(false);
        counts[outcome]++;
        handled++;
        if (outcome === 'skipped') skipped.add(c.id);
        void step();
      },
    });
  };

  const summary = (finished: boolean) => {
    if (!handled && !finished) return;
    const { dialog, close } = openSheet('Review');
    const parts = [
      counts.confirmed ? `${plural(counts.confirmed, 'comic')} confirmed` : '',
      counts.skipped ? `${counts.skipped} skipped` : '',
      counts.deleted ? `${counts.deleted} deleted` : '',
    ].filter(Boolean);
    const left = reviewOrder(comics()).length;
    dialog.append(
      h('h2', {}, finished && !left ? 'All reviewed' : 'Review stopped'),
      h('p', {}, parts.length ? `${parts.join(', ')}.` : 'Nothing was waiting for review.'),
      left ? h('p', { class: 'muted' }, `${plural(left, 'comic')} still to review. They wait in the Needs a look card on home.`) : '',
      h('button', { class: 'btn btn--primary btn--block', type: 'button', onclick: close }, 'Close'),
    );
    dialog.showModal();
  };

  void step();
}

// ---------------------------------------------------------------- goal sheet

const GOAL_LABEL: Record<Exclude<Goal, null>, string> = { full_run: 'Full run', just_what_i_have: 'Just what I have' };

export interface GoalSheetOptions {
  /** Series to step through. Any that already have a goal are left out. */
  series: Series[];
  /** Reloads the collection once the sheet closes, if anything was saved. */
  changed: () => Promise<void>;
  /** Shown above the first series, for example "From this scan". */
  intro?: string;
  /** Every series after the latest reload, so a run change can follow its comics. */
  latest?: () => Series[];
}

export async function goalSheet({ series, changed, intro, latest }: GoalSheetOptions) {
  const list = series.filter((s) => !s.goal && s.key !== 'm:|');
  if (!list.length) return;
  await signComics(list.map((s) => s.cover).filter((c): c is Comic => !!c));

  const { dialog, close } = openSheet('Collecting goals');
  const answered = new Map<string, Exclude<Goal, null>>();
  const skipped = new Set<string>();
  let saved = 0;
  dialog.addEventListener('close', () => {
    if (saved) void changed();
  });

  const remaining = () => list.filter((s) => !s.goal && !answered.has(s.key) && !skipped.has(s.key));

  /** "Wrong run?": fix which run it is, then carry on with the series as it is now. */
  const fixRun = (s: Series) =>
    changeRun({
      series: s,
      all: latest?.() ?? list,
      changed,
      done: () => {
        const ids = new Set(s.comics.map((c) => c.id));
        const now = latest?.().find((x) => x.comics.some((c) => ids.has(c.id)));
        const i = list.indexOf(s);
        if (now && i >= 0) {
          // Moved into a series already in the list: keep one entry.
          const dup = list.findIndex((x, j) => j !== i && x.key === now.key);
          if (dup >= 0) list.splice(dup, 1);
          list[list.indexOf(s)] = now;
        }
        void signComics(now?.cover ? [now.cover] : []).then(render);
      },
    });
  const suggestions = () => remaining().flatMap((s) => {
    const g = suggestGoal(s);
    return g ? [{ series: s, goal: g.goal }] : [];
  });

  const render = () => {
    const left = remaining();
    if (!left.length) return done();
    const s = left[0];
    const suggestion = suggestGoal(s);
    let choice: Exclude<Goal, null> | null = suggestion?.goal ?? null;
    let count: number | null = s.total && s.total !== s.dbTotal ? s.total : null;
    const error = h('p', { class: 'error', role: 'alert' });
    error.hidden = true;

    const total = () => count ?? s.total;
    const preview = h('p', { class: 'missing-line' });
    const countField = h('label', { class: 'field' });
    const countInput = h('input', {
      type: 'number',
      min: '1',
      max: '5000',
      inputmode: 'numeric',
      placeholder: s.dbTotal ? String(s.dbTotal) : 'not known',
    }) as HTMLInputElement;
    countInput.value = s.total && s.total !== s.dbTotal ? String(s.total) : '';
    countInput.addEventListener('input', () => {
      const n = parseInt(countInput.value, 10);
      count = n > 0 ? n : null;
      update();
    });
    countField.append(
      h('span', {}, 'Issues in the full run'),
      countInput,
      h(
        'small',
        { class: 'muted' },
        s.dbTotal ? `The database says ${s.dbTotal}. Type a number only if that is wrong.` : 'Type it if you know it.',
      ),
    );

    const full = h('button', { class: 'btn', type: 'button', onclick: () => pick('full_run') }, GOAL_LABEL.full_run);
    const mine = h('button', { class: 'btn', type: 'button', onclick: () => pick('just_what_i_have') }, GOAL_LABEL.just_what_i_have);
    const next = h('button', { class: 'btn btn--primary', type: 'button' }, left.length > 1 ? 'Save goal, next series' : 'Save goal') as HTMLButtonElement;

    const update = () => {
      full.setAttribute('aria-pressed', String(choice === 'full_run'));
      mine.setAttribute('aria-pressed', String(choice === 'just_what_i_have'));
      next.disabled = !choice;
      countField.hidden = choice !== 'full_run';
      if (choice === 'full_run') {
        const m = missingFor(s.owned, 'full_run', total());
        preview.textContent = !s.owned.length
          ? ''
          : m.count
            ? `${total() ? '' : 'Counting up to your highest issue, since the run\u2019s length isn\u2019t known. '}Missing ${m.count}: ${rangeText(m.missing)}.`
            : total()
              ? 'You have every issue in the run.'
              : 'No gaps up to your highest issue.';
      } else if (choice === 'just_what_i_have') {
        preview.textContent = 'Nothing will be listed as missing.';
      } else {
        preview.textContent = '';
      }
    };
    const pick = (g: Exclude<Goal, null>) => {
      choice = g;
      update();
    };

    next.addEventListener('click', async () => {
      if (!choice) return;
      next.disabled = true;
      try {
        await setGoal(s, choice, choice === 'full_run' ? count : undefined);
        answered.set(s.key, choice);
        saved++;
        render();
      } catch (e) {
        error.textContent = e instanceof Error ? e.message : 'Could not save the goal.';
        error.hidden = false;
        next.disabled = false;
      }
    });

    const runLine = s.seriesId
      ? s.dbTotal
        ? `The database lists ${plural(s.dbTotal, 'issue')}${s.endYear ? `, finished in ${s.endYear}` : ''}.`
        : 'The database doesn\u2019t know how many issues this run has.'
      : 'Typed by hand, so the run\u2019s length isn\u2019t known.';
    const others = suggestions();
    const position = answered.size + skipped.size + 1;

    dialog.replaceChildren(
      h('div', { class: 'review-head' }, h('h2', {}, 'Collecting goals'), h('span', { class: 'muted' }, `${position} of ${list.length}`)),
      intro && position === 1 ? h('p', { class: 'muted' }, intro) : '',
      others.length > 1
        ? h(
            'div',
            { class: 'accept-all' },
            h('button', { class: 'btn btn--block', type: 'button', onclick: (e: Event) => void acceptAll(e.currentTarget as HTMLButtonElement) }, `Accept all ${others.length} suggestions`),
            h('p', { class: 'muted small' }, 'Sets each suggested goal at once. You can change any of them on the series page.'),
          )
        : '',
      h(
        'div',
        { class: 'card-top goal-top' },
        zoomable(thumb(s.cover, 'cover'), s.name, s.cover && (() => fullUrl(s.cover!))),
        h(
          'div',
          {},
          h('h3', {}, s.name),
          h('p', { class: 'muted small' }, [s.publisher, seriesYears(s)].filter(Boolean).join(', ')),
          h('p', { class: 'small' }, runLine),
          h('button', { class: 'btn btn--small', type: 'button', onclick: () => void fixRun(s) }, 'Wrong run? Change it'),
          h(
            'p',
            { class: 'small' },
            `You have ${plural(s.comics.length, 'comic')}${s.owned.length ? `: ${ownedRanges(s.owned)}` : ''}.`,
          ),
        ),
      ),
      h('p', { class: 'goal-q' }, 'Collect the full run?'),
      h('div', { class: 'seg', role: 'group', 'aria-label': 'What are you collecting?' }, full, mine),
      suggestion
        ? h('p', { class: 'note' }, `Suggested: ${GOAL_LABEL[suggestion.goal]}, because ${suggestion.why}.`)
        : h('p', { class: 'muted small' }, 'No suggestion for this one. Pick either; you can change it later.'),
      countField,
      preview,
      error,
      h(
        'div',
        { class: 'row' },
        next,
        h(
          'button',
          {
            class: 'btn',
            type: 'button',
            onclick: () => {
              skipped.add(s.key);
              render();
            },
          },
          'Skip this series',
        ),
        h('button', { class: 'btn', type: 'button', onclick: close }, 'Stop for now'),
      ),
    );
    update();
    if (dialog.open) dialog.focus();
  };

  async function acceptAll(button: HTMLButtonElement) {
    const changes = suggestions();
    button.disabled = true;
    try {
      await setGoals(changes);
      for (const c of changes) answered.set(c.series.key, c.goal);
      saved += changes.length;
      render();
    } catch (e) {
      button.disabled = false;
      button.textContent = e instanceof Error ? e.message : 'Could not save the goals.';
    }
  }

  const done = () => {
    const full = [...answered.values()].filter((g) => g === 'full_run').length;
    dialog.replaceChildren(
      h('h2', {}, 'Goals set'),
      h(
        'p',
        {},
        saved
          ? `${saved} series set: ${full} full run${full === 1 ? '' : 's'}, ${saved - full} just what you have.`
          : 'No goals were set.',
      ),
      skipped.size ? h('p', { class: 'muted' }, `${skipped.size} skipped. They wait in the Needs a look card on home.`) : '',
      h('button', { class: 'btn btn--primary btn--block', type: 'button', onclick: close }, 'Close'),
    );
  };

  render();
  // Start with nothing focused, so the phone doesn't ring the first button as if it were chosen.
  dialog.tabIndex = -1;
  dialog.showModal();
  dialog.focus();
}
