"use server";

import { revalidatePath } from "next/cache";
import { redirect } from "next/navigation";
import { requireCustomer } from "@/lib/auth";
import { readRules } from "@/lib/email/copies";
import { sendEmail } from "@/lib/email/resend";
import { siteUrl } from "@/lib/portal/link";
import { serviceClient } from "@/lib/supabase/service";

const UUID = /^[0-9a-f-]{36}$/i;

function back(accountId: string, kind: "saved" | "error", message: string): never {
  revalidatePath(`/portal/${accountId}`);
  redirect(`/portal/${accountId}?${kind}=${encodeURIComponent(message)}`);
}

/** A customer asks a question about an invoice, or disputes it. Nothing on the invoice changes. */
export async function askAboutInvoice(fd: FormData) {
  const { supabase, user, accountIds } = await requireCustomer();
  const accountId = String(fd.get("account_id") ?? "");
  const invoiceId = String(fd.get("invoice_id") ?? "");
  const kind = fd.get("kind") === "dispute" ? "dispute" : "question";
  const message = String(fd.get("message") ?? "").trim();
  if (!UUID.test(accountId) || !accountIds.includes(accountId)) redirect("/portal");
  if (!UUID.test(invoiceId)) back(accountId, "error", "That invoice could not be found.");
  if (!message) back(accountId, "error", "Write your question first.");
  // The database checks again that this person may see this invoice.
  const { error } = await supabase.rpc("submit_portal_message", { p_invoice_id: invoiceId, p_kind: kind, p_message: message });
  if (error) back(accountId, "error", error.message);

  // Tell Pierce and JR by email. If that fails, the message is still saved and shows in Settings, Customer logins.
  const service = serviceClient();
  if (service) {
    const [{ data: settings }, { data: invoice }] = await Promise.all([
      service.from("app_settings").select("email_sender, email_rules, company_email").maybeSingle(),
      service.from("invoices").select("invoice_number, account:billing_accounts(property:properties(name))").eq("id", invoiceId).maybeSingle(),
    ]);
    const rule = readRules(settings?.email_rules)[0];
    const to = [...new Set([...(rule?.bcc ?? []), ...(rule?.cc ?? [])])];
    const property = (invoice?.account as unknown as { property: { name: string } } | null)?.property.name ?? "a property";
    if (to.length || settings?.company_email) {
      await sendEmail({
        from: settings?.email_sender ?? "Kaizen Waste <no-reply@msg.kaizen-waste.com>",
        to: to.length ? to : [settings!.company_email as string], cc: [], replyTo: user.email,
        subject: `${kind === "dispute" ? "Dispute" : "Question"} from a customer: ${property}, invoice ${invoice?.invoice_number ?? ""}`,
        text: [`${user.email} ${kind === "dispute" ? "disputes" : "asked about"} invoice ${invoice?.invoice_number ?? ""} for ${property}:`, "", message, "", "Nothing on the invoice has changed. Replying to this email goes to the customer.", `See it in the app: ${siteUrl()}/settings/logins`].join("\n"),
        attachments: [],
      });
    }
  }
  back(accountId, "saved", kind === "dispute" ? "Your dispute has been sent to Kaizen Waste. We will be in touch." : "Your question has been sent to Kaizen Waste. We will be in touch.");
}

/** Optional: a customer sets a password, so they can sign in without an emailed link. */
export async function setPassword(fd: FormData) {
  const { supabase, accountIds } = await requireCustomer();
  const accountId = String(fd.get("account_id") ?? "");
  const target = accountIds.includes(accountId) ? accountId : accountIds[0];
  const password = String(fd.get("password") ?? "");
  if (password.length < 10) back(target, "error", "Choose a password of at least 10 characters.");
  if (password !== String(fd.get("again") ?? "")) back(target, "error", "The two passwords did not match.");
  const { error } = await supabase.auth.updateUser({ password });
  if (error) back(target, "error", error.message);
  back(target, "saved", "Password saved. You can sign in with it next time, or keep using an emailed link.");
}
