import { redirect } from "next/navigation";
import { cache } from "react";
import { createClient, currentUser, isBillingAdmin } from "@/lib/supabase/server";

/**
 * For pages and actions that only Pierce and JR may use. Worked out once per
 * request, however many parts of the page ask.
 */
export const requireAdmin = cache(async () => {
  const supabase = await createClient();
  const user = await currentUser(supabase);
  if (!user) redirect("/login");
  // Anyone else may be a customer: their own pages decide whether they have access.
  if (!isBillingAdmin(user)) redirect("/portal");
  const name = (user.user_metadata.full_name as string | undefined) ?? user.email ?? "";
  return { supabase, user, name };
});

/**
 * For the customer pages. Returns the signed-in person and the properties they
 * may see. The database enforces the same list on every read, so this is for
 * routing, not the only guard.
 */
export const requireCustomer = cache(async () => {
  const supabase = await createClient();
  const user = await currentUser(supabase);
  if (!user) redirect("/login");
  const { data } = await supabase.from("portal_access").select("account_id").eq("user_id", user.id);
  const accountIds = (data ?? []).map((r) => r.account_id as string);
  if (accountIds.length === 0) redirect(isBillingAdmin(user) ? "/" : "/no-access");
  return { supabase, user, accountIds };
});
