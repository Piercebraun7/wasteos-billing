import { renderToBuffer } from "@react-pdf/renderer";
import { NextResponse } from "next/server";
import { requireAdmin } from "@/lib/auth";
import { buildInvoiceDocument, pdfPath } from "@/lib/pdf/build";
import { invoiceCopy } from "@/lib/pdf/copy";
import { InvoicePdf } from "@/lib/pdf/invoice-pdf";

export const runtime = "nodejs";

export async function GET(request: Request, { params }: { params: Promise<{ id: string }> }) {
  const { supabase } = await requireAdmin();
  const { id } = await params;
  const { data: invoice } = await supabase.from("invoices").select("id, account_id, status, invoice_number").eq("id", id).maybeSingle();
  if (!invoice) return new NextResponse("Invoice not found", { status: 404 });

  // The copy that goes out with a reminder or notice: this one invoice and what is still open on it.
  if (invoice.status !== "draft" && new URL(request.url).searchParams.get("copy") === "1") {
    const copy = await invoiceCopy(supabase, invoice);
    if (!copy) return new NextResponse("The copy could not be prepared", { status: 500 });
    return new NextResponse(new Uint8Array(copy), {
      headers: { "Content-Type": "application/pdf", "Content-Disposition": `inline; filename="Kaizen Waste Invoice ${invoice.invoice_number}.pdf"`, "Cache-Control": "private, no-store" },
    });
  }

  // An approved invoice is served from the stored copy, frozen as it was issued.
  if (invoice.status !== "draft") {
    const signed = await supabase.storage.from("invoices").createSignedUrl(pdfPath(invoice.account_id, invoice.id), 60);
    if (signed.data?.signedUrl) return NextResponse.redirect(signed.data.signedUrl);
  }

  // A draft can be previewed with layout choices that have not been saved yet.
  let unsaved: unknown;
  try {
    const raw = new URL(request.url).searchParams.get("o");
    if (raw && invoice.status === "draft") unsaved = JSON.parse(raw);
  } catch {
    unsaved = undefined;
  }
  const doc = await buildInvoiceDocument(supabase, id, unsaved);
  if (!doc) return new NextResponse("Invoice not found", { status: 404 });
  const buffer = await renderToBuffer(<InvoicePdf doc={doc} />);
  const name = invoice.invoice_number ? `Kaizen Waste Invoice ${invoice.invoice_number}.pdf` : "Kaizen Waste Invoice Draft.pdf";
  return new NextResponse(new Uint8Array(buffer), {
    headers: { "Content-Type": "application/pdf", "Content-Disposition": `inline; filename="${name}"`, "Cache-Control": "private, no-store" },
  });
}
