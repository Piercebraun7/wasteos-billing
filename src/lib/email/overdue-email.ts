import { formatDate } from "../format";
import { formatCents } from "../money";
import { days, daysPastDue, greeting, howToPay, signature } from "./notice-parts";

export type OverdueInvoice = { number: number; dueDate: string; openCents: number };

/**
 * One matter-of-fact past due notice per property, covering every invoice past
 * its due date. It states what is open, when it was due and how late it is,
 * asks when to expect payment, and says how to pay. It never mentions a late
 * fee or penalty, and states no total beyond the invoices listed.
 */
export function overdueEmail(input: {
  propertyName: string;
  invoices: OverdueInvoice[];
  /** Names of the people in the To line, for the greeting. */
  toNames: string[];
  today: string;
  achOnInvoice: boolean;
  phone: string | null;
  email: string | null;
}): { subject: string; text: string } {
  const one = input.invoices.length === 1;
  const first = input.invoices[0];
  const total = input.invoices.reduce((s, i) => s + i.openCents, 0);
  const opening = one
    ? [`Our records show that invoice ${first.number} for ${input.propertyName}, in the amount of ${formatCents(first.openCents)}, was due on ${formatDate(first.dueDate)} and is now ${days(daysPastDue(first.dueDate, input.today))} past due.`]
    : [
        `Our records show that the following invoices for ${input.propertyName} are now past due:`,
        "",
        ...input.invoices.map((i) => `  Invoice ${i.number}: ${formatCents(i.openCents)}, due ${formatDate(i.dueDate)}, ${days(daysPastDue(i.dueDate, input.today))} past due`),
        "",
        `Total: ${formatCents(total)}`,
      ];
  return {
    subject: one
      ? `Past Due: Kaizen Waste Invoice ${first.number} for ${input.propertyName}`
      : `Past Due: ${input.invoices.length} Kaizen Waste Invoices for ${input.propertyName}`,
    text: [
      greeting(input.toNames),
      "",
      ...opening,
      "",
      `Could you confirm when we can expect payment? If it has already been sent, thank you, and please disregard this note. ${one ? "The invoice is" : "The invoices are"} attached for reference. ${howToPay(input.achOnInvoice)}`,
      "",
      `If anything on ${one ? "the invoice" : "an invoice"} looks off, reply here and we will sort it out right away.`,
      "",
      ...signature(input),
    ].join("\n"),
  };
}
