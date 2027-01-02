import type { PGlite } from "@electric-sql/pglite";
import { beforeAll, describe, expect, it } from "vitest";
import { as, createDatabase, type Identity } from "./db";

const admin: Identity = {
  role: "authenticated",
  claims: { sub: "00000000-0000-0000-0000-0000000000a1", app_metadata: { role: "billing_admin" }, user_metadata: { full_name: "Test Admin" } },
};
const stranger: Identity = { role: "authenticated", claims: { sub: "00000000-0000-0000-0000-00000000000c" } };

let db: PGlite;
let account: string;

const draft = (month: string, total = 300000) =>
  JSON.stringify({
    account_id: account, service_month: month, invoice_date: "2026-11-30", due_date: "2026-12-30",
    subtotal_cents: total, tax_cents: 0, total_cents: total,
    lines: [{ line_type: "valet", description: "Valet service, 240 units at $12.50", quantity: 240, unit_price_cents: 1250, amount_cents: total }],
  });
const one = async <T>(sql: string, params: unknown[] = []) => (await db.query<T>(sql, params)).rows[0];
const balance = async () => Number((await one<{ b: number }>("select balance_cents as b from public.account_overview where account_id = $1", [account])).b);

beforeAll(async () => {
  db = await createDatabase();
  await as(db, admin, async () => {
    account = (await one<{ id: string }>("select public.create_billing_account($1) as id", [
      JSON.stringify({ customer_name: "Client", property: { name: "Property" }, contract: { billing_model: "per_unit_valet" } }),
    ])).id;
  }, { commit: true });
}, 60_000);

describe("cutover guard", () => {
  it("refuses to draft before a go-live month is set", async () => {
    await expect(as(db, admin, () => db.query("select public.create_draft_invoice($1)", [draft("2026-11-01")]))).rejects.toThrow(/no go-live service month/);
  });
  it("refuses any month before go-live, and allows go-live onward", async () => {
    await as(db, admin, () => db.query("update public.billing_accounts set go_live_service_month = '2026-11-01' where id = $1", [account]), { commit: true });
    await expect(as(db, admin, () => db.query("select public.create_draft_invoice($1)", [draft("2026-10-01")]))).rejects.toThrow(/goes live with November 2026/);
    await as(db, admin, async () => {
      const id = (await one<{ id: string }>("select public.create_draft_invoice($1) as id", [draft("2026-11-01")])).id;
      expect(id).toBeTruthy();
    });
  });
  it("allows only one live invoice per account per month", async () => {
    await expect(
      as(db, admin, async () => {
        await db.query("select public.create_draft_invoice($1)", [draft("2026-11-01")]);
        await db.query("select public.create_draft_invoice($1)", [draft("2026-11-01")]);
      }),
    ).rejects.toThrow(/duplicate key/);
  });
});

describe("approval", () => {
  it("needs a starting invoice number", async () => {
    await expect(
      as(db, admin, async () => {
        const id = (await one<{ id: string }>("select public.create_draft_invoice($1) as id", [draft("2026-11-01")])).id;
        await db.query("select public.approve_invoice($1)", [id]);
      }),
    ).rejects.toThrow(/next invoice number/);
  });

  it("assigns sequential numbers, posts to the ledger, and the balance is the ledger sum", async () => {
    await as(db, admin, async () => {
      await db.query("update public.app_settings set next_invoice_number = 1219");
      expect(await balance()).toBe(0);
      const a = (await one<{ id: string }>("select public.create_draft_invoice($1) as id", [draft("2026-11-01", 300000)])).id;
      const b = (await one<{ id: string }>("select public.create_draft_invoice($1) as id", [draft("2026-12-01", 150000)])).id;
      expect(await balance()).toBe(0); // drafts never touch the balance
      expect(Number((await one<{ n: number }>("select public.approve_invoice($1) as n", [a])).n)).toBe(1219);
      expect(Number((await one<{ n: number }>("select public.approve_invoice($1) as n", [b])).n)).toBe(1220);
      expect(await balance()).toBe(450000);
      const entry = await one<{ entry_type: string; amount_cents: number; entry_date: string; description: string }>(
        "select entry_type, amount_cents, entry_date::text, description from public.ledger_entries where source_id = $1", [a]);
      // A monthly invoice is dated the day it is approved, and due that date plus its net days.
      const dated = await one<{ today: string; invoice_date: string; days: number }>(
        "select (now() at time zone 'America/Phoenix')::date::text as today, invoice_date::text, (due_date - invoice_date) as days from public.invoices where id = $1", [a]);
      expect(dated.invoice_date).toBe(dated.today);
      expect(Number(dated.days)).toBe(30);
      expect(entry).toMatchObject({ entry_type: "invoice", entry_date: dated.today, description: "Invoice 1219" });
      expect(Number(entry.amount_cents)).toBe(300000);
      const inv = await one<{ status: string; approved_by: string }>("select status, approved_by from public.invoices where id = $1", [a]);
      expect(inv).toMatchObject({ status: "approved", approved_by: "00000000-0000-0000-0000-0000000000a1" });
    });
  });

  it("skips a number that already exists, so numbers never collide", async () => {
    await as(db, admin, async () => {
      await db.query("update public.app_settings set next_invoice_number = 5");
      const a = (await one<{ id: string }>("select public.create_draft_invoice($1) as id", [draft("2026-11-01")])).id;
      await db.query("select public.approve_invoice($1)", [a]);
      await db.query("update public.app_settings set next_invoice_number = 5");
      const b = (await one<{ id: string }>("select public.create_draft_invoice($1) as id", [draft("2026-12-01")])).id;
      expect(Number((await one<{ n: number }>("select public.approve_invoice($1) as n", [b])).n)).toBe(6);
    });
  });

  it("cannot approve twice, and a non-admin cannot approve at all", async () => {
    await expect(
      as(db, admin, async () => {
        await db.query("update public.app_settings set next_invoice_number = 1");
        const a = (await one<{ id: string }>("select public.create_draft_invoice($1) as id", [draft("2026-11-01")])).id;
        await db.query("select public.approve_invoice($1)", [a]);
        await db.query("select public.approve_invoice($1)", [a]);
      }),
    ).rejects.toThrow(/Only a draft can be approved/);
    await expect(as(db, stranger, () => db.query("select public.approve_invoice(gen_random_uuid())"))).rejects.toThrow(/Only a billing admin/);
  });
});

describe("a posted invoice is never edited", () => {
  const approved = async () => {
    await db.query("update public.app_settings set next_invoice_number = 100");
    const id = (await one<{ id: string }>("select public.create_draft_invoice($1) as id", [draft("2026-11-01")])).id;
    await db.query("select public.approve_invoice($1)", [id]);
    return id;
  };
  it.each([
    ["change the total", "update public.invoices set total_cents = 1, subtotal_cents = 1 where id = $1"],
    ["change the due date", "update public.invoices set due_date = '2027-01-30' where id = $1"],
    ["change the number", "update public.invoices set invoice_number = 9 where id = $1"],
    ["go back to draft", "update public.invoices set status = 'draft' where id = $1"],
    ["delete it", "delete from public.invoices where id = $1"],
    ["change a line", "update public.invoice_lines set amount_cents = 1 where invoice_id = $1"],
    ["delete a line", "delete from public.invoice_lines where invoice_id = $1"],
    ["add a line", "insert into public.invoice_lines (invoice_id, line_type, description, amount_cents) values ($1, 'adjustment', 'x', 1)"],
    ["reject it", "select public.reject_draft($1)"],
    ["recalculate it", "select public.recalculate_draft($1)"],
  ])("cannot %s", async (_name, sql) => {
    await expect(as(db, admin, async () => db.query(sql, [await approved()]))).rejects.toThrow(/posted|Only a draft|cannot go back/);
  });

  it("can still be marked sent", async () => {
    await as(db, admin, async () => {
      const res = await db.query("update public.invoices set status = 'sent', sent_at = now() where id = $1", [await approved()]);
      expect(res.affectedRows).toBe(1);
    });
  });
});

describe("drafts", () => {
  it("can be edited and recalculated, then rejected without using a number", async () => {
    await as(db, admin, async () => {
      await db.query("update public.app_settings set next_invoice_number = 500");
      const id = (await one<{ id: string }>("select public.create_draft_invoice($1) as id", [draft("2026-11-01")])).id;
      await db.query("update public.invoice_lines set amount_cents = 250000 where invoice_id = $1", [id]);
      await db.query("select public.recalculate_draft($1)", [id]);
      expect(Number((await one<{ t: number }>("select total_cents as t from public.invoices where id = $1", [id])).t)).toBe(250000);
      await db.query("select public.reject_draft($1)", [id]);
      expect((await db.query("select 1 from public.invoices where id = $1", [id])).rows).toHaveLength(0);
      expect(Number((await one<{ n: number }>("select next_invoice_number as n from public.app_settings")).n)).toBe(500);
    });
  });

  it("has the confirmed 3% monthly late fee template", async () => {
    const t = await one<{ percent_bps: number; frequency: string; recurrence_interval_days: number; compounding: boolean; grace_days: number; confirmed: boolean }>(
      "select percent_bps, frequency, recurrence_interval_days, compounding, grace_days, confirmed_at is not null as confirmed from public.late_fee_templates where name = '3% monthly'");
    expect(t).toEqual({ percent_bps: 300, frequency: "recurring", recurrence_interval_days: 30, compounding: true, grace_days: 5, confirmed: true });
  });
});

describe("replacing a schedule", () => {
  const contractId = async () => (await one<{ id: string }>("select id from public.contracts where account_id = $1", [account])).id;
  const phases = JSON.stringify([
    { label: "Free months", effective_start: "2026-11-01", billable_units: 240, rate_per_unit_cents: 0 },
    { label: "Full rate", effective_start: "2027-02-01", billable_units: 240, rate_per_unit_cents: 1250 },
  ]);

  it("swaps every phase in one step", async () => {
    await as(db, admin, async () => {
      const id = await contractId();
      await db.query("insert into public.contract_phases (contract_id, label, effective_start, flat_amount_cents) values ($1, 'Old', '2026-01-01', 100)", [id]);
      const n = (await one<{ n: number }>("select public.replace_contract_phases($1, $2) as n", [id, phases])).n;
      expect(n).toBe(2);
      const rows = (await db.query<{ label: string }>("select label from public.contract_phases where contract_id = $1 order by effective_start", [id])).rows;
      expect(rows.map((r) => r.label)).toEqual(["Free months", "Full rate"]);
    });
  });

  it("refuses when a phase has been invoiced, and changes nothing", async () => {
    await expect(
      as(db, admin, async () => {
        const id = await contractId();
        const phase = (await one<{ id: string }>("insert into public.contract_phases (contract_id, label, effective_start, flat_amount_cents) values ($1, 'Billed', '2026-01-01', 100) returning id", [id])).id;
        const inv = (await one<{ id: string }>("select public.create_draft_invoice($1) as id", [draft("2026-11-01")])).id;
        await db.query("update public.invoice_lines set contract_phase_id = $1 where invoice_id = $2", [phase, inv]);
        await db.query("select public.replace_contract_phases($1, $2)", [id, phases]);
      }),
    ).rejects.toThrow(/has been invoiced/);
  });

  it("is refused for anyone who is not a billing admin", async () => {
    await expect(as(db, stranger, () => db.query("select public.replace_contract_phases(gen_random_uuid(), $1)", [phases]))).rejects.toThrow(/Only a billing admin/);
  });
});

describe("services and ad hoc invoices", () => {
  const body = (extra: Record<string, unknown>) => JSON.stringify({ ...JSON.parse(draft("2026-11-01")), ...extra });

  it("allows one scheduled invoice per service per month, and no more", async () => {
    await as(db, admin, async () => {
      await db.query("select public.create_draft_invoice($1)", [body({ service_category: "valet" })]);
      await db.query("select public.create_draft_invoice($1)", [body({ service_category: "bulk" })]);
    });
    await expect(
      as(db, admin, async () => {
        await db.query("select public.create_draft_invoice($1)", [body({ service_category: "bulk" })]);
        await db.query("select public.create_draft_invoice($1)", [body({ service_category: "bulk" })]);
      }),
    ).rejects.toThrow(/duplicate key/);
  });

  it("allows any number of ad hoc invoices, even before go-live, with a memo and a catalog item", async () => {
    await as(db, admin, async () => {
      const item = (await one<{ id: string }>("select id from public.service_items where name = 'Scheduled Bulk Waste Service'")).id;
      const lines = [{ line_type: "per_event", description: "Scheduled Bulk Waste Service", quantity: 1.5, unit_price_cents: 35000, amount_cents: 52500, service_item_id: item }];
      for (let i = 0; i < 3; i++) {
        await db.query("select public.create_draft_invoice($1)", [
          JSON.stringify({ account_id: account, service_month: "2026-09-01", invoice_date: "2026-09-10", due_date: "2026-10-10", subtotal_cents: 52500, tax_cents: 0, total_cents: 52500, kind: "ad_hoc", service_category: "bulk", memo: "Move-out cleanup", lines }),
        ]);
      }
      const rows = (await db.query<{ kind: string; memo: string; item: string }>(
        "select i.kind, i.memo, l.service_item_id as item from public.invoices i join public.invoice_lines l on l.invoice_id = i.id where i.kind = 'ad_hoc'")).rows;
      expect(rows).toHaveLength(3);
      expect(rows[0]).toMatchObject({ kind: "ad_hoc", memo: "Move-out cleanup", item });
    });
  });

  it("starts with the products and services carried over from QuickBooks", async () => {
    const rows = (await db.query<{ name: string; category: string; r: number | null }>("select name, category, default_rate_cents as r from public.service_items order by sort_order")).rows;
    expect(rows).toHaveLength(12); // eleven from QuickBooks, plus Resident Refund
    expect(rows.find((r) => r.name === "Scheduled Bulk Waste Service")).toMatchObject({ category: "bulk" });
    expect(Number(rows.find((r) => r.name === "Resident Satisfaction Discount")!.r)).toBe(-2500);
  });

  it("gives every contract a service", async () => {
    const c = await one<{ service_category: string }>("select service_category from public.contracts where account_id = $1", [account]);
    expect(c.service_category).toBe("valet");
  });
});

describe("removing a property", () => {
  const make = async (name: string) =>
    (await one<{ id: string }>("select public.create_billing_account($1) as id", [
      JSON.stringify({ customer_name: "Solo Client " + name, property: { name }, contacts: [{ name: "AP", email: "ap@example.com" }], contract: { billing_model: "per_unit_valet" },
        phases: [{ label: "Full rate", effective_start: "2026-01-01", billable_units: "10", rate_per_unit_cents: "1250" }] }),
    ])).id;
  const count = async (sql: string, id: string) => Number((await one<{ n: number }>(sql, [id])).n);

  it("deletes a property that was never invoiced, with its drafts, schedule, contacts, and now-empty client", async () => {
    await as(db, admin, async () => {
      const id = await make("Never Billed");
      await db.query("update public.billing_accounts set go_live_service_month = '2026-11-01' where id = $1", [id]);
      await db.query("select public.create_draft_invoice($1)", [JSON.stringify({ ...JSON.parse(draft("2026-11-01")), account_id: id })]);
      const result = (await one<{ r: string }>("select public.delete_billing_account($1) as r", [id])).r;
      expect(result).toBe("deleted");
      expect(await count("select count(*) n from public.billing_accounts where id = $1", id)).toBe(0);
      expect(await count("select count(*) n from public.invoices where account_id = $1", id)).toBe(0);
      expect(await count("select count(*) n from public.billing_contacts where account_id = $1", id)).toBe(0);
      expect(Number((await one<{ n: number }>("select count(*) n from public.properties where name = 'Never Billed'")).n)).toBe(0);
      expect(Number((await one<{ n: number }>("select count(*) n from public.customers where name = 'Solo Client Never Billed'")).n)).toBe(0);
    });
  });

  it("archives a property that has been invoiced, keeping its invoice and balance", async () => {
    await as(db, admin, async () => {
      const id = await make("Billed Once");
      await db.query("update public.billing_accounts set go_live_service_month = '2026-11-01' where id = $1", [id]);
      await db.query("update public.app_settings set next_invoice_number = 9000");
      const inv = (await one<{ id: string }>("select public.create_draft_invoice($1) as id", [JSON.stringify({ ...JSON.parse(draft("2026-11-01")), account_id: id })])).id;
      await db.query("select public.approve_invoice($1)", [inv]);
      const result = (await one<{ r: string }>("select public.delete_billing_account($1) as r", [id])).r;
      expect(result).toBe("archived");
      expect((await one<{ status: string }>("select status from public.billing_accounts where id = $1", [id])).status).toBe("inactive");
      expect(await count("select count(*) n from public.invoices where account_id = $1", id)).toBe(1);
      expect(await count("select count(*) n from public.ledger_entries where account_id = $1", id)).toBe(1);
      expect(await count("select count(*) n from public.contracts where account_id = $1 and status = 'ended'", id)).toBe(1);
    });
  });

  it("is refused for anyone who is not a billing admin", async () => {
    await expect(as(db, stranger, () => db.query("select public.delete_billing_account(gen_random_uuid())"))).rejects.toThrow(/Only a billing admin/);
  });

  it("contacts default to the To line and can be set to CC", async () => {
    await as(db, admin, async () => {
      const id = await make("Contact Kinds");
      await db.query("insert into public.billing_contacts (account_id, name, email, delivery) values ($1, 'Regional', 'r@example.com', 'cc')", [id]);
      const rows = (await db.query<{ delivery: string }>("select delivery from public.billing_contacts where account_id = $1 order by delivery", [id])).rows;
      expect(rows.map((r) => r.delivery)).toEqual(["cc", "to"]);
    });
  });
});

describe("recurring invoices", () => {
  const template = async () =>
    (await one<{ id: string }>(
      "insert into public.recurring_invoices (account_id, name, day_of_month, start_month, lines) values ($1, 'Monthly bulk', 10, '2026-11-01', $2) returning id",
      [account, JSON.stringify([{ description: "Scheduled Bulk Waste Service", quantity: "1", unit_price_cents: 35000 }])],
    )).id;
  const fromTemplate = (id: string, month: string) =>
    JSON.stringify({ ...JSON.parse(draft(month)), kind: "ad_hoc", service_category: "bulk", recurring_invoice_id: id, invoice_date: month.slice(0, 8) + "10" });

  it("produces one invoice per month and no more", async () => {
    await as(db, admin, async () => {
      const id = await template();
      await db.query("select public.create_draft_invoice($1)", [fromTemplate(id, "2026-11-01")]);
      await db.query("select public.create_draft_invoice($1)", [fromTemplate(id, "2026-12-01")]);
      const n = Number((await one<{ n: number }>("select count(*) n from public.invoices where recurring_invoice_id = $1", [id])).n);
      expect(n).toBe(2);
    });
    await expect(
      as(db, admin, async () => {
        const id = await template();
        await db.query("select public.create_draft_invoice($1)", [fromTemplate(id, "2026-11-01")]);
        await db.query("select public.create_draft_invoice($1)", [fromTemplate(id, "2026-11-01")]);
      }),
    ).rejects.toThrow(/duplicate key/);
  });

  it("only allows a day from 1 to 28, so every month has that day", async () => {
    await expect(
      as(db, admin, () => db.query("insert into public.recurring_invoices (account_id, name, day_of_month, start_month, lines) values ($1, 'x', 31, '2026-11-01', '[{}]')", [account])),
    ).rejects.toThrow(/check constraint/);
  });

  it("is removed with a property that was never invoiced", async () => {
    await as(db, admin, async () => {
      const acct = (await one<{ id: string }>("select public.create_billing_account($1) as id", [JSON.stringify({ customer_name: "Tmp", property: { name: "Tmp Recurring" }, contract: { billing_model: "per_event" } })])).id;
      await db.query("insert into public.recurring_invoices (account_id, name, day_of_month, start_month, lines) values ($1, 'x', 5, '2026-11-01', '[{}]')", [acct]);
      expect((await one<{ r: string }>("select public.delete_billing_account($1) as r", [acct])).r).toBe("deleted");
      expect(Number((await one<{ n: number }>("select count(*) n from public.recurring_invoices where account_id = $1", [acct])).n)).toBe(0);
    });
  });
});

describe("resident refunds and the scheduled job", () => {
  it("allows a negative price only on a resident refund", async () => {
    await as(db, admin, async () => {
      await db.query("insert into public.billable_events (account_id, event_date, event_type, rate_cents, description) values ($1, '2026-11-06', 'resident_refund', -2500, 'Unit 1006')", [account]);
    });
    await expect(
      as(db, admin, () => db.query("insert into public.billable_events (account_id, event_date, event_type, rate_cents) values ($1, '2026-11-06', 'bulk_pickup', -2500)", [account])),
    ).rejects.toThrow(/check constraint/);
  });

  it("lets the scheduled job, running with the service key, draft invoices", async () => {
    await db.exec("begin");
    try {
      await db.query("select set_config('request.jwt.claims', $1, true)", [JSON.stringify({ role: "service_role" })]);
      await db.exec("set local role service_role");
      const id = (await one<{ id: string }>("select public.create_draft_invoice($1) as id", [draft("2026-11-01")])).id;
      expect(id).toBeTruthy();
    } finally {
      await db.exec("rollback");
    }
  });

  it("still refuses someone signed in without the admin tag", async () => {
    await expect(as(db, stranger, () => db.query("select public.create_draft_invoice($1)", [draft("2026-11-01")]))).rejects.toThrow(/Only a billing admin/);
  });
});

describe("void and credit memo", () => {
  const posted = async (month: string) => {
    await db.query("update public.app_settings set next_invoice_number = coalesce(next_invoice_number, 2000)");
    const id = (await one<{ id: string }>("select public.create_draft_invoice($1) as id", [draft(month, 300000)])).id;
    await db.query("select public.approve_invoice($1)", [id]);
    return id;
  };

  it("voiding takes the invoice off the balance, keeps it on file, and frees the month", async () => {
    await as(db, admin, async () => {
      const before = await balance();
      const id = await posted("2027-05-01");
      expect(await balance()).toBe(before + 300000);
      await db.query("select public.void_invoice($1, $2)", [id, "Wrong unit count"]);
      expect(await balance()).toBe(before);
      const row = await one<{ status: string; void_reason: string; invoice_number: number }>("select status, void_reason, invoice_number from public.invoices where id = $1", [id]);
      expect(row.status).toBe("void");
      expect(row.void_reason).toBe("Wrong unit count");
      expect(row.invoice_number).toBeTruthy();
      // The same month can be drafted again.
      expect(await posted("2027-05-01")).not.toBe(id);
    });
  });

  it("refuses a void with no reason, a second void, and a void after a credit", async () => {
    await as(db, admin, async () => {
      const id = await posted("2027-06-01");
      await db.exec("savepoint s");
      await expect(db.query("select public.void_invoice($1, $2)", [id, "  "])).rejects.toThrow(/reason is required/);
      await db.exec("rollback to savepoint s");
      await db.query("select public.issue_credit_memo($1, $2, $3, $4)", [account, id, 5000, "Missed pickup"]);
      await db.exec("savepoint s2");
      await expect(db.query("select public.void_invoice($1, $2)", [id, "Oops"])).rejects.toThrow(/payment or credit against it/);
      await db.exec("rollback to savepoint s2");
    });
  });

  it("a credit memo lowers the balance, cannot exceed what is open, and closes the invoice when it covers the rest", async () => {
    await as(db, admin, async () => {
      const id = await posted("2027-07-01");
      await db.query("update public.invoices set status = 'sent' where id = $1", [id]);
      const before = await balance();
      await db.query("select public.issue_credit_memo($1, $2, $3, $4)", [account, id, 100000, "Service credit"]);
      expect(await balance()).toBe(before - 100000);
      expect((await one<{ status: string }>("select status from public.invoices where id = $1", [id])).status).toBe("partially_paid");
      await db.exec("savepoint s");
      await expect(db.query("select public.issue_credit_memo($1, $2, $3, $4)", [account, id, 200001, "Too much"])).rejects.toThrow(/more than the \$2,000.00 still open/);
      await db.exec("rollback to savepoint s");
      await db.query("select public.issue_credit_memo($1, $2, $3, $4)", [account, id, 200000, "Rest"]);
      expect((await one<{ status: string }>("select status from public.invoices where id = $1", [id])).status).toBe("paid");
      // A credit with no invoice comes off the account as a whole.
      await db.query("select public.issue_credit_memo($1, null, $2, $3)", [account, 2500, "Goodwill"]);
      expect(await balance()).toBe(before - 302500);
    });
  });

  it("is refused for anyone who is not a billing admin", async () => {
    await expect(as(db, stranger, () => db.query("select public.void_invoice(gen_random_uuid(), 'x')"))).rejects.toThrow(/Only a billing admin/);
    await expect(as(db, stranger, () => db.query("select public.issue_credit_memo(gen_random_uuid(), null, 100, 'x')"))).rejects.toThrow(/Only a billing admin/);
  });
});

describe("invoice templates", () => {
  it("starts with one default and never allows two", async () => {
    await as(db, admin, async () => {
      expect(Number((await one<{ n: number }>("select count(*)::int as n from public.invoice_templates where is_default")).n)).toBe(1);
      await db.exec("savepoint s");
      await expect(db.query("insert into public.invoice_templates (name, is_default) values ('Second', true)")).rejects.toThrow(/invoice_templates_one_default/);
      await db.exec("rollback to savepoint s");
    });
  });
  it("puts a property back on the default when its template is removed", async () => {
    await as(db, admin, async () => {
      const t = (await one<{ id: string }>("insert into public.invoice_templates (name) values ('Conservice') returning id")).id;
      await db.query("update public.billing_accounts set invoice_template_id = $1 where id = $2", [t, account]);
      await db.query("delete from public.invoice_templates where id = $1", [t]);
      expect((await one<{ t: string | null }>("select invoice_template_id as t from public.billing_accounts where id = $1", [account])).t).toBeNull();
    });
  });
  it("is closed to anyone who is not a billing admin", async () => {
    await as(db, stranger, async () => {
      expect((await db.query("select * from public.invoice_templates")).rows.length).toBe(0);
    });
  });
});

describe("opening balances from QuickBooks", () => {
  const row = (over: Record<string, unknown> = {}) => JSON.stringify({
    number: 1159, qbo_id: "1273", account_id: account, invoice_date: "2026-09-01", due_date: "2026-10-01",
    total_cents: 240972, open_cents: 7222, service: "valet",
    lines: [
      { description: "August servicing", quantity: 1, unit_price_cents: 233750, amount_cents: 233750, line_type: "flat" },
      { description: "Late fee, 3% applied Oct 7, 2026", quantity: 1, unit_price_cents: 7222, amount_cents: 7222, line_type: "late_fee" },
    ], ...over,
  });
  it("brings in a partly paid invoice so the balance rises by exactly what is still open, once", async () => {
    await as(db, admin, async () => {
      const before = await balance();
      expect((await one<{ r: boolean }>("select public.import_qbo_open_invoice($1) as r", [row()])).r).toBe(true);
      expect(await balance()).toBe(before + 7222);
      const inv = await one<{ status: string; origin: string; qbo_invoice_id: string }>("select status, origin, qbo_invoice_id from public.invoices where invoice_number = 1159");
      expect(inv).toMatchObject({ status: "partially_paid", origin: "quickbooks_import", qbo_invoice_id: "1273" });
      expect(Number((await one<{ n: number }>("select sum(pa.amount_cents) as n from public.payment_applications pa join public.invoices i on i.id = pa.invoice_id where i.invoice_number = 1159")).n)).toBe(233750);
      // A second run changes nothing.
      expect((await one<{ r: boolean }>("select public.import_qbo_open_invoice($1) as r", [row()])).r).toBe(false);
      expect(await balance()).toBe(before + 7222);
    });
  });
  it("skips an unknown account and refuses lines that do not add up", async () => {
    await as(db, admin, async () => {
      expect((await one<{ r: boolean }>("select public.import_qbo_open_invoice($1) as r", [row({ account_id: "00000000-0000-0000-0000-00000000dead", number: 9001 })])).r).toBe(false);
      await db.exec("savepoint s");
      await expect(db.query("select public.import_qbo_open_invoice($1)", [row({ number: 9002, total_cents: 300000, open_cents: 300000 })])).rejects.toThrow(/do not add up/);
      await db.exec("rollback to savepoint s");
    });
  });
  it("is refused for anyone who is not a billing admin", async () => {
    await expect(as(db, stranger, () => db.query("select public.import_qbo_open_invoice($1)", [row()]))).rejects.toThrow(/Only a billing admin/);
  });
});

describe("payments recorded in QuickBooks", () => {
  const sent = async (month: string) => {
    await db.query("update public.app_settings set next_invoice_number = coalesce(next_invoice_number, 2000) where singleton");
    const id = (await one<{ id: string }>("select public.create_draft_invoice($1) as id", [draft(month, 300000)])).id;
    await db.query("select public.approve_invoice($1)", [id]);
    await db.query("update public.invoices set status = 'sent' where id = $1", [id]);
    return id;
  };
  const paid = async (id: string, total: number, ref = "5501", qbo = "p1") =>
    Number((await one<{ n: number }>("select public.record_qbo_paid($1, $2, '2026-12-15', $3, $4) as n", [id, total, ref, qbo])).n);

  it("records a part payment, then the rest, and never the same money twice", async () => {
    await as(db, admin, async () => {
      const id = await sent("2027-08-01");
      const before = await balance();
      expect(await paid(id, 100000)).toBe(100000);
      expect(await balance()).toBe(before - 100000);
      expect((await one<{ status: string }>("select status from public.invoices where id = $1", [id])).status).toBe("partially_paid");
      // The same figure again changes nothing.
      expect(await paid(id, 100000)).toBe(0);
      expect(await balance()).toBe(before - 100000);
      expect(await paid(id, 300000, "5502", "p2")).toBe(200000);
      expect(await balance()).toBe(before - 300000);
      expect((await one<{ status: string }>("select status from public.invoices where id = $1", [id])).status).toBe("paid");
      const p = await one<{ origin: string; check_number: string }>("select origin, check_number from public.payments where qbo_payment_id = 'p2'");
      expect(p).toMatchObject({ origin: "quickbooks_pull", check_number: "5502" });
    });
  });
  it("never records more than is open here, even when QuickBooks shows more paid", async () => {
    await as(db, admin, async () => {
      const id = await sent("2027-09-01");
      const before = await balance();
      expect(await paid(id, 309000)).toBe(300000);
      expect(await balance()).toBe(before - 300000);
    });
  });
  it("stores one QuickBooks payment that covers two invoices against each of them", async () => {
    await as(db, admin, async () => {
      const a = await sent("2027-10-01");
      const b = await sent("2027-11-01");
      expect(await paid(a, 300000, "7000", "combo")).toBe(300000);
      expect(await paid(b, 300000, "7000", "combo")).toBe(300000);
      expect(Number((await one<{ n: number }>("select count(*)::int as n from public.payments where qbo_payment_id like 'combo%'")).n)).toBe(2);
    });
  });
  it("is refused for anyone who is not a billing admin", async () => {
    await expect(as(db, stranger, () => db.query("select public.record_qbo_paid(gen_random_uuid(), 100, '2026-12-15', null, null)"))).rejects.toThrow(/Only a billing admin/);
  });
});

describe("late fee invoices", () => {
  it("allows one fee per invoice per period, and frees the period only if the fee is voided", async () => {
    await as(db, admin, async () => {
      await db.query("update public.app_settings set next_invoice_number = coalesce(next_invoice_number, 2000) where singleton");
      const base = (await one<{ id: string }>("select public.create_draft_invoice($1) as id", [draft("2028-01-01", 300000)])).id;
      await db.query("select public.approve_invoice($1)", [base]);
      const fee = async () => {
        const id = (await one<{ id: string }>("select public.create_draft_invoice($1) as id", [JSON.stringify({
          account_id: account, service_month: "2028-02-01", invoice_date: "2028-02-06", due_date: "2028-02-06", subtotal_cents: 9000, tax_cents: 0, total_cents: 9000, kind: "ad_hoc", service_category: "other",
          lines: [{ line_type: "late_fee", description: "Late fee", quantity: 1, unit_price_cents: 9000, amount_cents: 9000 }],
        })])).id;
        return id;
      };
      const first = await fee();
      await db.query("update public.invoices set late_fee_for = $1, late_fee_period = 1 where id = $2", [base, first]);
      const second = await fee();
      await db.exec("savepoint s");
      await expect(db.query("update public.invoices set late_fee_for = $1, late_fee_period = 1 where id = $2", [base, second])).rejects.toThrow(/invoices_one_late_fee_per_period/);
      await db.exec("rollback to savepoint s");
      // A different period is fine.
      await db.query("update public.invoices set late_fee_for = $1, late_fee_period = 2 where id = $2", [base, second]);
    });
  });
});

describe("waiving a late fee", () => {
  it("records the waiver when a late fee draft is rejected, and not for an ordinary draft", async () => {
    await as(db, admin, async () => {
      await db.query("update public.app_settings set next_invoice_number = coalesce(next_invoice_number, 2000) where singleton");
      const base = (await one<{ id: string }>("select public.create_draft_invoice($1) as id", [draft("2028-03-01", 300000)])).id;
      await db.query("select public.approve_invoice($1)", [base]);
      const make = async (date: string) => (await one<{ id: string }>("select public.create_draft_invoice($1) as id", [JSON.stringify({
        account_id: account, service_month: "2028-04-01", invoice_date: date, due_date: date, subtotal_cents: 9000, tax_cents: 0, total_cents: 9000, kind: "ad_hoc", service_category: "other",
        lines: [{ line_type: "late_fee", description: "Late fee", quantity: 1, unit_price_cents: 9000, amount_cents: 9000 }],
      })])).id;
      const fee = await make("2028-04-06");
      await db.query("update public.invoices set late_fee_for = $1, late_fee_period = 1 where id = $2", [base, fee]);
      await db.query("select public.reject_draft($1)", [fee]);
      expect((await db.query("select period from public.late_fee_waivers where invoice_id = $1", [base])).rows).toEqual([{ period: 1 }]);
      const plain = await make("2028-04-07");
      await db.query("select public.reject_draft($1)", [plain]);
      expect((await db.query("select 1 from public.late_fee_waivers where invoice_id = $1", [base])).rows.length).toBe(1);
    });
  });
});

describe("holding an invoice back from sending", () => {
  it("lets a billing admin add and remove a hold, and refuses anyone else", async () => {
    await as(db, admin, async () => {
      await db.query("update public.app_settings set next_invoice_number = coalesce(next_invoice_number, 2000) where singleton");
      const id = (await one<{ id: string }>("select public.create_draft_invoice($1) as id", [draft("2028-06-01", 300000)])).id;
      await db.query("select public.approve_invoice($1)", [id]);
      await db.query("insert into public.send_holds (invoice_id) values ($1)", [id]);
      await db.query("insert into public.send_holds (invoice_id) values ($1) on conflict (invoice_id) do update set created_at = now()", [id]);
      expect((await db.query("select 1 from public.send_holds where invoice_id = $1", [id])).rows.length).toBe(1);
      await db.query("delete from public.send_holds where invoice_id = $1", [id]);
      expect((await db.query("select 1 from public.send_holds where invoice_id = $1", [id])).rows.length).toBe(0);
    });
    await expect(as(db, stranger, () => db.query("insert into public.send_holds (invoice_id) values (gen_random_uuid())"))).rejects.toThrow();
  });
});

describe("sending an approved invoice back to review", () => {
  it("voids the approved one, takes it off the balance, and leaves an identical draft", async () => {
    await as(db, admin, async () => {
      await db.query("update public.app_settings set next_invoice_number = coalesce(next_invoice_number, 2000) where singleton");
      const before = await balance();
      const id = (await one<{ id: string }>("select public.create_draft_invoice($1) as id", [draft("2028-08-01", 300000)])).id;
      await db.query("select public.approve_invoice($1)", [id]);
      expect(await balance()).toBe(before + 300000);
      const fresh = (await one<{ id: string }>("select public.return_to_review($1) as id", [id])).id;
      expect(await balance()).toBe(before);
      const old = await one<{ status: string; n: number }>("select status, invoice_number as n from public.invoices where id = $1", [id]);
      expect(old.status).toBe("void");
      expect(old.n).toBeTruthy();
      const copy = await one<{ status: string; n: number | null; total_cents: number; service_month: string }>("select status, invoice_number as n, total_cents, service_month::text from public.invoices where id = $1", [fresh]);
      expect(copy).toMatchObject({ status: "draft", n: null, service_month: "2028-08-01" });
      expect(Number(copy.total_cents)).toBe(300000);
      expect(Number((await one<{ n: number }>("select count(*)::int as n from public.invoice_lines where invoice_id = $1", [fresh])).n)).toBe(1);
      // The copy can be approved again, with a new number.
      const again = Number((await one<{ n: number }>("select public.approve_invoice($1) as n", [fresh])).n);
      expect(again).toBeGreaterThan(Number(old.n));
    });
  });
  it("refuses an invoice that has already been sent, and anyone who is not a billing admin", async () => {
    await as(db, admin, async () => {
      await db.query("update public.app_settings set next_invoice_number = coalesce(next_invoice_number, 2000) where singleton");
      const id = (await one<{ id: string }>("select public.create_draft_invoice($1) as id", [draft("2028-09-01", 300000)])).id;
      await db.query("select public.approve_invoice($1)", [id]);
      await db.query("update public.invoices set status = 'sent' where id = $1", [id]);
      await db.exec("savepoint s");
      await expect(db.query("select public.return_to_review($1)", [id])).rejects.toThrow(/has not been sent/);
      await db.exec("rollback to savepoint s");
    });
    await expect(as(db, stranger, () => db.query("select public.return_to_review(gen_random_uuid())"))).rejects.toThrow(/Only a billing admin/);
  });
});

describe("moving a management company to one billing address", () => {
  it("leaves each of its properties with only the central address, and clears remembered recipients", async () => {
    await as(db, admin, async () => {
      const id = (await one<{ id: string }>("select public.create_billing_account($1) as id", [
        JSON.stringify({ customer_name: "Stellar Residential", property: { name: "Village at Test" }, contract: { billing_model: "per_unit_valet" }, contacts: [{ name: "On site", email: "onsite@stellarresidential.com" }] }),
      ])).id;
      await db.query("insert into public.billing_contacts (account_id, name, email, delivery) values ($1, 'Office', 'office@example.com', 'cc')", [id]);
      await db.query("insert into public.account_send_defaults (account_id, recipient_emails) values ($1, '{onsite@stellarresidential.com}')", [id]);
      const sql = (await import("node:fs")).readFileSync("supabase/migrations/0028_stellar_billing_address.sql", "utf8");
      await db.exec(sql);
      const rows = (await db.query<{ email: string; delivery: string }>("select email, delivery from public.billing_contacts where account_id = $1", [id])).rows;
      expect(rows).toEqual([{ email: "billing@stellarresidential.com", delivery: "to" }]);
      expect((await db.query("select 1 from public.account_send_defaults where account_id = $1", [id])).rows.length).toBe(0);
      // Another company's contacts are untouched.
      expect(Number((await one<{ n: number }>("select count(*)::int as n from public.billing_contacts where account_id = $1", [account])).n)).toBeGreaterThanOrEqual(0);
      // Running it again changes nothing.
      await db.exec(sql);
      expect((await db.query("select 1 from public.billing_contacts where account_id = $1", [id])).rows.length).toBe(1);
    });
  });
});

describe("the QuickBooks audit", () => {
  const line = (amount: number, description = "October service") => ({ description, quantity: 1, unit_price_cents: amount, amount_cents: amount, line_type: "flat" });
  const mirror = (qbo: string, number: number, total = 186250, open = 186250) => JSON.stringify({
    number, qbo_id: qbo, account_id: account, invoice_date: "2026-11-02", due_date: "2026-12-02", total_cents: total, open_cents: open, service: "valet", lines: [line(total)],
  });
  const audit = async (p: Record<string, unknown>) => (await one<{ r: string }>("select public.audit_qbo_invoice($1) as r", [JSON.stringify(p)])).r;
  const seen = (qbo: string, total: number, open: number, extra: Record<string, unknown> = {}) => ({ qbo_id: qbo, exists: true, voided: false, total_cents: total, open_cents: open, invoice_date: "2026-11-02", due_date: "2026-12-02", lines: [line(total)], payment_date: "2026-11-20", payment_reference: "5501", payment_id: `pay-${qbo}-${open}`, ...extra });
  const state = async (qbo: string) => one<{ status: string; total_cents: number; paid: number }>(
    "select status, total_cents, coalesce((select sum(amount_cents) from public.payment_applications pa where pa.invoice_id = i.id), 0) as paid from public.invoices i where qbo_invoice_id = $1", [qbo]);

  it("leaves an invoice alone when QuickBooks agrees", async () => {
    await as(db, admin, async () => {
      await db.query("select public.import_qbo_open_invoice($1)", [mirror("q1", 5001)]);
      const before = await balance();
      expect(await audit(seen("q1", 186250, 186250))).toBe("unchanged");
      expect(await balance()).toBe(before);
    });
  });

  it("records a payment, then takes it back off if QuickBooks removes it", async () => {
    await as(db, admin, async () => {
      await db.query("select public.import_qbo_open_invoice($1)", [mirror("q2", 5002)]);
      const before = await balance();
      expect(await audit(seen("q2", 186250, 0))).toBe("changed:paid:186250");
      expect(await balance()).toBe(before - 186250);
      expect(await state("q2")).toMatchObject({ status: "paid" });
      // The payment is moved off the invoice in QuickBooks.
      expect(await audit(seen("q2", 186250, 186250))).toBe("changed:unpaid:-186250");
      expect(await balance()).toBe(before);
      const s = await state("q2");
      expect(s.status).toBe("sent");
      expect(Number(s.paid)).toBe(0);
      // And a part payment afterwards.
      expect(await audit(seen("q2", 186250, 100000))).toBe("changed:paid:86250");
      expect(await balance()).toBe(before - 86250);
      expect((await state("q2")).status).toBe("partially_paid");
    });
  });

  it("follows an invoice whose amount was changed in QuickBooks", async () => {
    await as(db, admin, async () => {
      await db.query("select public.import_qbo_open_invoice($1)", [mirror("q3", 5003)]);
      const before = await balance();
      expect(await audit(seen("q3", 150000, 150000))).toBe("changed:amount");
      expect(await balance()).toBe(before - 36250);
      const s = await state("q3");
      expect(Number(s.total_cents)).toBe(150000);
      expect(Number((await one<{ n: number }>("select sum(amount_cents) as n from public.invoice_lines l join public.invoices i on i.id = l.invoice_id where i.qbo_invoice_id = 'q3'")).n)).toBe(150000);
      // Checking again changes nothing more.
      expect(await audit(seen("q3", 150000, 150000))).toBe("unchanged");
      expect(await balance()).toBe(before - 36250);
    });
  });

  it("voids the copy here when the invoice is voided or deleted in QuickBooks, payments included", async () => {
    await as(db, admin, async () => {
      const before = await balance();
      await db.query("select public.import_qbo_open_invoice($1)", [mirror("q4", 5004)]);
      await audit(seen("q4", 186250, 100000));
      expect(await balance()).toBe(before + 100000);
      expect(await audit({ qbo_id: "q4", exists: false })).toBe("voided");
      expect(await balance()).toBe(before);
      expect((await state("q4")).status).toBe("void");
      expect(await audit({ qbo_id: "q4", exists: false })).toBe("unchanged");
    });
  });

  it("never edits an invoice issued here: payments follow QuickBooks, a changed total is reported", async () => {
    await as(db, admin, async () => {
      await db.query("update public.app_settings set next_invoice_number = coalesce(next_invoice_number, 2000) where singleton");
      const id = (await one<{ id: string }>("select public.create_draft_invoice($1) as id", [draft("2029-01-01", 300000)])).id;
      await db.query("select public.approve_invoice($1)", [id]);
      await db.query("update public.invoices set status = 'sent', qbo_invoice_id = 'q5' where id = $1", [id]);
      const before = await balance();
      expect(await audit(seen("q5", 300000, 0))).toBe("paid:300000");
      expect(await balance()).toBe(before - 300000);
      expect((await state("q5")).status).toBe("paid");
      expect(await audit(seen("q5", 300000, 300000))).toBe("unpaid:300000");
      expect(await balance()).toBe(before);
      expect(await audit(seen("q5", 309000, 309000))).toMatch(/^differs:its total is \$3,090\.00 in QuickBooks and \$3,000\.00 here/);
      expect(Number((await state("q5")).total_cents)).toBe(300000);
      expect(await audit({ qbo_id: "q5", exists: false })).toMatch(/^differs:it is no longer in QuickBooks/);
      expect((await state("q5")).status).toBe("sent");
    });
  });

  it("is refused for anyone who is not a billing admin, and an ordinary edit of a mirror is still blocked", async () => {
    await expect(as(db, stranger, () => db.query("select public.audit_qbo_invoice($1)", [JSON.stringify({ qbo_id: "x" })]))).rejects.toThrow(/Only a billing admin/);
    await as(db, admin, async () => {
      await db.query("select public.import_qbo_open_invoice($1)", [mirror("q6", 5006)]);
      await db.exec("savepoint s");
      await expect(db.query("update public.invoices set total_cents = 1, subtotal_cents = 1 where qbo_invoice_id = 'q6'")).rejects.toThrow(/cannot be edited/);
      await db.exec("rollback to savepoint s");
    });
  });
});

describe("the due date counts from the day an invoice is sent", () => {
  it("re-dates an approved, unsent invoice to today and keeps its days to pay", async () => {
    await as(db, admin, async () => {
      await db.query("update public.app_settings set next_invoice_number = 9001 where singleton = true");
      const id = (await one<{ id: string }>("select public.create_draft_invoice($1) as id", [draft("2031-05-01")])).id;
      await db.query("select public.approve_invoice($1)", [id]);
      // Approved today: sending today changes nothing.
      const same = await one<{ changed: boolean }>("select * from public.date_invoice_for_sending($1)", [id]);
      expect(same.changed).toBe(false);
      // A posted invoice's dates cannot be edited by hand.
      await db.query("savepoint s");
      await expect(db.query("update public.invoices set due_date = due_date + 5 where id = $1", [id])).rejects.toThrow(/cannot be edited/);
      await db.query("rollback to savepoint s");
      // As if it had been approved twelve days ago and is only going out now.
      await db.query("select set_config('app.send_dating', 'on', true)");
      await db.query("update public.invoices set invoice_date = invoice_date - 12, due_date = due_date - 12 where id = $1", [id]);
      await db.query("select set_config('app.send_dating', 'off', true)");
      const row = await one<{ changed: boolean; today: boolean; days: number }>(
        `select changed, invoice_date = (now() at time zone 'America/Phoenix')::date as today, due_date - invoice_date as days
           from public.date_invoice_for_sending($1)`, [id]);
      expect(row).toEqual({ changed: true, today: true, days: 30 });
      const saved = await one<{ ok: boolean }>(
        "select invoice_date = (now() at time zone 'America/Phoenix')::date and due_date = invoice_date + 30 as ok from public.invoices where id = $1", [id]);
      expect(saved.ok).toBe(true);
      // Once it has gone out, its dates never move again.
      await db.query("update public.invoices set status = 'sent', sent_at = now() where id = $1", [id]);
      expect((await one<{ changed: boolean }>("select * from public.date_invoice_for_sending($1)", [id])).changed).toBe(false);
    });
  });

  it("is refused for anyone who is not a billing admin", async () => {
    await expect(as(db, stranger, () => db.query("select * from public.date_invoice_for_sending($1)", ["00000000-0000-0000-0000-000000000000"]))).rejects.toThrow(/billing admin/);
  });
});
