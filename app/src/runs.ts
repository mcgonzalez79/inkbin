// Milestone 6: runs. No AI anywhere.
//
// Sort into runs: every comic of a title gets a run field, with Apply to all, for titles that
// restart at #1 (Wolverine 2020 and Wolverine 2024). Offered on the series page when another
// run of the title is owned, or a gap of 10+ issues suggests two runs got mixed together.
// Change run: says which run a whole series is. It looks the run up in Metron (then Comic Vine)
// and moves each comic to the same issue in that run, or keeps the run as typed.

import { zoomable } from './cover-view';
import { choiceButton, comicTitle, openSheet, thumb } from './comic';
import { h } from './dom';
import { fullUrl, relinkCopy, saveRuns, signComics } from './library';
import { runLookup, type Candidate, type LookupRequest, type LookupResponse, type SavedIssue } from './lookup';
import {
  byIssue,
  knownRuns,
  norm,
  ownedRanges,
  plural,
  runLabel,
  sameTitle,
  seriesName,
  suggestRuns,
  type Comic,
  type Series,
} from './model';

export interface RunSheetOptions {
  series: Series;
  /** Every series the owner has, for other runs of the same title. */
  all: Series[];
  /** Reloads the collection. Called once, when the sheet closes, if anything was saved. */
  changed: () => Promise<void>;
  /** Called after the reload, when something was saved. */
  done?: () => void;
}

const RUN_HELP = 'Usually the year the run started, like 2024, or a volume, like Vol. 2.';

let listCount = 0;
/** A run field that offers the title's runs already in use (put dataList(runs, input) next to it). */
function runInput(runs: string[], value: string, label: string): HTMLInputElement {
  const id = `runs-${++listCount}`;
  const input = h('input', {
    type: 'text',
    inputmode: 'numeric',
    autocomplete: 'off',
    spellcheck: 'false',
    placeholder: 'for example 2024',
    'aria-label': label,
    list: runs.length ? id : undefined,
  }) as HTMLInputElement;
  input.value = value;
  return input;
}

const dataList = (runs: string[], input: HTMLInputElement) =>
  input.list ? h('datalist', { id: input.getAttribute('list')! }, ...runs.map((r) => h('option', { value: r }))) : '';

/** Closing reloads once if anything was saved, then calls done. */
function sheetWithReload(label: string, { changed, done }: Pick<RunSheetOptions, 'changed' | 'done'>) {
  const sheet = openSheet(label);
  let saved = false;
  sheet.dialog.addEventListener('close', () => {
    if (saved) void changed().then(() => done?.());
  });
  return { ...sheet, markSaved: () => (saved = true) };
}

// ---------------------------------------------------------------- sort into runs

export async function sortIntoRuns(opts: RunSheetOptions) {
  const { series: s, all } = opts;
  const group = [s, ...sameTitle(s, all)];
  const comics = group.flatMap((g) => g.comics).sort((a, b) => a.run.localeCompare(b.run) || byIssue(a, b));
  const runs = knownRuns(s.title, all);
  const suggested = suggestRuns(s.comics);
  await signComics(comics);

  const { dialog, close, markSaved } = sheetWithReload('Sort into runs', opts);
  const inputs = new Map<number, HTMLInputElement>();
  const rows = comics.map((c) => {
    const input = runInput(runs, c.run, `Run for #${c.issue || '?'}`);
    inputs.set(c.id, input);
    const meta = [c.variant, c.year ? String(c.year) : ''].filter(Boolean).join(', ');
    return h(
      'div',
      { class: 'run-row' },
      zoomable(thumb(c), comicTitle(c), () => fullUrl(c)),
      h('div', {}, h('strong', {}, `#${c.issue || '?'}`), meta ? h('div', { class: 'small muted' }, meta) : ''),
      input,
      dataList(runs, input),
    );
  });

  const all1 = runInput(runs, '', 'Run for all comics');
  const applyAll = h(
    'button',
    {
      class: 'btn',
      type: 'button',
      onclick: () => {
        for (const input of inputs.values()) input.value = all1.value.trim();
      },
    },
    'Apply to all',
  );

  const error = h('p', { class: 'error', role: 'alert' });
  error.hidden = true;
  const save = h('button', { class: 'btn btn--primary', type: 'button' }, 'Save runs') as HTMLButtonElement;
  save.addEventListener('click', async () => {
    const changes = comics
      .map((comic) => ({ comic, run: inputs.get(comic.id)!.value.trim() }))
      .filter(({ comic, run }) => norm(run) !== norm(comic.run));
    if (!changes.length) return close();
    save.disabled = true;
    error.hidden = true;
    try {
      await saveRuns(changes);
      markSaved();
      close();
    } catch (e) {
      // Some may have saved; reload on close either way.
      markSaved();
      error.textContent = e instanceof Error ? e.message : 'Could not save the runs.';
      error.hidden = false;
      save.disabled = false;
    }
  });

  const suggestion = suggested.size
    ? h(
        'div',
        { class: 'accept-all' },
        h(
          'button',
          {
            class: 'btn btn--block',
            type: 'button',
            onclick: () => {
              for (const [id, run] of suggested) inputs.get(id)!.value = run;
            },
          },
          'Split at the gap, by year',
        ),
        h(
          'p',
          { class: 'muted small' },
          `Fills in ${[...new Set(suggested.values())].join(' and ')} as runs, from each part\u2019s earliest year. Check them before saving.`,
        ),
      )
    : '';

  dialog.append(
    h('h2', {}, 'Sort into runs'),
    h(
      'p',
      {},
      group.length > 1
        ? `Your ${plural(comics.length, 'comic')} titled ${s.title}. Give each the run it belongs to.`
        : `Your ${plural(comics.length, 'comic')} of ${s.title}. Give each the run it belongs to.`,
    ),
    h('p', { class: 'muted small' }, `${RUN_HELP} Comics with the same run are kept together as one series.`),
    suggestion,
    h('div', { class: 'run-all' }, h('label', { class: 'field' }, h('span', {}, 'One run for all'), all1, dataList(runs, all1)), applyAll),
    h('div', { class: 'run-rows' }, ...rows),
    error,
    h('div', { class: 'row' }, save, h('button', { class: 'btn', type: 'button', onclick: close }, 'Cancel')),
  );
  dialog.showModal();
}

// ---------------------------------------------------------------- change run

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

/** A lookup that waits out a rate limit (up to three times) while the sheet is open. */
async function patientLookup(req: LookupRequest, say: (t: string) => void, open: () => boolean): Promise<LookupResponse> {
  for (let tries = 0; ; tries++) {
    const r = await runLookup(req);
    if (r.status !== 'rate_limited' || tries >= 3 || r.retryAfter > 120 || !open()) return r;
    for (let left = r.retryAfter; left > 0 && open(); left--) {
      say(`The comic database asked us to slow down. Trying again in ${left} s\u2026`);
      await sleep(1000);
    }
  }
}

const candidateName = (ch: Candidate) =>
  `${ch.series}${ch.startYear ? ` (${ch.startYear})` : ch.volume ? ` (Vol. ${ch.volume})` : ''}`;

const seriesIdOf = (i: SavedIssue) => i.series_id ?? i.series.id;

export async function changeRun(opts: RunSheetOptions) {
  const { series: s, all } = opts;
  const runs = knownRuns(s.title, all);
  const first = [...s.comics].sort(byIssue).find((c) => c.issue);
  await signComics(s.cover ? [s.cover] : []);

  const { dialog, close, markSaved } = sheetWithReload('Which run?', opts);
  const run = runInput(runs, s.run, 'Run');
  const area = h('div', { class: 'lookup-area', 'aria-live': 'polite' });
  const error = h('p', { class: 'error', role: 'alert' });
  error.hidden = true;
  const lookupButton = h('button', { class: 'btn btn--primary', type: 'button' }, 'Look up this run') as HTMLButtonElement;
  const keep = h('button', { class: 'btn', type: 'button' }, 'Keep it as typed') as HTMLButtonElement;
  const buttons = h('div', { class: 'row' }, lookupButton, keep, h('button', { class: 'btn', type: 'button', onclick: close }, 'Cancel'));
  lookupButton.hidden = !first;
  const say = (text: string, cls = 'muted') => area.replaceChildren(h('p', { class: cls }, text));

  keep.addEventListener('click', async () => {
    const value = run.value.trim();
    const changes = s.comics.filter((c) => norm(c.run) !== norm(value)).map((comic) => ({ comic, run: value }));
    if (!changes.length) return close();
    keep.disabled = true;
    try {
      await saveRuns(changes);
      markSaved();
      close();
    } catch (e) {
      markSaved();
      error.textContent = e instanceof Error ? e.message : 'Could not save the run.';
      error.hidden = false;
      keep.disabled = false;
    }
  });

  const showMatch = (issue: SavedIssue) => {
    const t = issue.series;
    const name = seriesName(t.title, runLabel(t));
    const years = t.start_year ? (t.end_year && t.end_year !== t.start_year ? `${t.start_year}\u2013${t.end_year}` : String(t.start_year)) : '';
    const facts = [t.publisher, years, t.total_issues ? plural(t.total_issues, 'issue') : ''].filter(Boolean).join(', ');
    const already = s.seriesId === t.id;
    const art = issue.cover_image_url;
    const move = h('button', { class: 'btn btn--primary', type: 'button' }, `Move ${s.comics.length === 1 ? 'it' : `all ${s.comics.length}`} to this run`) as HTMLButtonElement;
    move.addEventListener('click', () => void moveAll(issue, move));
    lookupButton.className = 'btn';
    area.replaceChildren(
      h(
        'div',
        { class: 'card-top goal-top' },
        art ? zoomable(h('img', { class: 'cover', src: art, alt: '', referrerpolicy: 'no-referrer' }), s.name, art) : thumb(null, 'cover'),
        h(
          'div',
          {},
          h('h3', {}, name),
          facts ? h('p', { class: 'small' }, facts) : '',
          h('p', { class: 'muted small' }, `Found from your #${issue.issue_number}.`),
        ),
      ),
      already
        ? h('p', { class: 'note' }, 'Your comics are already in this run.')
        : h(
            'p',
            { class: 'small' },
            'Each comic is looked up in this run and moved to the same issue there. Details you typed yourself stay. Any that can\u2019t be found keep this run as typed.',
          ),
      already ? '' : move,
    );
  };

  const show = (r: LookupResponse) => {
    switch (r.status) {
      case 'match':
        return showMatch(r.issue);
      case 'choices':
        return area.replaceChildren(
          h('p', { class: 'matched' }, 'Which of these is it? Tap the right run.'),
          h(
            'div',
            { class: 'choices' },
            ...r.choices.map((ch) =>
              choiceButton(ch.image, `${candidateName(ch)} #${ch.number}`, [ch.publisher, ch.coverDate].filter(Boolean).join(' \u00b7 '), async () => {
                say('Loading that run\u2026');
                show(await patientLookup({ pick: { source: ch.source, id: ch.id } }, say, () => dialog.open));
              }),
            ),
          ),
        );
      case 'none':
        return say('That run wasn\u2019t found in Metron or Comic Vine. Check the run, or keep it as typed.');
      default:
        return say(`${r.message} You can still keep it as typed.`, 'error');
    }
  };

  lookupButton.addEventListener('click', async () => {
    if (!first) return;
    lookupButton.disabled = true;
    say(`Looking up ${s.title} #${first.issue}${run.value.trim() ? ` (${run.value.trim()})` : ''}\u2026`);
    show(await patientLookup({ series: s.title, issue: first.issue, run: run.value.trim() }, say, () => dialog.open));
    lookupButton.disabled = false;
  });

  async function moveAll(match: SavedIssue, button: HTMLButtonElement) {
    const target = match.series;
    const targetId = seriesIdOf(match);
    const targetRun = runLabel(target);
    button.disabled = true;
    lookupButton.disabled = true;
    keep.disabled = true;
    const comics = [...s.comics].sort(byIssue);
    const typed: Comic[] = [];
    let moved = 0;
    let noLookups = '';
    const progress = h('p', { class: 'muted', role: 'status' });
    area.replaceChildren(progress);
    const open = () => dialog.open;
    try {
      for (const [i, c] of comics.entries()) {
        if (!open()) break;
        progress.textContent = `Moving ${i + 1} of ${comics.length}: #${c.issue || '?'}\u2026`;
        let found: SavedIssue | null = null;
        if (c.id === first?.id && c.issue === match.issue_number) found = match;
        else if (c.issue && !noLookups) {
          const r = await patientLookup({ series: target.title, issue: c.issue, run: targetRun }, (t) => (progress.textContent = t), open);
          if (r.status === 'match' && seriesIdOf(r.issue) === targetId) found = r.issue;
          else if (r.status === 'choices') {
            const fits = r.choices.filter(
              (ch) => ch.number === c.issue && norm(ch.series) === norm(target.title) && (!target.start_year || ch.startYear === target.start_year),
            );
            if (fits.length === 1) {
              const p = await patientLookup({ pick: { source: fits[0].source, id: fits[0].id } }, (t) => (progress.textContent = t), open);
              if (p.status === 'match' && seriesIdOf(p.issue) === targetId) found = p.issue;
            }
          } else if (r.status === 'demo_limit') noLookups = r.message;
        }
        if (found) {
          await relinkCopy(c, found);
          moved++;
          markSaved();
        } else {
          typed.push(c);
        }
      }
      const finished = moved + typed.length === comics.length;
      if (typed.length && finished) {
        await saveRuns(typed.map((comic) => ({ comic, run: targetRun })));
        markSaved();
      }
      const name = seriesName(target.title, targetRun);
      area.replaceChildren(
        h('p', { class: 'matched' }, finished ? `Moved ${plural(moved, 'comic')} to ${name}.` : `Stopped after moving ${plural(moved, 'comic')}.`),
        typed.length && finished
          ? h(
              'p',
              { class: 'small' },
              `${typed.length === 1 ? 'One wasn\u2019t' : `${typed.length} weren\u2019t`} found there, so ${typed.length === 1 ? 'it keeps' : 'they keep'} the run ${targetRun || 'blank'} as typed: ${typed.map((c) => `#${c.issue || '?'}`).join(', ')}.`,
            )
          : '',
        noLookups ? h('p', { class: 'muted small' }, noLookups) : '',
      );
      buttons.replaceChildren(h('button', { class: 'btn btn--primary', type: 'button', onclick: close }, 'Done'));
    } catch (e) {
      error.textContent = e instanceof Error ? e.message : 'Could not move the comics.';
      error.hidden = false;
      buttons.replaceChildren(h('button', { class: 'btn', type: 'button', onclick: close }, 'Close'));
    }
  }

  dialog.append(
    h('h2', {}, 'Which run?'),
    h(
      'div',
      { class: 'card-top goal-top' },
      zoomable(thumb(s.cover, 'cover'), s.name, s.cover && (() => fullUrl(s.cover!))),
      h(
        'div',
        {},
        h('h3', {}, s.name),
        h('p', { class: 'small' }, `You have ${plural(s.comics.length, 'comic')}${s.owned.length ? `: ${ownedRanges(s.owned)}` : ''}.`),
        h('p', { class: 'muted small' }, s.seriesId ? 'Matched in the comic database.' : 'Typed by hand.'),
      ),
    ),
    h('label', { class: 'field' }, h('span', {}, 'Run'), run, dataList(runs, run), h('small', { class: 'muted' }, `${RUN_HELP} Leave it blank to see every run of ${s.title}.`)),
    area,
    error,
    buttons,
  );
  dialog.showModal();
}
