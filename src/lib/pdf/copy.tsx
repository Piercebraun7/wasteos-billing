import { renderToBuffer } from "@react-pdf/renderer";
import type { SupabaseClient } from "@supabase/supabase-js";
import { buildInvoiceDocument } from "./build";
import { InvoicePdf } from "./invoice-pdf";

/**
 * The PDF copy of an issued invoice, for attaching to a reminder or notice.
 * It is drawn fresh each time from the invoice as it stands (for one that came
 * from QuickBooks, the number, dates, lines and total QuickBooks holds), and
 * shows that one invoice only: its lines, and what is still open on it. It
 * leaves out the rest of the account (other invoices, prior balance), next
 * month's amount, and the late fee terms, so a copy can never restate
 * something about another invoice.
 */
export async function invoiceCopy(supabase: SupabaseClient, invoice: { id: string }): Promise<Buffer | null> {
  const doc = await buildInvoiceDocument(supabase, invoice.id, { outstanding: false, nextMonth: false, lateFeeTerms: false });
  if (!doc || doc.invoice.isDraft) return null;
  const [applied, credited] = await Promise.all([
    supabase.from("payment_applications").select("amount_cents").eq("invoice_id", invoice.id),
    supabase.from("credit_memos").select("amount_cents").eq("invoice_id", invoice.id),
  ]);
  if (applied.error || credited.error) return null;
  const received = [...(applied.data ?? []), ...(credited.data ?? [])].reduce((s, r) => s + Number(r.amount_cents), 0);
  doc.copy = { openCents: Math.max(0, doc.invoice.totalCents - received), receivedCents: received };
  return renderToBuffer(<InvoicePdf doc={doc} />);
}
