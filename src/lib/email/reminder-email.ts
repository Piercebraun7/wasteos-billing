import { formatDate } from "../format";
import { formatCents } from "../money";
import { days, daysPastDue, greeting, howToPay, signature } from "./notice-parts";

/**
 * The reminder for one unpaid invoice. Past its due date it is a past due
 * notice; before the due date it is a short heads-up. A copy of the invoice is
 * always attached. No late fee or account total is mentioned.
 */
export function reminderEmail(input: {
  propertyName: string;
  invoiceNumber: number;
  remainingCents: number;
  dueDate: string;
  toNames: string[];
  achOnInvoice: boolean;
  phone: string | null;
  email: string | null;
  /** Today in Phoenix. */
  today: string;
}): { subject: string; text: string } {
  const { invoiceNumber: n } = input;
  const upcoming = input.dueDate >= input.today;
  return {
    subject: upcoming
      ? `Reminder: Kaizen Waste Invoice ${n} for ${input.propertyName} is due ${formatDate(input.dueDate)}`
      : `Past Due: Kaizen Waste Invoice ${n} for ${input.propertyName}`,
    text: [
      greeting(input.toNames),
      "",
      upcoming
        ? `Our records show that invoice ${n} for ${input.propertyName}, in the amount of ${formatCents(input.remainingCents)}, is due on ${formatDate(input.dueDate)}.`
        : `Our records show that invoice ${n} for ${input.propertyName}, in the amount of ${formatCents(input.remainingCents)}, was due on ${formatDate(input.dueDate)} and is now ${days(daysPastDue(input.dueDate, input.today))} past due.`,
      "",
      `${upcoming ? "" : "Could you confirm when we can expect payment? "}If it has already been sent, thank you, and please disregard this note. The invoice is attached for reference. ${howToPay(input.achOnInvoice)}`,
      "",
      "If anything on the invoice looks off, reply here and we will sort it out right away.",
      "",
      ...signature(input),
    ].join("\n"),
  };
}
