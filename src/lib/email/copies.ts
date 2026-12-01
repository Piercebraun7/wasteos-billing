/**
 * Who is copied on customer emails, as rules set in Settings. There is a rule
 * for every customer email, and one each for invoices, reminders and rate
 * increase notices. Each rule has a CC list (the customer sees those
 * addresses) and a BCC list (the customer does not).
 */

export const RULES = {
  all: { label: "Every customer email", help: "Applies to invoices, reminders and rate increase notices alike." },
  invoice: { label: "Invoices only", help: "Added when an invoice is sent." },
  reminder: { label: "Reminders only", help: "Added to reminders and overdue notices." },
  notice: { label: "Rate increase notices only", help: "Added when a rate increase notice is sent." },
} as const;
export type RuleKey = keyof typeof RULES;
export type EmailKind = Exclude<RuleKey, "all">;
export type Rule = { cc: string[]; bcc: string[] };
export type Rules = Record<RuleKey, Rule>;

const EMAIL = /^[^\s@,;]+@[^\s@,;]+\.[^\s@,;]+$/;
const clean = (list: unknown): string[] => [...new Set((Array.isArray(list) ? list : []).map((e) => String(e).trim().toLowerCase()).filter((e) => EMAIL.test(e)))];

/** Reads the stored rules, tolerating anything missing or malformed. */
export function readRules(stored: unknown): Rules {
  const o = (stored && typeof stored === "object" ? stored : {}) as Record<string, { cc?: unknown; bcc?: unknown } | undefined>;
  const rule = (k: RuleKey): Rule => ({ cc: clean(o[k]?.cc), bcc: clean(o[k]?.bcc) });
  return { all: rule("all"), invoice: rule("invoice"), reminder: rule("reminder"), notice: rule("notice") };
}

/** Splits what was typed into a box into addresses, and lists anything that is not one. */
export function parseAddresses(typed: string): { good: string[]; bad: string[] } {
  const parts = typed.split(/[\s,;]+/).map((p) => p.trim().toLowerCase()).filter(Boolean);
  return { good: [...new Set(parts.filter((p) => EMAIL.test(p)))], bad: parts.filter((p) => !EMAIL.test(p)) };
}

/**
 * The final CC and BCC lines for one email. Nobody appears twice: an address
 * in the To line is dropped from CC and BCC, and one in CC is dropped from BCC.
 */
export function copiesFor(stored: unknown, kind: EmailKind, to: string[], propertyCc: string[], extraCc: string[] = []): { cc: string[]; bcc: string[] } {
  const rules = readRules(stored);
  const toSet = new Set(to.map((e) => e.toLowerCase()));
  const cc = [...new Set([...propertyCc, ...extraCc, ...rules.all.cc, ...rules[kind].cc].map((e) => e.trim().toLowerCase()).filter((e) => EMAIL.test(e) && !toSet.has(e)))];
  const bcc = [...new Set([...rules.all.bcc, ...rules[kind].bcc])].filter((e) => !toSet.has(e) && !cc.includes(e));
  return { cc, bcc };
}
