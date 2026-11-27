import { formatDate } from "../format";
import { formatCents } from "../money";

export type OverdueInvoice = { number: number; dueDate: string; openCents: number };

/**
 * One friendly note per property covering every invoice past its due date.
 * It lists what is open and how to pay, and nothing else: no mention of fees
 * or penalties, and no account total beyond the invoices listed.
 */
export function overdueEmail(input: {
  propertyName: string;
  invoices: OverdueInvoice[];
  replyTo: string | null;
  signoff: string;
}): { subject: string; text: string } {
  const one = input.invoices.length === 1;
  const total = input.invoices.reduce((s, i) => s + i.openCents, 0);
  return {
    subject: one
      ? `Friendly reminder: Kaizen Waste invoice ${input.invoices[0].number} for ${input.propertyName}`
      : `Friendly reminder: ${input.invoices.length} Kaizen Waste invoices for ${input.propertyName}`,
    text: [
      "Hello,",
      "",
      `We hope you are doing well. This is a friendly reminder that our records show the following ${one ? "invoice" : "invoices"} for ${input.propertyName} as still open:`,
      "",
      ...input.invoices.map((i) => `  Invoice ${i.number}: ${formatCents(i.openCents)}, due ${formatDate(i.dueDate)}`),
      "",
      ...(one ? [] : [`Total: ${formatCents(total)}`, ""]),
      one ? "A copy of the invoice is attached to make it easy to find." : "A copy of each invoice is attached to make them easy to find.",
      "",
      "Payment can be mailed to Kaizen Waste, LLC, 3459 E Pasadena Ave, Phoenix, AZ 85018. Please reference the invoice number with your payment.",
      "",
      "If payment is already on its way, thank you, and please disregard this note. If anything looks off, or there is anything we can do to help, we are happy to work with you.",
      input.replyTo ? `You can reply to this email or write to ${input.replyTo}.` : "You can reply to this email.",
      "",
      "Thank you for your partnership,",
      input.signoff,
    ].join("\n"),
  };
}
