import { describe, expect, it } from "vitest";
import { anchorOf, billingPhases, escalatePhases, increaseDate, increasesThrough, plannedPhases, raise, increaseHistory, isAnniversary } from "./escalation";
import { recurringLines, type Phase } from "./invoice-math";

const valet = (id: string, start: string, units: number, rate: number, label = "Full rate"): Phase => ({
  id, label, effective_start: start, billable_units: units, rate_per_unit_cents: rate, flat_amount_cents: null,
});
const amount = (phases: Phase[], month: string, model: "per_unit_valet" | "trash_room" = "per_unit_valet") =>
  recurringLines({ model, phases, serviceMonth: month }).reduce((s, l) => s + l.amount_cents, 0);

describe("when an increase takes effect", () => {
  it("is the start of month 13, counting the start month as month 1", () => {
    expect(increaseDate("2026-01-29", 1)).toBe("2027-01-01"); // a January start: February 2026 is month 2
    expect(increaseDate("2025-02-09", 1)).toBe("2026-02-01");
    expect(increaseDate("2025-11-12", 2)).toBe("2027-11-01");
    expect(increaseDate("2025-12-31", 1)).toBe("2026-12-01");
  });

  it("plans every year at the standard percent, uses a confirmed percent, and leaves out a skipped year", () => {
    const list = increasesThrough({
      start: "2024-03-15", standardBps: 300, through: "2028-01-01",
      decisions: [{ effective_month: "2025-03-01", percent_bps: 250, status: "confirmed", notice_sent_at: "2024-12-01T00:00:00Z" }, { effective_month: "2026-03-01", percent_bps: 300, status: "skipped" }],
    });
    expect(list.map((i) => [i.effective, i.bps, i.confirmed])).toEqual([["2025-03-01", 250, true], ["2027-03-01", 300, false]]);
  });

  it("has none before the first anniversary or with no start date", () => {
    expect(increasesThrough({ start: "2026-01-29", standardBps: 300, decisions: [], through: "2026-12-31" })).toEqual([]);
    expect(increasesThrough({ start: null, standardBps: 300, decisions: [], through: "2030-01-01" })).toEqual([]);
  });
});

describe("the rate after an increase", () => {
  it("rounds half up to the cent", () => {
    expect(raise(1250, 300)).toBe(1288); // 12.875
    expect(raise(1288, 300)).toBe(1327); // 13.2664
    expect(raise(210000, 300)).toBe(216300);
    expect(raise(1000, 300)).toBe(1030);
    expect(raise(0, 300)).toBe(0);
  });

  it("raises the whole monthly fee by exactly the percent, and compounds each year", () => {
    const phases = escalatePhases([valet("p", "2025-02-09", 149, 1250)], [{ effective: "2026-02-01", bps: 300 }, { effective: "2027-02-01", bps: 300 }]);
    // $1,862.50 plus 3% is $1,918.38. Billing 149 units at $12.88 would be $1,919.12, more than 3%.
    expect(phases.map((p) => [p.effective_start, p.rate_per_unit_cents, p.flat_amount_cents])).toEqual([["2025-02-09", 1250, null], ["2026-02-01", null, 191838], ["2027-02-01", null, 197593]]);
    expect(amount(phases, "2026-01-01")).toBe(149 * 1250);
    expect(amount(phases, "2026-02-01")).toBe(191838);
    expect(amount(phases, "2027-02-01")).toBe(197593);
    expect(recurringLines({ model: "per_unit_valet", phases, serviceMonth: "2026-02-01" })[0].description).toBe("Valet service, $1,918.38 per month");
    expect(phases.every((p) => p.id === "p")).toBe(true);
  });

  it("raises a flat monthly fee", () => {
    const flat: Phase = { id: "f", label: "Monthly fee", effective_start: "2025-06-01", billable_units: null, rate_per_unit_cents: null, flat_amount_cents: 210000 };
    const phases = escalatePhases([flat], [{ effective: "2026-06-01", bps: 300 }]);
    expect(amount(phases, "2026-05-01", "trash_room")).toBe(210000);
    expect(amount(phases, "2026-06-01", "trash_room")).toBe(216300);
  });

  it("applies to lease-up phases too, and leaves a free phase free", () => {
    const phases = escalatePhases(
      [valet("free", "2026-01-10", 240, 0, "Free months"), valet("a", "2026-04-01", 100, 1250, "Lease-up"), valet("b", "2027-03-01", 240, 1250)],
      [{ effective: "2027-01-01", bps: 300 }],
    );
    expect(phases.map((p) => [p.id, p.effective_start, p.rate_per_unit_cents, p.flat_amount_cents])).toEqual([
      ["free", "2026-01-10", 0, null], ["a", "2026-04-01", 1250, null], ["a", "2027-01-01", null, 128750], ["b", "2027-03-01", null, 309000],
    ]);
  });

  it("with no increases, the phases are untouched", () => {
    const base = [valet("p", "2025-02-09", 149, 1250)];
    expect(escalatePhases(base, [])).toEqual(base);
  });
});

describe("billing waits for confirmation", () => {
  const contract = { start_date: "2025-02-09", escalation_bps: 300, phases: [valet("p", "2025-02-09", 149, 1250)] };

  it("a planned increase shows on the schedule but is not billed", () => {
    expect(amount(plannedPhases({ ...contract, increases: [] }, "2026-12-31", "2025-11-12"), "2026-02-01")).toBe(191838);
    expect(amount(billingPhases({ ...contract, increases: [] }, "2026-12-31"), "2026-02-01")).toBe(149 * 1250);
  });

  it("a confirmed increase is billed, at the confirmed percent", () => {
    const increases = [{ effective_month: "2026-02-01", percent_bps: 200, status: "confirmed" as const }];
    expect(amount(billingPhases({ ...contract, increases }, "2026-12-31"), "2026-02-01")).toBe(189975);
    expect(amount(billingPhases({ ...contract, increases }, "2026-12-31"), "2026-01-01")).toBe(149 * 1250);
  });

  it("a skipped year changes nothing, on the schedule or the bill", () => {
    const increases = [{ effective_month: "2026-02-01", percent_bps: 300, status: "skipped" as const }];
    expect(amount(plannedPhases({ ...contract, increases }, "2026-12-31", "2025-11-12"), "2026-06-01")).toBe(149 * 1250);
  });

  it("an increase whose date passed without being confirmed never took effect", () => {
    // Today is after February 2026 and nothing was confirmed: the schedule stays at the old rate,
    // while next year's increase is still shown as planned.
    const phases = plannedPhases({ ...contract, increases: [] }, "2027-12-31", "2026-11-12");
    expect(amount(phases, "2026-11-01")).toBe(149 * 1250);
    expect(amount(phases, "2027-02-01")).toBe(191838);
  });
});

describe("increases enacted by hand, and billing changes", () => {
  const phase = { id: "p1", label: "Full rate", effective_start: "2025-03-01", billable_units: 100, rate_per_unit_cents: 1250, flat_amount_cents: null };
  const yearly = { effective_month: "2026-03-01", percent_bps: 300, status: "confirmed" as const };
  const offCycle = { effective_month: "2026-07-01", percent_bps: 200, status: "confirmed" as const };

  it("counts an increase in a month that is not an anniversary", () => {
    const all = increasesThrough({ start: "2025-03-14", standardBps: 0, decisions: [yearly, offCycle], through: "2026-12-31" });
    expect(all.map((i) => [i.effective, i.bps, i.confirmed])).toEqual([["2026-03-01", 300, true], ["2026-07-01", 200, true]]);
    expect(isAnniversary("2025-03-14", "2026-03-01")).toBe(true);
    expect(isAnniversary("2025-03-14", "2026-07-01")).toBe(false);
    expect(isAnniversary("2025-03-14", "2025-03-01")).toBe(false);
  });
  it("numbers each increase and shows what it did to the price", () => {
    const h = increaseHistory({ start_date: "2025-03-14", phases: [phase], increases: [offCycle, yearly, { effective_month: "2027-03-01", percent_bps: 300, status: "skipped" }] });
    expect(h.map((x) => [x.number, x.effective, x.rateBeforeCents, x.rateAfterCents, x.monthlyBeforeCents, x.monthlyAfterCents])).toEqual([
      [1, "2026-03-01", 1250, null, 125000, 128750],
      [2, "2026-07-01", null, null, 128750, 131325],
    ]);
    expect(h[0].anniversary).toBe(true);
    expect(h[1].anniversary).toBe(false);
  });
  it("taking an increase away puts the price back", () => {
    const withBoth = billingPhases({ start_date: "2025-03-14", phases: [phase], increases: [yearly, offCycle] }, "2026-12-31").at(-1)!;
    const without = billingPhases({ start_date: "2025-03-14", phases: [phase], increases: [yearly] }, "2026-12-31").at(-1)!;
    expect(withBoth.flat_amount_cents).toBe(131325);
    expect(without.flat_amount_cents).toBe(128750);
  });
  it("bills a billing change at exactly the amount typed, then raises it with later increases only", () => {
    const change = { id: "p2", label: "Changed", effective_start: "2026-09-01", billable_units: 120, rate_per_unit_cents: 1300, flat_amount_cents: null, includes_increases: true };
    const later = { effective_month: "2027-03-01", percent_bps: 300, status: "confirmed" as const };
    const phases = billingPhases({ start_date: "2025-03-14", phases: [phase, change], increases: [yearly, offCycle, later] }, "2027-12-31");
    const at = (d: string) => phases.filter((p) => p.effective_start <= d).at(-1)!;
    expect([at("2026-09-01").billable_units, at("2026-09-01").rate_per_unit_cents]).toEqual([120, 1300]);
    expect(at("2027-03-01").flat_amount_cents).toBe(160680);
    expect(at("2026-08-01").flat_amount_cents).toBe(131325);
  });
});

describe("contracts whose increase lands on January 1", () => {
  it("counts from the January 1 before the first increase", () => {
    expect(anchorOf({ start_date: "2025-07-20", escalation_basis: "calendar_year" })).toBe("2026-01-01"); // first increase January 1, 2027
    expect(anchorOf({ start_date: "2024-01-11", escalation_basis: "calendar_year" })).toBe("2024-01-01"); // a January start: first increase January 1, 2025
    expect(anchorOf({ start_date: "2025-07-20", escalation_basis: "anniversary" })).toBe("2025-07-20");
    expect(anchorOf({ start_date: "2025-07-20" })).toBe("2025-07-20");
    expect(anchorOf({ start_date: null, escalation_basis: "calendar_year" })).toBe(null);
  });

  it("plans every January 1, the first at least 12 months after the start month", () => {
    const start = anchorOf({ start_date: "2025-08-15", escalation_basis: "calendar_year" });
    const list = increasesThrough({ start, standardBps: 300, decisions: [], through: "2029-06-01" });
    expect(list.map((i) => i.effective)).toEqual(["2027-01-01", "2028-01-01", "2029-01-01"]);
    expect(isAnniversary(start, "2027-01-01")).toBe(true);
    expect(isAnniversary(start, "2026-08-01")).toBe(false);
  });

  it("bills December at the old fee and January at exactly 3% more", () => {
    const contract = {
      start_date: "2025-07-20", escalation_basis: "calendar_year", escalation_bps: 300, phases: [valet("p", "2025-07-20", 286, 1250)],
      increases: [{ effective_month: "2027-01-01", percent_bps: 300, status: "confirmed" as const }],
    };
    expect(amount(billingPhases(contract, "2026-12-31"), "2026-12-01")).toBe(357500);
    expect(amount(billingPhases(contract, "2027-01-31"), "2027-01-01")).toBe(368225);
    expect(increaseHistory(contract)[0].anniversary).toBe(true);
  });
});
