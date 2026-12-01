import { monthLabel } from "../billing/dates";
import { formatDate } from "../format";
import { formatCents } from "../money";
import { fill, questionsLine, wordingFor, type EmailSettings } from "./templates";

export type EmailInvoice = { number: number; totalCents: number; dueDate: string; serviceMonth: string; kind: string };

/** Subject and plain body for one email carrying one or more invoices for a property. The wording comes from Settings, Email wording. */
export function invoiceEmail(input: { propertyName: string; invoices: EmailInvoice[]; balanceCents: number; settings: EmailSettings }) {
  const sorted = [...input.invoices].sort((a, b) => a.number - b.number);
  const one = sorted.length === 1;
  return fill(wordingFor(one ? "invoice_one" : "invoice_many", input.settings?.email_templates), {
    property: input.propertyName,
    invoice_number: String(sorted[0].number),
    invoice_numbers: sorted.map((i) => i.number).join(", "),
    invoice_count: String(sorted.length),
    service_month: monthLabel(sorted[0].serviceMonth),
    amount_due: formatCents(sorted[0].totalCents),
    due_date: formatDate(sorted[0].dueDate),
    invoice_list: sorted.map((i) => `Invoice ${i.number}: ${formatCents(i.totalCents)}, due ${formatDate(i.dueDate)}`).join("\n"),
    past_due_total: formatCents(sorted.reduce((sum, i) => sum + i.totalCents, 0)),
    account_balance: formatCents(input.balanceCents),
    attachments: one ? "The invoice is attached." : "The invoices are attached.",
    questions: questionsLine(input.settings?.company_email, input.settings?.company_phone),
    signoff: input.settings?.email_signoff?.trim() || "Kaizen Development Team",
  });
}
