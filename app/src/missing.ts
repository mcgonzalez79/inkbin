// Tapping a comic you don't have (a missing slot on a series page, or a comic on the Wanted list):
// look it up, see what it is, then "I have this" or put it on the Wanted list.

import { choiceButton, editComic, nameList, openSheet, sheetHead, type ComicContext } from './comic';
import { zoomable } from './cover-view';
import { h } from './dom';
import { addWants, issueCover, removeWant, savedIssue } from './library';
import { runLookup, type Credit, type LookupRequest, type SavedIssue } from './lookup';
import { creatorLines, sameRun } from './missinginfo';
import { seriesName, type Goal } from './model';
import { wantRow, type Want } from './tally';

/** The comic you don't have yet. */
export interface MissingComic {
  /** The series key the Wanted list files it under ("s:<id>" or "m:<title>|<run>"). */
  key: string;
  title: string;
  run: string;
  publisher: string;
  seriesId: number | null;
  issue: string;
  /** The series' collecting goal. In a full run every gap is wanted already. */
  goal: Goal;
  /** It is a gap in a full run you're collecting, so it's on the Wanted list without being picked. */
  inFullRun: boolean;
  /** The pick on the Wanted list, when it was picked. */
  want: Want | null;
}

export interface MissingHooks {
  ctx: ComicContext;
  /** Reloads the collection; returns the comic's pick on the Wanted list afterwards. */
  changed: () => Promise<void>;
  findWant: (m: MissingComic) => Want | null;
}

export async function showMissing(m: MissingComic, hooks: MissingHooks) {
  const name = `${seriesName(m.title, m.run)} #${m.issue}`;
  const { dialog, close } = openSheet(name, { swipe: true });
  const body = h('div', { class: 'missing-body', 'aria-live': 'polite' }, h('p', { class: 'muted' }, 'Looking it up\u2026'));
  const actions = h('div', { class: 'missing-actions' });
  // Whether it's on the Wanted list, shown under the title.
  const wantLine = h('p', { class: 'muted small' });
  const error = h('p', { class: 'error', role: 'alert' });
  error.hidden = true;
  let found: { issue: SavedIssue; credit?: Credit } | null = null;
  let want = m.want;

  const drawActions = () => {
    const have = h(
      'button',
      {
        class: 'btn btn--small btn--primary',
        type: 'button',
        onclick: () => {
          close();
          editComic(null, hooks.ctx, undefined, found ? { ...found } : { fields: { series: m.title, run: m.run, issue: m.issue, publisher: m.publisher } });
        },
      },
      'I have this',
    );
    wantLine.textContent = m.inFullRun
      ? 'You don\u2019t have this one. \u2605 It\u2019s on your wanted list, because you\u2019re collecting the full run.'
      : want
        ? 'You don\u2019t have this one. \u2605 It\u2019s on your wanted list.'
        : 'You don\u2019t have this one.';
    const wantBit: Node | string = m.inFullRun
      ? ''
      : want
        ? h(
            'button',
            {
              class: 'btn btn--small',
              type: 'button',
              onclick: async (e: Event) => {
                (e.currentTarget as HTMLButtonElement).disabled = true;
                try {
                  await removeWant(want!.id);
                  await hooks.changed();
                  want = null;
                  drawActions();
                } catch (err) {
                  fail(err);
                }
              },
            },
            'Take off wanted list',
          )
        : h(
            'button',
            {
              class: 'btn btn--small',
              type: 'button',
              onclick: async (e: Event) => {
                (e.currentTarget as HTMLButtonElement).disabled = true;
                try {
                  const issueId = found && m.seriesId && found.issue.series_id === m.seriesId ? found.issue.id : null;
                  await addWants([wantRow({ key: m.key, title: m.title, run: m.run, seriesId: m.seriesId }, m.issue, '', issueId)]);
                  await hooks.changed();
                  want = hooks.findWant(m);
                  drawActions();
                } catch (err) {
                  fail(err);
                }
              },
            },
            'Add to wanted list',
          );
    actions.replaceChildren(have, wantBit);
  };
  const fail = (e: unknown) => {
    error.textContent = e instanceof Error ? e.message : 'Something went wrong.';
    error.hidden = false;
  };

  const show = async (issue: SavedIssue, credit?: Credit) => {
    found = { issue, credit };
    const art = await issueCover(issue);
    const s = issue.series;
    const title = `${s.title}${s.start_year ? ` (${s.start_year})` : ''} #${issue.issue_number}`;
    const rows: Array<[string, Node | string]> = [];
    if (issue.cover_date) rows.push(['Cover date', issue.cover_date]);
    if (s.publisher) rows.push(['Publisher', s.publisher]);
    if (issue.variant) rows.push(['Variant', issue.variant]);
    rows.push(...creatorLines(issue.creators));
    if (issue.characters?.length) rows.push(['Characters', nameList(issue.characters)]);
    body.replaceChildren(
      h(
        'div',
        { class: 'card-top' },
        art ? zoomable(h('img', { class: 'cover', src: art, alt: '', referrerpolicy: 'no-referrer' }), title, issue.cover_image_url) : h('div', { class: 'cover cover--none' }, 'No cover'),
        h('div', {}, h('h2', {}, title), wantLine),
      ),
      h('div', { class: 'vrows' }, ...rows.map(([k, v]) => h('div', { class: 'vrow' }, h('span', {}, k), h('span', {}, v)))),
      credit
        ? h('p', { class: 'credit' }, 'Data from ', h('a', { href: credit.url, target: '_blank', rel: 'noopener' }, credit.name), credit.license ? `, ${credit.license}` : '', '.')
        : '',
    );
    drawActions();
  };

  const notFound = (text: string, retry?: () => void) => {
    body.replaceChildren(
      h('h2', {}, name),
      wantLine,
      h('p', { class: 'muted' }, text),
      retry ? h('button', { class: 'btn btn--small', type: 'button', onclick: retry }, 'Try again') : '',
    );
    drawActions();
  };

  const lookup = async (req: LookupRequest) => {
    body.replaceChildren(h('h2', {}, name), h('p', { class: 'muted' }, 'Looking it up\u2026'));
    const r = await runLookup(req);
    if (!dialog.open) return;
    switch (r.status) {
      case 'match':
        return show(r.issue, r.credit);
      case 'choices': {
        const same = sameRun(r.choices, m.run);
        if (same) return lookup({ pick: { source: same.source, id: same.id } });
        body.replaceChildren(
          h('h2', {}, name),
          h('p', { class: 'muted' }, 'More than one comic fits. Tap the right one.'),
          h(
            'div',
            { class: 'choices' },
            ...r.choices.map((ch) =>
              choiceButton(
                ch.image,
                `${ch.series}${ch.startYear ? ` (${ch.startYear})` : ch.volume ? ` (Vol. ${ch.volume})` : ''} #${ch.number}`,
                [ch.publisher, ch.coverDate].filter(Boolean).join(' \u00b7 '),
                () => void lookup({ pick: { source: ch.source, id: ch.id } }),
              ),
            ),
          ),
        );
        return drawActions();
      }
      case 'rate_limited':
        return notFound(r.message, () => void lookup(req));
      case 'none':
        return notFound('Not found in Metron or Comic Vine. You can still add it to your wanted list, or add it by hand if you have it.');
      default:
        return notFound(r.message, r.status === 'error' && r.transient ? () => void lookup(req) : undefined);
    }
  };

  dialog.append(sheetHead(close, actions), body, error);
  dialog.showModal();

  // Someone may have looked this issue up already; then no outside lookup is needed.
  const saved = m.seriesId ? await savedIssue(m.seriesId, m.issue) : null;
  if (saved) await show(saved);
  else if (!m.title) notFound('This series has no name yet, so it can\u2019t be looked up.');
  else await lookup({ series: m.title, issue: m.issue, run: m.run, publisher: m.publisher });
}
