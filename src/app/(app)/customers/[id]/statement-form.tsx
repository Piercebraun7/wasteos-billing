"use client";

import { useState } from "react";
import { SubmitButton } from "@/components/submit-button";
import { inputClass, primaryButton } from "@/components/ui";
import type { CopyRule } from "@/lib/email/copies";
import { formatDate } from "@/lib/format";
import { formatCents } from "@/lib/money";
import { sendStatement } from "../../send/actions";

type Wording = { subject: string; text: string };

/**
 * The statement email, ready to send: what is open, what will be attached,
 * and the wording. Ticking "attach each invoice" adds a PDF copy of every
 * open invoice and changes the sentence that says what is attached.
 */
export function StatementForm({ accountId, invoices, totalCents, to, rules, plain, withCopies, lastSent }: {
  accountId: string;
  invoices: { id: string; number: number; dueDate: string; openCents: number; overdue: boolean }[];
  totalCents: number;
  to: string[];
  rules: CopyRule[];
  plain: Wording;
  withCopies: Wording;
  lastSent: string | null;
}) {
  const [copies, setCopies] = useState(false);
  const [subject, setSubject] = useState(plain.subject);
  const [body, setBody] = useState(plain.text);
  const [edited, setEdited] = useState(false);
  const toggle = (on: boolean) => {
    setCopies(on);
    // Keep the wording in step with the tick, unless it has been rewritten by hand.
    if (!edited) { setSubject((on ? withCopies : plain).subject); setBody((on ? withCopies : plain).text); }
  };

  return (
    <form action={sendStatement} className="space-y-4">
      <input type="hidden" name="account_id" value={accountId} />
      <input type="hidden" name="invoice_ids" value={invoices.map((i) => i.id).join(",")} />
      <ul className="divide-y divide-line rounded-2xl border border-line text-[15px]">
        {invoices.map((i) => (
          <li key={i.id} className="flex flex-wrap items-center justify-between gap-x-4 gap-y-1 px-4 py-2.5">
            <span className="text-slate-700">
              <span className="font-medium text-ink">Invoice {i.number}</span>
              <span className={i.overdue ? "text-red-600" : "text-mute"}> · {i.overdue ? "was due" : "due"} {formatDate(i.dueDate)}</span>
            </span>
            <span className="flex items-center gap-3">
              <span className="font-semibold tabular-nums text-ink">{formatCents(i.openCents)}</span>
              <a href={`/invoices/${i.id}/pdf?copy=1`} target="_blank" rel="noreferrer" className="text-sm text-slate-600 underline">View copy</a>
            </span>
          </li>
        ))}
        <li className="flex items-center justify-between gap-4 px-4 py-3 font-semibold text-ink">
          <span>Total account balance</span>
          <span className="tabular-nums">{formatCents(totalCents)}</span>
        </li>
      </ul>

      <div className="rounded-2xl border border-line px-4 py-3 text-[15px]">
        <p className="font-medium text-ink">Attached to the email</p>
        <p className="mt-1 text-slate-700">
          1. <a href={`/invoices/statement?account=${accountId}`} target="_blank" rel="noreferrer" className="font-medium text-ink underline">Statement of account</a>: every open invoice with its lines and what remains. Always attached.
        </p>
        <label className="mt-2 flex items-start gap-2.5 text-slate-700">
          <input type="checkbox" name="with_invoices" checked={copies} onChange={(e) => toggle(e.target.checked)} className="mt-1 size-4" />
          <span>2. Also attach a copy of each invoice ({invoices.length} PDF{invoices.length === 1 ? "" : "s"}: {invoices.map((i) => i.number).join(", ")}).</span>
        </label>
      </div>

      <details className="rounded-2xl border border-line">
        <summary className="cursor-pointer px-4 py-3 text-sm font-medium text-ink">Read or edit the email</summary>
        <div className="space-y-3 border-t border-line p-4">
          <input name="subject" value={subject} onChange={(e) => { setSubject(e.target.value); setEdited(true); }} aria-label="Subject" className={inputClass} />
          <textarea name="body" value={body} onChange={(e) => { setBody(e.target.value); setEdited(true); }} rows={14} aria-label="Message" className={`${inputClass} h-auto py-3 leading-relaxed`} />
          <p className="text-xs text-mute">Changes apply to this email only. The standard wording is in Settings, Change email wording, Statement of account.</p>
        </div>
      </details>

      <label className="flex items-start gap-2 text-sm text-slate-600">
        <input type="checkbox" name="balance_checked" value="yes" className="mt-0.5 size-4" />
        <span>I have checked this property in QuickBooks. Only needed if sending is stopped because the property total differs from QuickBooks.</span>
      </label>

      <div className="flex flex-wrap items-center gap-3">
        <label className="flex items-center gap-2 text-sm text-slate-600">
          Internal copies
          <select name="copy_rule" defaultValue="default" className="h-11 rounded-full border border-line bg-white px-3 text-sm text-ink">
            {rules.map((r) => <option key={r.id} value={r.id}>{r.name}</option>)}
          </select>
        </label>
        {to.length > 0 ? <SubmitButton className={primaryButton}>Send statement</SubmitButton> : <span className="text-sm text-amber-700">Add a contact before sending.</span>}
        <span className="text-sm text-mute">{to.length > 0 ? `To ${to.join(", ")}` : ""}{lastSent ? ` · last statement sent ${lastSent}` : ""}</span>
      </div>
    </form>
  );
}
