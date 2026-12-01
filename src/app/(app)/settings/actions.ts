"use server";

import { parseAddresses, readRules, type CopyRule } from "@/lib/email/copies";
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

const settingsDone = (kind: "saved" | "error", message: string): never => {
  revalidatePath("/", "layout");
  redirect(`/settings?${kind}=${encodeURIComponent(message)}#email-rules`);
};

/** Adds a named copy rule, or saves changes to one. The Default rule keeps its name. */
export async function saveCopyRule(fd: FormData) {
  const { supabase } = await requireAdmin();
  const id = String(fd.get("rule_id") ?? "");
  const name = id === "default" ? "Default" : String(fd.get("name") ?? "").replace(/\s+/g, " ").trim().slice(0, 40);
  if (!name) settingsDone("error", "Give the rule a name, for example Ops team.");
  const cc = parseAddresses(String(fd.get("cc") ?? ""));
  const bcc = parseAddresses(String(fd.get("bcc") ?? ""));
  const bad = [...cc.bad, ...bcc.bad];
  if (bad.length) settingsDone("error", `Not saved. ${bad.join(", ")} ${bad.length === 1 ? "is not an email address" : "are not email addresses"}. Separate addresses with commas.`);
  const { data, error: readError } = await supabase.from("app_settings").select("email_rules").maybeSingle();
  if (readError) settingsDone("error", readError.message);
  const rules = readRules(data?.email_rules);
  if (rules.some((r) => r.id !== id && r.name.toLowerCase() === name.toLowerCase())) settingsDone("error", `There is already a rule named ${name}.`);
  const rule: CopyRule = { id: id || `r${Date.now().toString(36)}`, name, cc: cc.good, bcc: bcc.good.filter((e) => !cc.good.includes(e)) };
  const next = id ? rules.map((r) => (r.id === id ? rule : r)) : [...rules, rule];
  if (id && !rules.some((r) => r.id === id)) settingsDone("error", "That rule no longer exists.");
  const { error } = await supabase.from("app_settings").update({ email_rules: { profiles: next } }).eq("singleton", true);
  if (error) settingsDone("error", error.message);
  settingsDone("saved", id ? `${name} saved.` : `${name} added. Pick it under Internal copies when you send.`);
}

/** Removes a named copy rule. Default cannot be removed. */
export async function deleteCopyRule(fd: FormData) {
  const { supabase } = await requireAdmin();
  const id = String(fd.get("rule_id") ?? "");
  if (id === "default") settingsDone("error", "The Default rule cannot be removed. You can empty it.");
  const { data } = await supabase.from("app_settings").select("email_rules").maybeSingle();
  const rules = readRules(data?.email_rules);
  const { error } = await supabase.from("app_settings").update({ email_rules: { profiles: rules.filter((r) => r.id !== id) } }).eq("singleton", true);
  if (error) settingsDone("error", error.message);
  settingsDone("saved", "Rule removed.");
}

/** Saves the address replies go to. */
export async function saveReplyTo(fd: FormData) {
  const { supabase } = await requireAdmin();
  const reply = parseAddresses(String(fd.get("reply_to") ?? ""));
  if (reply.bad.length || reply.good.length > 1) settingsDone("error", "Not saved. Enter one email address for replies.");
  const { error } = await supabase.from("app_settings").update({ email_reply_to: reply.good[0] ?? null }).eq("singleton", true);
  if (error) settingsDone("error", error.message);
  settingsDone("saved", "Reply address saved.");
}
