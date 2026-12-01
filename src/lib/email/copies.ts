/**
 * Who inside Kaizen is copied on customer emails. Settings holds a list of
 * named rules; each has a CC list (the customer sees those addresses) and a
 * BCC list (the customer does not). The rule named Default always exists and
 * is used unless another is picked when sending.
 */

export type CopyRule = { id: string; name: string; cc: string[]; bcc: string[] };

const EMAIL = /^[^\s@,;]+@[^\s@,;]+\.[^\s@,;]+$/;
const clean = (list: unknown): string[] => [...new Set((Array.isArray(list) ? list : []).map((e) => String(e).trim().toLowerCase()).filter((e) => EMAIL.test(e)))];

/** The stored rules, Default first. Tolerates anything missing or malformed, and the earlier one-rule layout. */
export function readRules(stored: unknown): CopyRule[] {
  const o = (stored && typeof stored === "object" ? stored : {}) as { profiles?: unknown; all?: { cc?: unknown; bcc?: unknown } };
  const list = (Array.isArray(o.profiles) ? o.profiles : []) as Partial<CopyRule>[];
  const rules = list
    .filter((p) => p && typeof p.id === "string" && typeof p.name === "string" && p.name.trim())
    .map((p) => ({ id: p.id as string, name: (p.name as string).trim(), cc: clean(p.cc), bcc: clean(p.bcc) }));
  const fallback: CopyRule = { id: "default", name: "Default", cc: clean(o.all?.cc), bcc: clean(o.all?.bcc) };
  const found = rules.find((r) => r.id === "default");
  return [found ? { ...found, name: "Default" } : fallback, ...rules.filter((r) => r.id !== "default").sort((a, b) => a.name.localeCompare(b.name))];
}

/** The rule to use: the one picked, or Default when nothing (or something unknown) was picked. */
export function ruleFor(stored: unknown, id: string | null | undefined): CopyRule {
  const rules = readRules(stored);
  return rules.find((r) => r.id === id) ?? rules[0];
}

/** Splits what was typed into a box into addresses, and lists anything that is not one. */
export function parseAddresses(typed: string): { good: string[]; bad: string[] } {
  const parts = typed.split(/[\s,;]+/).map((p) => p.trim().toLowerCase()).filter(Boolean);
  return { good: [...new Set(parts.filter((p) => EMAIL.test(p)))], bad: parts.filter((p) => !EMAIL.test(p)) };
}

/**
 * The final CC and BCC lines for one email under a rule. Nobody appears twice:
 * an address in the To line is dropped from CC and BCC, and one in CC is
 * dropped from BCC.
 */
export function copiesFor(stored: unknown, ruleId: string | null | undefined, to: string[], propertyCc: string[], extraCc: string[] = []): { cc: string[]; bcc: string[]; rule: CopyRule } {
  const rule = ruleFor(stored, ruleId);
  const toSet = new Set(to.map((e) => e.toLowerCase()));
  const cc = [...new Set([...propertyCc, ...extraCc, ...rule.cc].map((e) => e.trim().toLowerCase()).filter((e) => EMAIL.test(e) && !toSet.has(e)))];
  const bcc = rule.bcc.filter((e) => !toSet.has(e) && !cc.includes(e));
  return { cc, bcc, rule };
}

/** One line describing a rule, for a drop-down. */
export function describeRule(r: CopyRule): string {
  const parts = [r.cc.length ? `CC ${r.cc.join(", ")}` : "", r.bcc.length ? `BCC ${r.bcc.join(", ")}` : ""].filter(Boolean);
  return `${r.name}: ${parts.join("; ") || "no one copied"}`;
}
