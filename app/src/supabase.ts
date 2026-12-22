import { createClient, isAuthRetryableFetchError, type SupabaseClient } from '@supabase/supabase-js';

// Values pasted into .env files often carry quotes, spaces or a trailing slash.
const clean = (value: string | undefined) =>
  value?.trim().replace(/^['"]|['"]$/g, '').trim() || undefined;

/** The project URL, e.g. https://abcd1234.supabase.co, without any path. */
export const supabaseUrl = clean(import.meta.env.VITE_SUPABASE_URL)?.replace(/\/+$/, '').replace(/\/(rest|auth)\/v1$/, '');
/** The anon key (eyJ…) or the newer publishable key (sb_publishable_…). Never a secret key. */
const publicKey = clean(import.meta.env.VITE_SUPABASE_ANON_KEY);

/** Why the settings can't work, or null when they look right. */
export const configProblem: string | null = !supabaseUrl || !publicKey
  ? 'Set VITE_SUPABASE_URL and VITE_SUPABASE_ANON_KEY, as described in docs/SETUP.md, then restart or rebuild.'
  : !/^https?:\/\/[^/]+$/.test(supabaseUrl)
    ? `VITE_SUPABASE_URL should look like https://your-project.supabase.co, but it is "${supabaseUrl}".`
    : publicKey.startsWith('sb_secret_')
      ? 'VITE_SUPABASE_ANON_KEY is a secret key. Use the publishable key (sb_publishable_…) or the anon key instead, and rotate that secret key.'
      : null;

/** Null until the Supabase URL and key are set correctly (see docs/SETUP.md). */
export const supabase: SupabaseClient | null =
  configProblem === null ? createClient(supabaseUrl!, publicKey!, { auth: { persistSession: true } }) : null;

let endedMessage: string | undefined;
/** What the sign-in page should say after renewSession gave up, once. */
export function takeEndedMessage(): string | undefined {
  const message = endedMessage;
  endedMessage = undefined;
  return message;
}

/**
 * The server didn't accept the sign-in, though this device still has one (signed out from another
 * device, for example). Renews it; when that's refused too, ends it here, which opens the sign-in page.
 * 'unreachable' means it couldn't be tried.
 */
export async function renewSession(): Promise<'renewed' | 'ended' | 'unreachable'> {
  const { data, error } = await supabase!.auth.refreshSession();
  if (data.session && !error) return 'renewed';
  if (!navigator.onLine || isAuthRetryableFetchError(error)) return 'unreachable';
  endedMessage = 'Your sign-in on this device has ended. Sign in again to carry on.';
  await supabase!.auth.signOut({ scope: 'local' });
  return 'ended';
}
