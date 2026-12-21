// Words for Delete all data and the sample comics (Load, Remove, Reset demo). Pure, so they can be tested.

import { plural } from './model.ts';

export interface DeleteCounts {
  comics: number;
  /** Boxes other than the inbox bin. */
  boxes: number;
  series: number;
  wants: number;
  photos: number;
}

/** What Delete all data will remove, one line each, leaving out what there's none of. */
export function deleteSummary(n: DeleteCounts): string[] {
  const lines = [
    n.comics ? plural(n.comics, 'comic') : '',
    n.boxes ? `${n.boxes} ${n.boxes === 1 ? 'box' : 'boxes'} (your inbox bin stays, empty)` : '',
    n.series ? `Collecting goals and home-screen picks for ${n.series} series` : '',
    n.wants ? `${plural(n.wants, 'comic')} on your wanted list` : '',
    n.photos ? `${plural(n.photos, 'cover photo')} you took` : '',
  ];
  return lines.filter(Boolean);
}

/** Delete is enabled only once DELETE is typed (spaces around it are fine). */
export const deleteConfirmed = (typed: string) => typed.trim() === 'DELETE';

export interface ResetAnswer {
  ok: boolean;
  next?: number;
  total?: number;
  done?: boolean;
  waitSeconds?: number;
  message?: string;
  skipped?: string[];
}

/** The status line while the demo resets. */
export function resetProgress(a: ResetAnswer, waitLeft = 0, demo = false): string {
  if (!a.ok) return a.message || 'Loading the sample comics failed.';
  const total = a.total ?? 0;
  if (a.done) {
    const skipped = a.skipped?.length ? ` Not found in the comic database, so left out: ${a.skipped.join(', ')}.` : '';
    return `${demo ? 'Demo reset: the sample collection is back.' : 'Sample comics loaded.'}${skipped}`;
  }
  const at = `Loading the sample comics: ${a.next ?? 0} of ${total}`;
  return waitLeft > 0 ? `${at}. Metron asked us to slow down, carrying on in ${waitLeft} s\u2026` : `${at}\u2026`;
}
