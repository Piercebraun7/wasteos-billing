import { describe, expect, it } from "vitest";
import { daysPastDue, greeting } from "./notice-parts";
import { overdueEmail } from "./overdue-email";
import { reminderEmail } from "./reminder-email";

const base = { propertyName: "Village at Carver Mtn.", toNames: ["Melanie Ortiz"], today: "2027-01-15", achOnInvoice: false, phone: "(602) 341-5575", email: "invoices@kaizen-waste.com" };

describe("past due notice", () => {
  it("states one invoice plainly, with how late it is", () => {
    const e = overdueEmail({ ...base, invoices: [{ number: 2004, dueDate: "2026-12-31", openCents: 340000 }] });
    expect(e.subject).toBe("Past Due: Kaizen Waste Invoice 2004 for Village at Carver Mtn.");
    expect(e.text).toContain("Hi Melanie,");
    expect(e.text).toContain("invoice 2004 for Village at Carver Mtn., in the amount of $3,400.00, was due on Dec 31, 2026 and is now 15 days past due.");
    expect(e.text).toContain("Could you confirm when we can expect payment?");
    expect(e.text.split("\n").slice(-3)).toEqual(["Pierce Braun", "Co-Founder and CEO, Kaizen Waste", "(602) 341-5575 · invoices@kaizen-waste.com"]);
  });
  it("covers several invoices in one email, with the total", () => {
    const e = overdueEmail({ ...base, invoices: [{ number: 2004, dueDate: "2026-12-31", openCents: 340000 }, { number: 2011, dueDate: "2027-01-09", openCents: 70000 }] });
    expect(e.subject).toBe("Past Due: 2 Kaizen Waste Invoices for Village at Carver Mtn.");
    expect(e.text).toContain("  Invoice 2011: $700.00, due Jan 9, 2027, 6 days past due");
    expect(e.text).toContain("Total: $4,100.00");
  });
  it("never mentions a late fee or penalty, and uses no em dashes", () => {
    const e = overdueEmail({ ...base, achOnInvoice: true, invoices: [{ number: 1, dueDate: "2026-12-31", openCents: 100 }, { number: 2, dueDate: "2026-12-31", openCents: 100 }] });
    const r = reminderEmail({ ...base, invoiceNumber: 1, remainingCents: 100, dueDate: "2026-12-31" });
    for (const t of [e.subject + e.text, r.subject + r.text]) {
      expect(t).not.toMatch(/late fee|fee|penalt|3%/i);
      expect(t).not.toMatch(/—|–/);
    }
  });
});

describe("single invoice reminder", () => {
  it("is a past due notice after the due date and a heads-up before it", () => {
    const late = reminderEmail({ ...base, invoiceNumber: 7, remainingCents: 5000, dueDate: "2027-01-14" });
    expect(late.subject).toBe("Past Due: Kaizen Waste Invoice 7 for Village at Carver Mtn.");
    expect(late.text).toContain("is now 1 day past due.");
    const early = reminderEmail({ ...base, invoiceNumber: 7, remainingCents: 5000, dueDate: "2027-01-20" });
    expect(early.subject).toBe("Reminder: Kaizen Waste Invoice 7 for Village at Carver Mtn. is due Jan 20, 2027");
    expect(early.text).not.toContain("past due");
    expect(early.text).not.toContain("when we can expect payment");
  });
});

describe("greeting and days", () => {
  it("uses first names only for one or two real people", () => {
    expect(greeting(["Melanie Ortiz", "Joanna Flores"])).toBe("Hi Melanie and Joanna,");
    expect(greeting(["Stellar Billing"])).toBe("Hello,");
    expect(greeting(["Melanie Ortiz", "Accounts Payable"])).toBe("Hello,");
    expect(greeting([])).toBe("Hello,");
    expect(greeting(["A B", "C D", "E F"])).toBe("Hello,");
  });
  it("counts whole days and never goes negative", () => {
    expect(daysPastDue("2026-11-11", "2026-11-27")).toBe(16);
    expect(daysPastDue("2026-12-01", "2026-11-27")).toBe(0);
  });
});
