"use server";

import { parseAddresses, RULES } from "@/lib/email/copies";
import { revalidatePath } from "next/cache";
import { redirect } from "next/navigation";
import { requireAdmin } from "@/lib/auth";
import { sendEmail } from "@/lib/email/resend";

/** Sends a test email to the person signed in, exactly the way an invoice email would go out. */
export async function sendTestEmail() {
  const { supabase, user } = await requireAdmin();
  const done = (kind: "saved" | "error", message: string): never => redirect(`/settings?${kind}=${encodeURIComponent(message)}`);
  if (!user.email) done("error", "Your sign-in has no email address to send the test to.");
  const { data: settings } = await supabase.from("app_settings").select("email_sender, email_reply_to").maybeSingle();
  const from = settings?.email_sender ?? "Kaizen Waste <no-reply@msg.kaizen-waste.com>";
  const sent = await sendEmail({
    from,
    to: [user.email!],
    cc: [],
    replyTo: settings?.email_reply_to ?? null,
    subject: "Test email from the Kaizen billing app",
    text: [
      "This is a test from the Kaizen billing app.",
      "",
      `It was sent from ${from}, the same way invoice emails will go out.`,
      settings?.email_reply_to ? `Reply to this message to check that replies arrive at ${settings.email_reply_to}.` : "",
    ].join("\n"),
    attachments: [],
  });
  if ("error" in sent) done("error", `The test did not send: ${sent.error}`);
  done("saved", `Test sent to ${user.email}. Check your inbox, then reply to it to test the replies inbox.`);
}

/** Saves who is copied on customer emails, and where replies go. */
export async function saveEmailRules(fd: FormData) {
  const { supabase } = await requireAdmin();
  const done = (kind: "saved" | "error", message: string): never => {
    revalidatePath("/", "layout");
    redirect(`/settings?${kind}=${encodeURIComponent(message)}`);
  };
  const rules: Record<string, { cc: string[]; bcc: string[] }> = {};
  const bad: string[] = [];
  for (const key of Object.keys(RULES)) {
    const cc = parseAddresses(String(fd.get(`${key}_cc`) ?? ""));
    const bcc = parseAddresses(String(fd.get(`${key}_bcc`) ?? ""));
    bad.push(...cc.bad, ...bcc.bad);
    rules[key] = { cc: cc.good, bcc: bcc.good.filter((e) => !cc.good.includes(e)) };
  }
  const reply = parseAddresses(String(fd.get("reply_to") ?? ""));
  bad.push(...reply.bad);
  if (bad.length) done("error", `Not saved. ${bad.join(", ")} ${bad.length === 1 ? "is not an email address" : "are not email addresses"}. Separate addresses with commas.`);
  if (reply.good.length > 1) done("error", "Not saved. Replies can go to one address only.");
  const { error } = await supabase.from("app_settings").update({ email_rules: rules, email_reply_to: reply.good[0] ?? null }).eq("singleton", true);
  if (error) done("error", error.message);
  done("saved", "Email rules saved. They apply to every email sent from now on.");
}
