/** Shared wording for reminders and past due notices. */

const NOT_A_PERSON = /@|\b(billing|accounts?|payable|ap|invoices?|team|office|leasing|manager|management|ebill|synergy|conservice|residential|property|village|admin|info)\b/i;

/** "Hi Melanie," when the notice goes to one or two named people; "Hello," for a shared inbox or a longer list. */
export function greeting(names: string[]): string {
  const first = names.map((n) => n.trim()).filter((n) => n && !NOT_A_PERSON.test(n)).map((n) => n.split(/\s+/)[0]).filter((n) => /^[A-Za-z][A-Za-z'.-]*$/.test(n));
  const unique = [...new Set(first)];
  if (unique.length === 0 || unique.length !== names.filter((n) => n.trim()).length || unique.length > 2) return "Hello,";
  return `Hi ${unique.join(" and ")},`;
}

/** Whole days from the due date to today; never negative. */
export function daysPastDue(dueDate: string, today: string): number {
  return Math.max(0, Math.round((Date.parse(`${today}T00:00:00Z`) - Date.parse(`${dueDate}T00:00:00Z`)) / 86400000));
}

export const days = (n: number) => `${n} day${n === 1 ? "" : "s"}`;

/** How to pay, in one sentence. ACH is mentioned only when the invoice prints the bank details. */
export function howToPay(achOnInvoice: boolean): string {
  return achOnInvoice
    ? "You can pay by ACH using the details on the invoice, or by check mailed to Kaizen Waste, LLC, 3459 E Pasadena Ave, Phoenix, AZ 85018."
    : "You can pay by check mailed to Kaizen Waste, LLC, 3459 E Pasadena Ave, Phoenix, AZ 85018.";
}

/** The closing block: name, title, then phone and email on one line. */
export function signature(input: { phone: string | null; email: string | null }): string[] {
  return ["Thank you for your partnership,", "", "Pierce Braun", "Co-Founder and CEO, Kaizen Waste", [input.phone, input.email].filter(Boolean).join(" · ")].filter((l, i) => i < 4 || l);
}
