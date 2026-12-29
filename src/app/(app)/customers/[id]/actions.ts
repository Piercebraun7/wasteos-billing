"use server";

import { revalidatePath } from "next/cache";
import { redirect } from "next/navigation";
import { requireAdmin } from "@/lib/auth";
import { todayInPhoenix } from "@/lib/billing/dates";
import { formatCents, parseDollarsToCents } from "@/lib/money";

const text = (fd: FormData, key: string) => String(fd.get(key) ?? "").trim();
const ID = /^[0-9a-f-]{36}$/i;

/**
 * Adds a credit to a property's account. "open": off its open invoices, oldest
 * first. An invoice id: off that invoice. "next": held, and taken off the next
 * monthly invoice (or this month's draft, if it has already been made).
 */
export async function addAccountCredit(fd: FormData) {
  const { supabase } = await requireAdmin();
  const accountId = text(fd, "account_id");
  if (!ID.test(accountId)) redirect("/customers");
  const done = (kind: "saved" | "error", message: string): never => {
    revalidatePath(`/customers/${accountId}`);
    revalidatePath("/customers");
    revalidatePath("/invoices");
    redirect(`/customers/${accountId}?${kind}=${encodeURIComponent(message)}${kind === "error" ? "#credit" : ""}`);
  };
  const amount = parseDollarsToCents(text(fd, "amount"));
  const reason = text(fd, "reason");
  const applyTo = text(fd, "apply_to");
  if (amount === null || amount <= 0) return done("error", "Enter the credit amount, for example 50.00.");
  if (!reason) return done("error", "Enter the reason for the credit. It is kept on file and shown on the customer's statement.");
  const books = " Enter the same credit in QuickBooks so the books match.";

  if (applyTo === "open") {
    const { data, error } = await supabase.rpc("issue_account_credit", { p_account_id: accountId, p_amount_cents: amount, p_reason: reason });
    if (error) return done("error", error.message);
    return done("saved", `${formatCents(amount)} credit applied across ${data} open invoice${data === 1 ? "" : "s"}, oldest first.${books}`);
  }

  if (ID.test(applyTo)) {
    const { error } = await supabase.rpc("issue_credit_memo", { p_account_id: accountId, p_invoice_id: applyTo, p_amount_cents: amount, p_reason: reason });
    if (error) return done("error", error.message);
    return done("saved", `${formatCents(amount)} credit applied to that invoice.${books}`);
  }

  if (applyTo !== "next") return done("error", "Choose where the credit should go.");
  const today = todayInPhoenix();
  const created = await supabase
    .from("billable_events")
    .insert({ account_id: accountId, event_date: today, event_type: "account_credit", quantity: 1, rate_cents: -amount, description: reason, source_reference: "Account credit", status: "approved" })
    .select("id")
    .single();
  if (created.error) return done("error", created.error.message);

  // This month's monthly draft, if it has already been made, gets the credit straight away.
  const month = `${today.slice(0, 7)}-01`;
  const draft = await supabase.from("invoices").select("id, total_cents").eq("account_id", accountId).eq("service_month", month).eq("kind", "scheduled").eq("status", "draft").limit(1);
  const target = draft.data?.[0];
  if (target && Number(target.total_cents) > amount) {
    const line = await supabase.from("invoice_lines").insert({
      invoice_id: target.id, line_type: "adjustment", description: `Credit: ${reason}`, quantity: 1, unit_price_cents: -amount, amount_cents: -amount,
      billable_event_id: created.data!.id, period_start: today, period_end: today, sort_order: 900,
    });
    if (line.error) return done("error", line.error.message);
    const recalc = await supabase.rpc("recalculate_draft", { p_invoice_id: target.id });
    if (recalc.error) return done("error", recalc.error.message);
    revalidatePath("/review");
    return done("saved", `${formatCents(amount)} credit added to this month's draft invoice. It will show in Review.`);
  }
  return done("saved", `${formatCents(amount)} credit saved. It will come off the next monthly invoice as its own line.`);
}
