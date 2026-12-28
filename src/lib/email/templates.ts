/**
 * The wording of every customer email, as a template with fill-in fields in
 * curly brackets. The standard wording lives here; Settings can replace any of
 * it. A template that uses a field that does not exist is refused when saved,
 * so a typo can never reach a customer as "{amout_due}".
 */

export const FIELDS = {
  property: "The property name",
  invoice_number: "The invoice number (one invoice)",
  invoice_numbers: "All the invoice numbers, separated by commas",
  invoice_count: "How many invoices the email covers",
  service_month: "The month the invoice is for",
  amount_due: "What is still owed on the invoice (one invoice)",
  due_date: "The invoice due date (one invoice)",
  invoice_list: "One line per invoice: number, amount and due date",
  past_due_total: "The total of the invoices this reminder names",
  account_balance: "Everything the property still owes, including invoices not yet due",
  attachments: "The sentence saying what is attached",
  questions: "The Questions line, with the invoices email and phone number",
  signoff: "Who the email is signed by",
} as const;
export type Field = keyof typeof FIELDS;

export type TemplateKey = "invoice_one" | "invoice_many" | "reminder_due" | "reminder_upcoming" | "reminder_many" | "statement";
export type Wording = { subject: string; body: string };

/** The line every customer email carries about where to send payment. */
export const CHECKS = "Our address has changed! Checks can be mailed to Kaizen Waste, LLC, 441 S 48th St, Ste. 101, Tempe, AZ 85281.";

export const TEMPLATES: Record<TemplateKey, { label: string; when: string } & Wording> = {
  invoice_one: {
    label: "New invoice",
    when: "Sent from the Send page when a property gets one invoice.",
    subject: "Kaizen Waste Invoice {invoice_number}: {property}, {service_month}",
    body: ["Hello,", "", "Attached is invoice {invoice_number} from Kaizen Waste for {property}.", "", "{invoice_list}", "", "Total account balance: {account_balance}", "", CHECKS, "{questions}", "", "Thank you,", "{signoff}"].join("\n"),
  },
  invoice_many: {
    label: "New invoices, several at once",
    when: "Sent from the Send page when a property gets more than one invoice in the same email.",
    subject: "Kaizen Waste Invoices {invoice_numbers}: {property}",
    body: ["Hello,", "", "Attached are {invoice_count} invoices from Kaizen Waste for {property}.", "", "{invoice_list}", "", "Total account balance: {account_balance}", "", CHECKS, "{questions}", "", "Thank you,", "{signoff}"].join("\n"),
  },
  reminder_due: {
    label: "Reminder, one invoice past due",
    when: "The reminder for a single invoice that is past its due date.",
    subject: "Reminder: {property}, Invoice {invoice_number} Past Due",
    body: ["Hello,", "", "This is a friendly reminder that invoice {invoice_number} for {property} was due on {due_date}, and we have not yet recorded payment in full for it.", "", "Amount due on invoice {invoice_number}: {amount_due}", "Total account balance: {account_balance}", "", `{attachments} ${CHECKS}`, "", "If payment is already on its way, thank you, and please disregard this note.", "{questions}", "", "Thank you,", "{signoff}"].join("\n"),
  },
  reminder_upcoming: {
    label: "Reminder, one invoice not yet due",
    when: "A courtesy reminder sent from an invoice's own page before its due date.",
    subject: "Reminder: {property}, Invoice {invoice_number} Due {due_date}",
    body: ["Hello,", "", "This is a friendly reminder that invoice {invoice_number} for {property} is due on {due_date}.", "", "Amount due on invoice {invoice_number}: {amount_due}", "Total account balance: {account_balance}", "", `{attachments} ${CHECKS}`, "", "If payment is already on its way, thank you, and please disregard this note.", "{questions}", "", "Thank you,", "{signoff}"].join("\n"),
  },
  reminder_many: {
    label: "Reminder, several invoices past due",
    when: "One reminder covering every overdue invoice on a property.",
    subject: "Reminder: {property}, Invoices {invoice_numbers} Past Due",
    body: ["Hello,", "", "This is a friendly reminder that the following invoices for {property} are past their due dates, and we have not yet recorded payment in full for them:", "", "{invoice_list}", "Total past due: {past_due_total}", "Total account balance, including invoices not yet due: {account_balance}", "", `{attachments} ${CHECKS}`, "", "If payment is already on its way, thank you, and please disregard this note.", "{questions}", "", "Thank you,", "{signoff}"].join("\n"),
  },
  statement: {
    label: "Statement of account",
    when: "Sent from a property's account page: the statement of everything open, with or without a copy of each invoice.",
    subject: "Statement of Account: {property}",
    body: ["Hello,", "", "Attached is the current statement of account for {property}. It lists every invoice that is still open:", "", "{invoice_list}", "", "Total account balance: {account_balance}", "", `{attachments} ${CHECKS}`, "", "If payment is already on its way, thank you.", "{questions}", "", "Thank you,", "{signoff}"].join("\n"),
  },
};
export const TEMPLATE_KEYS = Object.keys(TEMPLATES) as TemplateKey[];

/** The Questions line. These emails come from an address that cannot receive replies, so it never says "reply". */
export function questionsLine(email: string | null | undefined, phone: string | null | undefined): string {
  const e = (email ?? "").trim() || "invoices@kaizen-waste.com";
  const p = (phone ?? "").trim() || "(602) 341-5575";
  return `Questions: ${e} or ${p}.`;
}

/** Field names used in a template that do not exist. Empty means the template is safe to save. */
export function unknownFields(text: string): string[] {
  return [...new Set([...text.matchAll(/\{([^{}\n]*)\}/g)].map((m) => m[1]).filter((name) => !(name in FIELDS)))];
}

/** The wording in force: what Settings saved, or the standard when nothing (or something unusable) is saved. */
export function wordingFor(key: TemplateKey, stored: unknown): Wording {
  const saved = (stored && typeof stored === "object" ? (stored as Record<string, unknown>)[key] : null) as Partial<Wording> | null;
  const pick = (mine: unknown, standard: string) => (typeof mine === "string" && mine.trim() && unknownFields(mine).length === 0 ? mine : standard);
  return { subject: pick(saved?.subject, TEMPLATES[key].subject), body: pick(saved?.body, TEMPLATES[key].body) };
}

/** Fills a template. Every field must be given a value by the caller, so nothing is ever left in curly brackets. */
export function fill(wording: Wording, values: Record<Field, string>): { subject: string; text: string } {
  const run = (t: string) => t.replace(/\{([^{}\n]*)\}/g, (whole, name: string) => (name in values ? values[name as Field] : whole));
  return { subject: run(wording.subject).replace(/\s+/g, " ").trim(), text: run(wording.body).replace(/[ \t]+$/gm, "").replace(/\n{3,}/g, "\n\n").trim() };
}

/** Company details every email draws on. */
export type EmailSettings = { email_templates?: unknown; company_email?: string | null; company_phone?: string | null; email_signoff?: string | null } | null | undefined;
