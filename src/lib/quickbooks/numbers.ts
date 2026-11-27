import type { SupabaseClient } from "@supabase/supabase-js";
import { connect, qboIsConfigured } from "./client";

/** The first number at or after `start` that is not already used. Pure, so it can be tested. */
export function firstFreeNumber(start: number, taken: Set<number>): number {
  let n = Math.max(1, Math.floor(start));
  while (taken.has(n)) n++;
  return n;
}

/** Every plain invoice number in a list of QuickBooks invoices. Numbers with letters are ignored: the app never issues those. */
export function numbersUsed(invoices: { DocNumber?: string | null }[]): Set<number> {
  return new Set(invoices.map((i) => (i.DocNumber ?? "").trim()).filter((d) => /^\d+$/.test(d)).map(Number));
}

/** The highest plain invoice number in a list of QuickBooks invoices, or 0 when there is none. */
export function highestNumber(invoices: { DocNumber?: string | null }[]): number {
  return Math.max(0, ...numbersUsed(invoices));
}

/** The highest invoice number in QuickBooks right now, read from its most recent invoices. */
export async function quickBooksHighest(qbo: { query<T>(sql: string): Promise<T[] | { error: string }> }): Promise<number | { error: string }> {
  // The highest number is on one of the most recent invoices, whether sorted by when it was made or by its date.
  const [byCreated, byDate] = await Promise.all([
    qbo.query<{ DocNumber?: string }>("select DocNumber from Invoice orderby MetaData.CreateTime desc maxresults 200"),
    qbo.query<{ DocNumber?: string }>("select DocNumber from Invoice orderby TxnDate desc maxresults 200"),
  ]);
  if ("error" in byCreated) return byCreated;
  if ("error" in byDate) return byDate;
  return highestNumber([...byCreated, ...byDate]);
}

/**
 * Before an invoice is approved, sets the number it will get to the one after
 * the highest invoice number in QuickBooks, so the two systems share a single
 * sequence and nobody has to set or adjust a starting number. It then makes
 * sure that number is free, and moves forward if it is not. Returns an error
 * message, or null when it is safe to approve.
 *
 * When QuickBooks is connected and cannot be read, approval is refused: a
 * number that might already exist in QuickBooks is never handed out.
 */
export async function reserveInvoiceNumber(supabase: SupabaseClient): Promise<string | null> {
  if (!qboIsConfigured()) return null;
  const { count } = await supabase.from("qbo_connection").select("id", { count: "exact", head: true });
  if (!count) return null;

  const qbo = await connect(supabase);
  const blocked = (why: string) => `Not approved: the invoice number could not be checked against QuickBooks. ${why}`;
  if ("error" in qbo) return blocked(qbo.error);

  const highest = await quickBooksHighest(qbo);
  if (typeof highest !== "number") return blocked(highest.error);
  let next = highest + 1;

  // Belt and braces: confirm that number, and the few after it, really are free.
  const used: { DocNumber?: string }[] = [];
  for (let n = next; n < next + 20; n++) {
    const one = await qbo.query<{ DocNumber?: string }>(`select DocNumber from Invoice where DocNumber = '${n}'`);
    if ("error" in one) return blocked(one.error);
    if (one.length === 0) break;
    used.push(...one);
  }
  next = firstFreeNumber(next, numbersUsed(used));

  const { data: settings, error } = await supabase.from("app_settings").select("next_invoice_number").maybeSingle();
  if (error) return error.message;
  if (Number(settings?.next_invoice_number ?? 0) !== next) {
    const moved = await supabase.from("app_settings").update({ next_invoice_number: next }).eq("singleton", true);
    if (moved.error) return moved.error.message;
  }
  return null;
}
