import { renderToBuffer } from "@react-pdf/renderer";
import { describe, expect, it } from "vitest";
import { StatementPdf } from "../src/lib/pdf/statement-pdf";

describe("statement of open invoices", () => {
  it("renders a PDF listing each open invoice", async () => {
    const line = { description: "Scheduled Bulk Waste Service", quantity: 1, unit_price_cents: 35000, amount_cents: 35000, sort_order: 0 };
    const inv = (n: number, received: number) => ({ id: String(n), account_id: "a", invoice_number: n, invoice_date: "2026-10-12", due_date: "2026-11-11", total_cents: 35000, qbo_invoice_id: "1", late_fee_for: null, lines: [line], receivedCents: received, openCents: 35000 - received });
    const buffer = await renderToBuffer(
      <StatementPdf doc={{ propertyName: "Village at Camelback Park", clientName: "Stellar Residential", addressLines: ["11200 W Camelback Rd", "Phoenix, AZ 85037"], date: "2026-11-27", invoices: [inv(1199, 0), inv(1224, 10000)], company: { name: "Kaizen Waste, LLC", remittanceAddress: "441 S 48th St, Ste. 101, Tempe, AZ 85281", phone: "(602) 341-5575", email: "invoices@kaizen-waste.com" } }} />,
    );
    expect(buffer.subarray(0, 4).toString()).toBe("%PDF");
    expect(buffer.length).toBeGreaterThan(5000);
    const out = "/tmp/claude-0/-home-user-wasteos-billing/a92d6993-bf50-5521-930d-dd7a07a3530a/scratchpad/Sample statement.pdf";
    if (process.env.SAVE_SAMPLE) (await import("node:fs")).writeFileSync(out, buffer);
  });
});
