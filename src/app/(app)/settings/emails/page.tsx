import Link from "next/link";
import { SubmitButton } from "@/components/submit-button";
import { Card, inputClass, Notice, PageHeader, primaryButton } from "@/components/ui";
import { requireAdmin } from "@/lib/auth";
import { invoiceEmail } from "@/lib/email/invoice-email";
import { reminderEmail } from "@/lib/email/reminder-email";
import { statementEmail } from "@/lib/email/statement-email";
import { FIELDS, TEMPLATE_KEYS, TEMPLATES, wordingFor, type TemplateKey } from "@/lib/email/templates";
import { saveWording } from "./actions";

/** A made-up example of each email, filled in with the wording in force, so the effect of a change can be read. */
function example(key: TemplateKey, settings: Parameters<typeof reminderEmail>[0]["settings"]) {
  const propertyName = "Example Property";
  if (key === "invoice_one") return invoiceEmail({ propertyName, invoices: [{ number: 1228, totalCents: 186250, dueDate: "2026-12-31", serviceMonth: "2026-11-01", kind: "scheduled" }], balanceCents: 186250, settings });
  if (key === "invoice_many") return invoiceEmail({ propertyName, invoices: [{ number: 1228, totalCents: 186250, dueDate: "2026-12-31", serviceMonth: "2026-11-01", kind: "scheduled" }, { number: 1229, totalCents: 35000, dueDate: "2026-12-31", serviceMonth: "2026-11-01", kind: "ad_hoc" }], balanceCents: 221250, settings });
  if (key === "statement") return statementEmail({ propertyName, invoices: [{ number: 1228, dueDate: "2026-12-31", openCents: 186250 }, { number: 1229, dueDate: "2027-01-10", openCents: 35000 }], withInvoices: true, settings });
  if (key === "reminder_due") return reminderEmail({ propertyName, invoices: [{ number: 1228, dueDate: "2026-12-31", openCents: 186250 }], balanceCents: 221250, hasStatement: true, settings, today: "2027-01-10" });
  if (key === "reminder_upcoming") return reminderEmail({ propertyName, invoices: [{ number: 1228, dueDate: "2026-12-31", openCents: 186250 }], balanceCents: 186250, hasStatement: false, settings, today: "2026-12-20" });
  return reminderEmail({ propertyName, invoices: [{ number: 1228, dueDate: "2026-12-31", openCents: 186250 }, { number: 1229, dueDate: "2026-12-31", openCents: 35000 }], balanceCents: 221250, hasStatement: false, settings, today: "2027-01-10" });
}

export default async function EmailWordingPage({ searchParams }: { searchParams: Promise<{ saved?: string; error?: string }> }) {
  const { supabase } = await requireAdmin();
  const query = await searchParams;
  const { data: settings } = await supabase.from("app_settings").select("email_templates, company_email, company_phone, email_signoff").maybeSingle();
  const stored = (settings?.email_templates as Record<string, unknown> | null) ?? {};

  return (
    <div className="space-y-6">
      <PageHeader eyebrow="Settings" title="Email wording" description="The wording of every email a customer gets. Change any of it here. You can still edit a single email before it goes out, on the page you send it from." />
      <p className="text-sm"><Link href="/settings" className="font-medium text-ink underline">Back to Settings</Link></p>
      {query.saved && <Notice kind="ok">{query.saved}</Notice>}
      {query.error && <Notice kind="error">{query.error}</Notice>}

      <Card title="Fields you can use" description="Type a field exactly as shown, curly brackets included, and the app fills it in for each email. A field that is misspelled is refused when you save, so it can never reach a customer.">
        <ul className="grid gap-x-8 gap-y-1.5 text-sm sm:grid-cols-2">
          {(Object.keys(FIELDS) as (keyof typeof FIELDS)[]).map((f) => (
            <li key={f}><code className="rounded bg-slate-100 px-1.5 py-0.5 text-[13px] text-ink">{`{${f}}`}</code> <span className="text-slate-600">{FIELDS[f]}</span></li>
          ))}
        </ul>
        <p className="mt-3 text-sm text-mute">The Questions line reads: Questions: {settings?.company_email ?? "invoices@kaizen-waste.com"} or {settings?.company_phone ?? "(602) 341-5575"}. These emails are sent from an address that cannot receive replies, so the wording should not ask anyone to reply.</p>
      </Card>

      {TEMPLATE_KEYS.map((key) => {
        const wording = wordingFor(key, stored);
        const changed = key in stored;
        const sample = example(key, settings);
        return (
          <section key={key} id={key} className="scroll-mt-6">
            <Card title={TEMPLATES[key].label} description={`${TEMPLATES[key].when} ${changed ? "Using your wording." : "Using the standard wording."}`}>
              <div className="grid gap-6 lg:grid-cols-2">
                <form action={saveWording} className="space-y-3">
                  <input type="hidden" name="key" value={key} />
                  <label className="block text-sm font-medium text-ink">Subject
                    <input name="subject" defaultValue={wording.subject} className={`${inputClass} mt-1`} />
                  </label>
                  <label className="block text-sm font-medium text-ink">Message
                    <textarea name="body" defaultValue={wording.body} rows={16} className={`${inputClass} mt-1 h-auto py-3 font-mono text-[13px] leading-relaxed`} />
                  </label>
                  <div className="flex flex-wrap gap-2">
                    <SubmitButton className={primaryButton}>Save wording</SubmitButton>
                    {changed && <button name="reset" value="yes" className="h-11 rounded-full px-4 text-sm font-medium text-slate-600 hover:bg-slate-100">Put the standard wording back</button>}
                  </div>
                </form>
                <div>
                  <p className="text-sm font-medium text-ink">How it reads now, with made-up numbers</p>
                  <div className="mt-1 rounded-2xl border border-line bg-slate-50 p-4 text-sm">
                    <p className="font-semibold text-ink">{sample.subject}</p>
                    <p className="mt-3 whitespace-pre-wrap leading-relaxed text-slate-700">{sample.text}</p>
                  </div>
                </div>
              </div>
            </Card>
          </section>
        );
      })}
    </div>
  );
}
