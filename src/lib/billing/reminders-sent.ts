import type { SupabaseClient } from "@supabase/supabase-js";
import { todayInPhoenix } from "./dates";

/**
 * Which invoices have had a reminder emailed, and when the latest one went
 * (Phoenix date). A notice marked "Not needed" is not a reminder and is left out.
 */
export async function remindersSent(supabase: SupabaseClient, accountId?: string): Promise<{ byInvoice: Map<string, string>; byAccount: Map<string, string> }> {
  let query = supabase.from("email_sends").select("invoice_id, account_id, sent_at, recipients").eq("kind", "reminder").not("sent_at", "is", null);
  if (accountId) query = query.eq("account_id", accountId);
  const { data } = await query;
  const byInvoice = new Map<string, string>();
  const byAccount = new Map<string, string>();
  for (const r of data ?? []) {
    if (!(r.recipients as string[] | null)?.length) continue;
    const day = todayInPhoenix(new Date(r.sent_at as string));
    if (r.invoice_id && day > (byInvoice.get(r.invoice_id as string) ?? "")) byInvoice.set(r.invoice_id as string, day);
    if (r.account_id && day > (byAccount.get(r.account_id as string) ?? "")) byAccount.set(r.account_id as string, day);
  }
  return { byInvoice, byAccount };
}
