import { readFileSync } from "node:fs";
import { join } from "node:path";
import type { PGlite } from "@electric-sql/pglite";
import { beforeAll, describe, expect, it } from "vitest";
import { applyTax, recurringLines, type Phase } from "../src/lib/billing/invoice-math";
import { createDatabase } from "./db";

// The migration only acts on Kaizen's live data, so the test first makes the
// database look live, then runs the migration file again.
const FILE = join(__dirname, "..", "supabase", "migrations", "0039_new_properties_december_2026.sql");

let db: PGlite;

async function phasesOf(name: string): Promise<{ start: string; phases: Phase[]; taxBps: number; status: string }> {
  const c = await db.query<{ id: string; start_date: string; tax_rate_bps: number; status: string }>(
    `select c.id, c.start_date::text, c.tax_rate_bps, c.status from public.contracts c
       join public.billing_accounts a on a.id = c.account_id join public.properties p on p.id = a.property_id
      where p.name = $1`,
    [name],
  );
  expect(c.rows).toHaveLength(1);
  const ph = await db.query<Phase>(
    `select id, label, effective_start::text, billable_units, rate_per_unit_cents::int, flat_amount_cents::int
       from public.contract_phases where contract_id = $1`,
    [c.rows[0].id],
  );
  return { start: c.rows[0].start_date, phases: ph.rows, taxBps: c.rows[0].tax_rate_bps, status: c.rows[0].status };
}

async function month(name: string, serviceMonth: string): Promise<number> {
  const { start, phases } = await phasesOf(name);
  return recurringLines({ model: "per_unit_valet", phases, serviceMonth, contractStart: start }).reduce((s, l) => s + l.amount_cents, 0);
}

beforeAll(async () => {
  db = await createDatabase();
  await db.exec(`
    insert into public.customers (name) values ('Stellar Residential');
    insert into public.properties (name) values ('Village at Liberty Farms'), ('The Storey');
  `);
  await db.exec(readFileSync(FILE, "utf8"));
  await db.exec(readFileSync(FILE, "utf8")); // a second run must add nothing
}, 120_000);

describe("new properties, December 2026", () => {
  it("adds each missing property once and leaves existing ones alone", async () => {
    const res = await db.query<{ name: string; n: number }>(
      `select p.name, count(a.id)::int as n from public.properties p left join public.billing_accounts a on a.property_id = p.id group by p.name order by p.name`,
    );
    expect(res.rows).toEqual([
      { name: "Cielo at Tramonto", n: 1 },
      { name: "Derby", n: 1 },
      { name: "The Rowen", n: 1 },
      { name: "The Storey", n: 0 }, // was already here: untouched
      { name: "Village at Liberty Farms", n: 0 },
      { name: "Village at Paseo de Luces", n: 1 },
    ]);
    const stellar = await db.query(`select 1 from public.customers where name ilike 'stellar%'`);
    expect(stellar.rows).toHaveLength(1);
  });

  it("leaves billing off", async () => {
    expect((await phasesOf("Derby")).status).toBe("draft");
  });

  it("prorates a mid-month start", async () => {
    // 138 x $12.50 = $1,725.00; Dec 22 to 31 is 10 of 31 days.
    expect(await month("Cielo at Tramonto", "2026-12-01")).toBe(55645);
    expect(await month("Cielo at Tramonto", "2027-01-01")).toBe(172500);
    // 272 x $12.50 = $3,400.00; 10 of 31 days.
    expect(await month("Village at Paseo de Luces", "2026-12-01")).toBe(109677);
    expect(await month("Derby", "2026-12-01")).toBe(0);
    expect(await month("Derby", "2027-01-01")).toBe(263750);
  });

  it("follows The Rowen's Appendix B by calendar month", async () => {
    expect(await month("The Rowen", "2026-12-01")).toBe(0);
    expect(await month("The Rowen", "2027-02-01")).toBe(0);
    expect(await month("The Rowen", "2027-03-01")).toBe(16000);
    expect(await month("The Rowen", "2027-10-01")).toBe(128000);
    expect(await month("The Rowen", "2027-11-01")).toBe(144000);
    expect(await month("The Rowen", "2027-12-01")).toBe(240000);
  });
});

describe("The Storey's terms", () => {
  it("come to the contract's total with 8.25% tax on top", () => {
    const phases: Phase[] = [{ id: "p", label: "Full service fee", effective_start: "2026-12-13", billable_units: 471, rate_per_unit_cents: 800, flat_amount_cents: null }];
    const full = applyTax(recurringLines({ model: "per_unit_valet", phases, serviceMonth: "2027-01-01", contractStart: "2026-12-13" }), { enabled: true, rateBps: 825, basis: "pre_tax" });
    expect(full.total_cents).toBe(407886);
    // December: 19 of 31 days.
    const dec = applyTax(recurringLines({ model: "per_unit_valet", phases, serviceMonth: "2026-12-01", contractStart: "2026-12-13" }), { enabled: true, rateBps: 825, basis: "pre_tax" });
    expect(dec.subtotal_cents).toBe(230942);
    expect(dec.total_cents).toBe(249995);
  });
});

describe("Sales tax", () => {
  it("is switched off on every contract", async () => {
    const r = await db.query<{ n: number }>(`select count(*)::int as n from public.contracts where tax_enabled or tax_rate_bps <> 0`);
    expect(r.rows[0].n).toBe(0);
  });
});
