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
