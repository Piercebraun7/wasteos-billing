"use server";

import { revalidatePath } from "next/cache";
import { redirect } from "next/navigation";
import { requireAdmin } from "@/lib/auth";
import { TEMPLATE_KEYS, TEMPLATES, unknownFields, type TemplateKey } from "@/lib/email/templates";

function done(kind: "saved" | "error", message: string, key = ""): never {
  revalidatePath("/", "layout");
  redirect(`/settings/emails?${kind}=${encodeURIComponent(message)}${key ? `#${key}` : ""}`);
}

/** Saves the wording of one customer email, or puts the standard wording back. */
export async function saveWording(fd: FormData) {
  const { supabase } = await requireAdmin();
  const key = String(fd.get("key") ?? "") as TemplateKey;
  if (!TEMPLATE_KEYS.includes(key)) done("error", "That email was not recognised.");
  const { data, error: readError } = await supabase.from("app_settings").select("email_templates").maybeSingle();
  if (readError) done("error", readError.message, key);
  const stored = { ...((data?.email_templates as Record<string, unknown> | null) ?? {}) };

  if (fd.get("reset") === "yes") {
    delete stored[key];
  } else {
    const subject = String(fd.get("subject") ?? "").replace(/\s+/g, " ").trim();
    const body = String(fd.get("body") ?? "").replace(/\r\n/g, "\n").trim();
    if (!subject || !body) done("error", "The email needs both a subject and a message.", key);
    if (subject.length > 200 || body.length > 4000) done("error", "That is too long. Keep the subject under 200 characters and the message under 4,000.", key);
    const bad = unknownFields(`${subject}\n${body}`);
    if (bad.length) done("error", `Not saved. ${bad.map((b) => `{${b}}`).join(", ")} ${bad.length === 1 ? "is not a field" : "are not fields"} this app can fill in. Check the spelling against the list on the page.`, key);
    if (/—|–/.test(subject + body)) done("error", "Not saved. Please use a comma, colon or period in place of the long dash.", key);
    // Wording identical to the standard is not stored, so later improvements to the standard still apply.
    if (subject === TEMPLATES[key].subject && body === TEMPLATES[key].body) delete stored[key];
    else stored[key] = { subject, body };
  }
  const { error } = await supabase.from("app_settings").update({ email_templates: stored }).eq("singleton", true);
  if (error) done("error", error.message, key);
  done("saved", fd.get("reset") === "yes" ? `${TEMPLATES[key].label}: back to the standard wording.` : `${TEMPLATES[key].label}: saved. Emails from now on use this wording.`, key);
}
