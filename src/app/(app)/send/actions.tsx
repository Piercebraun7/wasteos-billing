"use server";

import { todayInPhoenix } from "@/lib/billing/dates";
import { draftLateFees } from "@/lib/billing/late-fee-drafts";
import { renderToBuffer } from "@react-pdf/renderer";
import type { SupabaseClient } from "@supabase/supabase-js";
import { revalidatePath } from "next/cache";
import { redirect } from "next/navigation";
import { requireAdmin } from "@/lib/auth";
import { formatDate } from "@/lib/format";
import { invoiceEmail } from "@/lib/email/invoice-email";
import { copiesFor } from "@/lib/email/copies";
import { chosenRecipients } from "@/lib/email/recipients";
import { sendEmail, type Attachment } from "@/lib/email/resend";
import { buildInvoiceDocument, pdfPath } from "@/lib/pdf/build";
import { withOverrides } from "@/lib/pdf/template";
import { isServiceCategory } from "@/lib/services";
import { InvoicePdf } from "@/lib/pdf/invoice-pdf";
import { loadOpenInvoices, type OpenInvoice } from "@/lib/billing/open-invoices";
import { invoiceCopy, statementCopy } from "@/lib/pdf/copy";
import { confirmWithQuickBooks } from "@/lib/quickbooks/confirm";
import { connect, qboIsConfigured } from "@/lib/quickbooks/client";
import { pushInvoiceDates } from "@/lib/quickbooks/push";
import { syncFromQuickBooks } from "@/lib/quickbooks/payments";

const EMAIL = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

function back(kind: "saved" | "error", message: string, service = ""): never {
  revalidatePath("/send");
  revalidatePath("/review");
  revalidatePath("/accounts");
  redirect(`/send?${isServiceCategory(service) ? `service=${service}&` : ""}${kind}=${encodeURIComponent(message)}`);
}

type Choice = { to: string[]; copySelf: boolean; copyJr: boolean; /** Set when the To and CC lines were edited on the page: used exactly as given. */ cc?: string[] };

/**
 * Sends every approved, unsent invoice for one property in a single email,
 * records it in the send log, and remembers who it went to for next time.
 * Returns an error message, or null.
 */
async function sendForAccount(
  supabase: SupabaseClient,
  userEmail: string,
  accountId: string,
  choice: Choice | null,
  service: string,
  custom: { subject: string; text: string } | null = null,
  copyRule: string | null = null,
  statement: boolean | null = null,
): Promise<string | null> {
  let invoiceQuery = supabase.from("invoices").select("id, invoice_number, total_cents, due_date, service_month, kind, layout_options, approved_at").eq("account_id", accountId).eq("status", "approved").order("invoice_number");
  // Sending from one service's queue only sends that service's invoices.
  if (isServiceCategory(service)) invoiceQuery = invoiceQuery.eq("service_category", service);
  const [account, invoicesRes, settings, defaults, overview] = await Promise.all([
    supabase.from("billing_accounts").select("id, invoice_template_id, property:properties(name), contacts:billing_contacts(email, is_active, delivery)").eq("id", accountId).single(),
    invoiceQuery,
    supabase.from("app_settings").select("email_sender, email_reply_to, copy_address, email_rules, email_templates, company_email, company_phone, email_signoff, remittance_changed_at").maybeSingle(),
    supabase.from("account_send_defaults").select("*").eq("account_id", accountId).maybeSingle(),
    supabase.from("account_overview").select("balance_cents").eq("account_id", accountId).maybeSingle(),
  ]);
  if (account.error) return account.error.message;
  const propertyName = (account.data.property as unknown as { name: string }).name;
  // Anything held back from sending is left out.
  const held = new Set(((await supabase.from("send_holds").select("invoice_id")).data ?? []).map((h) => h.invoice_id as string));
  const invoices = (invoicesRes.data ?? []).filter((i) => !held.has(i.id));
  if (invoices.length === 0) return null;

  const contacts = ((account.data.contacts ?? []) as { email: string; is_active: boolean; delivery: string }[])
    .filter((c) => c.is_active)
    .map((c) => ({ email: c.email.toLowerCase(), cc: c.delivery === "cc" }));
  const ccContacts = new Set(contacts.filter((c) => c.cc).map((c) => c.email));
  // No explicit choice: use who it went to last time, or every contact the first time.
  // Only people who are still contacts on this property: an address that has been removed is never sent to again.
  const stillContacts = new Set(contacts.map((c) => c.email));
  const remembered = ((defaults.data?.recipient_emails as string[] | undefined) ?? []).filter((e) => EMAIL.test(e) && stillContacts.has(e.toLowerCase()));
  const picked: Choice = choice ?? {
    to: remembered.length ? remembered : contacts.map((c) => c.email),
    copySelf: defaults.data?.send_copy_to_self ?? false,
    copyJr: defaults.data?.send_to_jr ?? false,
  };
  const chosen = [...new Set(picked.to.map((e) => e.trim().toLowerCase()).filter((e) => EMAIL.test(e)))];
  const edited = picked.cc !== undefined;
  const to = edited ? chosen : chosen.filter((e) => !ccContacts.has(e));
  if (to.length === 0) return `${propertyName}: there is no one in the To line. Add a contact on the Contacts page.`;
  const { cc, bcc } = copiesFor(settings.data?.email_rules, copyRule, to, edited ? picked.cc! : chosen.filter((e) => ccContacts.has(e)), [picked.copySelf ? userEmail : "", picked.copyJr ? (settings.data?.copy_address ?? "") : ""]);

  // The due date counts from the day the invoice is sent, not the day it was
  // drafted or approved. Anything approved on an earlier day is re-dated to
  // today here, its PDF redrawn, and its dates corrected in QuickBooks.
  const redated = new Set<string>();
  const notes: string[] = [];
  for (const inv of invoices) {
    const dated = await supabase.rpc("date_invoice_for_sending", { p_invoice_id: inv.id });
    if (dated.error) return `${propertyName}: invoice ${inv.invoice_number} could not be dated for sending, so nothing was sent. ${dated.error.message}`;
    const row = (dated.data ?? [])[0] as { changed: boolean; invoice_date: string; due_date: string } | undefined;
    if (!row) continue;
    // Wording typed on the Send page may quote the earlier due date: it is brought in line.
    if (custom && inv.due_date !== row.due_date) {
      custom = { subject: custom.subject.replaceAll(formatDate(inv.due_date), formatDate(row.due_date)), text: custom.text.replaceAll(formatDate(inv.due_date), formatDate(row.due_date)) };
    }
    inv.due_date = row.due_date;
    if (row.changed) {
      redated.add(inv.id);
      const problem = await pushInvoiceDates(supabase, inv.id);
      if (problem) notes.push(problem);
    }
  }

  const attachments: Attachment[] = [];
  for (const inv of invoices) {
    // Approved before the mailing address changed, or re-dated just now: the stored copy is out of date, so it is redrawn and replaced.
    const changedAt = settings.data?.remittance_changed_at as string | null | undefined;
    const stale = redated.has(inv.id) || Boolean(changedAt && inv.approved_at && new Date(inv.approved_at as string) < new Date(changedAt));
    const stored = stale ? { data: null } : await supabase.storage.from("invoices").download(pdfPath(accountId, inv.id));
    let content: Buffer;
    if (stored.data) content = Buffer.from(await stored.data.arrayBuffer());
    else {
      const doc = await buildInvoiceDocument(supabase, inv.id);
      if (!doc) return `${propertyName}: invoice ${inv.invoice_number} could not be prepared.`;
      content = await renderToBuffer(<InvoicePdf doc={doc} />);
      if (stale) {
        const kept = await supabase.storage.from("invoices").upload(pdfPath(accountId, inv.id), content, { contentType: "application/pdf", upsert: true });
        if (kept.error) return `${propertyName}: invoice ${inv.invoice_number} could not be redrawn, so nothing was sent. ${kept.error.message}`;
      }
    }
    attachments.push({ filename: `Kaizen Waste Invoice ${inv.invoice_number}.pdf`, content });
  }

  // The second PDF: every earlier invoice still open, when the template, the invoice, or the Send page asks for it.
  if (statement ?? (await wantsStatement(supabase, account.data.invoice_template_id as string | null, invoices.map((i) => i.layout_options)))) {
    const open = await loadOpenInvoices(supabase, accountId);
    if ("error" in open) return `${propertyName}: ${open.error}`;
    if (open.length > 0) {
      // It tells the customer what they owe on other invoices, so it goes through the same QuickBooks check as a reminder.
      const mismatch = await confirmWithQuickBooks(supabase, open, false);
      if (mismatch) return `${propertyName}: ${mismatch} To send the invoice on its own, untick "Attach outstanding balance as a second PDF" on this property and send again.`;
      const pdf = await statementCopy(supabase, accountId, open, todayInPhoenix());
      if (!pdf) return `${propertyName}: the outstanding balance PDF could not be prepared, so nothing was sent.`;
      attachments.push({ filename: "Kaizen Waste Statement of Open Invoices.pdf", content: pdf });
    }
  }

  const replyTo = settings.data?.email_reply_to ?? userEmail;
  const standard = invoiceEmail({
    propertyName,
    invoices: invoices.map((i) => ({ number: Number(i.invoice_number), totalCents: Number(i.total_cents), dueDate: i.due_date, serviceMonth: i.service_month, kind: i.kind })),
    balanceCents: Number(overview.data?.balance_cents ?? 0),
    settings: settings.data,
  });
  // Wording edited on the Send page replaces the standard wording for this email only.
  const subject = custom?.subject.trim() || standard.subject;
  const text = custom?.text.trim() || standard.text;
  const sent = await sendEmail({ from: settings.data?.email_sender ?? "Kaizen Waste <no-reply@msg.kaizen-waste.com>", to, cc, bcc, replyTo, subject, text, attachments });
  if ("error" in sent) return `${propertyName}: ${sent.error}`;

  const now = new Date().toISOString();
  const log = await supabase.from("email_sends").insert(
    invoices.map((i) => ({ account_id: accountId, invoice_id: i.id, kind: "invoice", recipients: to, cc, subject, sent_at: now, provider_message_id: sent.id })),
  );
  const marked = await supabase.from("invoices").update({ status: "sent", sent_at: now }).in("id", invoices.map((i) => i.id)).eq("status", "approved");
  const saved = await supabase
    .from("account_send_defaults")
    .upsert({ account_id: accountId, recipient_emails: edited ? [...chosen, ...picked.cc!] : chosen, send_copy_to_self: picked.copySelf, send_to_jr: picked.copyJr }, { onConflict: "account_id" });
  const problem = log.error ?? marked.error ?? saved.error;
  if (problem) return `${propertyName}: the email was sent, but recording it failed: ${problem.message}`;
  return notes.length ? `${propertyName}: the email was sent. ${notes.join(" ")}` : null;
}

/** Whether any invoice in an email asks, through its template or its own choice, for the outstanding balance as a second PDF. */
async function wantsStatement(supabase: SupabaseClient, templateId: string | null, layouts: unknown[]): Promise<boolean> {
  const { data } = await supabase.from("invoice_templates").select("id, is_default, options");
  const rows = (data ?? []) as { id: string; is_default: boolean; options: unknown }[];
  const template = (rows.find((t) => t.id === templateId) ?? rows.find((t) => t.is_default))?.options;
  return layouts.some((l) => withOverrides(template, l).statement);
}

export async function sendOne(fd: FormData) {
  const { supabase, user } = await requireAdmin();
  const accountId = String(fd.get("account_id") ?? "");
  const service = String(fd.get("service") ?? "");
  const lines = chosenRecipients(fd, []);
  if ("error" in lines) back("error", lines.error, service);
  const { to: toLine, cc: ccLine } = lines as { to: string[]; cc: string[] };
  const problem = await sendForAccount(
    supabase,
    user.email ?? "",
    accountId,
    { to: toLine, cc: ccLine, copySelf: fd.get("copy_self") === "on", copyJr: fd.get("copy_jr") === "on" },
    service,
    { subject: String(fd.get("subject") ?? ""), text: String(fd.get("body") ?? "") },
    String(fd.get("copy_rule") ?? "") || null,
    fd.get("attach_statement") === "on",
  );
  if (problem) back("error", problem, service);
  back("saved", "Sent.", service);
}

/** Sends everything in the queue being looked at: one service, or all of them. */
export async function sendAll(fd: FormData) {
  const { supabase, user } = await requireAdmin();
  const service = String(fd.get("service") ?? "");
  let query = supabase.from("invoices").select("account_id").eq("status", "approved");
  if (isServiceCategory(service)) query = query.eq("service_category", service);
  const { data, error } = await query;
  if (error) back("error", error.message, service);
  const accounts = [...new Set((data ?? []).map((r) => r.account_id as string))];
  let sent = 0;
  const problems: string[] = [];
  for (const accountId of accounts) {
    const problem = await sendForAccount(supabase, user.email ?? "", accountId, null, service, null, String(fd.get("copy_rule") ?? "") || null);
    if (problem) problems.push(problem);
    else sent++;
  }
  back(problems.length ? "error" : "saved", `${sent} email${sent === 1 ? "" : "s"} sent.${problems.length ? ` Not sent: ${problems.join(" ")}` : ""}`, service);
}

/**
 * Sends the reminder for one invoice that reached its due date unpaid. The
 * wording shown on the page (edited or not) is what goes out.
 */
export async function sendReminder(fd: FormData) {
  const { supabase, user } = await requireAdmin();
  const invoiceId = String(fd.get("invoice_id") ?? "");
  // Sent from an invoice's own page, the result is shown there; otherwise on the unpaid list.
  const fromInvoicePage = fd.get("return_to") === "invoice";
  const done = (kind: "saved" | "error", message: string): never => {
    revalidatePath("/invoices");
    revalidatePath("/");
    redirect(fromInvoicePage ? `/invoices/${invoiceId}?${kind}=${encodeURIComponent(message)}` : `/invoices?view=unpaid&${kind}=${encodeURIComponent(message)}`);
  };
  const subject = String(fd.get("subject") ?? "").trim();
  const text = String(fd.get("body") ?? "").trim();
  if (!subject || !text) done("error", "The reminder needs a subject and a message.");

  const { data: invoice, error } = await supabase
    .from("invoices")
    .select("id, account_id, invoice_number, status, origin, qbo_invoice_id, account:billing_accounts(property:properties(name), contacts:billing_contacts(email, is_active, delivery))")
    .eq("id", invoiceId)
    .single();
  if (error) done("error", error.message);
  if (!["sent", "partially_paid"].includes(invoice!.status)) done("error", "A reminder can only go out for an invoice that has been sent and is not paid.");
  const account = invoice!.account as unknown as { property: { name: string }; contacts: { email: string; is_active: boolean; delivery: string }[] };
  const lines = chosenRecipients(fd, account.contacts);
  if ("error" in lines) done("error", lines.error);
  const { to, cc: ccLine } = lines as { to: string[]; cc: string[] };
  const { data: settings } = await supabase.from("app_settings").select("email_sender, email_reply_to, email_rules").maybeSingle();
  const { cc, bcc } = copiesFor(settings?.email_rules, String(fd.get("copy_rule") ?? "") || null, to, ccLine);
  if (to.length === 0) done("error", `${account.property.name} has no one in the To line. Add a contact first.`);

  const prepared = await reminderAttachments(supabase, invoice!.account_id, [invoiceId], fd.get("balance_checked") === "yes");
  if ("error" in prepared) done("error", prepared.error);
  const attachments = (prepared as { attachments: Attachment[] }).attachments;
  const sent = await sendEmail({
    from: settings?.email_sender ?? "Kaizen Waste <no-reply@msg.kaizen-waste.com>",
    to,
    cc,
    bcc,
    replyTo: settings?.email_reply_to ?? user.email,
    subject,
    text,
    attachments,
  });
  if ("error" in sent) done("error", `${account.property.name}: ${sent.error}`);
  const log = await supabase.from("email_sends").insert({
    account_id: invoice!.account_id, invoice_id: invoiceId, kind: "reminder", recipients: to, cc, subject,
    sent_at: new Date().toISOString(), provider_message_id: (sent as { id: string }).id,
  });
  if (log.error) done("error", `The reminder was sent, but recording it failed: ${log.error.message}`);
  done("saved", `Reminder sent for invoice ${invoice!.invoice_number}.`);
}

/** Notes that no reminder is needed for an invoice (for example the check is already in hand). */
export async function dismissReminder(fd: FormData) {
  const { supabase } = await requireAdmin();
  const invoiceId = String(fd.get("invoice_id") ?? "");
  const { data: invoice } = await supabase.from("invoices").select("account_id, invoice_number").eq("id", invoiceId).single();
  const { error } = await supabase.from("email_sends").insert({
    account_id: invoice?.account_id, invoice_id: invoiceId, kind: "reminder", recipients: [], subject: "No reminder sent: dismissed", sent_at: new Date().toISOString(),
  });
  revalidatePath("/invoices");
  revalidatePath("/");
  redirect(`/invoices?view=unpaid&${error ? "error" : "saved"}=${encodeURIComponent(error ? error.message : `No reminder will be sent for invoice ${invoice?.invoice_number}.`)}`);
}

/** Adds any late fees that have fallen due to each property's draft invoice in Review. Nothing is charged until that draft is approved. */
export async function checkLateFees() {
  const { supabase } = await requireAdmin();
  // Payments are read from QuickBooks first. If that cannot be done, no late fee is drafted.
  if (qboIsConfigured()) {
    const qbo = await connect(supabase);
    const audit = "error" in qbo ? qbo : await syncFromQuickBooks(supabase, qbo);
    if ("error" in audit) {
      revalidatePath("/", "layout");
      redirect(`/invoices?view=unpaid&error=${encodeURIComponent(`No late fees were added, because QuickBooks could not be checked for payments first: ${audit.error}`)}`);
    }
  }
  const run = await draftLateFees(supabase, todayInPhoenix());
  revalidatePath("/", "layout");
  const added = run.created ? `${run.created} late fee${run.created === 1 ? "" : "s"} added as a line on the property's draft invoice in Review.` : "";
  const waiting = run.waiting ? `${run.waiting} late fee${run.waiting === 1 ? " is" : "s are"} due but the property has no draft invoice yet, so ${run.waiting === 1 ? "it" : "they"} will go on its next one.` : "";
  const message = [added, waiting].filter(Boolean).join(" ") || "No new late fees are due.";
  redirect(`/invoices?view=unpaid&${run.problems.length ? "error" : "saved"}=${encodeURIComponent(run.problems.length ? `${message} Problems: ${run.problems.join("; ")}` : message)}`);
}

/**
 * Everything a reminder or notice carries, prepared only after QuickBooks agrees.
 * Every open invoice on the property is checked, not only the ones named, because
 * the email states the total account balance and the statement lists them all.
 * Attached: a copy of each invoice named, then, when the property has other
 * invoices open too, a statement of everything open.
 */
async function reminderAttachments(supabase: SupabaseClient, accountId: string, namedIds: string[], balanceChecked: boolean): Promise<{ attachments: Attachment[] } | { error: string }> {
  const before = await loadOpenInvoices(supabase, accountId);
  if ("error" in before) return { error: `Nothing was sent. ${before.error}` };
  const mismatch = await confirmWithQuickBooks(supabase, before, balanceChecked);
  if (mismatch) return { error: mismatch };
  const open = await loadOpenInvoices(supabase, accountId);
  if ("error" in open) return { error: `Nothing was sent. ${open.error}` };
  const named = namedIds.map((id) => open.find((o) => o.id === id));
  if (named.some((n) => !n)) return { error: "Nothing was sent: an invoice on this reminder has been paid, voided or changed since the page was opened. Look at it again." };
  const attachments: Attachment[] = [];
  for (const inv of named as OpenInvoice[]) {
    const copy = await invoiceCopy(supabase, inv);
    if (!copy) return { error: `The copy of invoice ${inv.invoice_number} could not be prepared, so nothing was sent.` };
    attachments.push({ filename: `Kaizen Waste Invoice ${inv.invoice_number}.pdf`, content: copy });
  }
  if (open.length > named.length) {
    const statement = await statementCopy(supabase, accountId, open, todayInPhoenix());
    if (!statement) return { error: "The statement of open invoices could not be prepared, so nothing was sent." };
    attachments.push({ filename: "Kaizen Waste Statement of Open Invoices.pdf", content: statement });
  }
  return { attachments };
}

/** Reads which overdue invoices a notice form covers, keeping only real, unpaid, sent invoices on that property. */
async function noticeInvoices(supabase: Awaited<ReturnType<typeof requireAdmin>>["supabase"], fd: FormData) {
  const accountId = String(fd.get("account_id") ?? "");
  const ids = String(fd.get("invoice_ids") ?? "").split(",").filter((id) => /^[0-9a-f-]{36}$/i.test(id));
  const { data } = await supabase.from("invoices").select("id, account_id, invoice_number, origin, status, qbo_invoice_id, late_fee_for").in("id", ids.length ? ids : ["00000000-0000-0000-0000-000000000000"]).eq("account_id", accountId).in("status", ["sent", "partially_paid"]);
  return { accountId, invoices: (data ?? []) as { id: string; account_id: string; invoice_number: number; origin: string; status: string; qbo_invoice_id: string | null; late_fee_for: string | null }[] };
}

/** Sends one overdue notice for a property, covering every invoice listed on the form. */
export async function sendOverdueNotice(fd: FormData) {
  const { supabase, user } = await requireAdmin();
  const done = (kind: "saved" | "error", message: string): never => {
    revalidatePath("/", "layout");
    redirect(`/invoices?view=unpaid&${kind}=${encodeURIComponent(message)}`);
  };
  const subject = String(fd.get("subject") ?? "").trim();
  const text = String(fd.get("body") ?? "").trim();
  if (!subject || !text) done("error", "The notice needs a subject and a message.");
  const { accountId, invoices } = await noticeInvoices(supabase, fd);
  if (invoices.length === 0) done("error", "There is nothing overdue to send a notice for. It may have been paid a moment ago.");
  if (invoices.some((i) => i.late_fee_for)) done("error", "A notice never covers a late fee invoice. Nothing was sent.");
  if (invoices.length !== String(fd.get("invoice_ids") ?? "").split(",").filter(Boolean).length) done("error", "Nothing was sent: one of the invoices on this notice has been paid, voided or changed since the page was opened. Look at the notice again.");

  const prepared = await reminderAttachments(supabase, accountId, invoices.map((i) => i.id), fd.get("balance_checked") === "yes");
  if ("error" in prepared) done("error", prepared.error);
  const attachments = (prepared as { attachments: Attachment[] }).attachments;

  const [account, settings] = await Promise.all([
    supabase.from("billing_accounts").select("property:properties(name), contacts:billing_contacts(email, is_active, delivery)").eq("id", accountId).single(),
    supabase.from("app_settings").select("email_sender, email_reply_to, email_rules").maybeSingle(),
  ]);
  if (account.error) done("error", account.error.message);
  const acct = account.data as unknown as { property: { name: string }; contacts: { email: string; is_active: boolean; delivery: string }[] };
  const lines = chosenRecipients(fd, acct.contacts);
  if ("error" in lines) done("error", lines.error);
  const { to, cc: ccLine } = lines as { to: string[]; cc: string[] };
  if (to.length === 0) done("error", `${acct.property.name} has no one in the To line. Add a contact first.`);
  const { cc, bcc } = copiesFor(settings.data?.email_rules, String(fd.get("copy_rule") ?? "") || null, to, ccLine);

  const sent = await sendEmail({ from: settings.data?.email_sender ?? "Kaizen Waste <no-reply@msg.kaizen-waste.com>", to, cc, bcc, replyTo: settings.data?.email_reply_to ?? user.email ?? null, subject, text, attachments });
  if ("error" in sent) done("error", `${acct.property.name}: ${sent.error}`);
  const now = new Date().toISOString();
  const log = await supabase.from("email_sends").insert(invoices.map((inv) => ({ account_id: accountId, invoice_id: inv.id, kind: "reminder", recipients: to, cc, subject, sent_at: now, provider_message_id: (sent as { id: string }).id })));
  if (log.error) done("error", `The notice was sent, but recording it failed: ${log.error.message}`);
  done("saved", `Overdue notice sent to ${acct.property.name}, covering invoice${invoices.length === 1 ? "" : "s"} ${invoices.map((i) => i.invoice_number).join(", ")}.`);
}

/** Notes that no notice is needed for a property's overdue invoices (for example the check is in hand). */
export async function dismissOverdueNotice(fd: FormData) {
  const { supabase } = await requireAdmin();
  const { accountId, invoices } = await noticeInvoices(supabase, fd);
  const now = new Date().toISOString();
  const { error } = invoices.length
    ? await supabase.from("email_sends").insert(invoices.map((inv) => ({ account_id: accountId, invoice_id: inv.id, kind: "reminder", recipients: [], subject: "No notice sent: dismissed", sent_at: now })))
    : { error: null };
  revalidatePath("/", "layout");
  redirect(`/invoices?view=unpaid&${error ? "error" : "saved"}=${encodeURIComponent(error ? error.message : "No notice will be sent for those invoices.")}`);
}

/** Holds an approved invoice back from sending, or puts it back. It stays approved and on the account either way. */
export async function holdFromSend(fd: FormData) {
  const { supabase } = await requireAdmin();
  const id = String(fd.get("invoice_id") ?? "");
  const release = fd.get("release") === "yes";
  const { data: invoice } = await supabase.from("invoices").select("invoice_number, status").eq("id", id).maybeSingle();
  const done = (kind: "saved" | "error", message: string): never => {
    revalidatePath("/", "layout");
    redirect(`/send?${kind}=${encodeURIComponent(message)}`);
  };
  if (!invoice) done("error", "Invoice not found.");
  if (invoice!.status !== "approved") done("error", "Only an approved invoice that has not been sent can be held or put back.");
  const { error } = release
    ? await supabase.from("send_holds").delete().eq("invoice_id", id)
    : await supabase.from("send_holds").insert({ invoice_id: id });
  // Already held is not a problem: the result the person wants is the same.
  if (error && error.code !== "23505") done("error", error.message);
  done("saved", release ? `Invoice ${invoice!.invoice_number} is back in the send.` : `Invoice ${invoice!.invoice_number} is held back. It is still approved and on the account, and will not be emailed until you put it back.`);
}

/** Sends an approved, unsent invoice back to Review: the approved one is voided and an identical draft takes its place. */
export async function backToReview(fd: FormData) {
  const { supabase } = await requireAdmin();
  const id = String(fd.get("invoice_id") ?? "");
  const { data: invoice } = await supabase.from("invoices").select("invoice_number, qbo_invoice_id").eq("id", id).maybeSingle();
  const { data, error } = await supabase.rpc("return_to_review", { p_invoice_id: id });
  revalidatePath("/", "layout");
  if (error) redirect(`/send?error=${encodeURIComponent(error.message)}`);
  const qbo = invoice?.qbo_invoice_id ? ` Invoice ${invoice.invoice_number} is still in QuickBooks: void it there too, so the books match.` : "";
  redirect(`/invoices/${data as string}?saved=${encodeURIComponent(`Back in Review as a draft you can change. Invoice ${invoice?.invoice_number ?? ""} was voided to make room, so the new one will get the next number when approved.${qbo}`)}`);
}

/** Voids an approved invoice straight from the Send page. */
export async function voidFromSend(fd: FormData) {
  const { supabase } = await requireAdmin();
  const id = String(fd.get("invoice_id") ?? "");
  const reason = String(fd.get("reason") ?? "").trim();
  const back = (kind: "saved" | "error", message: string): never => {
    revalidatePath("/", "layout");
    redirect(`/send?${kind}=${encodeURIComponent(message)}`);
  };
  if (!reason) back("error", "Enter the reason for voiding the invoice.");
  const { data: invoice } = await supabase.from("invoices").select("invoice_number, qbo_invoice_id").eq("id", id).maybeSingle();
  const { error } = await supabase.rpc("void_invoice", { p_invoice_id: id, p_reason: reason });
  if (error) back("error", error.message);
  await supabase.from("send_holds").delete().eq("invoice_id", id);
  back("saved", `Invoice ${invoice?.invoice_number ?? ""} voided. Its amount is off the balance and it will not be sent.${invoice?.qbo_invoice_id ? " It is still in QuickBooks: void it there too, so the books match." : ""}`);
}

/**
 * Sends a property its statement of account from the account page: the
 * statement of every open invoice, and, when ticked, a copy of each invoice.
 * It goes through the same QuickBooks check as a reminder.
 */
export async function sendStatement(fd: FormData) {
  const { supabase, user } = await requireAdmin();
  const accountId = String(fd.get("account_id") ?? "");
  const done = (kind: "saved" | "error", message: string): never => {
    revalidatePath(`/customers/${accountId}`);
    redirect(`/customers/${accountId}?${kind}=${encodeURIComponent(message)}#statement`);
  };
  if (!/^[0-9a-f-]{36}$/i.test(accountId)) redirect("/customers");
  const subject = String(fd.get("subject") ?? "").trim();
  const text = String(fd.get("body") ?? "").trim();
  if (!subject || !text) done("error", "The email needs a subject and a message.");
  const withInvoices = fd.get("with_invoices") === "on";

  const [account, settings] = await Promise.all([
    supabase.from("billing_accounts").select("property:properties(name), contacts:billing_contacts(email, is_active, delivery)").eq("id", accountId).single(),
    supabase.from("app_settings").select("email_sender, email_reply_to, email_rules").maybeSingle(),
  ]);
  if (account.error) done("error", account.error.message);
  const acct = account.data as unknown as { property: { name: string }; contacts: { email: string; is_active: boolean; delivery: string }[] };
  const lines = chosenRecipients(fd, acct.contacts);
  if ("error" in lines) done("error", lines.error);
  const { to, cc: ccLine } = lines as { to: string[]; cc: string[] };
  if (to.length === 0) done("error", `${acct.property.name} has no one in the To line. Add a contact first.`);
  const { cc, bcc } = copiesFor(settings.data?.email_rules, String(fd.get("copy_rule") ?? "") || null, to, ccLine);

  const open = await loadOpenInvoices(supabase, accountId);
  if ("error" in open) done("error", `Nothing was sent. ${open.error}`);
  const invoices = open as OpenInvoice[];
  if (invoices.length === 0) done("error", "Nothing is open on this property, so there is no statement to send.");
  // The page listed these invoices. If that list has changed since, stop, so what is sent is what was read.
  if (invoices.map((i) => i.id).sort().join(",") !== String(fd.get("invoice_ids") ?? "").split(",").filter(Boolean).sort().join(",")) {
    done("error", "Nothing was sent: an invoice on this property has been paid, voided, or sent since the page was opened. Look at the statement again.");
  }
  const mismatch = await confirmWithQuickBooks(supabase, invoices, fd.get("balance_checked") === "yes");
  if (mismatch) done("error", mismatch);

  const statement = await statementCopy(supabase, accountId, invoices, todayInPhoenix());
  if (!statement) done("error", "The statement could not be prepared, so nothing was sent.");
  const attachments: Attachment[] = [{ filename: "Kaizen Waste Statement of Account.pdf", content: statement! }];
  if (withInvoices) {
    for (const inv of invoices) {
      const copy = await invoiceCopy(supabase, inv);
      if (!copy) done("error", `The copy of invoice ${inv.invoice_number} could not be prepared, so nothing was sent.`);
      attachments.push({ filename: `Kaizen Waste Invoice ${inv.invoice_number}.pdf`, content: copy! });
    }
  }

  const sent = await sendEmail({ from: settings.data?.email_sender ?? "Kaizen Waste <no-reply@msg.kaizen-waste.com>", to, cc, bcc, replyTo: settings.data?.email_reply_to ?? user.email ?? null, subject, text, attachments });
  if ("error" in sent) done("error", `${acct.property.name}: ${sent.error}`);
  const log = await supabase.from("email_sends").insert({ account_id: accountId, kind: "statement", recipients: to, cc, subject, sent_at: new Date().toISOString(), provider_message_id: (sent as { id: string }).id });
  if (log.error) done("error", `The statement was sent, but recording it failed: ${log.error.message}`);
  done("saved", `Statement sent to ${to.join(", ")}${withInvoices ? `, with a copy of ${invoices.length === 1 ? "the invoice" : `all ${invoices.length} invoices`}` : ""}.`);
}
