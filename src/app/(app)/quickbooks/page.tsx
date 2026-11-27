import { QuickBooksSync } from "@/components/quickbooks-sync";
import { headers } from "next/headers";
import { SettingsTabs } from "@/components/section-tabs";
import { SubmitButton } from "@/components/submit-button";
import { Card, dangerButton, inputClass, Notice, PageHeader, primaryButton, secondaryButton } from "@/components/ui";
import { requireAdmin } from "@/lib/auth";
import { connect, qboIsConfigured, redirectUri } from "@/lib/quickbooks/client";
import { checkNow, disconnect, importOpen, postAll, saveLinks } from "./actions";
import { SERVICE_KEYS, SERVICE_LABELS } from "./keys";

type QboCustomer = { Id: string; DisplayName: string; FullyQualifiedName?: string };
type QboItem = { Id: string; Name: string; FullyQualifiedName?: string };
type Account = { id: string; qbo_customer_id: string | null; property: { name: string }; customer: { name: string } };

const plain = (s: string) => s.toLowerCase().replace(/\b(the|at|village|of)\b/g, " ").replace(/[^a-z0-9]+/g, " ").trim();

/** The QuickBooks customer whose name most plainly matches a property, if exactly one does. */
function suggestion(property: string, customers: QboCustomer[]): string {
  const want = plain(property);
  if (!want) return "";
  const hits = customers.filter((c) => {
    const leaf = plain((c.FullyQualifiedName ?? c.DisplayName).split(":").pop() ?? "");
    return leaf === want || leaf.includes(want) || want.includes(leaf);
  });
  return hits.length === 1 ? hits[0].Id : "";
}

export default async function QuickBooksPage({ searchParams }: { searchParams: Promise<{ saved?: string; error?: string }> }) {
  const { supabase } = await requireAdmin();
  const { saved, error } = await searchParams;
  const h = await headers();
  const origin = `${h.get("x-forwarded-proto") ?? "https"}://${h.get("x-forwarded-host") ?? h.get("host")}`;
  const configured = qboIsConfigured();
  const { data: row } = await supabase.from("qbo_connection").select("realm_id, company_name, connected_at, item_map, last_synced_at, last_sync_note").maybeSingle();

  const shell = (children: React.ReactNode) => (
    <div className="space-y-6">
      <PageHeader eyebrow="Set once" title="Settings" description="Approved invoices post to QuickBooks so your books match. The billing app sends the email; QuickBooks does not." action={<QuickBooksSync supabase={supabase} />} />
      <SettingsTabs current="quickbooks" />
      {saved && <Notice kind="ok">{saved}</Notice>}
      {error && <Notice kind="error">{error}</Notice>}
      {children}
      <p className="text-sm text-mute">
        Need help with the QuickBooks connection? Write to <a href="mailto:invoices@kaizen-waste.com" className="font-medium text-ink underline">invoices@kaizen-waste.com</a> or call (602) 341-5575.
      </p>
    </div>
  );

  if (!row) {
    return shell(
      <Card title="Connect QuickBooks" description={configured ? "The keys are in place. Click Connect, sign in to QuickBooks, and choose Kaizen Waste, LLC." : "Two keys from your Intuit developer app need to be added in Vercel before this button works."}>
        <div className="space-y-4">
          <div>
            <p className="text-sm font-medium text-ink">Redirect address to paste into your Intuit app</p>
            <p className="mt-1 select-all break-all rounded-xl border border-line bg-slate-50 px-3 py-2 font-mono text-sm text-ink">{redirectUri(origin)}</p>
          </div>
          <div className="grid gap-3 sm:grid-cols-2">
            {[
              ["Host domain", origin.replace(/^https?:\/\//, "")],
              ["Launch URL", `${origin}/quickbooks`],
              ["Connect or reconnect URL", `${origin}/api/quickbooks/connect`],
              ["Disconnect URL", `${origin}/api/quickbooks/disconnected`],
              ["End user license agreement", `${origin}/legal/terms`],
              ["Privacy policy", `${origin}/legal/privacy`],
            ].map(([label, value]) => (
              <div key={label}>
                <p className="text-sm font-medium text-ink">{label}</p>
                <p className="mt-1 select-all break-all rounded-xl border border-line bg-slate-50 px-3 py-2 font-mono text-sm text-ink">{value}</p>
              </div>
            ))}
          </div>
          {configured ? (
            <a href="/api/quickbooks/connect" className={primaryButton}>Connect QuickBooks</a>
          ) : (
            <p className="text-sm text-amber-700">Not ready yet: QBO_CLIENT_ID and QBO_CLIENT_SECRET are not set in Vercel.</p>
          )}
        </div>
      </Card>,
    );
  }

  const qbo = await connect(supabase);
  const [accountsRes, waitingRes] = await Promise.all([
    supabase.from("billing_accounts").select("id, qbo_customer_id, property:properties(name), customer:customers(name)").eq("status", "active"),
    supabase.from("invoices").select("id", { count: "exact", head: true }).in("status", ["approved", "sent", "partially_paid", "paid"]).is("qbo_invoice_id", null).eq("origin", "app"),
  ]);
  const accounts = ((accountsRes.data ?? []) as unknown as Account[]).sort((a, b) => a.property.name.localeCompare(b.property.name));
  const waiting = waitingRes.count ?? 0;

  let customers: QboCustomer[] = [];
  let items: QboItem[] = [];
  let loadError: string | null = "error" in qbo ? qbo.error : null;
  if (!("error" in qbo)) {
    const [c, i] = await Promise.all([
      qbo.query<QboCustomer>("select Id, DisplayName, FullyQualifiedName from Customer where Active = true maxresults 1000"),
      qbo.query<QboItem>("select Id, Name, FullyQualifiedName from Item where Active = true maxresults 1000"),
    ]);
    if ("error" in c) loadError = c.error;
    else customers = [...c].sort((a, b) => (a.FullyQualifiedName ?? a.DisplayName).localeCompare(b.FullyQualifiedName ?? b.DisplayName));
    if ("error" in i) loadError = i.error;
    else items = [...i].sort((a, b) => a.Name.localeCompare(b.Name));
  }
  const itemMap = (row.item_map ?? {}) as Record<string, string>;
  const automatic = Boolean(process.env.CRON_SECRET && process.env.SUPABASE_SECRET_KEY);
  const unlinked = accounts.filter((a) => !a.qbo_customer_id).length;

  return shell(
    <>
      <Card title="Connection">
        <p className="text-[15px] text-slate-700">
          Connected to <span className="font-semibold text-ink">{row.company_name ?? `company ${row.realm_id}`}</span>.
        </p>
        {loadError && <p className="mt-2 text-sm text-red-700">QuickBooks could not be read just now: {loadError}</p>}
        <div className="mt-4 flex flex-wrap gap-2">
          <a href="/api/quickbooks/connect" className={secondaryButton}>Reconnect</a>
          <form action={disconnect}>
            <SubmitButton className={dangerButton}>Disconnect</SubmitButton>
          </form>
        </div>
      </Card>

      {!loadError && (
        <form action={saveLinks} className="space-y-6">
          <Card title="Which QuickBooks product each service posts to" description="Every line on an invoice posts under the product for its service. Everything else is the catch-all and is required.">
            <div className="grid gap-3 sm:grid-cols-2">
              {SERVICE_KEYS.map((key) => (
                <label key={key} className="block">
                  <span className="mb-1 block text-sm font-medium text-ink">{SERVICE_LABELS[key]}</span>
                  <select name={`item_${key}`} defaultValue={itemMap[key] ?? ""} required={key === "other"} className={inputClass}>
                    <option value="">{key === "other" ? "Choose a product" : "Use the catch-all"}</option>
                    {items.map((i) => (
                      <option key={i.Id} value={i.Id}>{i.FullyQualifiedName ?? i.Name}</option>
                    ))}
                  </select>
                </label>
              ))}
            </div>
          </Card>

          <Card
            title="Which QuickBooks customer each property posts to"
            description={`Each property posts to the customer it already has in QuickBooks, so nothing is duplicated. ${unlinked ? `${unlinked} not linked yet. Where exactly one name matched, it is suggested and marked: check each one before saving.` : "All linked."}`}
          >
            <div className="space-y-2">
              {[...new Set(accounts.map((a) => a.customer.name))].sort().map((manager) => {
                const group = accounts.filter((a) => a.customer.name === manager);
                const linked = group.filter((a) => a.qbo_customer_id).length;
                return (
                  // Closed when everything in it is linked, open when something still needs a choice. Closed rows are still saved.
                  <details key={manager} open={linked < group.length} className="rounded-2xl border border-line">
                    <summary className="flex cursor-pointer items-center justify-between gap-3 px-4 py-3">
                      <span className="text-[15px] font-semibold text-ink">{manager}</span>
                      <span className={`text-sm ${linked === group.length ? "text-emerald-700" : "text-amber-700"}`}>
                        {linked === group.length ? `All ${group.length} linked` : `${linked} of ${group.length} linked`}
                      </span>
                    </summary>
                    <ul className="divide-y divide-line border-t border-line px-4">
                      {group.map((a) => {
                        const guess = a.qbo_customer_id ? "" : suggestion(a.property.name, customers);
                        return (
                          <li key={a.id} className="grid items-center gap-2 py-3 sm:grid-cols-[1fr_1.2fr_auto]">
                            <span className="truncate text-[15px] font-medium text-ink">{a.property.name}</span>
                            <select name={`customer_${a.id}`} defaultValue={a.qbo_customer_id ?? guess} aria-label={`QuickBooks customer for ${a.property.name}`} className={inputClass}>
                              <option value="">Not linked</option>
                              {customers.map((c) => (
                                <option key={c.Id} value={c.Id}>{c.FullyQualifiedName ?? c.DisplayName}</option>
                              ))}
                            </select>
                            <span className={`text-sm ${a.qbo_customer_id ? "text-emerald-700" : guess ? "text-amber-700" : "text-mute"}`}>
                              {a.qbo_customer_id ? "Linked" : guess ? "Suggested, not saved" : "Choose one"}
                            </span>
                          </li>
                        );
                      })}
                    </ul>
                  </details>
                );
              })}
            </div>
            <div className="mt-4">
              <SubmitButton className={primaryButton}>Save links</SubmitButton>
            </div>
          </Card>
        </form>
      )}

      <Card
        title="QuickBooks audit"
        description="A full audit against QuickBooks, once a day and whenever you click the button. Every linked invoice is compared: amount, lines, dates, what has been paid, and whether it still exists. Invoices that came from QuickBooks are updated to match. Invoices issued here are never edited: their payments follow QuickBooks, and any other difference is listed for you."
      >
        <p className="text-[15px] text-slate-700">
          {row.last_synced_at
            ? `Last checked ${new Date(row.last_synced_at as string).toLocaleString("en-US", { timeZone: "America/Phoenix", dateStyle: "medium", timeStyle: "short" })}.`
            : "Not checked yet."}
        </p>
        <details className="mt-3 rounded-2xl border border-line">
          <summary className="cursor-pointer px-4 py-3 text-sm font-medium text-ink">The rules this audit follows, every time</summary>
          <ol className="list-decimal space-y-1.5 border-t border-line py-3 pl-9 pr-4 text-sm text-slate-700">
            <li>QuickBooks is the record of what has been paid. This app never decides that on its own.</li>
            <li>Every invoice still open in QuickBooks for a linked property is brought in. Open invoices under a customer with no property here are listed by number, never silently skipped.</li>
            <li>Every invoice linked to QuickBooks, paid ones included, is read fresh from QuickBooks: total, lines, dates, open balance, and whether it is voided or deleted.</li>
            <li>An invoice that came from QuickBooks is changed here to match. A payment added there is added here; a payment removed there is removed here; a void there is a void here.</li>
            <li>An invoice issued here is never edited. Its payments follow QuickBooks; any other difference is listed for you to decide.</li>
            <li>Then the proof: this app is read back and every invoice is compared with QuickBooks to the cent. The report says how many matched, and names any that did not.</li>
            <li>Each property&apos;s total is compared with its QuickBooks customer balance. A gap, such as a payment not applied to an invoice, is listed.</li>
            <li>If any step cannot finish, the report says the audit failed. It never reports a pass it did not prove, and no late fee is drafted on unchecked numbers.</li>
            <li>Before any reminder or overdue notice is emailed, its invoices go through steps 3 to 7 again in that same click. If anything was paid, voided or changed, or does not match, nothing is sent.</li>
          </ol>
        </details>
        {row.last_sync_note && (
          <ul className="mt-2 space-y-1.5 text-[15px]">
            {String(row.last_sync_note).split("\n").map((line, i) => (
              <li key={i} className={line.startsWith("Needs a look") ? "text-amber-800" : line.startsWith("Problem") ? "text-red-700" : "text-slate-700"}>{line}</li>
            ))}
          </ul>
        )}
        {!automatic && <p className="mt-2 text-sm text-amber-700">The daily check is not switched on yet: it needs CRON_SECRET and SUPABASE_SECRET_KEY in Vercel. Until then, use the button.</p>}
        <form action={checkNow} className="mt-3">
          <SubmitButton className={primaryButton}>Check QuickBooks now</SubmitButton>
        </form>
      </Card>

      <Card
        title="Bring in what is owed from QuickBooks"
        description="Reads every invoice still open in QuickBooks for a linked property and adds it here with its number, dates, lines, late fees already charged, and the amount still open. Nothing in QuickBooks is changed. Safe to click again: invoices already here are left alone."
      >
        <p className="text-sm text-mute">
          {unlinked ? `${unlinked} propert${unlinked === 1 ? "y is" : "ies are"} not linked yet, so their invoices would be skipped. Save the links above first.` : "Every property is linked."}
          {" "}Once brought in, an invoice stays as it was that day: a payment recorded in QuickBooks afterwards does not update it here yet.
        </p>
        <form action={importOpen} className="mt-3">
          <SubmitButton className={primaryButton}>Bring in open invoices</SubmitButton>
        </form>
      </Card>

      <Card title="Invoices waiting to post" description="An invoice posts on its own when it is approved. Anything that did not post, for example because a property was not linked yet, waits here.">
        <p className="text-[15px] text-slate-700">{waiting === 0 ? "Nothing waiting. Every approved invoice is in QuickBooks." : `${waiting} approved invoice${waiting === 1 ? " is" : "s are"} not in QuickBooks yet.`}</p>
        {waiting > 0 && (
          <form action={postAll} className="mt-3">
            <SubmitButton className={primaryButton}>Post them to QuickBooks</SubmitButton>
          </form>
        )}
      </Card>
    </>,
  );
}
