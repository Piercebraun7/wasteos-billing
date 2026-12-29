import Link from "next/link";
import { SubmitButton } from "@/components/submit-button";
import { PropertyTabs } from "@/components/section-tabs";
import { Card, Field, Notice, PageHeader, inputClass, primaryButton, secondaryButton } from "@/components/ui";
import { requireAdmin } from "@/lib/auth";
import { saveManagers } from "../actions";

type Row = { id: string; status: string; property: { name: string } | null; customer: { id: string; name: string } | null };

export default async function ManagersPage({ searchParams }: { searchParams: Promise<{ saved?: string; error?: string }> }) {
  const { supabase } = await requireAdmin();
  const { saved, error: errorMessage } = await searchParams;
  const [accounts, customers] = await Promise.all([
    supabase.from("billing_accounts").select("id, status, property:properties(name), customer:customers(id, name)").eq("status", "active"),
    supabase.from("customers").select("id, name").order("name"),
  ]);
  const rows = ((accounts.data ?? []) as unknown as Row[]).sort((a, b) => (a.property?.name ?? "").localeCompare(b.property?.name ?? ""));
  const companies = customers.data ?? [];
  const failed = accounts.error ?? customers.error;

  return (
    <div className="space-y-6">
      <PageHeader eyebrow="Clients and their properties" title="Property managers" description="Which property management company each property is billed to. Change as many as you like, then save once." />
      <PropertyTabs current="managers" />
      {saved && <Notice kind="ok">{saved}</Notice>}
      {errorMessage && <Notice kind="error">{errorMessage}</Notice>}
      {failed && <Notice kind="error">Could not load the list: {failed.message}</Notice>}

      <Card title="Add a property management company" description="Add the company here first, then choose it for its properties below.">
        <form action={saveManagers} className="flex flex-wrap items-end gap-3">
          <Field label="Company name" className="min-w-64 flex-1">
            <input name="new_customer_name" required placeholder="For example Hightower Asset Management" className={inputClass} />
          </Field>
          <SubmitButton className={secondaryButton}>Add company</SubmitButton>
        </form>
      </Card>

      <Card title="Each property and its company" description="Balances, invoices and contacts stay with the property when it moves. Invoices already sent are not changed.">
        <form action={saveManagers} className="space-y-4">
          <ul className="divide-y divide-line">
            {rows.map((r) => (
              <li key={r.id} className="grid items-center gap-2 py-3 sm:grid-cols-2 sm:gap-6">
                <Link href={`/accounts/${r.id}`} className="font-medium text-ink hover:underline">{r.property?.name ?? "Unnamed property"}</Link>
                <div>
                  <input type="hidden" name={`was_${r.id}`} value={r.customer?.id ?? ""} />
                  <select name={`client_${r.id}`} defaultValue={r.customer?.id ?? ""} aria-label={`Company for ${r.property?.name ?? "this property"}`} className={inputClass}>
                    {companies.map((c) => (
                      <option key={c.id} value={c.id}>{c.name}</option>
                    ))}
                  </select>
                </div>
              </li>
            ))}
          </ul>
          <SubmitButton className={primaryButton}>Save changes</SubmitButton>
        </form>
      </Card>
    </div>
  );
}
