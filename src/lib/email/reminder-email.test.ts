import { describe, expect, it } from "vitest";
import { reminderEmail } from "./reminder-email";

const base = { propertyName: "Village at Camelback Park", replyTo: "invoices@kaizen-waste.com", signoff: "Kaizen Development Team", today: "2026-11-27" };

describe("reminder email", () => {
  it("reads exactly as agreed for one past due invoice", () => {
    const e = reminderEmail({ ...base, invoices: [{ number: 1199, dueDate: "2026-11-11", openCents: 35000 }], balanceCents: 70000, hasStatement: true });
    expect(e.subject).toBe("Reminder: Kaizen Waste invoice 1199 for Village at Camelback Park was due Nov 11, 2026");
    expect(e.text).toBe([
      "Hello,",
      "",
      "This is a friendly reminder that invoice 1199 for Village at Camelback Park was due on Nov 11, 2026, and we have not yet recorded payment in full for it.",
      "",
      "Amount due on invoice 1199: $350.00",
      "Total account balance: $700.00",
      "",
      "A copy of the invoice is attached. A statement listing every open invoice on the account is attached as well. Checks can be mailed to Kaizen Waste, LLC, 3459 E Pasadena Ave, Phoenix, AZ 85018.",
      "",
      "If payment is already on its way, thank you, and please disregard this note.",
      "Questions: reply to this email or write to invoices@kaizen-waste.com.",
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
    expect(e.subject).toContain("is due Dec 10, 2026");
    expect(e.text).toContain("is due on Dec 10, 2026.");
    expect(e.text).not.toContain("not yet recorded");
  });
  it("covers several invoices in one email", () => {
    const e = reminderEmail({ ...base, invoices: [{ number: 1195, dueDate: "2026-11-11", openCents: 30000 }, { number: 1202, dueDate: "2026-11-18", openCents: 30000 }], balanceCents: 276250, hasStatement: true });
    expect(e.subject).toBe("Reminder: 2 Kaizen Waste invoices for Village at Camelback Park are past due");
    expect(e.text).toContain("Amount due on invoice 1202: $300.00, due Nov 18, 2026");
    expect(e.text).toContain("Total account balance: $2,762.50");
    expect(e.text).toContain("A copy of each invoice is attached.");
  });
  it("never mentions a late fee and uses no em dashes", () => {
    const e = reminderEmail({ ...base, invoices: [{ number: 1, dueDate: "2026-11-11", openCents: 100 }, { number: 2, dueDate: "2026-11-11", openCents: 100 }], balanceCents: 200, hasStatement: true });
    expect(e.subject + e.text).not.toMatch(/late fee|penalt|3%|—|–/i);
  });
});
