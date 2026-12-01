import { formatDate } from "../format";
import { formatCents } from "../money";
import { fill, questionsLine, wordingFor, type EmailSettings } from "./templates";

export type ReminderInvoice = { number: number; dueDate: string; openCents: number };

/**
 * The reminder for unpaid invoices on one property: one invoice, or several in
 * one email. Past the due date it says so; before it, it reads as a courtesy
 * note. A copy of each invoice named is attached. When the property has other
 * invoices open as well, a statement listing everything open is attached too,
 * and the total account balance is what that statement adds up to.
 * The wording comes from Settings, Email wording.
 */
export function reminderEmail(input: {
  propertyName: string;
  invoices: ReminderInvoice[];
  /** Everything still open on the property's sent invoices. */
  balanceCents: number;
  /** True when a statement of all open invoices goes out with it. */
  hasStatement: boolean;
  settings: EmailSettings;
  /** Today in Phoenix. */
  today: string;
}): { subject: string; text: string } {
  const one = input.invoices.length === 1;
  const first = input.invoices[0];
  const upcoming = one && first.dueDate > input.today;
  const key = !one ? "reminder_many" : upcoming ? "reminder_upcoming" : "reminder_due";
  return fill(wordingFor(key, input.settings?.email_templates), {
    property: input.propertyName,
    invoice_number: String(first.number),
    invoice_numbers: input.invoices.map((i) => i.number).join(", "),
    invoice_count: String(input.invoices.length),
    service_month: "",
    amount_due: formatCents(first.openCents),
    due_date: formatDate(first.dueDate),
    invoice_list: input.invoices.map((i) => `Amount due on invoice ${i.number}: ${formatCents(i.openCents)}, due ${formatDate(i.dueDate)}`).join("\n"),
    past_due_total: formatCents(input.invoices.reduce((sum, i) => sum + i.openCents, 0)),
    account_balance: formatCents(input.balanceCents),
    attachments: `${one ? "A copy of the invoice is attached." : "A copy of each invoice is attached."}${input.hasStatement ? " A statement listing every open invoice on the account is attached as well." : ""}`,
    questions: questionsLine(input.settings?.company_email, input.settings?.company_phone),
    signoff: input.settings?.email_signoff?.trim() || "Kaizen Development Team",
  });
}
