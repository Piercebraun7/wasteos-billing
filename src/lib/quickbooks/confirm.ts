import type { SupabaseClient } from "@supabase/supabase-js";
import { connect, qboIsConfigured } from "./client";
import { auditInvoices, compareBalances, type SyncResult } from "./payments";

type ToConfirm = { id: string; account_id: string; invoice_number: number | null; qbo_invoice_id?: string | null };

/**
 * The check made at the moment a reminder or overdue notice is sent. Nothing
 * that tells a customer they owe money leaves unless, in that same click:
 *
 *  1. QuickBooks could be reached.
 *  2. Every invoice named is in QuickBooks.
 *  3. Each was read fresh from QuickBooks and nothing about it had changed
 *     since the page was drawn (no payment, void, or amount change).
 *  4. Each matches QuickBooks to the cent.
 *  5. The property's total owed matches its QuickBooks customer balance, or
 *     the sender has ticked that they checked QuickBooks themselves.
 *
 * Returns null when all of that holds, or the reason nothing was sent.
 */
export async function confirmWithQuickBooks(supabase: SupabaseClient, invoices: ToConfirm[], balanceChecked: boolean): Promise<string | null> {
  if (!qboIsConfigured()) return null; // No QuickBooks on this deployment at all (testing).
  const qbo = await connect(supabase);
  if ("error" in qbo) return `QuickBooks could not be reached to confirm what is owed, so nothing was sent. ${qbo.error}`;

  const unposted = invoices.filter((i) => !i.qbo_invoice_id);
  if (unposted.length) return `Invoice ${unposted.map((i) => i.invoice_number).join(", ")} is not in QuickBooks, so a payment against it cannot be confirmed. Nothing was sent. Post it from Settings, QuickBooks, then try again.`;

  const result: SyncResult = { checked: 0, brought: 0, payments: 0, paidCents: 0, removed: 0, removedCents: 0, proved: 0, changed: [], voided: [], differences: [], problems: [] };
  const failed = await auditInvoices(supabase, qbo, invoices.map((i) => ({ id: i.id, account_id: i.account_id, invoice_number: Number(i.invoice_number), qbo_invoice_id: String(i.qbo_invoice_id) })), result);
  if (failed) return `QuickBooks could not be read to confirm what is owed, so nothing was sent. ${failed.error}`;
  if (result.problems.length || result.differences.length) return `Nothing was sent, because this does not match QuickBooks: ${[...result.problems, ...result.differences].join(" ")}`;
  if (result.payments || result.removed || result.changed.length || result.voided.length) {
    return "Nothing was sent. QuickBooks had changed since this page was opened (a payment, a void, or an amount), and the invoices here have just been updated to match. Look at the notice again: the amounts may be different, or it may no longer be needed.";
  }
  if (result.proved !== invoices.length) return "Nothing was sent, because not every invoice could be proved against QuickBooks.";

  if (!balanceChecked) {
    const balances = await compareBalances(supabase, qbo, [...new Set(invoices.map((i) => i.account_id))]);
    if ("error" in balances) return `Nothing was sent. ${balances.error}`;
    if (balances.differences.length) return `Nothing was sent. ${balances.differences.join(" ")} Fix it in QuickBooks and sync, or tick "I have checked this property in QuickBooks" and send again.`;
  }
  return null;
}
