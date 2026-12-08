import { EmailChips } from "./email-chips";

/**
 * The To and CC lines of one email, editable before it is sent. Each address
 * shows in full with an x to take it off; type another and press Enter to add
 * it. Changes apply to this email only: the property's contacts are not changed.
 */
export function Recipients({ to, cc, accountId }: { to: string[]; cc: string[]; accountId?: string }) {
  return (
    <div className="space-y-2">
      <EmailChips name="to_list" label="To" initial={to} />
      <EmailChips name="cc_list" label="CC" initial={cc} />
      <p className="text-xs text-mute">
        Click an x to leave someone off, or type an address and press Enter to add one. This changes this email only.
        {accountId ? <> To change who gets every email, <a href={`/accounts/${accountId}?tab=contacts`} className="underline">change the property&apos;s contacts</a>.</> : null}
      </p>
    </div>
  );
}
