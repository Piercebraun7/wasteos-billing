import { NextResponse } from "next/server";
import { requireCustomer } from "@/lib/auth";
import { todayInPhoenix } from "@/lib/billing/dates";
import { loadOpenInvoices } from "@/lib/billing/open-invoices";
import { statementCopy } from "@/lib/pdf/copy";
import { serviceClient } from "@/lib/supabase/service";

export const runtime = "nodejs";

/** The statement of open invoices for one property, for a customer who may see it. */
export async function GET(_request: Request, { params }: { params: Promise<{ account: string }> }) {
  const { accountIds } = await requireCustomer();
  const { account } = await params;
  if (!accountIds.includes(account)) return new NextResponse("Not found", { status: 404 });
  const service = serviceClient();
  if (!service) return new NextResponse("Statements are not available right now. Please email us for a copy.", { status: 503 });
  const open = await loadOpenInvoices(service, account);
  if ("error" in open) return new NextResponse("The statement could not be prepared.", { status: 500 });
  if (open.length === 0) return new NextResponse("Nothing is open on this property.", { status: 404 });
  const pdf = await statementCopy(service, account, open, todayInPhoenix());
  if (!pdf) return new NextResponse("The statement could not be prepared.", { status: 500 });
  return new NextResponse(new Uint8Array(pdf), {
    headers: { "Content-Type": "application/pdf", "Content-Disposition": 'inline; filename="Kaizen Waste Statement of Open Invoices.pdf"', "Cache-Control": "private, no-store" },
  });
}
