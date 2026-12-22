// Sample comics: Load sample comics (an empty home screen), Remove sample comics (Settings,
// or Needs a look once your own comics arrive), and Reset demo (the demo account's Settings).
// The demo-reset edge function does the loading; see supabase/functions/demo-reset.

import { resetProgress, type ResetAnswer } from './danger';
import { supabase } from './supabase';

async function call(body: Record<string, unknown>): Promise<ResetAnswer> {
  const { data, error } = await supabase!.functions.invoke('demo-reset', { body });
  if (error) {
    // A refusal still carries the function's own message in the response body.
    try {
      const answer = (await (error as { context?: Response }).context?.json()) as ResetAnswer | undefined;
      if (answer?.message) return { ok: false, message: answer.message };
    } catch {
      /* not JSON */
    }
    return {
      ok: false,
      message: `The sample comics couldn\u2019t be loaded: ${error.message}. If the demo-reset function isn\u2019t deployed yet, run Deploy edge functions in GitHub Actions (docs/SETUP.md, section 10).`,
    };
  }
  return data as ResetAnswer;
}

let running: Promise<ResetAnswer> | null = null;
let line = '';
let lineError = false;
const listeners = new Set<(text: string, error: boolean) => void>();
const tell = (text: string, error = false) => {
  line = text;
  lineError = error;
  for (const l of listeners) l(text, error);
};

/** Shows the progress line in this element, until loading is over and the element has left the page. */
export function showSampleProgress(el: HTMLElement) {
  const show = (text: string, error: boolean) => {
    el.textContent = text;
    el.classList.toggle('error', error);
  };
  const follow = (text: string, error: boolean) => {
    if (!el.isConnected && !sampleRunning()) listeners.delete(follow);
    else show(text, error);
  };
  listeners.add(follow);
  // The element isn't on the page yet, so the latest line is shown without that check.
  if (line) show(line, lineError);
}

export const sampleRunning = () => running !== null;

/**
 * Loads the sample collection into this account. On the demo account it first clears the
 * account (Reset demo). Carries on in steps, waiting when Metron asks it to slow down.
 */
export function loadSamples(demo: boolean): Promise<ResetAnswer> {
  if (running) return running;
  running = (async () => {
    tell(demo ? 'Clearing the demo account\u2026' : 'Getting ready\u2026');
    let answer = await call({ step: 'start' });
    const skipped: string[] = [];
    for (let calls = 0; answer.ok && !answer.done && calls < 60; calls++) {
      skipped.push(...(answer.skipped ?? []));
      tell(resetProgress(answer));
      for (let left = answer.waitSeconds ?? 0; left > 0; left--) {
        tell(resetProgress(answer, left));
        await new Promise((r) => setTimeout(r, 1000));
      }
      answer = await call({ step: 'seed', from: answer.next ?? 0 });
    }
    if (answer.ok && answer.done) answer = { ...answer, skipped: [...skipped, ...(answer.skipped ?? [])] };
    else if (answer.ok) answer = { ok: false, message: 'Loading stopped before it finished. Try again.' };
    tell(resetProgress(answer, 0, demo), !answer.ok);
    return answer;
  })().finally(() => {
    running = null;
  });
  return running;
}

/** Takes the sample comics, boxes and wants away; the owner's own comics stay. */
export async function removeSamples(): Promise<number> {
  const { data, error } = await supabase!.rpc('remove_my_sample_data');
  if (error) {
    throw new Error(
      /remove_my_sample_data/.test(error.message)
        ? 'Removing the sample comics needs the milestone 9 migration (docs/SETUP.md, section 10).'
        : `Could not remove the sample comics: ${error.message}`,
    );
  }
  return Number(data) || 0;
}
