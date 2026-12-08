import { formatDate } from "../format";
import { formatCents } from "../money";
import { fill, questionsLine, wordingFor, type EmailSettings } from "./templates";

/**
 * The email that carries a property's statement of account: every invoice
 * still open, listed, with the statement PDF attached and, when chosen, a
 * copy of each invoice. It is not a reminder and does not say anything is late.
 */
export function statementEmail(input: {
  propertyName: string;
  invoices: { number: number; dueDate: string; openCents: number }[];
  /** True when a copy of each open invoice goes out with the statement. */
  withInvoices: boolean;
  settings: EmailSettings;
}): { subject: string; text: string } {
  const total = formatCents(input.invoices.reduce((sum, i) => sum + i.openCents, 0));
  const first = input.invoices[0];
  return fill(wordingFor("statement", input.settings?.email_templates), {
    property: input.propertyName,
    invoice_number: String(first?.number ?? ""),
    invoice_numbers: input.invoices.map((i) => i.number).join(", "),
    invoice_count: String(input.invoices.length),
    service_month: "",
    amount_due: formatCents(first?.openCents ?? 0),
    due_date: first ? formatDate(first.dueDate) : "",
    invoice_list: input.invoices.map((i) => `Invoice ${i.number}: ${formatCents(i.openCents)} open, due ${formatDate(i.dueDate)}`).join("\n"),
    past_due_total: total,
    account_balance: total,
    attachments: `The statement is attached.${input.withInvoices ? ` A copy of ${input.invoices.length === 1 ? "the invoice" : "each invoice"} is attached as well.` : ""}`,
    questions: questionsLine(input.settings?.company_email, input.settings?.company_phone),
    signoff: input.settings?.email_signoff?.trim() || "Kaizen Development Team",
  });
}
