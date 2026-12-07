import Link from "next/link";
import { SettingsTabs } from "@/components/section-tabs";
import { SubmitButton } from "@/components/submit-button";
import { Card, Empty, inputClass, Notice, PageHeader, primaryButton, secondaryButton } from "@/components/ui";
import { requireAdmin } from "@/lib/auth";
import { emailIsConnected } from "@/lib/email/resend";
import { formatDate } from "@/lib/format";
import { siteUrl } from "@/lib/portal/link";
import { addLogin, markHandled, removeLogin, saveAccess, sendLink } from "./actions";

type Person = { user_id: string; email: string; name: string | null; last_link_sent_at: string | null; created_at: string };
type Account = { id: string; property: { name: string }; customer: { name: string }; contacts: { email: string; name: string; is_active: boolean }[] };
type Message = { id: string; account_id: string; invoice_id: string; email: string; kind: string; message: string; created_at: string; handled_at: string | null; invoice: { invoice_number: number | null } | null };

export default async function LoginsPage({ searchParams }: { searchParams: Promise<{ saved?: string; error?: string }> }) {
  const { supabase } = await requireAdmin();
  const { saved, error } = await searchParams;
  const [people, access, accounts, messages] = await Promise.all([
    supabase.from("portal_users").select("user_id, email, name, last_link_sent_at, created_at").order("email"),
    supabase.from("portal_access").select("user_id, account_id"),
    supabase.from("billing_accounts").select("id, property:properties(name), customer:customers(name), contacts:billing_contacts(email, name, is_active)").eq("status", "active"),
    supabase.from("portal_messages").select("id, account_id, invoice_id, email, kind, message, created_at, handled_at, invoice:invoices(invoice_number)").order("created_at", { ascending: false }).limit(50),
  ]);
  const properties = ((accounts.data ?? []) as unknown as Account[]).sort((a, b) => a.property.name.localeCompare(b.property.name));
  const nameOf = new Map(properties.map((p) => [p.id, p.property.name]));
  const sees = new Map<string, Set<string>>();
  for (const a of access.data ?? []) sees.set(a.user_id, (sees.get(a.user_id) ?? new Set()).add(a.account_id));
  const list = (people.data ?? []) as Person[];
  const inbox = (messages.data ?? []) as unknown as Message[];
  const waiting = inbox.filter((m) => !m.handled_at);
  const ready = Boolean(process.env.SUPABASE_SECRET_KEY) && emailIsConnected();
  const contactEmails = [...new Set(properties.flatMap((p) => p.contacts.filter((c) => c.is_active).map((c) => c.email.toLowerCase())))].sort();

  const propertyTicks = (ticked: Set<string>) => (
    <div className="grid max-h-72 gap-x-6 gap-y-1.5 overflow-y-auto rounded-2xl border border-line p-3 sm:grid-cols-2 xl:grid-cols-3">
      {properties.map((p) => (
        <label key={p.id} className="flex items-start gap-2 text-sm text-slate-700">
          <input type="checkbox" name="account" value={p.id} defaultChecked={ticked.has(p.id)} className="mt-0.5 size-4" />
          <span>{p.property.name} <span className="text-mute">· {p.customer.name}</span></span>
        </label>
      ))}
    </div>
  );

  return (
    <div className="space-y-6">
      <PageHeader eyebrow="Set once" title="Settings" />
      <SettingsTabs current="logins" />
      {saved && <Notice kind="ok">{saved}</Notice>}
      {error && <Notice kind="error">{error}</Notice>}
      {!ready && <Notice kind="info">Customer logins need two settings in Vercel that are not both there yet: SUPABASE_SECRET_KEY and the email key. Until then nothing on this page can be sent.</Notice>}

      <Card title={`Questions and disputes from customers${waiting.length ? `: ${waiting.length} waiting` : ""}`} description="Sent from a customer's own page. Nothing on the invoice changes until you act. You also get each one by email.">
        {inbox.length === 0 ? (
          <p className="text-sm text-mute">Nothing yet.</p>
        ) : (
          <ul className="divide-y divide-line">
            {inbox.map((m) => (
              <li key={m.id} className={`flex flex-wrap items-start justify-between gap-3 py-3 ${m.handled_at ? "opacity-60" : ""}`}>
                <div className="min-w-0 flex-1">
                  <p className="text-sm text-mute">
                    <span className={`mr-2 rounded-full px-2.5 py-0.5 text-xs font-medium ring-1 ${m.kind === "dispute" ? "bg-red-50 text-red-700 ring-red-200" : "bg-sky-50 text-sky-700 ring-sky-200"}`}>{m.kind === "dispute" ? "Dispute" : "Question"}</span>
                    {m.email} · {nameOf.get(m.account_id) ?? "Property"} ·{" "}
                    <Link href={`/invoices/${m.invoice_id}`} className="underline">Invoice {m.invoice?.invoice_number ?? ""}</Link> · {formatDate(m.created_at.slice(0, 10))}
                  </p>
                  <p className="mt-1 whitespace-pre-wrap text-[15px] text-ink">{m.message}</p>
                </div>
                {m.handled_at ? (
                  <span className="text-sm text-mute">Dealt with</span>
                ) : (
                  <form action={markHandled}>
                    <input type="hidden" name="message_id" value={m.id} />
                    <SubmitButton className={secondaryButton}>Mark as dealt with</SubmitButton>
                  </form>
                )}
              </li>
            ))}
          </ul>
        )}
      </Card>

      <Card title="Give someone a login" description={`They sign in at ${siteUrl().replace(/^https?:\/\//, "")} with a link sent to their email, and see only the properties you tick: what is open, every invoice sent, and PDF copies. They cannot change anything and never see drafts or unsent invoices.`}>
        <form action={addLogin} className="space-y-4">
          <div className="grid gap-3 sm:grid-cols-2">
            <input name="email" type="email" required list="contact-emails" placeholder="Their email address" aria-label="Email address" className={inputClass} />
            <input name="name" placeholder="Their name (optional)" aria-label="Name" className={inputClass} />
            <datalist id="contact-emails">{contactEmails.map((e) => <option key={e} value={e} />)}</datalist>
          </div>
          {propertyTicks(new Set())}
          <div className="flex flex-wrap items-center gap-4">
            <label className="flex items-center gap-2 text-sm text-slate-700">
              <input type="checkbox" name="invite" defaultChecked className="size-4" /> Email them the invitation now
            </label>
            <SubmitButton className={primaryButton}>Create login</SubmitButton>
          </div>
        </form>
      </Card>

      <Card title={`People with a login: ${list.length}`}>
        {list.length === 0 ? (
          <Empty>No customer has a login yet.</Empty>
        ) : (
          <ul className="space-y-3">
            {list.map((p) => {
              const ticked = sees.get(p.user_id) ?? new Set<string>();
              return (
                <li key={p.user_id} className="rounded-2xl border border-line p-4">
                  <div className="flex flex-wrap items-center justify-between gap-3">
                    <div className="min-w-0">
                      <p className="truncate font-medium text-ink">{p.name ? `${p.name} · ` : ""}{p.email}</p>
                      <p className="text-sm text-mute">
                        Sees {ticked.size} propert{ticked.size === 1 ? "y" : "ies"}: {[...ticked].map((id) => nameOf.get(id) ?? "a property no longer active").sort().join(", ")}
                        {p.last_link_sent_at ? ` · last link emailed ${formatDate(p.last_link_sent_at.slice(0, 10))}` : " · no link emailed yet"}
                      </p>
                    </div>
                    <div className="flex flex-wrap items-center gap-2">
                      <form action={sendLink}>
                        <input type="hidden" name="email" value={p.email} />
                        <SubmitButton className={secondaryButton}>Email sign-in link</SubmitButton>
                      </form>
                      <form action={removeLogin}>
                        <input type="hidden" name="user_id" value={p.user_id} />
                        <SubmitButton className="h-11 rounded-full px-3 text-sm font-medium text-red-600 hover:bg-red-50">Remove login</SubmitButton>
                      </form>
                    </div>
                  </div>
                  <details className="mt-3">
                    <summary className="cursor-pointer text-sm font-medium text-slate-600">Change which properties they see</summary>
                    <form action={saveAccess} className="mt-3 space-y-3">
                      <input type="hidden" name="user_id" value={p.user_id} />
                      {propertyTicks(ticked)}
                      <SubmitButton className={secondaryButton}>Save properties</SubmitButton>
                    </form>
                  </details>
                </li>
              );
            })}
          </ul>
        )}
      </Card>
    </div>
  );
}
