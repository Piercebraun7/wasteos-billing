import type { SupabaseClient } from "@supabase/supabase-js";

export type OpenInvoice = {
  id: string; account_id: string; invoice_number: number; invoice_date: string; due_date: string;
  total_cents: number; qbo_invoice_id: string | null; late_fee_for: string | null;
  lines: { description: string; quantity: number; unit_price_cents: number; amount_cents: number; sort_order: number }[];
  receivedCents: number; openCents: number;
};

/** Every invoice a property has been sent that still has something open on it, oldest first, with its lines. */
export async function loadOpenInvoices(supabase: SupabaseClient, accountId: string): Promise<OpenInvoice[] | { error: string }> {
  const { data, error } = await supabase
    .from("invoices")
    .select("id, account_id, invoice_number, invoice_date, due_date, total_cents, qbo_invoice_id, late_fee_for, lines:invoice_lines!invoice_lines_invoice_id_fkey(description, quantity, unit_price_cents, amount_cents, sort_order)")
    .eq("account_id", accountId)
    .in("status", ["sent", "partially_paid"])
    .order("invoice_date");
  if (error) return { error: error.message };
  const ids = (data ?? []).map((d) => d.id as string);
  if (ids.length === 0) return [];
  const [applied, credited] = await Promise.all([
    supabase.from("payment_applications").select("invoice_id, amount_cents").in("invoice_id", ids),
    supabase.from("credit_memos").select("invoice_id, amount_cents").in("invoice_id", ids),
  ]);
  if (applied.error || credited.error) return { error: (applied.error ?? credited.error)!.message };
  const reduced = new Map<string, number>();
  for (const r of [...(applied.data ?? []), ...(credited.data ?? [])]) if (r.invoice_id) reduced.set(r.invoice_id, (reduced.get(r.invoice_id) ?? 0) + Number(r.amount_cents));
  return (data ?? [])
    .map((d) => {
      const received = reduced.get(d.id as string) ?? 0;
      const lines = [...((d.lines ?? []) as OpenInvoice["lines"])].sort((a, b) => a.sort_order - b.sort_order).map((l) => ({ ...l, quantity: Number(l.quantity), unit_price_cents: Number(l.unit_price_cents), amount_cents: Number(l.amount_cents) }));
      return { ...(d as unknown as OpenInvoice), invoice_number: Number(d.invoice_number), total_cents: Number(d.total_cents), lines, receivedCents: received, openCents: Number(d.total_cents) - received };
    })
    .filter((d) => d.openCents > 0);
}
