import Link from "next/link";
import { redirect } from "next/navigation";
import { requireCustomer } from "@/lib/auth";
import { formatCents } from "@/lib/money";

/** A customer with one property goes straight to it. With several, they choose. */
export default async function PortalHome() {
  const { supabase, accountIds } = await requireCustomer();
  if (accountIds.length === 1) redirect(`/portal/${accountIds[0]}`);
  const [accounts, invoices, applications, credits] = await Promise.all([
    supabase.from("billing_accounts").select("id, property:properties(name, city, state)").in("id", accountIds),
    supabase.from("invoices").select("id, account_id, total_cents").in("account_id", accountIds).in("status", ["sent", "partially_paid"]),
    supabase.from("payment_applications").select("invoice_id, amount_cents").in("account_id", accountIds),
    supabase.from("credit_memos").select("invoice_id, amount_cents").in("account_id", accountIds),
  ]);
  const reduced = new Map<string, number>();
  for (const r of [...(applications.data ?? []), ...(credits.data ?? [])]) if (r.invoice_id) reduced.set(r.invoice_id, (reduced.get(r.invoice_id) ?? 0) + Number(r.amount_cents));
  const owed = new Map<string, number>();
  for (const i of invoices.data ?? []) owed.set(i.account_id, (owed.get(i.account_id) ?? 0) + Math.max(0, Number(i.total_cents) - (reduced.get(i.id) ?? 0)));
  const rows = ((accounts.data ?? []) as unknown as { id: string; property: { name: string; city: string | null; state: string | null } }[]).sort((a, b) => a.property.name.localeCompare(b.property.name));

  return (
    <div className="space-y-5">
      <div>
        <p className="font-mono text-[11px] font-medium uppercase tracking-[0.16em] text-mute">Your account with Kaizen Waste</p>
        <h1 className="mt-1 text-3xl font-extrabold tracking-tight text-ink">Your properties</h1>
      </div>
      <ul className="divide-y divide-line overflow-hidden rounded-3xl border border-line bg-white">
        {rows.map((a) => (
          <li key={a.id}>
            <Link href={`/portal/${a.id}`} className="flex items-center justify-between gap-4 px-5 py-4 hover:bg-slate-50">
              <span>
                <span className="block font-medium text-ink">{a.property.name}</span>
                <span className="block text-sm text-mute">{[a.property.city, a.property.state].filter(Boolean).join(", ")}</span>
              </span>
              <span className="text-right">
                <span className="block text-[17px] font-semibold tabular-nums text-ink">{formatCents(owed.get(a.id) ?? 0)}</span>
                <span className="block text-sm text-mute">open</span>
              </span>
            </Link>
          </li>
        ))}
      </ul>
    </div>
  );
}
