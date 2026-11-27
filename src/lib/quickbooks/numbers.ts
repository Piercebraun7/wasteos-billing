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

/**
 * Before an invoice is approved, makes sure the number it is about to get is
 * not already on an invoice in QuickBooks. If it is, the next number is moved
 * forward to the first one free in both places. Returns an error message, or
 * null when it is safe to approve.
 *
 * When QuickBooks is connected and cannot be checked, approval is refused: a
 * number that might already exist in QuickBooks is never handed out.
 */
export async function reserveInvoiceNumber(supabase: SupabaseClient): Promise<string | null> {
  if (!qboIsConfigured()) return null;
  const { count } = await supabase.from("qbo_connection").select("id", { count: "exact", head: true });
  if (!count) return null;

  const { data: settings, error } = await supabase.from("app_settings").select("next_invoice_number").maybeSingle();
  if (error) return error.message;
  const next = settings?.next_invoice_number == null ? null : Number(settings.next_invoice_number);
  if (next === null) return null; // The approval itself explains that the starting number is not set.

  const qbo = await connect(supabase);
  if ("error" in qbo) return `Not approved: the invoice number could not be checked against QuickBooks. ${qbo.error}`;
  // Checks the number about to be used and the ones just after it, in one question to QuickBooks.
  const window = Array.from({ length: 40 }, (_, i) => `'${next + i}'`).join(", ");
  let found = await qbo.query<{ DocNumber?: string }>(`select DocNumber from Invoice where DocNumber in (${window}) maxresults 1000`);
  if ("error" in found) {
    // If QuickBooks will not take the list form, ask about one number at a time until a free one turns up.
    const used: { DocNumber?: string }[] = [];
    for (let n = next; n < next + 40; n++) {
      const one = await qbo.query<{ DocNumber?: string }>(`select DocNumber from Invoice where DocNumber = '${n}'`);
      if ("error" in one) return `Not approved: the invoice number could not be checked against QuickBooks. ${one.error}`;
      if (one.length === 0) break;
      used.push(...one);
    }
    found = used;
  }

  const free = firstFreeNumber(next, numbersUsed(found));
  if (free >= next + 40) return `Not approved: numbers ${next} to ${next + 39} are all already used in QuickBooks. Set the next invoice number in Settings to one above your highest QuickBooks number.`;
  if (free !== next) {
    const moved = await supabase.from("app_settings").update({ next_invoice_number: free }).eq("singleton", true);
    if (moved.error) return moved.error.message;
  }
  return null;
}
