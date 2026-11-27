import { formatDate } from "../format";
import { formatCents } from "../money";

export type ReminderInvoice = { number: number; dueDate: string; openCents: number };

/**
 * The reminder for unpaid invoices on one property: one invoice, or several in
 * one email. Past the due date it says so; before it, it reads as a courtesy
 * note. A copy of each invoice named is attached. When the property has other
 * invoices open as well, a statement listing everything open is attached too,
 * and the total account balance is what that statement adds up to.
 */
export function reminderEmail(input: {
  propertyName: string;
  invoices: ReminderInvoice[];
  /** Everything still open on the property's sent invoices. */
  balanceCents: number;
  /** True when a statement of all open invoices goes out with it. */
  hasStatement: boolean;
  replyTo: string | null;
  signoff: string;
  /** Today in Phoenix. */
  today: string;
}): { subject: string; text: string } {
  const one = input.invoices.length === 1;
  const first = input.invoices[0];
  const upcoming = one && first.dueDate > input.today;
  const opening = one
    ? [
        upcoming
          ? `This is a friendly reminder that invoice ${first.number} for ${input.propertyName} is due on ${formatDate(first.dueDate)}.`
          : `This is a friendly reminder that invoice ${first.number} for ${input.propertyName} was due on ${formatDate(first.dueDate)}, and we have not yet recorded payment in full for it.`,
        "",
        `Amount due on invoice ${first.number}: ${formatCents(first.openCents)}`,
      ]
    : [
        `This is a friendly reminder that the following invoices for ${input.propertyName} are past their due dates, and we have not yet recorded payment in full for them:`,
        "",
        ...input.invoices.map((i) => `Amount due on invoice ${i.number}: ${formatCents(i.openCents)}, due ${formatDate(i.dueDate)}`),
      ];
  const attached = `${one ? "A copy of the invoice is attached." : "A copy of each invoice is attached."}${input.hasStatement ? " A statement listing every open invoice on the account is attached as well." : ""}`;
  return {
    subject: one
      ? `Reminder: Kaizen Waste invoice ${first.number} for ${input.propertyName} ${upcoming ? "is" : "was"} due ${formatDate(first.dueDate)}`
      : `Reminder: ${input.invoices.length} Kaizen Waste invoices for ${input.propertyName} are past due`,
    text: [
      "Hello,",
      "",
      ...opening,
      `Total account balance: ${formatCents(input.balanceCents)}`,
      "",
      `${attached} Checks can be mailed to Kaizen Waste, LLC, 3459 E Pasadena Ave, Phoenix, AZ 85018.`,
      "",
      "If payment is already on its way, thank you, and please disregard this note.",
      input.replyTo ? `Questions: reply to this email or write to ${input.replyTo}.` : "Questions: reply to this email.",
      "",
      "Thank you,",
      input.signoff,
    ].join("\n"),
  };
}
