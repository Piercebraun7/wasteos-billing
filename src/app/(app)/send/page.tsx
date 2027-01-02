import { addDays, daysBetween, todayInPhoenix } from "@/lib/billing/dates";
import { CopyRuleSelect } from "@/components/copy-rule-select";
import { Recipients } from "@/components/recipients";
import { readRules } from "@/lib/email/copies";
import Link from "next/link";
import { SubmitButton } from "@/components/submit-button";
import { Card, Empty, Eyebrow, inputClass, Notice, PageHeader, primaryButton, secondaryButton } from "@/components/ui";
import { requireAdmin } from "@/lib/auth";
import { invoiceEmail } from "@/lib/email/invoice-email";
import { withOverrides } from "@/lib/pdf/template";
import { emailIsConnected } from "@/lib/email/resend";
import { formatDate } from "@/lib/format";
import { formatCents } from "@/lib/money";
import { isServiceCategory, SERVICE_ORDER, SERVICES, type ServiceCategory } from "@/lib/services";
import { InvoiceTabs } from "@/components/section-tabs";
import { backToReview, holdFromSend, sendAll, sendOne, voidFromSend } from "./actions";

type Invoice = { id: string; account_id: string; invoice_number: number; total_cents: number; invoice_date: string; due_date: string; service_month: string; kind: string; service_category: string | null; layout_options: unknown };
type Account = { id: string; invoice_template_id: string | null; property: { name: string }; customer: { name: string }; contacts: { name: string; email: string; is_active: boolean; delivery: string }[] };
type Log = { id: string; subject: string | null; recipients: string[]; sent_at: string; delivered_at: string | null; bounced_at: string | null; opened_at: string | null; provider_message_id: string | null };

export default async function SendPage({ searchParams }: { searchParams: Promise<{ saved?: string; error?: string; service?: string }> }) {
  const { supabase, name } = await requireAdmin();
  const { saved, error, service } = await searchParams;
  const view: ServiceCategory | "all" = isServiceCategory(service) ? service : "all";
  const [invoicesRes, accountsRes, defaultsRes, logRes, settings, overviewRes, holdsRes, templatesRes, openRes] = await Promise.all([
    supabase.from("invoices").select("id, account_id, invoice_number, total_cents, invoice_date, due_date, service_month, kind, service_category, layout_options").eq("status", "approved").order("invoice_number"),
    supabase.from("billing_accounts").select("id, invoice_template_id, property:properties(name), customer:customers(name), contacts:billing_contacts(name, email, is_active, delivery)"),
    supabase.from("account_send_defaults").select("*"),
    supabase.from("email_sends").select("*").order("sent_at", { ascending: false }).limit(60),
    supabase.from("app_settings").select("email_sender, email_reply_to, copy_address, email_rules, email_templates, company_email, company_phone, email_signoff").maybeSingle(),
    supabase.from("account_overview").select("account_id, balance_cents"),
    supabase.from("send_holds").select("invoice_id"),
    supabase.from("invoice_templates").select("id, is_default, options"),
    supabase.from("invoices").select("account_id").in("status", ["sent", "partially_paid"]),
  ]);
  const templateRows = (templatesRes.data ?? []) as { id: string; is_default: boolean; options: unknown }[];
  const templateOf = (id: string | null) => (templateRows.find((t) => t.id === id) ?? templateRows.find((t) => t.is_default))?.options;
  const hasOpen = new Set((openRes.data ?? []).map((o) => o.account_id as string));
  const heldIds = new Set((holdsRes.data ?? []).map((h) => h.invoice_id as string));
  const balances = new Map((overviewRes.data ?? []).map((o) => [o.account_id as string, Number(o.balance_cents)]));
  // Nothing here has gone out yet, so each due date is shown as it will be if sent today:
  // sending re-dates the invoice and counts its net days from that day.
  const sendDay = todayInPhoenix();
  const approvedAll = ((invoicesRes.data ?? []) as Invoice[]).map((i) => ({ ...i, due_date: addDays(sendDay, daysBetween(i.invoice_date, i.due_date)) }));
  const waiting = approvedAll.filter((i) => !heldIds.has(i.id));
  const heldBack = approvedAll.filter((i) => heldIds.has(i.id));
  const categoryOf = (i: Invoice): ServiceCategory => (isServiceCategory(i.service_category) ? i.service_category : "other");
  const invoices = waiting.filter((i) => view === "all" || categoryOf(i) === view);
  const accounts = new Map(((accountsRes.data ?? []) as unknown as Account[]).map((a) => [a.id, a]));
  const defaults = new Map((defaultsRes.data ?? []).map((d) => [d.account_id as string, d]));
  const groups = [...new Set(invoices.map((i) => i.account_id))]
    .map((id) => ({ account: accounts.get(id)!, invoices: invoices.filter((i) => i.account_id === id) }))
    .filter((g) => g.account)
    .sort((a, b) => a.account.property.name.localeCompare(b.account.property.name));
  const connected = emailIsConnected();
  const copyRules = readRules(settings.data?.email_rules);

  // One row per email in the log, even when it carried several invoices.
  const seen = new Set<string>();
  const log = ((logRes.data ?? []) as Log[]).filter((l) => {
    if (l.recipients.length === 0) return false; // a note that no email was needed, not an email
    const key = l.provider_message_id ?? l.id;
    if (seen.has(key)) return false;
    seen.add(key);
    return true;
  });

  return (
    <div className="space-y-6">
      <PageHeader
        eyebrow="Step 2 of 2"
        title="Invoices"
        description={`Approved invoices, ready to ship. One email per property with every invoice attached, sent from ${settings.data?.email_sender ?? "invoices@kaizen-waste.com"}.`}
        action={
          groups.length > 0 && connected ? (
            <form action={sendAll} className="flex flex-wrap items-center justify-end gap-3">
              <input type="hidden" name="service" value={view} />
              <CopyRuleSelect rules={copyRules} />
              <SubmitButton className={primaryButton}>
                Send {groups.length} {view === "all" ? "" : `${SERVICES[view].short.toLowerCase()} `}email{groups.length === 1 ? "" : "s"}
              </SubmitButton>
            </form>
          ) : undefined
        }
      />
      <InvoiceTabs supabase={supabase} current="send" />
      {saved && <Notice kind="ok">{saved}</Notice>}
      {error && <Notice kind="error">{error}</Notice>}
      {!connected && <Notice kind="info">Email is not connected yet, so nothing can be sent. Everything else on this page works, and sending switches on once the one-time email setup is done.</Notice>}

      <div className="flex w-fit flex-wrap gap-1 rounded-full border border-line bg-white p-1">
        {(["all", ...SERVICE_ORDER] as const).map((key) => {
          const count = key === "all" ? waiting.length : waiting.filter((i) => categoryOf(i) === key).length;
          if (key === "other" && count === 0) return null;
          return (
            <Link
              key={key}
              href={key === "all" ? "/send" : `/send?service=${key}`}
              aria-current={view === key ? "page" : undefined}
              className={`flex items-center gap-2 rounded-full px-3.5 py-1.5 text-sm font-medium transition ${view === key ? "bg-ink text-white" : "text-slate-600 hover:bg-slate-100"}`}
            >
              {key !== "all" && <span className="size-2.5 rounded-full" style={{ backgroundColor: SERVICES[key].hex }} aria-hidden />}
              {key === "all" ? "All" : SERVICES[key].label}
              <span className={`tabular-nums ${view === key ? "text-white/60" : "text-mute"}`}>{count}</span>
            </Link>
          );
        })}
      </div>

      {groups.length === 0 && <Empty>Nothing is waiting to be sent. Approved invoices appear here.</Empty>}

      {heldBack.length > 0 && (
        <section className="rounded-3xl border border-amber-200 bg-amber-50/60 p-5 sm:p-6">
          <h2 className="text-lg font-semibold tracking-tight text-ink">{heldBack.length} held back from sending</h2>
          <p className="mt-1 text-sm text-slate-600">
            These are approved and count toward what the customer owes, but will not be emailed until you put them back.
          </p>
          <ul className="mt-3 divide-y divide-amber-200/70">
            {heldBack.map((i) => (
              <li key={i.id} className="flex flex-wrap items-center justify-between gap-3 py-2.5">
                <Link href={`/invoices/${i.id}`} className="text-[15px] text-ink hover:underline">
                  <span className="font-medium">Invoice {i.invoice_number}</span>
                  <span className="text-mute"> · {accounts.get(i.account_id)?.property.name ?? ""} · {formatCents(Number(i.total_cents))} · due {formatDate(i.due_date)}</span>
                </Link>
                <InvoiceActions id={i.id} number={i.invoice_number} held />
              </li>
            ))}
          </ul>
        </section>
      )}

      {groups.map(({ account, invoices: list }) => {
        const contacts = account.contacts.filter((c) => c.is_active);
        const last = defaults.get(account.id);
        const remembered = new Set(((last?.recipient_emails as string[] | undefined) ?? []).map((e) => e.toLowerCase()));
        const total = list.reduce((sum, i) => sum + Number(i.total_cents), 0);
        // Start from who it went to last time. If none of them is still a contact, start from every contact.
        const toContacts = contacts.filter((c) => c.delivery !== "cc").map((c) => c.email.toLowerCase());
        const lastTime = toContacts.filter((e) => remembered.has(e));
        const keep = (email: string) => lastTime.length === 0 || remembered.has(email.toLowerCase());
        const startTo = lastTime.length ? lastTime : toContacts;
        const email = invoiceEmail({
          propertyName: account.property.name,
          invoices: list.map((i) => ({ number: Number(i.invoice_number), totalCents: Number(i.total_cents), dueDate: i.due_date, serviceMonth: i.service_month, kind: i.kind })),
          balanceCents: balances.get(account.id) ?? 0,
          settings: settings.data,
        });
        return (
          <section key={account.id} className="rounded-3xl border border-line bg-white p-5 shadow-[0_1px_2px_rgb(16_24_40/0.04)] sm:p-7">
            <div className="flex flex-wrap items-start justify-between gap-4">
              <div>
                <h2 className="text-xl font-semibold tracking-tight text-ink">{account.property.name}</h2>
                <p className="text-sm text-mute">{account.customer.name}</p>
              </div>
              <p className="font-display text-3xl font-extrabold tabular-nums text-ink">{formatCents(total)}</p>
            </div>
            <ul className="mt-3 divide-y divide-line rounded-2xl border border-line">
              {list.map((i) => (
                <li key={i.id} className="flex flex-wrap items-center justify-between gap-x-4 gap-y-2 px-4 py-2.5">
                  <Link href={`/invoices/${i.id}`} className="text-[15px] text-ink hover:underline">
                    <span className="font-medium">Invoice {i.invoice_number}</span>
                    <span className="tabular-nums text-mute"> · {formatCents(Number(i.total_cents))} · due {formatDate(i.due_date)}</span>
                  </Link>
                  <InvoiceActions id={i.id} number={i.invoice_number} />
                </li>
              ))}
            </ul>

            <form action={sendOne} className="mt-5 border-t border-line pt-5">
              <input type="hidden" name="account_id" value={account.id} />
              <input type="hidden" name="service" value={view} />
              <Eyebrow>Send to</Eyebrow>
              {contacts.length === 0 && (
                <p className="mt-2 text-sm text-red-700">
                  No contacts yet. Add one on the <Link href="/contacts" className="underline">Contacts</Link> page, or type an address below.
                </p>
              )}
              <div className="mt-2">
                <Recipients
                  key={`${account.id}-${contacts.map((c) => c.email).join()}`}
                  accountId={account.id}
                  to={startTo}
                  cc={contacts.filter((c) => c.delivery === "cc" && keep(c.email)).map((c) => c.email.toLowerCase())}
                />
              </div>
              <details className="mt-4 rounded-2xl border border-line">
                <summary className="cursor-pointer px-4 py-3 text-sm font-medium text-ink">Read or edit the email</summary>
                <div className="space-y-3 border-t border-line p-4">
                  <label className="block">
                    <span className="mb-1.5 block text-[13px] font-medium text-slate-600">Subject</span>
                    <input name="subject" defaultValue={email.subject} className={inputClass} />
                  </label>
                  <label className="block">
                    <span className="mb-1.5 block text-[13px] font-medium text-slate-600">Message</span>
                    <textarea name="body" defaultValue={email.text} rows={14} className={`${inputClass} h-auto py-3 leading-relaxed`} />
                  </label>
                  <p className="text-xs text-mute">Changes apply to this email only. The invoice PDFs are attached automatically. Send all uses the standard wording.</p>
                </div>
              </details>
              <div className="mt-4 rounded-2xl border border-line px-4 py-3">
                <label className="flex items-start gap-2.5 text-[15px] text-slate-700">
                  <input type="checkbox" name="attach_statement" defaultChecked={list.some((i) => withOverrides(templateOf(account.invoice_template_id), i.layout_options).statement)} className="mt-1 size-4" />
                  <span>
                    <span className="block font-medium text-ink">Attach outstanding balance as a second PDF</span>
                    <span className="block text-sm text-mute">
                      {hasOpen.has(account.id) ? (
                        <>Earlier invoices still open go in their own PDF on this email. <a href={`/invoices/statement?account=${account.id}`} target="_blank" className="underline">Preview it</a>. It is checked against QuickBooks when you click Send.</>
                      ) : (
                        "This property has no earlier invoices open right now, so nothing extra would be attached."
                      )}
                    </span>
                  </span>
                </label>
              </div>
              <div className="mt-4 flex flex-wrap items-center gap-x-5 gap-y-3">
                <CopyRuleSelect rules={copyRules} />
                <label className="flex items-center gap-2 text-sm text-slate-600">
                  <input type="checkbox" name="copy_self" defaultChecked={last?.send_copy_to_self ?? false} className="size-4" /> Send copy to myself
                </label>
                <label className="flex items-center gap-2 text-sm text-slate-600">
                  <input type="checkbox" name="copy_jr" defaultChecked={last?.send_to_jr ?? false} className="size-4" /> Send to JR
                </label>
                {connected ? <SubmitButton className={secondaryButton}>Send</SubmitButton> : <span className="text-sm text-mute">Email not connected</span>}
              </div>
            </form>
          </section>
        );
      })}

      <Card title="Send log" description={`The most recent emails. Signed in as ${name}.`}>
        {log.length === 0 ? (
          <p className="text-sm text-mute">Nothing has been sent yet.</p>
        ) : (
          <ul className="divide-y divide-line">
            {log.map((l) => (
              <li key={l.id} className="flex flex-wrap items-center justify-between gap-3 py-3">
                <div className="min-w-0">
                  <p className="truncate font-medium text-ink">{l.subject}</p>
                  <p className="truncate text-sm text-mute">{formatDate(l.sent_at)} · to {l.recipients.join(", ")}</p>
                </div>
                <span
                  className={`rounded-full px-3 py-1 text-xs font-medium ring-1 ${
                    l.bounced_at ? "bg-red-50 text-red-700 ring-red-200" : l.opened_at ? "bg-emerald-50 text-emerald-700 ring-emerald-200" : l.delivered_at ? "bg-sky-50 text-sky-700 ring-sky-200" : "bg-slate-50 text-slate-600 ring-slate-200"
                  }`}
                >
                  {l.bounced_at ? "Bounced" : l.opened_at ? "Opened" : l.delivered_at ? "Delivered" : "Sent"}
                </span>
              </li>
            ))}
          </ul>
        )}
      </Card>
    </div>
  );
}

/** What can be done with one approved invoice before it is sent. */
function InvoiceActions({ id, number, held = false }: { id: string; number: number | null; held?: boolean }) {
  const small = "h-9 rounded-full border border-line bg-white px-3.5 text-sm font-medium text-ink transition hover:bg-slate-50";
  return (
    <span className="flex flex-wrap items-center gap-2">
      <form action={backToReview}>
        <input type="hidden" name="invoice_id" value={id} />
        <SubmitButton className={small}>Send back to Review</SubmitButton>
      </form>
      <form action={holdFromSend}>
        <input type="hidden" name="invoice_id" value={id} />
        {held && <input type="hidden" name="release" value="yes" />}
        <SubmitButton className={small}>{held ? "Put back in send" : "Hold"}</SubmitButton>
      </form>
      <details className="relative">
        <summary className="flex h-9 cursor-pointer list-none items-center rounded-full px-3.5 text-sm font-medium text-red-600 transition hover:bg-red-50">Void</summary>
        <form action={voidFromSend} className="absolute right-0 top-full z-20 mt-2 w-80 rounded-2xl border border-line bg-white p-4 shadow-xl">
          <input type="hidden" name="invoice_id" value={id} />
          <p className="text-sm text-slate-700">Void invoice {number}? It comes off what the customer owes and will not be sent. Its number stays on file.</p>
          <input name="reason" required placeholder="Reason (required)" aria-label="Reason for voiding" className={`${inputClass} mt-3`} />
          <SubmitButton className="mt-3 h-10 rounded-full border border-red-200 px-4 text-sm font-medium text-red-600 hover:bg-red-50">Yes, void it</SubmitButton>
        </form>
      </details>
    </span>
  );
}
