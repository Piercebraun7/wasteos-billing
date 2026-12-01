import { describeRule, type CopyRule } from "@/lib/email/copies";

/** The drop-down for which internal copy rule an email goes out under. Hidden when Default is the only rule and copies no one. */
export function CopyRuleSelect({ rules, className = "" }: { rules: CopyRule[]; className?: string }) {
  return (
    <label className={`flex flex-wrap items-center gap-2 text-sm text-slate-600 ${className}`}>
      <span>Internal copies</span>
      <select name="copy_rule" defaultValue="default" className="h-10 max-w-full rounded-xl border border-line bg-white px-3 text-sm text-ink">
        {rules.map((r) => (
          <option key={r.id} value={r.id}>{describeRule(r)}</option>
        ))}
      </select>
    </label>
  );
}
