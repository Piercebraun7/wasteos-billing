"use server";

import { redirect } from "next/navigation";
import { emailSignInLink } from "@/lib/portal/link";
import { serviceClient } from "@/lib/supabase/service";
import { createClient, isBillingAdmin } from "@/lib/supabase/server";

export type SignInState = { error: string } | undefined;

export async function signIn(
  _prev: SignInState,
  formData: FormData,
): Promise<SignInState> {
  const email = String(formData.get("email") ?? "").trim();
  const password = String(formData.get("password") ?? "");
  if (!email || !password) {
    return { error: "Enter your email and password." };
  }

  const supabase = await createClient();
  const captchaToken = String(formData.get("captcha_token") ?? "") || undefined;
  const { data, error } = await supabase.auth.signInWithPassword({
    email,
    password,
    options: captchaToken ? { captchaToken } : undefined,
  });
  if (error && /captcha/i.test(error.message)) {
    return { error: "The security check did not pass. Wait for the check mark, then try again." };
  }
  if (error) {
    return { error: "That email and password did not match. Try again." };
  }
  // Customers land on their own pages, which check what they may see.
  redirect(isBillingAdmin(data.user) ? "/" : "/portal");
}

export async function signOut() {
  const supabase = await createClient();
  await supabase.auth.signOut();
  redirect("/login");
}

export type LinkState = { error?: string; sent?: boolean } | undefined;

/**
 * Emails a sign-in link. The answer is the same whether or not the address has
 * a login, so the form cannot be used to find out who is a customer.
 */
export async function requestLink(_prev: LinkState, formData: FormData): Promise<LinkState> {
  const email = String(formData.get("email") ?? "").trim().toLowerCase();
  if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) return { error: "Enter your email address." };
  const service = serviceClient();
  if (!service) return { error: "Sign-in links are not switched on yet. Please call or email us." };
  const { data: person } = await service.from("portal_users").select("user_id").eq("email", email).maybeSingle();
  if (person) await emailSignInLink(service, email, "signin");
  return { sent: true };
}

/** Uses the one-time code from an emailed link to sign the person in. */
export async function confirmLink(formData: FormData) {
  const tokenHash = String(formData.get("token_hash") ?? "");
  if (!tokenHash) redirect("/login?link=bad");
  const supabase = await createClient();
  const { data, error } = await supabase.auth.verifyOtp({ token_hash: tokenHash, type: "magiclink" });
  if (error || !data.user) redirect("/login?link=bad");
  redirect(isBillingAdmin(data.user) ? "/" : "/portal");
}
