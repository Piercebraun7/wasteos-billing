import type { PGlite } from "@electric-sql/pglite";
import { beforeAll, describe, expect, it } from "vitest";
import { as, createDatabase, type Identity } from "./db";

const admin: Identity = { role: "authenticated", claims: { sub: "00000000-0000-0000-0000-0000000000a1", app_metadata: { role: "billing_admin" } } };
const stranger: Identity = { role: "authenticated", claims: { sub: "00000000-0000-0000-0000-00000000000c" } };

let db: PGlite;
let account: string;

const clientOf = async () =>
  (await db.query<{ name: string }>(`select c.name from public.billing_accounts a join public.customers c on c.id = a.customer_id where a.id = $1`, [account])).rows[0].name;

beforeAll(async () => {
  db = await createDatabase();
  await db.exec(`
    insert into public.customers (name) values ('Stellar Residential');
    insert into public.properties (name) values ('Zenn at Skyview');
    insert into public.billing_accounts (property_id, customer_id)
      select p.id, c.id from public.properties p, public.customers c;
  `);
  account = (await db.query<{ id: string }>(`select id from public.billing_accounts`)).rows[0].id;
}, 120_000);

describe("moving a property to another property management company", () => {
  it("is refused for anyone who is not a billing admin", async () => {
    await expect(as(db, stranger, (d) => d.query(`select public.move_property_to_client($1, null, 'Hightower')`, [account]))).rejects.toThrow();
    expect(await clientOf()).toBe("Stellar Residential");
  });

  it("creates the company when it is new, and reuses it after that", async () => {
    await as(db, admin, (d) => d.query(`select public.move_property_to_client($1, null, 'Hightower Asset Management')`, [account]), { commit: true });
    expect(await clientOf()).toBe("Hightower Asset Management");
    await as(db, admin, (d) => d.query(`select public.move_property_to_client($1, null, '  hightower asset management ')`, [account]), { commit: true });
    const n = await db.query<{ n: number }>(`select count(*)::int as n from public.customers`);
    expect(n.rows[0].n).toBe(2);
  });

  it("needs a company or a name", async () => {
    await expect(as(db, admin, (d) => d.query(`select public.move_property_to_client($1, null, ' ')`, [account]))).rejects.toThrow(/Choose a property management company/);
  });
});

describe("a credit on a property's account", () => {
  let acct: string;
  const open = async (n: number) =>
    Number((await db.query<{ o: string }>(
      `select i.total_cents - coalesce((select sum(amount_cents) from public.credit_memos where invoice_id = i.id), 0) as o from public.invoices i where i.invoice_number = $1`, [n])).rows[0].o);

  beforeAll(async () => {
    acct = account;
    const cols = await db.query<{ column_name: string }>(`select column_name from information_schema.columns where table_name = 'invoices' and is_nullable = 'NO' and column_default is null`);
    // Two sent invoices: 9001 due first ($100.00), 9002 due later ($200.00).
    const base: Record<string, string> = { account_id: `'${acct}'`, status: `'sent'`, invoice_date: `date '2026-11-01'`, origin: `'quickbooks_import'`, service_month: `date '2026-10-01'`, kind: `'scheduled'`, service_category: `'valet'` };
    for (const [n, due, total] of [[9001, "2026-12-01", 10000], [9002, "2026-12-15", 20000]] as const) {
      const row: Record<string, string> = { ...base, invoice_number: String(n), due_date: `date '${due}'`, subtotal_cents: String(total), total_cents: String(total) };
      const need = cols.rows.map((c) => c.column_name).filter((c) => !(c in row));
      expect(need).toEqual([]);
      await db.exec(`insert into public.invoices (${Object.keys(row).join(", ")}) values (${Object.values(row).join(", ")})`);
    }
  });

  it("comes off the oldest invoice first and posts to the ledger", async () => {
    const n = await as(db, admin, (d) => d.query<{ n: number }>(`select public.issue_account_credit($1, 15000, 'Missed service') as n`, [acct]), { commit: true });
    expect(n.rows[0].n).toBe(2);
    expect(await open(9001)).toBe(0);
    expect(await open(9002)).toBe(15000);
    const ledger = await db.query<{ s: string }>(`select sum(amount_cents) as s from public.ledger_entries where account_id = $1 and entry_type = 'credit'`, [acct]);
    expect(Number(ledger.rows[0].s)).toBe(-15000);
    const status = await db.query<{ status: string }>(`select status from public.invoices where invoice_number in (9001, 9002) order by invoice_number`);
    expect(status.rows.map((r) => r.status)).toEqual(["paid", "partially_paid"]);
  });

  it("refuses a credit larger than what is open, and applies none of it", async () => {
    await expect(as(db, admin, (d) => d.query(`select public.issue_account_credit($1, 15001, 'Too much')`, [acct]))).rejects.toThrow(/\$150\.00 open/);
    expect(await open(9002)).toBe(15000);
  });

  it("is refused for anyone who is not a billing admin", async () => {
    await expect(as(db, stranger, (d) => d.query(`select public.issue_account_credit($1, 100, 'x')`, [acct]))).rejects.toThrow();
  });

  it("can be held for the next invoice as a negative amount", async () => {
    await as(db, admin, (d) => d.query(`insert into public.billable_events (account_id, event_date, event_type, quantity, rate_cents, description, status) values ($1, '2026-12-28', 'account_credit', 1, -5000, 'Goodwill', 'approved')`, [acct]));
  });
});
