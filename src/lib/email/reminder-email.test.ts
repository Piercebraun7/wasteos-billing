import { describe, expect, it } from "vitest";
import { reminderEmail } from "./reminder-email";
import { fill, TEMPLATE_KEYS, TEMPLATES, unknownFields, wordingFor, type EmailSettings } from "./templates";

const base = { propertyName: "Village at Camelback Park", settings: { company_email: "invoices@kaizen-waste.com", company_phone: "(602) 341-5575" } as EmailSettings, today: "2026-11-27" };

describe("reminder email", () => {
  it("reads exactly as agreed for one past due invoice", () => {
    const e = reminderEmail({ ...base, invoices: [{ number: 1199, dueDate: "2026-11-11", openCents: 35000 }], balanceCents: 70000, hasStatement: true });
    expect(e.subject).toBe("Reminder: Village at Camelback Park, Invoice 1199 Past Due");
    expect(e.text).toBe([
      "Hello,",
      "",
      "This is a friendly reminder that invoice 1199 for Village at Camelback Park was due on Nov 11, 2026, and we have not yet recorded payment in full for it.",
      "",
      "Amount due on invoice 1199: $350.00",
      "Total account balance: $700.00",
      "",
      "A copy of the invoice is attached. A statement listing every open invoice on the account is attached as well. Our address has changed! Checks can be mailed to Kaizen Waste, LLC, 441 S 48th St, Ste. 101, Tempe, AZ 85281.",
      "",
      "If payment is already on its way, thank you, and please disregard this note.",
      "Questions: invoices@kaizen-waste.com or (602) 341-5575.",
      "",
      "Thank you,",
      "Kaizen Development Team",
    ].join("\n"));
  });
  it("does not mention a statement when this is the only open invoice", () => {
    const e = reminderEmail({ ...base, invoices: [{ number: 1199, dueDate: "2026-11-11", openCents: 35000 }], balanceCents: 35000, hasStatement: false });
    expect(e.text).not.toContain("statement");
    expect(e.text).toContain("Total account balance: $350.00");
  });
  it("reads as a courtesy note before the due date", () => {
    const e = reminderEmail({ ...base, invoices: [{ number: 1224, dueDate: "2026-12-10", openCents: 35000 }], balanceCents: 35000, hasStatement: false });
    expect(e.subject).toBe("Reminder: Village at Camelback Park, Invoice 1224 Due Dec 10, 2026");
    expect(e.text).toContain("is due on Dec 10, 2026.");
    expect(e.text).not.toContain("not yet recorded");
  });
  it("covers several invoices in one email", () => {
    const e = reminderEmail({ ...base, invoices: [{ number: 1195, dueDate: "2026-11-11", openCents: 30000 }, { number: 1202, dueDate: "2026-11-18", openCents: 30000 }], balanceCents: 276250, hasStatement: true });
    expect(e.subject).toBe("Reminder: Village at Camelback Park, Invoices 1195, 1202 Past Due");
    expect(e.text).toContain("Amount due on invoice 1202: $300.00, due Nov 18, 2026");
    expect(e.text).toContain("Total past due: $600.00\nTotal account balance, including invoices not yet due: $2,762.50");
    expect(e.text).toContain("A copy of each invoice is attached.");
  });
  it("never mentions a late fee and uses no em dashes", () => {
    const e = reminderEmail({ ...base, invoices: [{ number: 1, dueDate: "2026-11-11", openCents: 100 }, { number: 2, dueDate: "2026-11-11", openCents: 100 }], balanceCents: 200, hasStatement: true });
    expect(e.subject + e.text).not.toMatch(/late fee|penalt|3%|—|–/i);
  });
});

describe("email wording templates", () => {
  it("every standard template uses only real fields", () => {
    for (const k of TEMPLATE_KEYS) expect(unknownFields(TEMPLATES[k].subject + TEMPLATES[k].body)).toEqual([]);
  });
  it("uses wording saved in Settings, and never says reply", () => {
    const settings = { ...base.settings, email_templates: { reminder_due: { subject: "Open invoice {invoice_number}", body: "Hi,\n{amount_due} is open for {property}.\n{questions}\n{signoff}" } } } as EmailSettings;
    const e = reminderEmail({ ...base, settings, invoices: [{ number: 1199, dueDate: "2026-11-11", openCents: 35000 }], balanceCents: 35000, hasStatement: false });
    expect(e.subject).toBe("Open invoice 1199");
    expect(e.text).toBe("Hi,\n$350.00 is open for Village at Camelback Park.\nQuestions: invoices@kaizen-waste.com or (602) 341-5575.\nKaizen Development Team");
    expect(e.text).not.toMatch(/reply/i);
  });
  it("catches a mistyped field, and falls back to the standard if one is ever stored", () => {
    expect(unknownFields("Pay {amout_due} by {due_date}")).toEqual(["amout_due"]);
    expect(wordingFor("reminder_due", { reminder_due: { subject: "x {nope}", body: "" } })).toEqual({ subject: TEMPLATES.reminder_due.subject, body: TEMPLATES.reminder_due.body });
    expect(fill({ subject: "a", body: "b" }, {} as never).text).toBe("b");
  });
});

import { statementEmail } from "./statement-email";

describe("statement of account email", () => {
  const invoices = [{ number: 1195, dueDate: "2026-11-30", openCents: 30000 }, { number: 1203, dueDate: "2026-12-31", openCents: 186250 }];
  it("lists every open invoice, totals them, and says what is attached", () => {
    const plain = statementEmail({ propertyName: "Liberty Farms", invoices, withInvoices: false, settings: null });
    expect(plain.subject).toBe("Statement of Account: Liberty Farms");
    expect(plain.text).toContain("Invoice 1195: $300.00 open, due Nov 30, 2026\nInvoice 1203: $1,862.50 open, due Dec 31, 2026");
    expect(plain.text).toContain("Total account balance: $2,162.50");
    expect(plain.text).toContain("The statement is attached. Our address has changed! Checks can be mailed");
    expect(plain.text).not.toContain("{");
    const full = statementEmail({ propertyName: "Liberty Farms", invoices, withInvoices: true, settings: null });
    expect(full.text).toContain("The statement is attached. A copy of each invoice is attached as well.");
  });
});
