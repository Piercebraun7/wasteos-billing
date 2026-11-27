import { NextResponse } from "next/server";
import { requireAdmin } from "@/lib/auth";
import { todayInPhoenix } from "@/lib/billing/dates";
import { loadOpenInvoices } from "@/lib/billing/open-invoices";
import { statementCopy } from "@/lib/pdf/copy";

export const runtime = "nodejs";

/** The statement of open invoices for one property, exactly as it would be attached to a reminder. */
export async function GET(request: Request) {
  const { supabase } = await requireAdmin();
  const accountId = new URL(request.url).searchParams.get("account") ?? "";
  if (!/^[0-9a-f-]{36}$/i.test(accountId)) return new NextResponse("Property not found", { status: 404 });
  const open = await loadOpenInvoices(supabase, accountId);
  if ("error" in open) return new NextResponse(open.error, { status: 500 });
  if (open.length === 0) return new NextResponse("Nothing is open on this property.", { status: 404 });
  const pdf = await statementCopy(supabase, accountId, open, todayInPhoenix());
  if (!pdf) return new NextResponse("The statement could not be prepared", { status: 500 });
  return new NextResponse(new Uint8Array(pdf), {
    headers: { "Content-Type": "application/pdf", "Content-Disposition": 'inline; filename="Kaizen Waste Statement of Open Invoices.pdf"', "Cache-Control": "private, no-store" },
  });
}
