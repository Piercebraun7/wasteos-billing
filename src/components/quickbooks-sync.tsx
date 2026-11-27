import type { SupabaseClient } from "@supabase/supabase-js";
import { checkNow } from "@/app/(app)/quickbooks/actions";
import { SubmitButton } from "@/components/submit-button";

/** A small "Sync QuickBooks" button for the top right of the Settings pages. Shown only once QuickBooks is connected. */
export async function QuickBooksSync({ supabase }: { supabase: SupabaseClient }) {
  if (!process.env.QBO_CLIENT_ID || !process.env.QBO_CLIENT_SECRET) return null;
  const { data } = await supabase.from("qbo_connection").select("last_synced_at").maybeSingle();
  if (!data) return null;
  const last = data.last_synced_at
    ? new Date(data.last_synced_at as string).toLocaleString("en-US", { timeZone: "America/Phoenix", month: "short", day: "numeric", hour: "numeric", minute: "2-digit" })
    : null;
  return (
    <form action={checkNow} className="flex items-center gap-3">
      <span className="text-right text-xs leading-tight text-mute">
        <span className="block font-medium text-ink">QuickBooks sync</span>
        {last ? `Last synced ${last}` : "Not synced yet"}
      </span>
      <SubmitButton className="flex h-10 items-center gap-2 rounded-full border border-line bg-white px-4 text-sm font-medium text-ink shadow-[0_1px_2px_rgb(16_24_40/0.04)] transition hover:bg-slate-50">
        <svg viewBox="0 0 24 24" className="size-4" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" aria-hidden>
          <path d="M20 11a8 8 0 0 0-14.3-4.9L4 8M4 4v4h4M4 13a8 8 0 0 0 14.3 4.9L20 16M20 20v-4h-4" />
        </svg>
        Sync now
      </SubmitButton>
    </form>
  );
}
