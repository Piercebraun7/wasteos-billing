import { renderToBuffer } from "@react-pdf/renderer";
import type { SupabaseClient } from "@supabase/supabase-js";
import { buildInvoiceDocument, pdfPath } from "./build";
import { InvoicePdf } from "./invoice-pdf";

/**
 * The PDF copy of an issued invoice, for attaching to a reminder or notice.
 * An invoice approved in this app comes from the stored copy, exactly as issued.
 * One that came from QuickBooks has no stored copy, so it is drawn here from the
 * details QuickBooks holds (same number, dates, lines and total), in our layout.
 */
export async function invoiceCopy(supabase: SupabaseClient, invoice: { id: string; account_id: string; origin?: string | null }): Promise<Buffer | null> {
  if (invoice.origin !== "quickbooks_import") {
    const stored = await supabase.storage.from("invoices").download(pdfPath(invoice.account_id, invoice.id));
    if (stored.data) return Buffer.from(await stored.data.arrayBuffer());
  }
  const doc = await buildInvoiceDocument(supabase, invoice.id);
  if (!doc) return null;
  return renderToBuffer(<InvoicePdf doc={doc} />);
}
