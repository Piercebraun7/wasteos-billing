import type { SupabaseClient } from "@supabase/supabase-js";
import { formatCents } from "../money";
import { feesToDraft, type FeeTerms } from "./late-fees";

type Inv = { id: string; account_id: string; invoice_number: number | null; status: string; kind: string; service_month: string; due_date: string; total_cents: number; late_fee_for: string | null; late_fee_period: number | null };
type FeeLine = { invoice_id: string; related_invoice_id: string | null; late_fee_period: number | null; amount_cents: number };

export type LateFeeRun = { created: number; waiting: number; problems: string[] };

/**
 * Adds the late fees that have fallen due as lines on each property's next
 * invoice: the draft already waiting in Review. A fee is never its own invoice
 * and never sent on its own. A property with no draft waiting keeps its fee
 * until the next one is made. Nothing is charged until that draft is approved.
 * Safe to run any number of times. A property is only charged if its contract
 * carries late fee terms.
 */
export async function draftLateFees(supabase: SupabaseClient, today: string): Promise<LateFeeRun> {
  const result: LateFeeRun = { created: 0, waiting: 0, problems: [] };
  const [invoices, applications, credits, feeLines, accounts, waivers] = await Promise.all([
    supabase.from("invoices").select("id, account_id, invoice_number, status, kind, service_month, due_date, total_cents, late_fee_for, late_fee_period"),
    supabase.from("payment_applications").select("invoice_id, amount_cents"),
    supabase.from("credit_memos").select("invoice_id, amount_cents"),
    supabase.from("invoice_lines").select("invoice_id, related_invoice_id, late_fee_period, amount_cents").eq("line_type", "late_fee"),
    supabase.from("billing_accounts").select("id, contracts(status, created_at, late_fee_template:late_fee_templates(*))").eq("status", "active"),
    supabase.from("late_fee_waivers").select("invoice_id, period"),
  ]);
  const failed = invoices.error ?? applications.error ?? credits.error ?? feeLines.error ?? accounts.error ?? waivers.error;
  if (failed) return { created: 0, waiting: 0, problems: [failed.message] };

  const all = (invoices.data ?? []) as Inv[];
  const byId = new Map(all.map((i) => [i.id, i]));
  const reduced = new Map<string, number>();
  for (const r of [...(applications.data ?? []), ...(credits.data ?? [])]) if (r.invoice_id) reduced.set(r.invoice_id, (reduced.get(r.invoice_id) ?? 0) + Number(r.amount_cents));
  const openOf = (i: Inv) => Math.max(0, Number(i.total_cents) - (reduced.get(i.id) ?? 0));
  const lines = ((feeLines.data ?? []) as FeeLine[]).map((l) => ({ ...l, amount_cents: Number(l.amount_cents) }));
  // Fee lines with no period came in from QuickBooks on the late invoice itself: periods already charged there.
  const fromQuickBooks = new Map<string, number>();
  for (const l of lines) if (l.late_fee_period === null) fromQuickBooks.set(l.invoice_id, (fromQuickBooks.get(l.invoice_id) ?? 0) + 1);
  // Fee lines made here sit on a later invoice. One on a voided invoice no longer counts, so that fee is charged again.
  const carried = lines.filter((l) => l.late_fee_period !== null && byId.get(l.invoice_id) && byId.get(l.invoice_id)!.status !== "void");

  type Acct = { id: string; contracts: { status: string; created_at: string; late_fee_template: FeeTerms | null }[] };
  const termsFor = new Map<string, FeeTerms>();
  for (const a of (accounts.data ?? []) as unknown as Acct[]) {
    const withTerms = a.contracts.filter((c) => c.late_fee_template && c.status !== "ended").sort((x, y) => x.created_at.localeCompare(y.created_at))[0];
    if (withTerms?.late_fee_template) termsFor.set(a.id, withTerms.late_fee_template);
  }

  // The invoice a property's fees ride on: its earliest draft, the monthly one before any one-off.
  const carrierFor = (accountId: string) =>
    all
      .filter((i) => i.account_id === accountId && i.status === "draft" && !i.late_fee_for)
      .sort((a, b) => Number(a.kind !== "scheduled") - Number(b.kind !== "scheduled") || a.service_month.localeCompare(b.service_month))[0];

  const touched = new Set<string>();
  for (const inv of all) {
    // Fees are charged on real invoices that have been sent, never on a fee itself.
    if (inv.late_fee_for || !["sent", "partially_paid"].includes(inv.status)) continue;
    const terms = termsFor.get(inv.account_id);
    if (!terms) continue;
    // Without compounding, fees this invoice carries for earlier invoices are not themselves charged a fee.
    const feesOnIt = terms.compounding ? 0 : carried.filter((l) => l.invoice_id === inv.id).reduce((s, l) => s + l.amount_cents, 0);
    const open = Math.max(0, openOf(inv) - feesOnIt);
    if (open <= 0) continue;
    // Every fee ever made for this invoice counts as a period used, including one that was waived, so a waived fee never comes back.
    const oldStyle = all.filter((f) => f.late_fee_for === inv.id);
    const mine = carried.filter((l) => l.related_invoice_id === inv.id);
    const waived = (waivers.data ?? []).filter((w) => w.invoice_id === inv.id).map((w) => Number(w.period));
    const alreadyCharged = Math.max(fromQuickBooks.get(inv.id) ?? 0, ...oldStyle.map((f) => f.late_fee_period ?? 0), ...mine.map((l) => l.late_fee_period ?? 0), ...waived);
    const unpaidFeesCents =
      oldStyle.filter((f) => f.status !== "void").reduce((s, f) => s + (f.status === "draft" ? Number(f.total_cents) : openOf(f)), 0) +
      mine.reduce((s, l) => {
        const on = byId.get(l.invoice_id)!;
        return s + (on.status === "draft" ? l.amount_cents : Math.min(l.amount_cents, openOf(on)));
      }, 0);
    const due = feesToDraft({ dueDate: inv.due_date, openCents: open, alreadyCharged, unpaidFeesCents }, terms, today);
    if (due.length === 0) continue;
    const carrier = carrierFor(inv.account_id);
    if (!carrier) { result.waiting += due.length; continue; }

    const last = await supabase.from("invoice_lines").select("sort_order").eq("invoice_id", carrier.id).order("sort_order", { ascending: false }).limit(1);
    if (last.error) { result.problems.push(`Invoice ${inv.invoice_number}: ${last.error.message}`); continue; }
    const percent = `${terms.percent_bps / 100}%`;
    const { error } = await supabase.from("invoice_lines").insert(
      due.map((fee, n) => ({
        invoice_id: carrier.id,
        line_type: "late_fee",
        description: `Late fee on invoice ${inv.invoice_number}, ${percent} of ${formatCents(fee.baseCents)} unpaid`,
        quantity: 1,
        unit_price_cents: fee.amountCents,
        amount_cents: fee.amountCents,
        related_invoice_id: inv.id,
        late_fee_period: fee.period,
        period_start: fee.feeDate,
        period_end: fee.feeDate,
        sort_order: Number(last.data?.[0]?.sort_order ?? -1) + 1 + n,
      })),
    );
    if (error) { result.problems.push(`Invoice ${inv.invoice_number}: ${error.message}`); continue; }
    touched.add(carrier.id);
    result.created += due.length;
  }
  for (const id of touched) {
    const recalc = await supabase.rpc("recalculate_draft", { p_invoice_id: id });
    if (recalc.error) result.problems.push(`A draft's total could not be updated after a late fee was added: ${recalc.error.message}`);
  }
  return result;
}
