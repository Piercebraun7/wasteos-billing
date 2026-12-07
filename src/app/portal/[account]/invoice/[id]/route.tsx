import { NextResponse } from "next/server";
import { requireCustomer } from "@/lib/auth";
import { pdfPath } from "@/lib/pdf/build";
import { invoiceCopy } from "@/lib/pdf/copy";
import { serviceClient } from "@/lib/supabase/service";

export const runtime = "nodejs";

/** One invoice's PDF, for a customer who may see it. */
export async function GET(_request: Request, { params }: { params: Promise<{ account: string; id: string }> }) {
  const { supabase, accountIds } = await requireCustomer();
  const { account, id } = await params;
  const missing = new NextResponse("Invoice not found", { status: 404 });
  if (!accountIds.includes(account) || !/^[0-9a-f-]{36}$/i.test(id)) return missing;
  // Read as the customer: the database only returns an invoice that was sent to a property of theirs.
  const { data: invoice } = await supabase.from("invoices").select("id, account_id, invoice_number").eq("id", id).eq("account_id", account).in("status", ["sent", "partially_paid", "paid"]).maybeSingle();
  if (!invoice) return missing;

  const service = serviceClient();
  if (!service) return new NextResponse("PDFs are not available right now. Please email us for a copy.", { status: 503 });
  // The copy stored when the invoice was issued; one that came from QuickBooks has none, so it is drawn from its record.
  const stored = await service.storage.from("invoices").download(pdfPath(invoice.account_id as string, invoice.id as string));
  const pdf = stored.data ? Buffer.from(await stored.data.arrayBuffer()) : await invoiceCopy(service, { id: invoice.id as string });
  if (!pdf) return new NextResponse("The PDF could not be prepared. Please email us for a copy.", { status: 500 });
  return new NextResponse(new Uint8Array(pdf), {
    headers: { "Content-Type": "application/pdf", "Content-Disposition": `inline; filename="Kaizen Waste Invoice ${invoice.invoice_number}.pdf"`, "Cache-Control": "private, no-store" },
  });
}
