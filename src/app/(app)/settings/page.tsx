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
          <div id="email-rules" className="mt-1 scroll-mt-6 border-t border-line pt-4">
            <p className="text-sm font-semibold text-ink">Internal copy rules</p>
            <p className="text-sm text-mute">Who inside Kaizen is copied when an email goes to a customer. Make as many named rules as you like and pick one when you send; Default is used unless you pick another. CC is visible to the customer. BCC is a blind copy the customer does not see. Each address shows in full with an x to remove it. To add one, type it and press Enter. Adding or removing an address saves straight away.</p>
            <div className="mt-3 space-y-3">
              {rules.map((r) => (
                <form key={r.id} action={saveCopyRule} className="grid gap-2 rounded-2xl border border-line p-3 lg:grid-cols-[10rem_1fr_1fr_auto] lg:items-start">
                  <input type="hidden" name="rule_id" value={r.id} />
                  {r.id === "default"
                    ? <span className="px-1 text-[15px] font-semibold text-ink">Default</span>
                    : <input name="name" defaultValue={r.name} aria-label="Rule name" className={inputClass} />}
                  <EmailChips key={`cc-${r.cc.join()}`} name="cc" label="CC" initial={r.cc} autoSave />
                  <EmailChips key={`bcc-${r.bcc.join()}`} name="bcc" label="BCC" initial={r.bcc} autoSave />
                  <span className="flex gap-2">
                    {r.id !== "default" && <SubmitButton className={secondaryButton}>Save name</SubmitButton>}
                    {r.id !== "default" && <button formAction={deleteCopyRule} className="h-11 rounded-full px-3 text-sm font-medium text-red-600 hover:bg-red-50">Remove rule</button>}
                  </span>
                </form>
              ))}
              <form key={`new-${rules.length}`} action={saveCopyRule} className="grid gap-2 rounded-2xl border border-dashed border-line p-3 lg:grid-cols-[10rem_1fr_1fr_auto] lg:items-center">
                <input name="name" placeholder="New rule name" aria-label="New rule name" className={inputClass} />
                <EmailChips name="cc" label="CC" initial={[]} />
                <EmailChips name="bcc" label="BCC" initial={[]} />
                <SubmitButton className={secondaryButton}>Add rule</SubmitButton>
              </form>
            </div>
            <form action={saveReplyTo} className="mt-4 grid gap-2 sm:grid-cols-[10rem_1fr_auto] sm:items-center">
              <span className="px-1 text-sm text-slate-700">Replies go to</span>
              <input name="reply_to" defaultValue={data?.email_reply_to ?? ""} placeholder="invoices@kaizen-waste.com" aria-label="Replies go to" className={inputClass} />
              <SubmitButton className={secondaryButton}>Save</SubmitButton>
            </form>
          </div>
          <p className="mt-3 border-t border-line pt-4 text-sm">
            <Link href="/settings/emails" className="font-medium text-ink underline">Change the wording of customer emails</Link>
            <span className="text-mute"> · invoices and reminders</span>
          </p>
          {connected && (
            <form action={sendTestEmail} className="mt-3 border-t border-line pt-4">
              <SubmitButton className={secondaryButton}>Send a test email to myself</SubmitButton>
            </form>
          )}
        </Card>

        <Card title="Company on invoices">
          {row("Name", data?.company_name ?? "")}
          {row("Checks mailed to", data?.remittance_address ?? "")}
          {row("Default terms", `Net ${data?.default_net_days ?? 30}`)}
          {row("Late fee", "3% monthly, compounding")}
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
          {row("Connection", "Not connected yet", false)}
          <p className="mt-2 text-sm leading-relaxed text-mute">
            Once connected, each approved invoice is copied into QuickBooks, and payments matched there are pulled back every morning so invoices here show as paid.
          </p>
        </Card>
      </div>
    </div>
  );
}
