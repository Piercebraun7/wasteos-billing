import type { ISODate } from "../billing/dates";
import type { TemplateOptions } from "./template";

/** Everything the invoice PDF shows. Built once, at the moment of generation. */
export type InvoiceDocument = {
  company: { name: string; remittanceAddress: string; notice?: string | null; achInstructions: string | null; contactLine: string; phone: string | null; email: string | null };
  /** Which blocks print, from the template this property uses. */
  layout: TemplateOptions;
  invoice: {
    number: string; // "Draft" until approved
    invoiceDate: ISODate;
    dueDate: ISODate;
    serviceMonth: string; // "November 2026"
    servicePeriod: string | null; // "Nov 1 to Nov 30, 2026", for monthly service
    totalCents: number;
    isDraft: boolean;
    memo: string | null;
  };
  billTo: { clientName: string; propertyName: string; addressLines: string[]; reference: string | null };
  charges: {
    title: string; // "Valet service"
    detail: string; // "November 2026" or "November 2026 · Nov 1 to Nov 15 (15 of 30 days)"
    units: string; // "240", or "" when the charge is not per unit
    rateCents: number | null;
    amountCents: number;
  }[];
  /** What the contract schedules for the following month, before any one-off work. */
  nextMonth: { label: string; amountCents: number } | null;
  outstanding: {
    priorBalanceCents: number;
    unpaidInvoices: { number: string; date: ISODate; remainingCents: number; disputed?: boolean }[];
    lateFees: { description: string; amountCents: number }[];
    paymentsAndCredits: { date: ISODate; reference: string; amountCents: number }[];
  };
  totalAmountDueCents: number;
  /** Set on a copy attached to a reminder or notice: it shows only what is still open on this one invoice. */
  copy?: { openCents: number; receivedCents: number };
  showAch: boolean;
  terms: { netDays: number; lateFeeSentence: string };
};

/** One plain sentence describing a late fee template, for the invoice footer. */
export function lateFeeSentence(t: {
  flat_amount_cents: number;
  percent_bps: number;
  grace_days: number;
  frequency: string;
  recurrence_interval_days: number | null;
  compounding: boolean;
} | null): string {
  if (!t) return "";
  const parts: string[] = [];
  if (t.percent_bps > 0) {
    const pct = `${Math.floor(t.percent_bps / 100)}${t.percent_bps % 100 ? `.${String(t.percent_bps % 100).padStart(2, "0").replace(/0$/, "")}` : ""}%`;
    parts.push(`${pct} of the unpaid balance`);
  }
  if (t.flat_amount_cents > 0) parts.push(`$${(t.flat_amount_cents / 100).toFixed(2)}`);
  const when = t.grace_days > 0 ? `${t.grace_days} days after the due date` : "once an invoice is past its due date";
  const repeat =
    t.frequency === "recurring" && t.recurrence_interval_days
      ? `, and again every ${t.recurrence_interval_days} days until paid`
      : "";
  return `A late fee of ${parts.join(" plus ")} applies ${when}${repeat}.`;
}
