"use server";

import { revalidatePath } from "next/cache";
import { redirect } from "next/navigation";
import { extractText, getDocumentProxy } from "unpdf";
import { requireAdmin } from "@/lib/auth";
import { parseContractText, type ScrapedTerms } from "@/lib/contracts/parse";
import { flatPhase, rampPhases, termEnd, type Alignment } from "@/lib/contracts/ramp";
import { anchorOf, isAnniversary } from "@/lib/billing/escalation";
import { parseDollarsToCents, parsePercentToBps } from "@/lib/money";

const text = (fd: FormData, key: string) => String(fd.get(key) ?? "").trim();

function back(accountId: string, kind: "saved" | "error", message: string): never {
  revalidatePath(`/schedule/${accountId}`);
  revalidatePath("/schedule");
  revalidatePath(`/accounts/${accountId}`);
  redirect(`/schedule/${accountId}?${kind}=${encodeURIComponent(message)}`);
}

/** Stores the signed contract privately and reads its basic terms for review. Nothing is applied yet. */
export async function uploadContract(fd: FormData) {
  const { supabase } = await requireAdmin();
  const accountId = text(fd, "account_id");
  const contractId = text(fd, "contract_id");
  const file = fd.get("file");
  if (!(file instanceof File) || file.size === 0) back(accountId, "error", "Choose the signed contract PDF first.");
  const pdf = file as File;
  if (pdf.type !== "application/pdf" && !pdf.name.toLowerCase().endsWith(".pdf")) back(accountId, "error", "The contract must be a PDF file.");
  if (pdf.size > 15 * 1024 * 1024) back(accountId, "error", "That file is larger than 15 MB.");

  const bytes = new Uint8Array(await pdf.arrayBuffer());
  let terms: ScrapedTerms | null = null;
  try {
    // A copy, because the PDF reader takes ownership of the bytes it is given.
    const document = await getDocumentProxy(bytes.slice());
    const { text: content } = await extractText(document, { mergePages: true });
    terms = parseContractText(content);
  } catch {
    terms = null;
  }

  const safeName = pdf.name.replace(/[^\w. ()-]+/g, " ").trim() || "Contract.pdf";
  const path = `${accountId}/${Date.now()} ${safeName}`;
  const upload = await supabase.storage.from("contracts").upload(path, bytes, { contentType: "application/pdf", upsert: false });
  if (upload.error) back(accountId, "error", `The contract could not be stored: ${upload.error.message}`);

  const { error } = await supabase
    .from("contracts")
    .update({ contract_file_path: path, contract_file_name: safeName, scraped_terms: terms })
    .eq("id", contractId);
  if (error) back(accountId, "error", error.message);

  if (!terms || terms.kind === "unknown") {
    back(accountId, "error", "The contract is stored, but its terms could not be read automatically. It may be a scanned image. Enter the schedule by hand on the property page.");
  }
  back(accountId, "saved", "Contract stored and read. Check what it says below before building the schedule.");
}

/** Replaces the property's phases with the schedule built from the contract. */
export async function applySchedule(fd: FormData) {
  const { supabase } = await requireAdmin();
  const accountId = text(fd, "account_id");
  const contractId = text(fd, "contract_id");
  const start = text(fd, "start");
  if (!/^\d{4}-\d{2}-\d{2}$/.test(start)) back(accountId, "error", "Choose the service start date.");

  const { data: contract, error } = await supabase.from("contracts").select("billing_model, scraped_terms").eq("id", contractId).single();
  if (error) back(accountId, "error", error.message);
  const terms = contract!.scraped_terms as ScrapedTerms | null;
  if (!terms) back(accountId, "error", "Upload the signed contract first.");
  const model = contract!.billing_model as string;

  let phases;
  if (model === "per_unit_valet") {
    const units = text(fd, "units");
    const rate = parseDollarsToCents(text(fd, "rate"));
    if (!/^\d+$/.test(units) || Number(units) === 0) back(accountId, "error", "Enter the full unit count.");
    if (rate === null) back(accountId, "error", "Enter the rate per unit, for example 12.50.");
    const align: Alignment = text(fd, "align") === "anniversary" ? "anniversary" : "calendar";
    phases = rampPhases({ steps: terms!.ramp, start, align, fullUnits: Number(units), rateCents: rate! });
  } else if (model === "flat_monthly" || model === "trash_room") {
    const monthly = parseDollarsToCents(text(fd, "monthly"));
    if (monthly === null) back(accountId, "error", "Enter the monthly amount, for example 2100.00.");
    phases = flatPhase(start, monthly!);
  } else {
    back(accountId, "error", "This billing model has no monthly schedule. Its charges come from logged work.");
  }

  const saved = await supabase.rpc("replace_contract_phases", { p_contract_id: contractId, p_phases: phases });
  if (saved.error) back(accountId, "error", saved.error.message);

  const dates = await supabase
    .from("contracts")
    .update({ start_date: start, ...(terms!.termYears ? { end_date: termEnd(start, terms!.termYears) } : {}) })
    .eq("id", contractId);
  if (dates.error) back(accountId, "error", dates.error.message);
  back(accountId, "saved", `Schedule saved: ${phases!.length} phase${phases!.length === 1 ? "" : "s"}.`);
}

const MONTH = /^\d{4}-\d{2}$/;
const monthName = (m: string) => new Date(`${m}T12:00:00Z`).toLocaleString("en-US", { month: "long", year: "numeric", timeZone: "UTC" });

/**
 * Changes what a property is billed from a given month on: a new unit count,
 * rate, or monthly amount. It is added to the existing contract as a new rate
 * row. Months already invoiced are never touched.
 */
export async function changeBilling(fd: FormData) {
  const { supabase } = await requireAdmin();
  const accountId = text(fd, "account_id");
  const contractId = text(fd, "contract_id");
  if (!MONTH.test(text(fd, "month"))) back(accountId, "error", "Choose the month the change starts.");
  const start = `${text(fd, "month")}-01`;

  const { data: contract, error } = await supabase.from("contracts").select("id, account_id, service_category, phases:contract_phases(id, effective_start, superseded_at)").eq("id", contractId).single();
  if (error || contract!.account_id !== accountId) back(accountId, "error", error?.message ?? "That contract does not belong to this property.");
  const live = ((contract!.phases ?? []) as { id: string; effective_start: string; superseded_at: string | null }[]).filter((p) => !p.superseded_at);
  const latest = live.map((p) => p.effective_start).sort().at(-1);
  if (latest && start < latest.slice(0, 8) + "01") back(accountId, "error", `There is already a rate starting ${monthName(latest)}. A change has to start in that month or later.`);

  // A month that already has an invoice, or a draft, keeps what it was billed.
  const { data: billed } = await supabase.from("invoices").select("invoice_number, status, service_month").eq("account_id", accountId).eq("kind", "scheduled").eq("service_category", contract!.service_category).neq("status", "void").gte("service_month", start).order("service_month");
  if (billed?.length) {
    const b = billed[0];
    back(accountId, "error", b.status === "draft"
      ? `${monthName(b.service_month as string)} already has a draft invoice in Review. Reject that draft first, save the change, then draft the month again.`
      : `${monthName(b.service_month as string)} is already invoiced (invoice ${b.invoice_number}), and an invoice is never changed. Start the change in a later month, and use a one-off invoice or a credit for the difference.`);
  }

  const flat = text(fd, "flat") ? parseDollarsToCents(text(fd, "flat")) : null;
  const rate = text(fd, "rate") ? parseDollarsToCents(text(fd, "rate")) : null;
  const units = text(fd, "units");
  let amounts: { billable_units: number | null; rate_per_unit_cents: number | null; flat_amount_cents: number | null };
  if (text(fd, "basis") === "flat") {
    if (flat === null) back(accountId, "error", "Enter the new monthly amount, for example 2100.00.");
    amounts = { billable_units: null, rate_per_unit_cents: null, flat_amount_cents: flat };
  } else {
    if (!/^\d+$/.test(units)) back(accountId, "error", "Enter the unit count as a whole number.");
    if (rate === null) back(accountId, "error", "Enter the rate per unit, for example 12.50.");
    amounts = { billable_units: Number(units), rate_per_unit_cents: rate, flat_amount_cents: null };
  }
  const reason = text(fd, "reason").slice(0, 80);
  const values = { ...amounts, label: reason || "Billing change", effective_start: start, includes_increases: true };

  // Changing your mind about a change that has not been invoiced replaces it.
  const sameMonth = live.find((p) => p.effective_start === start);
  const saved = sameMonth
    ? await supabase.from("contract_phases").update(values).eq("id", sameMonth.id)
    : await supabase.from("contract_phases").insert({ ...values, contract_id: contractId });
  if (saved.error) back(accountId, "error", saved.error.message);
  back(accountId, "saved", `Saved. From ${monthName(start)} this property is billed the new amount. Earlier months are unchanged.`);
}

/** Takes back a billing change that has not been invoiced yet. */
export async function undoBillingChange(fd: FormData) {
  const { supabase } = await requireAdmin();
  const accountId = text(fd, "account_id");
  const { error } = await supabase.from("contract_phases").delete().eq("id", text(fd, "phase_id")).eq("includes_increases", true);
  if (error) back(accountId, "error", /invoiced/.test(error.message) ? "That change has already been invoiced, so it stays on the record. Enter a new change from a later month to go back to the old amount." : error.message);
  back(accountId, "saved", "Change removed. Billing goes back to the rate before it.");
}

/** Puts a rate increase in force from a month, at a percent. It is billed from the next invoice for that month or later. */
export async function enactIncrease(fd: FormData) {
  const { supabase } = await requireAdmin();
  const accountId = text(fd, "account_id");
  const contractId = text(fd, "contract_id");
  if (!MONTH.test(text(fd, "month"))) back(accountId, "error", "Choose the month the increase starts.");
  const effective = `${text(fd, "month")}-01`;
  const bps = parsePercentToBps(text(fd, "percent"));
  if (bps === null || bps === 0) back(accountId, "error", "Enter the increase as a percent, for example 3.");
  const { data: contract, error } = await supabase.from("contracts").select("account_id, start_date, escalation_cap_bps").eq("id", contractId).single();
  if (error || contract!.account_id !== accountId) back(accountId, "error", error?.message ?? "That contract does not belong to this property.");
  if (!contract!.start_date) back(accountId, "error", "This contract has no service start date yet. Set it first.");
  if (effective <= String(contract!.start_date).slice(0, 8) + "01") back(accountId, "error", "An increase has to start after the month service started.");
  if (contract!.escalation_cap_bps !== null && bps! > Number(contract!.escalation_cap_bps) && fd.get("over_cap") !== "yes") {
    back(accountId, "error", `The contract caps an increase at ${Number(contract!.escalation_cap_bps) / 100}%. Nothing was saved. If this is agreed with the customer, tick "Agreed above the contract cap" and save again.`);
  }
  const saved = await supabase.from("rate_increases").upsert(
    { contract_id: contractId, effective_month: effective, percent_bps: bps, status: "confirmed", notice_sent_at: new Date().toISOString(), notice_note: text(fd, "note").slice(0, 200) || "Enacted by hand on the schedule page" },
    { onConflict: "contract_id,effective_month" },
  );
  if (saved.error) back(accountId, "error", saved.error.message);
  revalidatePath("/increases");
  back(accountId, "saved", `Increase of ${text(fd, "percent").replace(/%/g, "")}% is in force from ${monthName(effective)}. Invoices already made are unchanged; it is billed from the next one.`);
}

/** Takes a rate increase away. Invoices already made keep what they billed; the next one goes back to the lower rate. */
export async function removeIncrease(fd: FormData) {
  const { supabase } = await requireAdmin();
  const accountId = text(fd, "account_id");
  const key = { contract_id: text(fd, "contract_id"), effective_month: text(fd, "effective_month") };
  const { data: contract } = await supabase.from("contracts").select("account_id, start_date, escalation_basis").eq("id", key.contract_id).single();
  if (!contract || contract.account_id !== accountId) back(accountId, "error", "That contract does not belong to this property.");
  // A yearly increase is marked skipped, so it is not planned again. Any other is simply removed.
  const yearly = isAnniversary(anchorOf(contract!), key.effective_month);
  const { error } = yearly
    ? await supabase.from("rate_increases").update({ status: "skipped", notice_sent_at: null }).match(key)
    : await supabase.from("rate_increases").delete().match(key);
  if (error) back(accountId, "error", error.message);
  revalidatePath("/increases");
  back(accountId, "saved", `The ${monthName(key.effective_month)} increase is taken away. Invoices already made are unchanged; the next one is billed at the rate without it.`);
}

/**
 * Moves the month a confirmed rate increase starts. The percent, the note and
 * the date its notice was sent all stay exactly as they were.
 */
export async function moveIncrease(fd: FormData) {
  const { supabase } = await requireAdmin();
  const accountId = text(fd, "account_id");
  const contractId = text(fd, "contract_id");
  const from = text(fd, "effective_month");
  if (!MONTH.test(text(fd, "month"))) back(accountId, "error", "Choose the month the increase should start.");
  const to = `${text(fd, "month")}-01`;
  if (to === from) back(accountId, "saved", "No change: it already starts that month.");

  const { data: contract } = await supabase.from("contracts").select("account_id, start_date, escalation_basis").eq("id", contractId).single();
  if (!contract || contract.account_id !== accountId) back(accountId, "error", "That contract does not belong to this property.");
  const start = contract!.start_date as string | null;
  if (start && to <= start.slice(0, 8) + "01") back(accountId, "error", "An increase has to start after the month service started.");

  const { data: rows, error } = await supabase.from("rate_increases").select("id, effective_month, status").eq("contract_id", contractId).in("effective_month", [from, to]);
  if (error) back(accountId, "error", error.message);
  const moving = (rows ?? []).find((r) => r.effective_month === from && r.status === "confirmed");
  if (!moving) back(accountId, "error", "That increase could not be found. It may already have been changed.");
  const inTheWay = (rows ?? []).find((r) => r.effective_month === to);
  if (inTheWay?.status === "confirmed") back(accountId, "error", `There is already an increase starting ${monthName(to)}. Take that one away first, or pick another month.`);
  // A skipped yearly increase in the target month gives way to this one.
  if (inTheWay) {
    const cleared = await supabase.from("rate_increases").delete().eq("id", inTheWay.id);
    if (cleared.error) back(accountId, "error", cleared.error.message);
  }
  const moved = await supabase.from("rate_increases").update({ effective_month: to }).eq("id", moving!.id);
  if (moved.error) back(accountId, "error", moved.error.message);
  // Moving a yearly increase off its anniversary leaves that year decided, so it is not planned a second time.
  if (isAnniversary(anchorOf(contract!), from)) {
    const held = await supabase.from("rate_increases").insert({ contract_id: contractId, effective_month: from, percent_bps: 0, status: "skipped", notice_note: `Moved to ${monthName(to)}` });
    if (held.error) back(accountId, "error", `The increase now starts ${monthName(to)}, but the original month could not be marked as handled: ${held.error.message}`);
  }
  revalidatePath("/increases");
  back(accountId, "saved", `The increase now starts ${monthName(to)} instead of ${monthName(from)}. Its percent and notice date are unchanged. Invoices already made are unchanged.`);
}
