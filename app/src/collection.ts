// Saving copies to the owner's collection. Runs on the phone under row-level security:
// a user can only ever write their own copies, scans, boxes and series settings.

import type { Candidate, SavedIssue } from './lookup';
import { supabase } from './supabase';

export interface Box {
  id: number;
  name: string;
  type: 'short_box' | 'long_box' | 'inbox_bin';
}

/** The owner's boxes, inbox bin first. Makes the inbox bin if it is somehow missing. */
export async function listBoxes(): Promise<Box[]> {
  const { data, error } = await supabase!.from('boxes').select('id, name, type').order('sort_order').order('id');
  if (error) throw new Error(`Could not load your boxes: ${error.message}`);
  const boxes = (data ?? []) as Box[];
  if (!boxes.some((b) => b.type === 'inbox_bin')) {
    const { data: inbox, error: made } = await supabase!
      .from('boxes')
      .insert({ name: 'Inbox', type: 'inbox_bin', sort_order: 0 })
      .select('id, name, type')
      .single();
    if (made) throw new Error(`Could not make your inbox bin: ${made.message}`);
    boxes.unshift(inbox as Box);
  }
  return boxes.sort((a, b) => Number(b.type === 'inbox_bin') - Number(a.type === 'inbox_bin'));
}

export const issueTitle = (issue: SavedIssue) =>
  `${issue.series.title}${issue.series.start_year ? ` (${issue.series.start_year})` : ''} #${issue.issue_number}`;

/** The series shows up in the owner's long box. Its collecting goal stays unset until they choose. */
async function followSeries(seriesId: number) {
  const { error } = await supabase!
    .from('user_series')
    .upsert({ series_id: seriesId }, { onConflict: 'user_id,series_id', ignoreDuplicates: true });
  if (error) console.warn('Could not add the series to your list', error);
}

async function recordScan(fields: Record<string, unknown>) {
  const { error } = await supabase!.from('scans').insert(fields);
  // The copy is what matters; a missing scan record only loses history.
  if (error) console.warn('Could not record the scan', error);
}

/**
 * Saves a copy of a database match. Barcode scans set no grade and use the database's
 * cover as a stock cover. Returns the new copy's id.
 */
export async function addCopy(issue: SavedIssue, boxId: number | null, barcode?: string): Promise<number> {
  const { data, error } = await supabase!
    .from('copies')
    .insert({
      issue_id: issue.id,
      box_id: boxId,
      photo_source: issue.cover_path || issue.cover_image_url ? 'stock_cover' : null,
      year_source: issue.year ? 'database' : null,
      found_in_database: true,
      needs_review: false,
    })
    .select('id')
    .single();
  if (error || !data) throw new Error(`Could not save the comic: ${error?.message}`);
  await followSeries(issue.series_id ?? issue.series.id);
  if (barcode) {
    await recordScan({ barcode, matched_issue_id: issue.id, confidence: 1, status: 'auto_saved', copy_id: data.id });
  }
  return data.id;
}

/** What is kept for a scanned comic that needs the owner: the barcode, and any choices found. */
export interface ReviewDetails {
  barcode: string;
  /** From the add-on, when read. */
  issue_number?: string;
  reason: 'not_found' | 'several_matches';
  choices?: { source: Candidate['source']; id: number; label: string; image: string | null }[];
}

/** Saves a scanned comic to the review queue, with its barcode, for the owner to sort out later. */
export async function addForReview(details: ReviewDetails, boxId: number | null): Promise<number> {
  const { data, error } = await supabase!
    .from('copies')
    .insert({ manual_details: details, box_id: boxId, needs_review: true, found_in_database: false })
    .select('id')
    .single();
  if (error || !data) throw new Error(`Could not save the comic for review: ${error?.message}`);
  await recordScan({ barcode: details.barcode, status: 'needs_review', copy_id: data.id });
  return data.id;
}

export interface MissingChange {
  title: string;
  before: number;
  after: number;
}

/**
 * For full-run series among seriesIds: how many issues were missing before the copies in
 * newCopies were added, and how many are missing now.
 */
export async function missingChanges(seriesIds: number[], newCopies: Set<number>): Promise<MissingChange[]> {
  if (!seriesIds.length) return [];
  const { data: goals } = await supabase!
    .from('user_series')
    .select('series_id, issue_count_override, series:series_id (title, start_year, total_issues)')
    .in('series_id', seriesIds)
    .eq('collecting_goal', 'full_run');
  type Goal = {
    series_id: number;
    issue_count_override: number | null;
    series: { title: string; start_year: number | null; total_issues: number | null };
  };
  const full = ((goals ?? []) as unknown as Goal[]).filter((g) => g.issue_count_override ?? g.series.total_issues);
  if (!full.length) return [];

  const { data: copies } = await supabase!
    .from('copies')
    .select('id, issue:issues!inner (series_id, issue_number)')
    .in('issue.series_id', full.map((g) => g.series_id));
  type Owned = { id: number; issue: { series_id: number; issue_number: string } };

  return full.map((g) => {
    const total = (g.issue_count_override ?? g.series.total_issues)!;
    const now = new Set<number>();
    const before = new Set<number>();
    for (const c of (copies ?? []) as unknown as Owned[]) {
      if (c.issue.series_id !== g.series_id) continue;
      const n = Number(c.issue.issue_number);
      if (!Number.isInteger(n) || n < 1 || n > total) continue;
      now.add(n);
      if (!newCopies.has(c.id)) before.add(n);
    }
    return {
      title: `${g.series.title}${g.series.start_year ? ` (${g.series.start_year})` : ''}`,
      before: total - before.size,
      after: total - now.size,
    };
  });
}

/** Of these series, the ones the owner hasn't chosen a collecting goal for yet. */
export async function seriesWithoutGoal(seriesIds: number[]): Promise<number[]> {
  if (!seriesIds.length) return [];
  const { data, error } = await supabase!
    .from('user_series')
    .select('series_id')
    .in('series_id', seriesIds)
    .is('collecting_goal', null);
  if (error) throw new Error(error.message);
  return ((data ?? []) as Array<{ series_id: number }>).map((r) => r.series_id);
}
