"use server";

import { revalidatePath } from "next/cache";
import { redirect } from "next/navigation";
import { requireAdmin } from "@/lib/auth";
import { emailSignInLink } from "@/lib/portal/link";
import { serviceClient } from "@/lib/supabase/service";
import { ADMIN_ROLE } from "@/lib/supabase/env";

const EMAIL = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;
const UUID = /^[0-9a-f-]{36}$/i;
const NOT_ON = "Customer logins are not switched on yet: the SUPABASE_SECRET_KEY setting is missing in Vercel.";

function done(kind: "saved" | "error", message: string): never {
  revalidatePath("/settings/logins");
  redirect(`/settings/logins?${kind}=${encodeURIComponent(message)}`);
}

/** Gives a person a login and ticks the properties they may see. Optionally emails them the invitation. */
export async function addLogin(fd: FormData) {
  const { supabase } = await requireAdmin();
  const email = String(fd.get("email") ?? "").trim().toLowerCase();
  const name = String(fd.get("name") ?? "").trim() || null;
  const accounts = fd.getAll("account").map(String).filter((a) => UUID.test(a));
  if (!EMAIL.test(email)) done("error", "That does not look like an email address.");
  if (accounts.length === 0) done("error", "Tick at least one property this person may see.");
  const service = serviceClient();
  if (!service) done("error", NOT_ON);

  const existing = await supabase.from("portal_users").select("user_id").eq("email", email).maybeSingle();
  let userId = existing.data?.user_id as string | undefined;
  if (!userId) {
    // The sign-in itself is made here, by you, never by the customer signing themselves up.
    const made = await service!.auth.admin.createUser({ email, email_confirm: true });
    if (made.data?.user) userId = made.data.user.id;
    else {
      // The address already has a sign-in (for example yours). It is only used if its email was confirmed.
      let found: { id: string; email_confirmed_at?: string | null } | undefined;
      for (let page = 1; page <= 20 && !found; page++) {
        const list = await service!.auth.admin.listUsers({ page, perPage: 200 });
        if (list.error) done("error", `The login could not be made: ${made.error?.message ?? list.error.message}`);
        found = list.data.users.find((u) => u.email?.toLowerCase() === email);
        if (list.data.users.length < 200) break;
      }
      if (!found) done("error", `The login could not be made: ${made.error?.message ?? "unknown error"}`);
      if (!found!.email_confirmed_at) done("error", "Someone started signing up with that address but never confirmed it. Remove that unconfirmed sign-in in Supabase first, then add them here.");
      userId = found!.id;
    }
    const saved = await supabase.from("portal_users").insert({ user_id: userId, email, name });
    if (saved.error) done("error", saved.error.message);
  }
  const access = await supabase.from("portal_access").upsert(accounts.map((account_id) => ({ user_id: userId, account_id })), { onConflict: "user_id,account_id", ignoreDuplicates: true });
  if (access.error) done("error", access.error.message);

  if (fd.get("invite") === "on") {
    const problem = await emailSignInLink(service!, email, "invite");
    if (problem) done("error", `${email} now has a login, but the invitation email did not send: ${problem}`);
    done("saved", `${email} now has a login, and the invitation with a sign-in link has been emailed.`);
  }
  done("saved", `${email} now has a login. No email was sent: use "Email sign-in link" when you are ready.`);
}

/** Replaces the properties one person may see with the ones ticked. */
export async function saveAccess(fd: FormData) {
  const { supabase } = await requireAdmin();
  const userId = String(fd.get("user_id") ?? "");
  const accounts = fd.getAll("account").map(String).filter((a) => UUID.test(a));
  if (!UUID.test(userId)) done("error", "Login not found.");
  if (accounts.length === 0) done("error", "Tick at least one property, or use Remove login to take away all access.");
  const { data: now } = await supabase.from("portal_access").select("account_id").eq("user_id", userId);
  const had = new Set((now ?? []).map((r) => r.account_id as string));
  const add = accounts.filter((a) => !had.has(a));
  const drop = [...had].filter((a) => !accounts.includes(a));
  if (add.length) {
    const { error } = await supabase.from("portal_access").insert(add.map((account_id) => ({ user_id: userId, account_id })));
    if (error) done("error", error.message);
  }
  if (drop.length) {
    const { error } = await supabase.from("portal_access").delete().eq("user_id", userId).in("account_id", drop);
    if (error) done("error", error.message);
  }
  done("saved", "Saved. The change applies the next time they open a page.");
}

/** Takes away a person's login entirely. */
export async function removeLogin(fd: FormData) {
  const { supabase } = await requireAdmin();
  const userId = String(fd.get("user_id") ?? "");
  if (!UUID.test(userId)) done("error", "Login not found.");
  // Access goes first: from this moment they can see nothing, whatever happens next.
  const { error } = await supabase.from("portal_users").delete().eq("user_id", userId);
  if (error) done("error", error.message);
  // Then the sign-in itself, unless it belongs to one of you.
  const service = serviceClient();
  if (service) {
    const who = await service.auth.admin.getUserById(userId);
    if (who.data?.user && who.data.user.app_metadata?.role !== ADMIN_ROLE) await service.auth.admin.deleteUser(userId);
  }
  done("saved", "Login removed. They can no longer see anything.");
}

/** Emails a fresh sign-in link to someone who already has a login. */
export async function sendLink(fd: FormData) {
  await requireAdmin();
  const email = String(fd.get("email") ?? "").trim().toLowerCase();
  const service = serviceClient();
  if (!service) done("error", NOT_ON);
  const problem = await emailSignInLink(service!, email, "invite");
  if (problem) done("error", `The email did not send: ${problem}`);
  done("saved", `A sign-in link has been emailed to ${email}.`);
}

/** Marks a customer's question or dispute as dealt with. */
export async function markHandled(fd: FormData) {
  const { supabase, user } = await requireAdmin();
  const id = String(fd.get("message_id") ?? "");
  if (!UUID.test(id)) done("error", "Message not found.");
  const { error } = await supabase.from("portal_messages").update({ handled_at: new Date().toISOString(), handled_by: user.id }).eq("id", id);
  if (error) done("error", error.message);
  done("saved", "Marked as dealt with.");
}
