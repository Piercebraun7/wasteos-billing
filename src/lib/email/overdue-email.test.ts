import { describe, expect, it } from "vitest";
import { overdueEmail } from "./overdue-email";

const base = { propertyName: "Village at Carver Mtn.", replyTo: "invoices@kaizen-waste.com", signoff: "Kaizen Development Team" };

describe("overdue notice", () => {
  it("covers every overdue invoice in one email, with the total", () => {
    const e = overdueEmail({ ...base, invoices: [
      { number: 2004, dueDate: "2026-12-31", openCents: 340000 },
      { number: 2011, dueDate: "2027-01-09", openCents: 70000 },
    ] });
    expect(e.subject).toBe("Friendly reminder: 2 Kaizen Waste invoices for Village at Carver Mtn.");
    expect(e.text).toContain("  Invoice 2004: $3,400.00, due Dec 31, 2026");
    expect(e.text).toContain("Total: $4,100.00");
    expect(e.text).toContain("A copy of each invoice is attached");
  });
  it("names the invoice when there is only one", () => {
    const e = overdueEmail({ ...base, invoices: [{ number: 2004, dueDate: "2026-12-31", openCents: 340000 }] });
    expect(e.subject).toBe("Friendly reminder: Kaizen Waste invoice 2004 for Village at Carver Mtn.");
    expect(e.text).not.toContain("Total:");
  });
  it("never mentions a late fee, a penalty, or being past due", () => {
    const e = overdueEmail({ ...base, invoices: [{ number: 1, dueDate: "2026-12-31", openCents: 100 }, { number: 2, dueDate: "2026-12-31", openCents: 100 }] });
    expect(e.subject + e.text).not.toMatch(/late|fee|penalt|past due|overdue|3%/i);
  });
  it("uses no em dashes", () => {
    const e = overdueEmail({ ...base, invoices: [{ number: 1, dueDate: "2026-12-31", openCents: 100 }] });
    expect(e.subject + e.text).not.toMatch(/—|–/);
  });
});
