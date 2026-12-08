import type { SupabaseClient } from "@supabase/supabase-js";
import { sendEmail } from "../email/resend";
import { CHECKS } from "../email/templates";

/** The address customers reach the site at, for links in email. */
export function siteUrl(): string {
  return (process.env.NEXT_PUBLIC_SITE_URL ?? "https://www.wasteos.com").replace(/\/+$/, "");
}

/**
 * Emails a one-time sign-in link to a person who already has a login. The link
 * is made by the sign-in service for that exact person, works once, and expires.
 * `service` must be the full-access client. Returns an error message, or null.
 */
export async function emailSignInLink(service: SupabaseClient, email: string, kind: "invite" | "signin"): Promise<string | null> {
  const { data: person } = await service.from("portal_users").select("user_id, last_link_sent_at").eq("email", email).maybeSingle();
  if (!person) return "That address does not have a login.";
  // One link a minute per person, so the form cannot be used to flood an inbox.
  if (kind === "signin" && person.last_link_sent_at && Date.now() - new Date(person.last_link_sent_at as string).getTime() < 60_000) return null;
  const { data, error } = await service.auth.admin.generateLink({ type: "magiclink", email });
  if (error || !data.properties?.hashed_token) return error?.message ?? "The sign-in link could not be made.";
  const { data: settings } = await service.from("app_settings").select("email_sender, company_email, company_phone").maybeSingle();
  const link = `${siteUrl()}/login/confirm?token_hash=${encodeURIComponent(data.properties.hashed_token)}`;
  const questions = `Questions: ${settings?.company_email ?? "invoices@kaizen-waste.com"} or ${settings?.company_phone ?? "(602) 341-5575"}.`;
  const text = [
    "Hello,",
    "",
    kind === "invite"
      ? "Kaizen Waste has set up an online account for you, where you can see your invoices, what is open, and download copies at any time."
      : "Here is your sign-in link for your Kaizen Waste account.",
    "",
    "Sign in with this link:",
    link,
    "",
    "The link works once and expires in about an hour. Open it and press Sign in. You can ask for a fresh one at any time from the sign-in page. If you did not ask for this, you can ignore this email.",
    "",
    CHECKS,
    questions,
    "",
    "Thank you,",
    "Kaizen Waste",
  ].join("\n");
  const sent = await sendEmail({
    from: settings?.email_sender ?? "Kaizen Waste <no-reply@msg.kaizen-waste.com>", to: [email], cc: [], replyTo: null,
    subject: kind === "invite" ? "Your Kaizen Waste account is ready" : "Your Kaizen Waste sign-in link", text, attachments: [],
  });
  if ("error" in sent) return sent.error;
  await service.from("portal_users").update({ last_link_sent_at: new Date().toISOString() }).eq("user_id", person.user_id);
  return null;
}
