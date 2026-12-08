import { parseAddresses } from "./copies";

type Contact = { email: string; is_active: boolean; delivery: string };

/** Who a property's emails go to as standard: its active contacts, split into To and CC. */
export function standardRecipients(contacts: Contact[]): { to: string[]; cc: string[] } {
  const active = contacts.filter((c) => c.is_active);
  return {
    to: [...new Set(active.filter((c) => c.delivery !== "cc").map((c) => c.email.toLowerCase()))],
    cc: [...new Set(active.filter((c) => c.delivery === "cc").map((c) => c.email.toLowerCase()))],
  };
}

/**
 * The To and CC lines for one email. When the form carried its own lists
 * (edited on the page), those are used for this email only; otherwise the
 * property's contacts. An address in To is not repeated in CC.
 */
export function chosenRecipients(fd: FormData, contacts: Contact[]): { to: string[]; cc: string[] } | { error: string } {
  if (!fd.has("to_list")) return standardRecipients(contacts);
  const to = parseAddresses(String(fd.get("to_list") ?? ""));
  const cc = parseAddresses(String(fd.get("cc_list") ?? ""));
  const bad = [...to.bad, ...cc.bad];
  if (bad.length) return { error: `"${bad[0]}" does not look like an email address. Nothing was sent.` };
  if (to.good.length === 0) return { error: "There is no one in the To line. Add at least one address. Nothing was sent." };
  return { to: to.good, cc: cc.good.filter((e) => !to.good.includes(e)) };
}
