// Annual rate increases. A contract follows one of two rules, as its signed
// agreement says. Anniversary: the first increase takes effect at the start of
// month 13 (month 1 is the month service started), then every 12 months.
// Calendar year: increases take effect on January 1, the first one being the
// first January 1 that is at least 12 months after the month service started.

import { divideRoundHalfUp, type Phase } from "./invoice-math";
import { iso, parts, type ISODate } from "./dates";

export type Decision = { effective_month: ISODate; percent_bps: number; status: "confirmed" | "skipped"; notice_sent_at?: string | null };
export type Increase = { effective: ISODate; bps: number; confirmed: boolean; noticeSentAt: string | null };

export type Basis = "anniversary" | "calendar_year";

/**
 * The date yearly increases are counted from. For an anniversary contract it is
 * the service start. For a calendar-year contract it is the January 1 one year
 * before its first increase, so every increase lands on a January 1.
 */
export function anchorOf(contract: { start_date: ISODate | null; escalation_basis?: string | null }): ISODate | null {
  if (!contract.start_date || contract.escalation_basis !== "calendar_year") return contract.start_date;
  const { y, m } = parts(contract.start_date);
  return iso(m === 1 ? y : y + 1, 1, 1);
}

/** The first day of the month an increase takes effect: n years after the month the count starts from. */
export function increaseDate(start: ISODate, n: number): ISODate {
  const { y, m } = parts(start);
  return iso(y + n, m, 1);
}

/**
 * Every increase from the start of service through a date. A year with no
 * decision is planned at the contract's standard percent. A skipped year is left out.
 */
export function increasesThrough(input: { start: ISODate | null; standardBps: number; decisions: Decision[]; through: ISODate }): Increase[] {
  if (!input.start) return [];
  const out: Increase[] = [];
  for (let n = 1; n < 60; n++) {
    const effective = increaseDate(input.start, n);
    if (effective > input.through) break;
    const decision = input.decisions.find((d) => d.effective_month === effective);
    if (decision?.status === "skipped") continue;
    const bps = decision ? decision.percent_bps : input.standardBps;
    if (bps <= 0) continue;
    out.push({ effective, bps, confirmed: decision?.status === "confirmed", noticeSentAt: decision?.notice_sent_at ?? null });
  }
  // Increases enacted by hand in a month that is not a contract anniversary.
  for (const d of input.decisions) {
    if (d.status !== "confirmed" || d.percent_bps <= 0 || d.effective_month > input.through) continue;
    if (out.some((o) => o.effective === d.effective_month) || isAnniversary(input.start, d.effective_month)) continue;
    out.push({ effective: d.effective_month, bps: d.percent_bps, confirmed: true, noticeSentAt: d.notice_sent_at ?? null });
  }
  out.sort((a, b) => a.effective.localeCompare(b.effective));
  return out;
}

/** True when a month is one of the contract's yearly increase dates. */
export function isAnniversary(start: ISODate | null, month: ISODate): boolean {
  if (!start || month <= increaseDate(start, 0)) return false;
  return parts(start).m === parts(month).m && parts(month).d === 1;
}

/** One increase applied to an amount in cents, rounded half up to the cent. */
export function raise(cents: number, bps: number): number {
  return divideRoundHalfUp(cents * (10000 + bps), 10000);
}

/**
 * The phases with increases applied: each phase is split at every increase
 * date that falls inside it, and its rate is raised step by step. An increase
 * applies to lease-up rates as well as the full rate. A free phase stays free.
 */
export function escalatePhases(phases: Phase[], increases: { effective: ISODate; bps: number }[]): Phase[] {
  const sorted = phases.filter((p) => !p.superseded_at).sort((a, b) => a.effective_start.localeCompare(b.effective_start));
  const steps = [...increases].sort((a, b) => a.effective.localeCompare(b.effective));
  if (steps.length === 0) return sorted;
  const out: Phase[] = [];
  sorted.forEach((phase, i) => {
    const end = sorted[i + 1]?.effective_start ?? "9999-12-31";
    let rate = phase.rate_per_unit_cents;
    let flat = phase.flat_amount_cents;
    let applied = 0;
    // The percent is applied to the whole monthly fee, never to the per-unit
    // rate: $12.50 plus 3% is $12.875, and billing $12.88 a unit would charge
    // more than the 3% the notice states. So a raised per-unit phase is
    // billed as its exact monthly amount from then on.
    const step = (bps: number) => {
      if (flat !== null) flat = raise(flat, bps);
      else if (rate !== null && (phase.billable_units ?? 0) * rate > 0) {
        flat = raise((phase.billable_units ?? 0) * rate, bps);
        rate = null;
      }
    };
    const push = (start: ISODate) =>
      out.push({
        ...phase,
        effective_start: start,
        rate_per_unit_cents: rate,
        flat_amount_cents: flat,
        label: applied ? `${phase.label}, after ${applied} annual increase${applied === 1 ? "" : "s"}` : phase.label,
      });
    // Increases already in effect when this phase starts.
    for (const s of steps) {
      if (s.effective > phase.effective_start) break;
      // A billing change entered by hand already states the amount to bill.
      if (phase.includes_increases) continue;
      step(s.bps);
      applied++;
    }
    push(phase.effective_start);
    // Increases that land while this phase is in effect.
    for (const s of steps) {
      if (s.effective <= phase.effective_start || s.effective >= end) continue;
      step(s.bps);
      applied++;
      push(s.effective);
    }
  });
  return out;
}

/** The phases to bill from: confirmed increases only. Nothing goes up until it is confirmed. */
export function billingPhases(contract: { start_date: ISODate | null; escalation_basis?: string | null; escalation_bps?: number | null; phases: Phase[]; increases?: Decision[] | null }, through: ISODate): Phase[] {
  const all = increasesThrough({ start: anchorOf(contract), standardBps: contract.escalation_bps ?? 0, decisions: contract.increases ?? [], through });
  return escalatePhases(contract.phases, all.filter((i) => i.confirmed));
}

/**
 * The phases to show on the schedule: confirmed increases, plus planned ones
 * that are still ahead. A planned increase whose date passed without being
 * confirmed never took effect, so it is not shown as if it had.
 */
export function plannedPhases(
  contract: { start_date: ISODate | null; escalation_basis?: string | null; escalation_bps?: number | null; phases: Phase[]; increases?: Decision[] | null },
  through: ISODate,
  today: ISODate,
): Phase[] {
  const all = increasesThrough({ start: anchorOf(contract), standardBps: contract.escalation_bps ?? 0, decisions: contract.increases ?? [], through });
  return escalatePhases(contract.phases, all.filter((i) => i.confirmed || i.effective > today));
}

export type IncreaseEffect = {
  number: number; effective: ISODate; bps: number; anniversary: boolean; noticeSentAt: string | null;
  units: number | null; rateBeforeCents: number | null; rateAfterCents: number | null;
  monthlyBeforeCents: number; monthlyAfterCents: number;
};

/**
 * Every increase that has been confirmed on a contract, oldest first, with what
 * it did to the price: the rate and monthly amount just before, and just after.
 */
export function increaseHistory(contract: { start_date: ISODate | null; escalation_basis?: string | null; phases: Phase[]; increases?: Decision[] | null }): IncreaseEffect[] {
  const confirmed = increasesThrough({ start: anchorOf(contract), standardBps: 0, decisions: contract.increases ?? [], through: "9999-12-31" }).filter((i) => i.confirmed);
  const out: IncreaseEffect[] = [];
  confirmed.forEach((inc, i) => {
    const earlier = confirmed.slice(0, i);
    const before = escalatePhases(contract.phases, earlier).filter((p) => p.effective_start <= inc.effective).at(-1);
    const after = escalatePhases(contract.phases, confirmed.slice(0, i + 1)).filter((p) => p.effective_start <= inc.effective).at(-1);
    if (!before || !after) return;
    const monthly = (p: Phase) => (p.flat_amount_cents !== null ? p.flat_amount_cents : (p.billable_units ?? 0) * (p.rate_per_unit_cents ?? 0));
    out.push({
      number: out.length + 1, effective: inc.effective, bps: inc.bps, anniversary: isAnniversary(anchorOf(contract), inc.effective), noticeSentAt: inc.noticeSentAt,
      units: before.flat_amount_cents === null ? before.billable_units : null,
      rateBeforeCents: before.flat_amount_cents === null ? before.rate_per_unit_cents : null,
      rateAfterCents: after.flat_amount_cents === null ? after.rate_per_unit_cents : null,
      monthlyBeforeCents: monthly(before), monthlyAfterCents: monthly(after),
    });
  });
  return out;
}
