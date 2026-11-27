import type { SupabaseClient } from "@supabase/supabase-js";
import { todayInPhoenix } from "../billing/dates";
import type { Qbo } from "./client";
import { importOpenInvoices, toImportRow, type QboInvoice } from "./import";

type QboInvoiceState = QboInvoice & { PrivateNote?: string; LinkedTxn?: { TxnId: string; TxnType: string }[] };
type QboPayment = { Id: string; TxnDate: string; PaymentRefNum?: string };

const cents = (n: number | undefined) => Math.round(Number(n ?? 0) * 100);
const chunks = <T,>(list: T[], size: number) => Array.from({ length: Math.ceil(list.length / size) }, (_, i) => list.slice(i * size, (i + 1) * size));

/** How much QuickBooks shows as paid on an invoice: its total less what is still open. */
export function paidInQuickBooks(inv: { TotalAmt: number; Balance: number }): number {
  return Math.max(0, cents(inv.TotalAmt) - cents(inv.Balance));
}

/** The most recent payment linked to an invoice, for its date and check number. */
export function latestPayment(inv: QboInvoiceState, payments: Map<string, QboPayment>): QboPayment | null {
  const linked = (inv.LinkedTxn ?? []).filter((t) => t.TxnType === "Payment").map((t) => payments.get(t.TxnId)).filter((p): p is QboPayment => Boolean(p));
  return linked.sort((a, b) => b.TxnDate.localeCompare(a.TxnDate))[0] ?? null;
}

export type SyncResult = {
  checked: number; brought: number;
  payments: number; paidCents: number;
  removed: number; removedCents: number;
  changed: string[]; voided: string[]; differences: string[]; problems: string[];
};

/** A voided QuickBooks invoice is kept there at zero with a note saying so. */
export function isVoided(inv: { TotalAmt: number; Balance: number; PrivateNote?: string }): boolean {
  return Number(inv.TotalAmt) === 0 && Number(inv.Balance) === 0 && /^voided/i.test((inv.PrivateNote ?? "").trim());
}

/**
 * The full audit. Brings in any invoice newly open in QuickBooks, then compares
 * every invoice linked to QuickBooks with what QuickBooks holds right now:
 * amount, lines, dates, what has been paid (up or down), and whether it still
 * exists. Invoices that came from QuickBooks are changed to match. Invoices
 * issued here are never edited: their payments follow QuickBooks, and any
 * other difference is reported. Then each property's total is compared with
 * its QuickBooks customer balance. Safe to run any number of times.
 */
export async function syncFromQuickBooks(supabase: SupabaseClient, qbo: Qbo): Promise<SyncResult | { error: string }> {
  const result: SyncResult = { checked: 0, brought: 0, payments: 0, paidCents: 0, removed: 0, removedCents: 0, changed: [], voided: [], differences: [], problems: [] };

  const imported = await importOpenInvoices(supabase, qbo);
  if ("error" in imported) return imported;
  result.brought = imported.added;
  result.problems.push(...imported.problems);

  const { data: linked, error } = await supabase
    .from("invoices")
    .select("id, account_id, invoice_number, qbo_invoice_id")
    .in("status", ["approved", "sent", "partially_paid", "paid"])
    .not("qbo_invoice_id", "is", null);
  if (error) return { error: error.message };
  const rows = (linked ?? []) as { id: string; account_id: string; invoice_number: number; qbo_invoice_id: string }[];
  result.checked = rows.length;

  const states = new Map<string, QboInvoiceState>();
  for (const group of chunks(rows, 40)) {
    const ids = group.map((r) => `'${r.qbo_invoice_id.replace(/[^0-9A-Za-z-]/g, "")}'`).join(", ");
    const found = await qbo.query<QboInvoiceState>(`select * from Invoice where Id in (${ids}) maxresults 1000`);
    if ("error" in found) return found;
    for (const f of found) states.set(f.Id, f);
  }
  const paymentIds = [...new Set([...states.values()].flatMap((s) => (s.LinkedTxn ?? []).filter((t) => t.TxnType === "Payment").map((t) => t.TxnId)))];
  const payments = new Map<string, QboPayment>();
  for (const group of chunks(paymentIds, 40)) {
    const ids = group.map((id) => `'${id.replace(/[^0-9A-Za-z-]/g, "")}'`).join(", ");
    const found = await qbo.query<QboPayment>(`select * from Payment where Id in (${ids}) maxresults 1000`);
    if ("error" in found) return found;
    for (const f of found) payments.set(f.Id, f);
  }

  for (const r of rows) {
    const state = states.get(r.qbo_invoice_id);
    const gone = !state || isVoided(state);
    const row = state && !gone ? toImportRow(state, r.account_id) : null;
    const last = state && !gone ? latestPayment(state, payments) : null;
    const { data, error: failed } = await supabase.rpc("audit_qbo_invoice", {
      p: {
        qbo_id: r.qbo_invoice_id, exists: Boolean(state), voided: Boolean(state && isVoided(state)),
        total_cents: row?.total_cents ?? 0, open_cents: row?.open_cents ?? 0,
        invoice_date: row?.invoice_date ?? "", due_date: row?.due_date ?? "", lines: row?.lines ?? [],
        payment_date: last?.TxnDate ?? "", payment_reference: last?.PaymentRefNum ?? "", payment_id: last?.Id ?? "",
      },
    });
    if (failed) { result.problems.push(`Invoice ${r.invoice_number}: ${failed.message}`); continue; }
    const outcome = String(data ?? "unchanged");
    const [kind, detail, amount] = outcome.split(":");
    const count = (cents: number) => {
      if (cents > 0) { result.payments += 1; result.paidCents += cents; }
      if (cents < 0) { result.removed += 1; result.removedCents += -cents; }
    };
    if (kind === "paid") count(Number(detail));
    else if (kind === "unpaid") count(-Number(detail));
    else if (kind === "voided") result.voided.push(String(r.invoice_number));
    else if (kind === "differs") result.differences.push(`Invoice ${r.invoice_number}: ${outcome.slice("differs:".length)}`);
    else if (kind === "changed") {
      count(Number(amount ?? 0));
      const what = detail.split(",").filter((w) => w !== "paid" && w !== "unpaid");
      if (what.length) result.changed.push(`${r.invoice_number} (${what.join(", ")})`);
    }
  }

  // Last, each property's total against its QuickBooks customer balance. A gap here is usually
  // a payment or credit sitting unapplied on the customer in QuickBooks, or an invoice not yet posted.
  const [accounts, balances] = await Promise.all([
    supabase.from("billing_accounts").select("id, qbo_customer_id, property:properties(name)").eq("status", "active").not("qbo_customer_id", "is", null),
    supabase.from("account_overview").select("account_id, balance_cents"),
  ]);
  const accountRows = (accounts.data ?? []) as unknown as { id: string; qbo_customer_id: string; property: { name: string } }[];
  const here = new Map((balances.data ?? []).map((b) => [b.account_id as string, Number(b.balance_cents)]));
  for (const group of chunks(accountRows, 40)) {
    const ids = group.map((a) => `'${a.qbo_customer_id.replace(/[^0-9A-Za-z-]/g, "")}'`).join(", ");
    const found = await qbo.query<{ Id: string; Balance?: number }>(`select Id, Balance from Customer where Id in (${ids}) maxresults 1000`);
    if ("error" in found) { result.problems.push(`Customer balances could not be compared: ${found.error}`); break; }
    for (const a of group) {
      const theirs = found.find((c) => c.Id === a.qbo_customer_id);
      if (!theirs) continue;
      const qb = cents(theirs.Balance);
      const mine = here.get(a.id) ?? 0;
      if (qb !== mine) result.differences.push(`${a.property.name}: QuickBooks shows ${money(qb)} owed, this app shows ${money(mine)}. Usually a payment or credit not yet applied to an invoice in QuickBooks, or an invoice approved here that has not posted.`);
    }
  }

  const note = syncNote(result);
  await supabase.from("qbo_connection").update({ last_synced_at: new Date().toISOString(), last_sync_note: note }).eq("singleton", true);
  await supabase.from("qbo_sync_log").insert({ record_table: "invoices", direction: "pull", status: result.problems.length ? "failed" : "ok", error_text: note });
  return result;
}

const money = (c: number) => `${c < 0 ? "-" : ""}$${(Math.abs(c) / 100).toLocaleString("en-US", { minimumFractionDigits: 2 })}`;

/** What an audit found, one finding per line. */
export function syncNote(r: SyncResult): string {
  const quiet = !r.payments && !r.removed && !r.changed.length && !r.voided.length && !r.brought && !r.differences.length && !r.problems.length;
  return [
    quiet ? `Checked ${r.checked} invoice${r.checked === 1 ? "" : "s"} against QuickBooks. Everything matches.` : `Checked ${r.checked} invoice${r.checked === 1 ? "" : "s"} against QuickBooks.`,
    r.payments ? `${r.payments} payment${r.payments === 1 ? "" : "s"} recorded, ${money(r.paidCents)} in total.` : "",
    r.removed ? `${r.removed} payment${r.removed === 1 ? "" : "s"} taken back off, ${money(r.removedCents)} in total, because QuickBooks no longer shows ${r.removed === 1 ? "it" : "them"} on the invoice.` : "",
    r.changed.length ? `Updated to match QuickBooks: invoice ${r.changed.join(", ")}.` : "",
    r.voided.length ? `Voided here because voided or deleted in QuickBooks: invoice ${r.voided.join(", ")}.` : "",
    r.brought ? `${r.brought} new QuickBooks invoice${r.brought === 1 ? "" : "s"} brought in.` : "",
    ...r.differences.map((d) => `Needs a look: ${d}`),
    ...r.problems.map((p) => `Problem: ${p}`),
  ].filter(Boolean).join("\n");
}
