import { remindersSent } from "@/lib/billing/reminders-sent";
import Link from "next/link";
import { loadOpenInvoices } from "@/lib/billing/open-invoices";
import { readRules } from "@/lib/email/copies";
import { statementEmail } from "@/lib/email/statement-email";
import { StatementForm } from "./statement-form";
import { addAccountCredit } from "./actions";
import { SubmitButton } from "@/components/submit-button";
import { notFound } from "next/navigation";
import { Card, Empty, Eyebrow, Field, inputClass, Notice, primaryButton, secondaryButton, Stat } from "@/components/ui";
import { requireAdmin } from "@/lib/auth";
import { loadActivity, monthlyCents, type AccountContract } from "@/lib/billing/account-data";
import { accountStats } from "@/lib/billing/account-stats";
import { todayInPhoenix } from "@/lib/billing/dates";
import { formatDate } from "@/lib/format";
import { formatCents } from "@/lib/money";
import { isServiceCategory, SERVICE_ORDER, SERVICES } from "@/lib/services";

type Account = {
  id: string; status: string; property: { name: string; address_line1: string | null; city: string | null; state: string | null; unit_count: number | null };
  customer: { name: string }; contracts: AccountContract[]; contacts: { name: string; email: string; delivery: string; is_active: boolean }[];
};

const PILL: Record<string, string> = {
  Paid: "bg-emerald-50 text-emerald-700 ring-emerald-200",
  Overdue: "bg-red-50 text-red-700 ring-red-200",
  "Partly paid": "bg-amber-50 text-amber-800 ring-amber-200",
  Open: "bg-sky-50 text-sky-700 ring-sky-200",
  "Not sent yet": "bg-slate-50 text-slate-600 ring-slate-200",
  Void: "bg-slate-50 text-slate-400 ring-slate-200",
};

export default async function AccountPage({ params, searchParams }: { params: Promise<{ id: string }>; searchParams: Promise<{ show?: string; saved?: string; error?: string }> }) {
  const { supabase } = await requireAdmin();
  const { id } = await params;
  const { show, saved, error } = await searchParams;
  if (!/^[0-9a-f-]{36}$/i.test(id)) notFound();
  const today = todayInPhoenix();
  const month = `${today.slice(0, 7)}-01`;

  const [accountRes, activity, feeLines] = await Promise.all([
    supabase
      .from("billing_accounts")
      .select("id, status, property:properties(name, address_line1, city, state, unit_count), customer:customers(name), contacts:billing_contacts(name, email, delivery, is_active), contracts(status, billing_model, service_category, expected_monthly_cents, start_date, escalation_basis, escalation_bps, phases:contract_phases(*), increases:rate_increases(*))")
      .eq("id", id)
      .maybeSingle(),
    loadActivity(supabase, id),
    supabase.from("invoice_lines").select("invoice_id, amount_cents, invoice:invoices!invoice_lines_invoice_id_fkey!inner(account_id)").eq("line_type", "late_fee").eq("invoice.account_id", id),
  ]);
  const account = accountRes.data as unknown as Account | null;
  if (!account) notFound();
  const data = "error" in activity ? { invoices: [], payments: [], credits: [] } : activity;
  const stats = accountStats(data.invoices, data.payments, data.credits, today);
  const monthly = monthlyCents(account.contracts, month);

  // Late fees still unpaid: the fee lines on invoices that are still open, never more than what is open on each.
  const feeByInvoice = new Map<string, number>();
  for (const f of feeLines.data ?? []) feeByInvoice.set(f.invoice_id as string, (feeByInvoice.get(f.invoice_id as string) ?? 0) + Number(f.amount_cents));
  const lateFeesOpen = stats.invoices.reduce((s, i) => s + Math.min(i.openCents, feeByInvoice.get(i.id) ?? 0), 0);

  const sentReminders = await remindersSent(supabase, id);
  // What a statement would cover right now: every sent invoice with something still open.
  const [openRes, emailSettings, lastStatement] = await Promise.all([
    loadOpenInvoices(supabase, id),
    supabase.from("app_settings").select("email_rules, email_templates, company_email, company_phone, email_signoff").maybeSingle(),
    supabase.from("email_sends").select("sent_at, recipients").eq("account_id", id).eq("kind", "statement").order("sent_at", { ascending: false }).limit(1),
  ]);
  const openInvoices = "error" in openRes ? [] : openRes;
  const openTotal = openInvoices.reduce((sum, i) => sum + i.openCents, 0);
  const statementWording = statementEmail({ propertyName: account.property.name, invoices: openInvoices.map((i) => ({ number: i.invoice_number, dueDate: i.due_date, openCents: i.openCents })), withInvoices: false, settings: emailSettings.data });
  const statementWithCopies = statementEmail({ propertyName: account.property.name, invoices: openInvoices.map((i) => ({ number: i.invoice_number, dueDate: i.due_date, openCents: i.openCents })), withInvoices: true, settings: emailSettings.data });
  const view = show === "open" || show === "paid" ? show : "all";
  const shown = stats.invoices.filter((i) => (view === "open" ? i.openCents > 0 : view === "paid" ? i.state === "Paid" : true));
  const to = account.contacts.filter((c) => c.is_active && c.delivery !== "cc");
  const cc = account.contacts.filter((c) => c.is_active && c.delivery === "cc");
  const services = SERVICE_ORDER.filter((c) => (stats.openByService[c] ?? 0) > 0);

  return (
    <div className="space-y-6">
      <Link href="/customers" className="inline-flex items-center gap-1.5 text-sm font-medium text-mute transition hover:text-ink">
        <span aria-hidden>&larr;</span> All accounts
      </Link>
      <div className="flex flex-wrap items-end justify-between gap-4">
        <div>
          <Eyebrow>{account.customer.name}{account.status !== "active" ? " · archived" : ""}</Eyebrow>
          <h1 className="mt-2 text-3xl font-semibold tracking-tight text-ink sm:text-4xl">{account.property.name}</h1>
          <p className="mt-1 text-[15px] text-mute">
            {[account.property.address_line1, account.property.city, account.property.state].filter(Boolean).join(", ") || "No address on file"}
            {account.property.unit_count ? ` · ${account.property.unit_count} units` : ""}
          </p>
        </div>
        <div className="flex flex-wrap gap-2">
          <Link href={`/invoices/new?account=${account.id}`} className={primaryButton}>Create invoice</Link>
          <a href="#credit" className={secondaryButton}>Add a credit</a>
          <Link href={`/schedule/${account.id}`} className={secondaryButton}>Change billing or rate</Link>
          <Link href={`/accounts/${account.id}`} className={secondaryButton}>Rates and contacts</Link>
          <Link href={`/accounts/${account.id}/preview`} className={secondaryButton}>What the customer sees</Link>
        </div>
      </div>
      {saved && <Notice kind="ok">{saved}</Notice>}
      {error && <Notice kind="error">{error}</Notice>}
      {"error" in activity && <Notice kind="error">Could not load this account&apos;s history: {activity.error}</Notice>}

      <div className="grid gap-4 lg:grid-cols-3">
        <Stat dark label="Overall bill: owed now" value={formatCents(stats.outstandingCents)} detail={stats.outstandingCents === 0 ? "Nothing owed" : `Across ${stats.invoices.filter((i) => i.openCents > 0).length} unpaid invoice${stats.invoices.filter((i) => i.openCents > 0).length === 1 ? "" : "s"}`} />
        <Stat label="Overdue" value={formatCents(stats.overdueCents)} detail={stats.overdueCents > 0 ? `${stats.invoices.filter((i) => i.overdue).length} past the due date` : "Nothing past its due date"} />
        <Stat label="Normal month" value={monthly > 0 ? formatCents(monthly) : "Not set"} detail="Monthly services plus the usual bulk" />
      </div>
      <div className="grid gap-4 sm:grid-cols-2 lg:grid-cols-4">
        <Stat label="Billed, last 12 months" value={formatCents(stats.billed12Cents)} />
        <Stat label="Paid, last 12 months" value={formatCents(stats.paid12Cents)} />
        <Stat label="Paid on time" value={stats.onTimePercent === null ? "No history" : `${stats.onTimePercent}%`} detail={stats.onTimePercent === null ? "Nothing paid in full yet" : `Of ${stats.paidInFull} invoice${stats.paidInFull === 1 ? "" : "s"} paid in full`} />
        <Stat label="Last payment" value={stats.lastPayment ? formatCents(stats.lastPayment.amountCents) : "None yet"} detail={stats.lastPayment ? formatDate(stats.lastPayment.date) : undefined} />
      </div>

      <div className="grid gap-5 lg:grid-cols-[1fr_1fr]">
        <Card title="What the overall bill is made of" description="Everything still owed, by the service it was billed for.">
          {services.length === 0 ? (
            <p className="text-[15px] text-mute">Nothing is owed.</p>
          ) : (
            <ul className="divide-y divide-line text-[15px]">
              {services.map((c) => (
                <li key={c} className="flex items-center justify-between gap-4 py-2.5">
                  <span className="flex items-center gap-2 text-slate-700">
                    <span className="size-2.5 rounded-full" style={{ backgroundColor: SERVICES[c].hex }} aria-hidden />
                    {SERVICES[c].label}
                  </span>
                  <span className="font-semibold tabular-nums text-ink">{formatCents(stats.openByService[c])}</span>
                </li>
              ))}
              <li className="flex items-center justify-between gap-4 py-3 font-semibold text-ink">
                <span>Total owed</span>
                <span className="tabular-nums">{formatCents(stats.outstandingCents)}</span>
              </li>
            </ul>
          )}
          {lateFeesOpen > 0 && <p className="mt-2 text-sm text-mute">Of this, {formatCents(lateFeesOpen)} is late fees already on those invoices.</p>}
        </Card>
        <Card title="Who gets their invoices">
          {to.length === 0 ? (
            <p className="text-[15px] text-amber-700">No one yet. Nothing can be sent until a contact is added.</p>
          ) : (
            <ul className="space-y-1.5 text-[15px]">
              {[...to, ...cc].map((c) => (
                <li key={c.email} className="flex items-center gap-2">
                  <span className={`w-9 shrink-0 rounded-md py-0.5 text-center font-mono text-[10px] font-semibold uppercase tracking-wider ${c.delivery === "cc" ? "bg-slate-100 text-slate-600" : "bg-ink text-white"}`}>{c.delivery === "cc" ? "CC" : "To"}</span>
                  <span className="truncate text-slate-700">{c.email}</span>
                </li>
              ))}
            </ul>
          )}
          <Link href={`/accounts/${account.id}?tab=contacts`} className="mt-3 inline-block text-sm font-medium text-ink underline underline-offset-4">Change contacts</Link>
        </Card>
      </div>

      <div id="credit" className="scroll-mt-6">
        <Card title="Add a credit" description="Takes money off what this property owes. The invoices themselves are never edited: the credit is recorded beside them with your reason.">
          <form action={addAccountCredit} className="grid gap-4 sm:grid-cols-6">
            <input type="hidden" name="account_id" value={account.id} />
            <Field label="Amount" className="sm:col-span-2">
              <input name="amount" required inputMode="decimal" placeholder="50.00" className={inputClass} />
            </Field>
            <Field label="Take it off" className="sm:col-span-4" hint={openInvoices.length === 0 ? "Nothing is open on a sent invoice, so the credit waits for the next monthly invoice." : `Open on sent invoices right now: ${formatCents(openTotal)}.`}>
              <select name="apply_to" defaultValue={openInvoices.length === 0 ? "next" : "open"} className={inputClass}>
                {openInvoices.length > 0 && <option value="open">Open invoices, oldest first</option>}
                {openInvoices.map((i) => (
                  <option key={i.id} value={i.id}>Invoice {i.invoice_number} only ({formatCents(i.openCents)} open)</option>
                ))}
                <option value="next">The next monthly invoice</option>
              </select>
            </Field>
            <Field label="Reason" className="sm:col-span-6" hint="Required. The customer sees this wording on their invoice or statement.">
              <input name="reason" required maxLength={200} placeholder="For example: missed service on December 12" className={inputClass} />
            </Field>
            <div className="sm:col-span-6">
              <SubmitButton className={primaryButton}>Add credit</SubmitButton>
            </div>
          </form>
        </Card>
      </div>

      <div id="statement" className="scroll-mt-6">
        <Card title="Send a statement of account" description="One email with the statement of everything open on this property. It is checked against QuickBooks when you click Send.">
          {openInvoices.length === 0 ? (
            <p className="text-[15px] text-mute">Nothing is open on a sent invoice, so there is no statement to send.</p>
          ) : (
            <StatementForm
              accountId={account.id}
              invoices={openInvoices.map((i) => ({ id: i.id, number: i.invoice_number, dueDate: i.due_date, openCents: i.openCents, overdue: i.due_date < today }))}
              totalCents={openTotal}
              to={to.map((c) => c.email.toLowerCase())}
              cc={cc.map((c) => c.email.toLowerCase())}
              rules={readRules(emailSettings.data?.email_rules)}
              plain={statementWording}
              withCopies={statementWithCopies}
              lastSent={lastStatement.data?.[0]?.sent_at ? formatDate(String(lastStatement.data[0].sent_at).slice(0, 10)) : null}
            />
          )}
        </Card>
      </div>

      <section>
        <div className="mb-3 flex flex-wrap items-center justify-between gap-3">
          <Eyebrow>Invoices</Eyebrow>
          <div className="flex gap-1 rounded-full border border-line bg-white p-1">
            {([["all", "All"], ["open", "Unpaid"], ["paid", "Paid"]] as const).map(([key, label]) => (
              <Link key={key} href={key === "all" ? `/customers/${account.id}` : `/customers/${account.id}?show=${key}`} aria-current={view === key ? "page" : undefined} className={`rounded-full px-3.5 py-1.5 text-sm font-medium transition ${view === key ? "bg-ink text-white" : "text-slate-600 hover:bg-slate-100"}`}>
                {label}
              </Link>
            ))}
          </div>
        </div>
        {shown.length === 0 ? (
          <Empty>{view === "all" ? "No invoices yet." : view === "open" ? "Nothing unpaid." : "Nothing paid yet."}</Empty>
        ) : (
          <div className="overflow-hidden rounded-3xl border border-line bg-white shadow-[0_1px_2px_rgb(16_24_40/0.04)]">
            <div className="hidden grid-cols-[1.4fr_1fr_1fr_1fr_1fr_auto] gap-4 border-b border-line px-5 py-3 font-mono text-[10px] font-medium uppercase tracking-[0.16em] text-mute md:grid">
              <span>Invoice</span><span>Dated</span><span>Due</span><span className="text-right">Amount</span><span className="text-right">Still owed</span><span className="w-24 text-right">Status</span>
            </div>
            <ul className="divide-y divide-line">
              {shown.map((i) => {
                const category = isServiceCategory(i.service_category) ? i.service_category : "other";
                return (
                  <li key={i.id}>
                    <Link href={`/invoices/${i.id}`} className="grid items-center gap-x-4 gap-y-1 px-5 py-3 transition hover:bg-slate-50 md:grid-cols-[1.4fr_1fr_1fr_1fr_1fr_auto]">
                      <span className="flex items-center gap-2 font-medium text-ink">
                        <span className="size-2.5 rounded-full" style={{ backgroundColor: SERVICES[category].hex }} aria-hidden />
                        {i.invoice_number ?? "No number"} <span className="font-normal text-mute">· {SERVICES[category].short}</span>
                        {i.openCents > 0 && sentReminders.byInvoice.has(i.id) && <span className="ml-2 inline-block rounded-full bg-violet-50 px-2 py-0.5 text-xs font-medium text-violet-700 ring-1 ring-violet-200">Reminder sent {formatDate(sentReminders.byInvoice.get(i.id)!)}</span>}
                      </span>
                      <span className="text-sm text-slate-700">{formatDate(i.invoice_date)}</span>
                      <span className="text-sm text-slate-700">{formatDate(i.due_date)}{i.lastPaidOn && i.state === "Paid" ? ` · paid ${formatDate(i.lastPaidOn)}` : ""}</span>
                      <span className="tabular-nums text-slate-700 md:text-right">{formatCents(i.total_cents)}</span>
                      <span className={`tabular-nums md:text-right ${i.openCents > 0 ? "font-semibold text-ink" : "text-mute"}`}>{formatCents(i.openCents)}</span>
                      <span className="md:w-24 md:text-right"><span className={`inline-block rounded-full px-2.5 py-1 text-xs font-medium ring-1 ${PILL[i.state]}`}>{i.state}</span></span>
                    </Link>
                  </li>
                );
              })}
            </ul>
          </div>
        )}
      </section>
    </div>
  );
}
