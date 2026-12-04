"use client";

import { useEffect, useRef, useState } from "react";

const EMAIL = /^[^\s@,;]+@[^\s@,;]+\.[^\s@,;]+$/;

/**
 * A bar of email addresses. Each saved address shows in full as a pill with an
 * x to remove it; type another and press Enter or comma to add it. With
 * autoSave, adding or removing an address saves the form straight away.
 */
export function EmailChips({ name, initial, label, autoSave = false }: { name: string; initial: string[]; label: string; autoSave?: boolean }) {
  const [emails, setEmails] = useState(initial);
  const [typed, setTyped] = useState("");
  const [bad, setBad] = useState("");
  const hidden = useRef<HTMLInputElement>(null);
  const changed = useRef(false);

  // After a change has been drawn (so the hidden field holds the new list), save.
  useEffect(() => {
    if (!changed.current) return;
    changed.current = false;
    if (autoSave) hidden.current?.form?.requestSubmit();
  }, [emails, autoSave]);

  const commit = (text: string): boolean => {
    const parts = text.split(/[\s,;]+/).map((p) => p.trim().toLowerCase()).filter(Boolean);
    if (parts.length === 0) return true;
    const wrong = parts.find((p) => !EMAIL.test(p));
    if (wrong) { setBad(`"${wrong}" is not an email address.`); return false; }
    const next = [...new Set([...emails, ...parts])];
    setBad("");
    setTyped("");
    if (next.length !== emails.length) { changed.current = true; setEmails(next); }
    return true;
  };
  const remove = (email: string) => { changed.current = true; setEmails(emails.filter((e) => e !== email)); };

  return (
    <div>
      <div className="flex min-h-11 flex-wrap items-center gap-1.5 rounded-2xl border border-line bg-white px-2 py-1.5 focus-within:border-slate-400">
        <span className="pl-1 pr-0.5 font-mono text-[11px] font-medium uppercase tracking-[0.12em] text-mute">{label}</span>
        {emails.map((e) => (
          <span key={e} className="inline-flex max-w-full items-center gap-1 break-all rounded-full bg-slate-100 py-1 pl-3 pr-1 text-sm text-ink">
            {e}
            <button type="button" onClick={() => remove(e)} aria-label={`Remove ${e}`} className="grid size-5 place-items-center rounded-full text-slate-500 hover:bg-slate-300 hover:text-ink">×</button>
          </span>
        ))}
        <input
          value={typed}
          onChange={(ev) => { setBad(""); if (/[,;\s]$/.test(ev.target.value)) { if (!commit(ev.target.value)) setTyped(ev.target.value.trim()); } else setTyped(ev.target.value); }}
          onKeyDown={(ev) => {
            if (ev.key === "Enter") { ev.preventDefault(); commit(typed); }
            if (ev.key === "Backspace" && !typed && emails.length) remove(emails[emails.length - 1]);
          }}
          onBlur={() => commit(typed)}
          placeholder={emails.length ? "Add another" : "No one. Type an email address"}
          aria-label={`${label}: add an email address`}
          className="h-8 min-w-[8rem] flex-1 bg-transparent px-1 text-sm text-ink outline-none placeholder:text-slate-400"
        />
        <input ref={hidden} type="hidden" name={name} value={emails.join(", ")} />
      </div>
      {bad && <p className="mt-1 text-sm text-red-600">{bad}</p>}
    </div>
  );
}
