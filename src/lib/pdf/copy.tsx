import { renderToBuffer } from "@react-pdf/renderer";
import type { SupabaseClient } from "@supabase/supabase-js";
import { buildInvoiceDocument } from "./build";
import type { OpenInvoice } from "../billing/open-invoices";
import { InvoicePdf } from "./invoice-pdf";
import { StatementPdf } from "./statement-pdf";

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

/** The statement PDF: every invoice a property still has open, with lines and what remains on each. */
export async function statementCopy(supabase: SupabaseClient, accountId: string, invoices: OpenInvoice[], today: string): Promise<Buffer | null> {
  const [account, settings] = await Promise.all([
    supabase.from("billing_accounts").select("property:properties(*), customer:customers(name)").eq("id", accountId).single(),
    supabase.from("app_settings").select("company_name, remittance_address, remittance_notice, company_phone, company_email").maybeSingle(),
  ]);
  if (account.error || invoices.length === 0) return null;
  const a = account.data as unknown as { property: { name: string; address_line1: string | null; address_line2: string | null; city: string | null; state: string | null; postal_code: string | null }; customer: { name: string } };
  const cityLine = [a.property.city, [a.property.state, a.property.postal_code].filter(Boolean).join(" ")].filter(Boolean).join(", ");
  return renderToBuffer(
    <StatementPdf doc={{
      propertyName: a.property.name, clientName: a.customer.name,
      addressLines: [a.property.address_line1, a.property.address_line2, cityLine].filter((l): l is string => Boolean(l)),
      date: today, invoices,
      company: {
        name: settings.data?.company_name ?? "Kaizen Waste, LLC",
        remittanceAddress: settings.data?.remittance_address ?? "441 S 48th St, Ste. 101, Tempe, AZ 85281",
        notice: settings.data?.remittance_notice?.trim() || null,
        phone: settings.data?.company_phone ?? null, email: settings.data?.company_email ?? null,
      },
    }} />,
  );
}
