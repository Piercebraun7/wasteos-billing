import type { SupabaseClient } from "@supabase/supabase-js";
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
  /** How many linked invoices were proved equal to QuickBooks after the audit, to the cent. */
  proved: number;
  changed: string[]; voided: string[]; differences: string[]; problems: string[];
};

const emptyResult = (): SyncResult => ({ checked: 0, brought: 0, payments: 0, paidCents: 0, removed: 0, removedCents: 0, proved: 0, changed: [], voided: [], differences: [], problems: [] });

/** A voided QuickBooks invoice is kept there at zero with a note saying so. */
export function isVoided(inv: { TotalAmt: number; Balance: number; PrivateNote?: string }): boolean {
  return Number(inv.TotalAmt) === 0 && Number(inv.Balance) === 0 && /^voided/i.test((inv.PrivateNote ?? "").trim());
}

type LinkedRow = { id: string; account_id: string; invoice_number: number; qbo_invoice_id: string };
export type ProofRow = { invoice_number: number; origin: string; status: string; total_cents: number; paid_cents: number; credited_cents: number };

/**
 * The proof for one invoice: after the audit, does what this app holds equal
 * what QuickBooks holds, to the cent? Returns null when it does, or a sentence
 * saying exactly what differs. Pure, so every case is tested.
 */
export function proveInvoice(app: ProofRow, qb: { TotalAmt: number; Balance: number; PrivateNote?: string } | undefined): string | null {
  const n = app.invoice_number;
  const liveInQb = Boolean(qb && !isVoided(qb));
  const openHere = app.status === "void" ? 0 : app.total_cents - app.paid_cents - app.credited_cents;
  if (!liveInQb) {
    if (app.status === "void") return null;
    return `Invoice ${n} is voided or deleted in QuickBooks but still ${money(openHere)} open here.`;
  }
  const total = cents(qb!.TotalAmt);
  const open = cents(qb!.Balance);
  if (app.status === "void") return open === 0 && total === 0 ? null : `Invoice ${n} is void here but QuickBooks still has it at ${money(total)}, with ${money(open)} open.`;
  if (total !== app.total_cents) return `Invoice ${n} totals ${money(total)} in QuickBooks and ${money(app.total_cents)} here.`;
  if (open !== openHere) return `Invoice ${n} has ${money(open)} open in QuickBooks and ${money(openHere)} open here.`;
  return null;
}

/** Reads the current QuickBooks state of the given invoices, and the payments linked to them. */
async function readQuickBooks(qbo: Qbo, rows: LinkedRow[]): Promise<{ states: Map<string, QboInvoiceState>; payments: Map<string, QboPayment> } | { error: string }> {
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
  return { states, payments };
}

/**
 * Audits the given invoices against QuickBooks and then proves the result.
 * Step 1: read each invoice fresh from QuickBooks. Step 2: bring this app into
 * line (payments up or down, voids, and for QuickBooks-made invoices amount,
 * lines and dates). Step 3: read this app back and compare every invoice with
 * QuickBooks to the cent. Anything that still differs is a problem, by name.
 */
export async function auditInvoices(supabase: SupabaseClient, qbo: Qbo, rows: LinkedRow[], result: SyncResult): Promise<{ error: string } | null> {
  result.checked += rows.length;
  if (rows.length === 0) return null;
  const read = await readQuickBooks(qbo, rows);
  if ("error" in read) return read;
  const { states, payments } = read;

  const reported = new Set<number>();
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
    if (failed) { result.problems.push(`Invoice ${r.invoice_number}: ${failed.message}`); reported.add(r.invoice_number); continue; }
    const outcome = String(data ?? "unchanged");
    const [kind, detail, amount] = outcome.split(":");
    const count = (cents: number) => {
      if (cents > 0) { result.payments += 1; result.paidCents += cents; }
      if (cents < 0) { result.removed += 1; result.removedCents += -cents; }
    };
    if (kind === "paid") count(Number(detail));
    else if (kind === "unpaid") count(-Number(detail));
    else if (kind === "voided") result.voided.push(String(r.invoice_number));
    else if (kind === "differs") { result.differences.push(`Invoice ${r.invoice_number}: ${outcome.slice("differs:".length)}`); reported.add(r.invoice_number); }
    else if (kind === "changed") {
      count(Number(amount ?? 0));
      const what = detail.split(",").filter((w) => w !== "paid" && w !== "unpaid");
      if (what.length) result.changed.push(`${r.invoice_number} (${what.join(", ")})`);
    }
  }

  // The proof: read this app back, and compare each invoice with QuickBooks to the cent.
  const ids = rows.map((r) => r.id);
  const [after, applied, credited] = await Promise.all([
    supabase.from("invoices").select("id, invoice_number, origin, status, total_cents, qbo_invoice_id").in("id", ids),
    supabase.from("payment_applications").select("invoice_id, amount_cents").in("invoice_id", ids),
    supabase.from("credit_memos").select("invoice_id, amount_cents").in("invoice_id", ids),
  ]);
  const unreadable = after.error ?? applied.error ?? credited.error;
  if (unreadable) return { error: `The audit ran, but its result could not be read back to prove it: ${unreadable.message}` };
  const sum = (list: { invoice_id: string | null; amount_cents: number }[] | null, id: string) => (list ?? []).filter((x) => x.invoice_id === id).reduce((t, x) => t + Number(x.amount_cents), 0);
  for (const inv of after.data ?? []) {
    const problem = proveInvoice(
      { invoice_number: Number(inv.invoice_number), origin: inv.origin as string, status: inv.status as string, total_cents: Number(inv.total_cents), paid_cents: sum(applied.data, inv.id as string), credited_cents: sum(credited.data, inv.id as string) },
      states.get(inv.qbo_invoice_id as string),
    );
    if (!problem) result.proved += 1;
    else if (!reported.has(Number(inv.invoice_number))) result.problems.push(`Not matching after the audit: ${problem}`);
  }
  if ((after.data ?? []).length !== rows.length) result.problems.push(`${rows.length - (after.data ?? []).length} invoice(s) could not be read back to prove the audit.`);
  return null;
}

/** Each property's total here against its QuickBooks customer balance. Returns one sentence per property that differs. */
export async function compareBalances(supabase: SupabaseClient, qbo: Qbo, onlyAccountIds?: string[]): Promise<{ differences: string[] } | { error: string }> {
  let accountsQuery = supabase.from("billing_accounts").select("id, qbo_customer_id, property:properties(name)").not("qbo_customer_id", "is", null);
  accountsQuery = onlyAccountIds ? accountsQuery.in("id", onlyAccountIds) : accountsQuery.eq("status", "active");
  const [accounts, balances] = await Promise.all([accountsQuery, supabase.from("account_overview").select("account_id, balance_cents")]);
  if (accounts.error || balances.error) return { error: (accounts.error ?? balances.error)!.message };
  const accountRows = (accounts.data ?? []) as unknown as { id: string; qbo_customer_id: string; property: { name: string } }[];
  const here = new Map((balances.data ?? []).map((b) => [b.account_id as string, Number(b.balance_cents)]));
  const differences: string[] = [];
  for (const group of chunks(accountRows, 40)) {
    const ids = group.map((a) => `'${a.qbo_customer_id.replace(/[^0-9A-Za-z-]/g, "")}'`).join(", ");
    const found = await qbo.query<{ Id: string; Balance?: number }>(`select Id, Balance from Customer where Id in (${ids}) maxresults 1000`);
    if ("error" in found) return { error: `Customer balances could not be compared: ${found.error}` };
    for (const a of group) {
      const theirs = found.find((c) => c.Id === a.qbo_customer_id);
      if (!theirs) { differences.push(`${a.property.name}: its QuickBooks customer could not be found.`); continue; }
      const qb = cents(theirs.Balance);
      const mine = here.get(a.id) ?? 0;
      if (qb !== mine) differences.push(`${a.property.name}: QuickBooks shows ${money(qb)} owed in total, this app shows ${money(mine)}. Usually a payment or credit not yet applied to an invoice in QuickBooks, or an invoice approved here that has not posted.`);
    }
  }
  return { differences };
}

/**
 * The full audit. Brings in any invoice newly open in QuickBooks, then audits
 * and proves every invoice linked to QuickBooks (see auditInvoices), then
 * compares each property's total with its QuickBooks customer balance.
 * Invoices that came from QuickBooks are changed to match. Invoices issued
 * here are never edited: their payments follow QuickBooks, and any other
 * difference is reported. Safe to run any number of times. Every run, pass or
 * fail, leaves a report.
 */
export async function syncFromQuickBooks(supabase: SupabaseClient, qbo: Qbo): Promise<SyncResult | { error: string }> {
  const result = emptyResult();
  const fail = async (error: string) => {
    const note = `The audit could not finish, so nothing here should be trusted as checked: ${error}`;
    await supabase.from("qbo_connection").update({ last_sync_note: note }).eq("singleton", true);
    await supabase.from("qbo_sync_log").insert({ record_table: "invoices", direction: "pull", status: "failed", error_text: note });
    await supabase.rpc("log_audit_report", { p_note: note });
    return { error };
  };

  const imported = await importOpenInvoices(supabase, qbo);
  if ("error" in imported) return fail(imported.error);
  result.brought = imported.added;
  result.problems.push(...imported.problems);
  if (imported.skipped.length) result.differences.push(`Open in QuickBooks under a customer that is not linked to a property here, so not counted: ${imported.skipped.join("; ")}.`);

  // Every invoice linked to QuickBooks, including ones already paid, so a payment taken back off is caught too.
  const { data: linked, error } = await supabase
    .from("invoices")
    .select("id, account_id, invoice_number, qbo_invoice_id")
    .in("status", ["approved", "sent", "partially_paid", "paid"])
    .not("qbo_invoice_id", "is", null);
  if (error) return fail(error.message);
  const audited = await auditInvoices(supabase, qbo, (linked ?? []) as LinkedRow[], result);
  if (audited) return fail(audited.error);

  // Invoices approved here that never reached QuickBooks cannot be checked for payment there.
  const { data: unposted } = await supabase.from("invoices").select("invoice_number").in("status", ["approved", "sent", "partially_paid"]).is("qbo_invoice_id", null);
  if (unposted?.length) result.differences.push(`Not in QuickBooks yet, so payment cannot be checked: invoice ${unposted.map((u) => u.invoice_number).join(", ")}. Post from Settings, QuickBooks.`);

  const balances = await compareBalances(supabase, qbo);
  if ("error" in balances) result.problems.push(balances.error);
  else result.differences.push(...balances.differences);

  const note = syncNote(result);
  await supabase.from("qbo_connection").update({ last_synced_at: new Date().toISOString(), last_sync_note: note }).eq("singleton", true);
  await supabase.from("qbo_sync_log").insert({ record_table: "invoices", direction: "pull", status: result.problems.length ? "failed" : "ok", error_text: note });
  await supabase.rpc("log_audit_report", { p_note: note });
  return result;
}

const money = (c: number) => `${c < 0 ? "-" : ""}$${(Math.abs(c) / 100).toLocaleString("en-US", { minimumFractionDigits: 2 })}`;

/** What an audit found, one finding per line. */
export function syncNote(r: SyncResult): string {
  const quiet = !r.payments && !r.removed && !r.changed.length && !r.voided.length && !r.brought && !r.differences.length && !r.problems.length;
  return [
    quiet ? `Checked ${r.checked} invoice${r.checked === 1 ? "" : "s"} against QuickBooks. Everything matches.` : `Checked ${r.checked} invoice${r.checked === 1 ? "" : "s"} against QuickBooks.`,
    quiet ? "" : `Proof: ${r.proved} of ${r.checked} now match QuickBooks to the cent.`,
    r.payments ? `${r.payments} payment${r.payments === 1 ? "" : "s"} recorded, ${money(r.paidCents)} in total.` : "",
    r.removed ? `${r.removed} payment${r.removed === 1 ? "" : "s"} taken back off, ${money(r.removedCents)} in total, because QuickBooks no longer shows ${r.removed === 1 ? "it" : "them"} on the invoice.` : "",
    r.changed.length ? `Updated to match QuickBooks: invoice ${r.changed.join(", ")}.` : "",
    r.voided.length ? `Voided here because voided or deleted in QuickBooks: invoice ${r.voided.join(", ")}.` : "",
    r.brought ? `${r.brought} new QuickBooks invoice${r.brought === 1 ? "" : "s"} brought in.` : "",
    ...r.differences.map((d) => `Needs a look: ${d}`),
    ...r.problems.map((p) => `Problem: ${p}`),
  ].filter(Boolean).join("\n");
}
