import { EmailChips } from "@/components/email-chips";
import Link from "next/link";
import { QuickBooksSync } from "@/components/quickbooks-sync";
import { SettingsTabs } from "@/components/section-tabs";
import { SubmitButton } from "@/components/submit-button";
import { Card, inputClass, Notice, PageHeader, secondaryButton } from "@/components/ui";
import { requireAdmin } from "@/lib/auth";
import { emailIsConnected } from "@/lib/email/resend";
import { connect } from "@/lib/quickbooks/client";
import { quickBooksHighest } from "@/lib/quickbooks/numbers";
import { setNextInvoiceNumber } from "../review/actions";
import { readRules } from "@/lib/email/copies";
import { deleteCopyRule, saveCopyRule, saveReplyTo, sendTestEmail } from "./actions";

export default async function SettingsPage({ searchParams }: { searchParams: Promise<{ saved?: string; error?: string }> }) {
  const { supabase } = await requireAdmin();
  const { saved, error } = await searchParams;
  const { data } = await supabase.from("app_settings").select("*").maybeSingle();
  const connected = emailIsConnected();
  const qboLinked = await supabase.from("qbo_connection").select("id", { count: "exact", head: true });
  const followsQuickBooks = Boolean(process.env.QBO_CLIENT_ID && process.env.QBO_CLIENT_SECRET) && Boolean(qboLinked.count);
  // Read live from QuickBooks each time this page opens, so it is always the real latest number.
  let qbHighest: number | null = null;
  if (followsQuickBooks) {
    const qbo = await connect(supabase);
    const highest = "error" in qbo ? qbo : await quickBooksHighest(qbo);
    if (typeof highest === "number") qbHighest = highest;
  }
  const rules = readRules(data?.email_rules);
  const automated = Boolean(process.env.CRON_SECRET && process.env.SUPABASE_SECRET_KEY);
  const row = (label: string, value: string, good?: boolean) => (
    <div className="flex flex-wrap items-center justify-between gap-3 border-t border-line py-3 first:border-t-0">
      <span className="text-[15px] text-slate-600">{label}</span>
      <span className={`text-[15px] font-medium ${good === undefined ? "text-ink" : good ? "text-emerald-700" : "text-amber-700"}`}>{value}</span>
    </div>
  );

  return (
    <div className="space-y-6">
      <PageHeader eyebrow="Set once" title="Settings" action={<QuickBooksSync supabase={supabase} />} />
      <SettingsTabs current="general" />
      {saved && <Notice kind="ok">{saved}</Notice>}
      {error && <Notice kind="error">{error}</Notice>}

      <div className="grid gap-5 lg:grid-cols-2">
        {followsQuickBooks ? (
          <Card title="Invoice numbering" description="Automatic. Each new invoice takes the number after the highest invoice in QuickBooks, checked at the moment you approve it, so the two share one sequence and no number is used twice.">
            {row("Follows", "QuickBooks", true)}
            {row("Highest invoice in QuickBooks", qbHighest === null ? "Could not be read just now" : String(qbHighest), qbHighest !== null)}
            {row("Your next invoice will be", qbHighest === null ? "Worked out when you approve" : String(qbHighest + 1))}
            <p className="mt-2 text-sm text-mute">There is nothing to set here. If QuickBooks cannot be reached, an approval is refused until it can, so a number is never guessed.</p>
          </Card>
        ) : (
          <Card title="Invoice numbering" description="Numbers are assigned when an invoice is approved, in order, and never reused. Once QuickBooks is connected this becomes automatic. Until then, start above your highest QuickBooks number so the two never collide.">
            <form action={setNextInvoiceNumber} className="flex flex-wrap gap-2">
              <input name="next_invoice_number" inputMode="numeric" defaultValue={data?.next_invoice_number ?? ""} placeholder="Next invoice number" aria-label="Next invoice number" className={`${inputClass} max-w-52`} />
              <SubmitButton className={secondaryButton}>Save</SubmitButton>
            </form>
            {data?.next_invoice_number == null && <p className="mt-3 text-sm text-amber-700">Not set yet. Nothing can be approved until it is.</p>}
          </Card>
        )}

        <Card title="Email">
          {row("Sending", connected ? "Connected" : "Not connected yet", connected)}
          {row("Invoices are sent from", data?.email_sender ?? "Not set")}
          <form action={saveReplyTo} className="mt-1 border-t border-line pt-4">
            <label htmlFor="reply_to" className="mb-1.5 block text-[13px] font-medium text-slate-600">Replies go to</label>
            <div className="flex gap-2">
              <input id="reply_to" name="reply_to" defaultValue={data?.email_reply_to ?? ""} placeholder="invoices@kaizen-waste.com" className={`${inputClass} min-w-0 flex-1`} />
              <SubmitButton className={secondaryButton}>Save</SubmitButton>
            </div>
          </form>
          <div className="mt-4 flex flex-wrap items-center gap-2 border-t border-line pt-4">
            <Link href="/settings/emails" className={secondaryButton}>Change email wording</Link>
            <a href="#email-rules" className={secondaryButton}>Internal copy rules</a>
            {connected && (
              <form action={sendTestEmail}>
                <SubmitButton className={secondaryButton}>Send a test email to myself</SubmitButton>
              </form>
            )}
          </div>
        </Card>

        <Card title="Company on invoices">
          {row("Name", data?.company_name ?? "")}
          {row("Checks mailed to", data?.remittance_address ?? "")}
          {row("Default terms", `Net ${data?.default_net_days ?? 30}`)}
          {row("Late fee", "3% monthly, compounding")}
          <p className="mt-2 border-t border-line pt-4">
            <Link href="/templates" className={secondaryButton}>Change address, notice or bank details</Link>
          </p>
        </Card>

        <Card title="Automation">
          {row("Monthly drafts", automated ? `Drafted ${data?.draft_days_before ?? 7} days before the 1st` : "Not switched on yet", automated)}
          {row("Payment reminders", "Drafted on the due date, sent when you approve")}
          {row("Emails signed", data?.email_signoff ?? "Kaizen Development Team")}
          <p className="mt-2 text-sm leading-relaxed text-mute">
            Reminders can only be sent automatically once payments are pulled in from QuickBooks. Until then the app cannot tell that a check has arrived, so each reminder waits for you.
          </p>
        </Card>

        <Card title="QuickBooks">
          {row("Connection", followsQuickBooks ? "Connected" : "Not connected yet", followsQuickBooks)}
          <p className="mt-2 text-sm leading-relaxed text-mute">
            Each approved invoice is copied into QuickBooks, and payments matched there are pulled back every morning so invoices here show as paid.
          </p>
          <p className="mt-3 border-t border-line pt-4">
            <Link href="/quickbooks" className={secondaryButton}>Open QuickBooks settings</Link>
          </p>
        </Card>
      </div>

      <section id="email-rules" className="scroll-mt-6 rounded-3xl border border-line bg-white p-5 shadow-[0_1px_2px_rgb(16_24_40/0.04)] sm:p-7">
        <h2 className="text-lg font-semibold tracking-tight text-ink">Internal copy rules</h2>
        <p className="mt-1 max-w-3xl text-sm leading-relaxed text-mute">
          Who inside Kaizen is copied when an email goes to a customer. Pick a rule when you send; Default is used unless you pick another. CC is visible to the customer, BCC is not. Type an address and press Enter to add it, or click its x to remove it. Both save straight away.
        </p>
        <div className="mt-5 grid gap-4 xl:grid-cols-2">
          {rules.map((r) => (
            <form key={r.id} action={saveCopyRule} className="rounded-2xl border border-line p-4">
              <input type="hidden" name="rule_id" value={r.id} />
              <div className="flex flex-wrap items-center gap-2">
                {r.id === "default" ? (
                  <span className="flex h-11 items-center text-[15px] font-semibold text-ink">Default</span>
                ) : (
                  <>
                    <input name="name" defaultValue={r.name} aria-label="Rule name" className={`${inputClass} min-w-0 flex-1`} />
                    <SubmitButton className={secondaryButton}>Save name</SubmitButton>
                    <button formAction={deleteCopyRule} className="h-11 rounded-full px-3 text-sm font-medium text-red-600 hover:bg-red-50">Remove</button>
                  </>
                )}
              </div>
              <div className="mt-3 grid gap-3 sm:grid-cols-2">
                <EmailChips key={`cc-${r.cc.join()}`} name="cc" label="CC" initial={r.cc} autoSave />
                <EmailChips key={`bcc-${r.bcc.join()}`} name="bcc" label="BCC" initial={r.bcc} autoSave />
              </div>
            </form>
          ))}
          <form key={`new-${rules.length}`} action={saveCopyRule} className="rounded-2xl border border-dashed border-line p-4">
            <div className="flex flex-wrap items-center gap-2">
              <input name="name" placeholder="New rule name" aria-label="New rule name" className={`${inputClass} min-w-0 flex-1`} />
              <SubmitButton className={secondaryButton}>Add rule</SubmitButton>
            </div>
            <div className="mt-3 grid gap-3 sm:grid-cols-2">
              <EmailChips name="cc" label="CC" initial={[]} />
              <EmailChips name="bcc" label="BCC" initial={[]} />
            </div>
          </form>
        </div>
      </section>
    </div>
  );
}
