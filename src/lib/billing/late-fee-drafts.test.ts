import type { SupabaseClient } from "@supabase/supabase-js";
import { expect, it } from "vitest";
import { draftLateFees } from "./late-fee-drafts";

type Row = Record<string, unknown>;

/** Just enough of the database client for the late fee run: reads whole tables, records inserts. */
function fake(tables: Record<string, Row[]>) {
  const inserted: Row[] = [];
  const recalculated: string[] = [];
  const reader = (rows: Row[]) => {
    const q = {
      eq: (col: string, val: unknown) => reader(rows.filter((r) => r[col] === val)),
      order: () => q,
      limit: () => q,
      then: (done: (v: { data: Row[]; error: null }) => unknown) => Promise.resolve({ data: rows, error: null }).then(done),
    };
    return q;
  };
  const client = {
    from: (table: string) => ({
      select: () => reader(tables[table] ?? []),
      insert: async (rows: Row[]) => { inserted.push(...rows); (tables[table] ??= []).push(...rows); return { error: null }; },
    }),
    rpc: async (_name: string, args: { p_invoice_id: string }) => { recalculated.push(args.p_invoice_id); return { error: null }; },
  };
  return { client: client as unknown as SupabaseClient, inserted, recalculated };
}

const terms = { percent_bps: 300, flat_amount_cents: 0, grace_days: 0, frequency: "recurring", recurrence_interval_days: 30, compounding: true };
const account = { id: "acct", status: "active", contracts: [{ status: "active", created_at: "2026-01-01", late_fee_template: terms }] };
const late = { id: "late", account_id: "acct", invoice_number: 1195, status: "sent", kind: "scheduled", service_month: "2026-10-01", due_date: "2026-10-31", total_cents: 100000, late_fee_for: null, late_fee_period: null };
const draft = { id: "draft", account_id: "acct", invoice_number: null, status: "draft", kind: "scheduled", service_month: "2027-01-01", due_date: "2027-01-31", total_cents: 200000, late_fee_for: null, late_fee_period: null };

it("adds a fee as a line on the property's draft, never as its own invoice", async () => {
  const db = fake({ invoices: [late, draft], billing_accounts: [account] });
  const run = await draftLateFees(db.client, "2026-11-05");
  expect(run).toEqual({ created: 1, waiting: 0, problems: [] });
  expect(db.inserted).toHaveLength(1);
  expect(db.inserted[0]).toMatchObject({ invoice_id: "draft", line_type: "late_fee", related_invoice_id: "late", late_fee_period: 1, amount_cents: 3000, description: "Late fee on invoice 1195, 3% of $1,000.00 unpaid" });
  expect(db.recalculated).toEqual(["draft"]);
  // Running again adds nothing: the period is already on the draft.
  const again = await draftLateFees(db.client, "2026-11-05");
  expect(again.created).toBe(0);
  expect(db.inserted).toHaveLength(1);
});

it("holds the fee when no draft is waiting", async () => {
  const db = fake({ invoices: [late], billing_accounts: [account] });
  expect(await draftLateFees(db.client, "2026-11-05")).toEqual({ created: 0, waiting: 1, problems: [] });
  expect(db.inserted).toHaveLength(0);
});

it("compounds on the earlier fee and adds every period that has fallen due", async () => {
  const db = fake({ invoices: [late, draft], billing_accounts: [account] });
  const run = await draftLateFees(db.client, "2026-12-05");
  expect(run.created).toBe(2);
  expect(db.inserted.map((l) => [l.late_fee_period, l.amount_cents])).toEqual([[1, 3000], [2, 3090]]);
});

it("never brings back a waived fee, and charges again when the carrying invoice was voided", async () => {
  const waivedDb = fake({ invoices: [late, draft], billing_accounts: [account], late_fee_waivers: [{ invoice_id: "late", period: 1 }] });
  expect((await draftLateFees(waivedDb.client, "2026-11-05")).created).toBe(0);
  const voided = { ...draft, id: "gone", status: "void" };
  const voidedDb = fake({ invoices: [late, draft, voided], billing_accounts: [account], invoice_lines: [{ invoice_id: "gone", line_type: "late_fee", related_invoice_id: "late", late_fee_period: 1, amount_cents: 3000 }] });
  expect((await draftLateFees(voidedDb.client, "2026-11-05")).created).toBe(1);
});

it("does not treat a monthly invoice carrying a fee as one QuickBooks already charged", async () => {
  // Invoice "carrier" was sent with a fee line for "late" on it, and is itself now late.
  const carrier = { ...late, id: "carrier", invoice_number: 1203, due_date: "2026-11-30", total_cents: 103000 };
  const db = fake({ invoices: [{ ...late, status: "paid" }, carrier, draft], billing_accounts: [account], invoice_lines: [{ invoice_id: "carrier", line_type: "late_fee", related_invoice_id: "late", late_fee_period: 1, amount_cents: 3000 }] });
  const run = await draftLateFees(db.client, "2026-12-05");
  expect(run.created).toBe(1);
  expect(db.inserted[0]).toMatchObject({ related_invoice_id: "carrier", late_fee_period: 1, amount_cents: 3090 });
});
