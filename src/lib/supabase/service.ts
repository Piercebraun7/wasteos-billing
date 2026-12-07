import { createClient, type SupabaseClient } from "@supabase/supabase-js";

/**
 * A database client with full access, for the few server-only jobs that need
 * it: creating a customer's login, emailing a sign-in link, and handing a
 * customer a PDF after their access has been checked. The key lives in a
 * Vercel environment variable. Returns null when it is not set.
 */
export function serviceClient(): SupabaseClient | null {
  const url = process.env.NEXT_PUBLIC_SUPABASE_URL;
  const key = process.env.SUPABASE_SECRET_KEY;
  if (!url || !key) return null;
  return createClient(url, key, { auth: { persistSession: false, autoRefreshToken: false } });
}
