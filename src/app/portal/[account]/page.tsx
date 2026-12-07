import Link from "next/link";
import { notFound } from "next/navigation";
import { CustomerAccount, type CustomerInvoice } from "@/components/customer-account";
import { SubmitButton } from "@/components/submit-button";
import { inputClass, Notice, secondaryButton } from "@/components/ui";
import { requireCustomer } from "@/lib/auth";
import { todayInPhoenix } from "@/lib/billing/dates";
import { formatDate } from "@/lib/format";
import { askAboutInvoice, setPassword } from "../actions";

export default async function PortalAccount({ params, searchParams }: { params: Promise<{ account: string }>; searchParams: Promise<{ saved?: string; error?: string }> }) {
  const { supabase, user, accountIds } = await requireCustomer();
  const { account: id } = await params;
  const { saved, error } = await searchParams;
  if (!accountIds.includes(id)) notFound();
  const today = todayInPhoenix();

  // Every read here goes through the database's own access rules for this person.
  const [account, invoices, applications, credits, messages] = await Promise.all([
    supabase.from("billing_accounts").select("id, property:properties(name)").eq("id", id).maybeSingle(),
    supabase.from("invoices").select("id, invoice_number, kind, service_category, service_month, invoice_date, due_date, total_cents").eq("account_id", id).in("status", ["sent", "partially_paid", "paid"]).order("invoice_date", { ascending: false }),
    supabase.from("payment_applications").select("invoice_id, amount_cents").eq("account_id", id),
    supabase.from("credit_memos").select("invoice_id, amount_cents").eq("account_id", id),
    supabase.from("portal_messages").select("invoice_id, kind, created_at").eq("account_id", id).eq("user_id", user.id).order("created_at", { ascending: false }),
  ]);
  if (!account.data) notFound();
  const reduced = new Map<string, number>();
  for (const r of [...(applications.data ?? []), ...(credits.data ?? [])]) if (r.invoice_id) reduced.set(r.invoice_id, (reduced.get(r.invoice_id) ?? 0) + Number(r.amount_cents));
  const list: CustomerInvoice[] = (invoices.data ?? []).map((i) => {
    const remaining = Math.max(0, Number(i.total_cents) - (reduced.get(i.id) ?? 0));
    return {
      id: i.id, number: Number(i.invoice_number), kind: i.kind, serviceCategory: i.service_category, serviceMonth: i.service_month,
      invoiceDate: i.invoice_date, dueDate: i.due_date, totalCents: Number(i.total_cents), remainingCents: remaining, overdue: remaining > 0 && i.due_date < today,
    };
  });
  const open = list.filter((i) => i.remainingCents > 0);
  const asked = new Map<string, { kind: string; created_at: string }>();
  for (const m of messages.data ?? []) if (!asked.has(m.invoice_id)) asked.set(m.invoice_id, m);
  const property = account.data.property as unknown as { name: string };

  return (
    <div className="space-y-5">
      {accountIds.length > 1 && <Link href="/portal" className="text-sm font-medium text-slate-600 underline">All your properties</Link>}
      {saved && <Notice kind="ok">{saved}</Notice>}
      {error && <Notice kind="error">{error}</Notice>}
      <CustomerAccount
        propertyName={property.name}
        clientName=""
        // What is open on the invoices sent to this property.
        balanceCents={open.reduce((sum, i) => sum + i.remainingCents, 0)}
        invoices={list}
        pdfHref={(invoiceId) => `/portal/${id}/invoice/${invoiceId}`}
        actions={
          open.length > 0 ? (
            <a href={`/portal/${id}/statement`} target="_blank" rel="noreferrer" className="flex h-11 items-center rounded-full bg-white px-5 text-sm font-semibold text-ink hover:bg-white/90">
              Download statement of open invoices
            </a>
          ) : undefined
        }
        under={(i) => {
          const before = asked.get(i.id);
          return (
            <details className="text-sm">
              <summary className="cursor-pointer text-slate-600 underline-offset-4 hover:underline">
                <a href={`/portal/${id}/invoice/${i.id}`} target="_blank" rel="noreferrer" className="mr-4 font-medium text-ink underline sm:hidden">Open PDF</a>
                Ask a question or dispute this invoice
                {before && <span className="ml-2 text-mute">· you {before.kind === "dispute" ? "disputed it" : "asked"} on {formatDate(before.created_at.slice(0, 10))}</span>}
              </summary>
              <form action={askAboutInvoice} className="mt-3 space-y-3 rounded-2xl border border-line bg-slate-50 p-4">
                <input type="hidden" name="account_id" value={id} />
                <input type="hidden" name="invoice_id" value={i.id} />
                <div className="flex flex-wrap gap-x-6 gap-y-2 text-slate-700">
                  <label className="flex items-center gap-2"><input type="radio" name="kind" value="question" defaultChecked className="size-4" /> I have a question</label>
                  <label className="flex items-center gap-2"><input type="radio" name="kind" value="dispute" className="size-4" /> I dispute this invoice</label>
                </div>
                <textarea name="message" required maxLength={2000} rows={3} placeholder={`Your message about invoice ${i.number}`} aria-label={`Message about invoice ${i.number}`} className={`${inputClass} h-auto py-2.5`} />
                <p className="text-xs text-mute">This goes to the Kaizen Waste billing team, who will reply by email. It does not change the invoice or its due date.</p>
                <SubmitButton className={secondaryButton}>Send to Kaizen Waste</SubmitButton>
              </form>
            </details>
          );
        }}
      />

      <details className="rounded-3xl border border-line bg-white p-5 text-sm">
        <summary className="cursor-pointer font-medium text-ink">Set a password (optional)</summary>
        <p className="mt-2 text-mute">You can always sign in with a link sent to {user.email}. If you would rather use a password, set one here.</p>
        <form action={setPassword} className="mt-3 grid gap-3 sm:grid-cols-[1fr_1fr_auto]">
          <input type="hidden" name="account_id" value={id} />
          <input name="password" type="password" required minLength={10} autoComplete="new-password" placeholder="New password, 10 characters or more" aria-label="New password" className={inputClass} />
          <input name="again" type="password" required minLength={10} autoComplete="new-password" placeholder="Type it again" aria-label="Type the password again" className={inputClass} />
          <SubmitButton className={secondaryButton}>Save password</SubmitButton>
        </form>
      </details>
    </div>
  );
}
