-- Kaizen Billing: a credit added to a property's account, from its Accounts page.
-- It either comes off invoices that are open now (oldest first, one credit memo per
-- invoice, each posted to the ledger), or it is held and comes off the next monthly invoice.

alter table public.billable_events drop constraint billable_events_event_type_check;
alter table public.billable_events add constraint billable_events_event_type_check
  check (event_type in ('dumpster_move', 'bulk_pickup', 'as_needed', 'trash_room_visit', 'other', 'resident_refund', 'account_credit'));
alter table public.billable_events drop constraint billable_events_rate_cents_check;
alter table public.billable_events add constraint billable_events_rate_cents_check
  check (rate_cents is null or rate_cents >= 0 or event_type in ('resident_refund', 'account_credit'));

-- Spreads one credit over a property's open invoices, oldest due date first.
-- All of it is applied or none of it: a credit larger than what is open is refused.
create function public.issue_account_credit(p_account_id uuid, p_amount_cents bigint, p_reason text) returns integer
language plpgsql
set search_path = ''
as $$
declare
  r record;
  v_left bigint := p_amount_cents;
  v_take bigint;
  v_open_total bigint := 0;
  n integer := 0;
begin
  if not private.is_billing_admin() then
    raise exception 'Only a billing admin can add a credit.' using errcode = 'insufficient_privilege';
  end if;
  if p_amount_cents is null or p_amount_cents <= 0 then
    raise exception 'The credit amount must be more than zero.' using errcode = 'check_violation';
  end if;
  if length(trim(coalesce(p_reason, ''))) = 0 then
    raise exception 'A reason is required for a credit.' using errcode = 'check_violation';
  end if;

  for r in
    select i.id,
           i.total_cents
             - coalesce((select sum(amount_cents) from public.payment_applications where invoice_id = i.id), 0)
             - coalesce((select sum(amount_cents) from public.credit_memos where invoice_id = i.id), 0) as open_cents
      from public.invoices i
     where i.account_id = p_account_id and i.status in ('sent', 'partially_paid')
     order by i.due_date, i.invoice_number
  loop
    if r.open_cents <= 0 then continue; end if;
    v_open_total := v_open_total + r.open_cents;
    exit when v_left = 0;
    v_take := least(v_left, r.open_cents);
    perform public.issue_credit_memo(p_account_id, r.id, v_take, p_reason);
    v_left := v_left - v_take;
    n := n + 1;
  end loop;

  if v_left > 0 then
    raise exception 'The credit is more than the % open on sent invoices. Enter that amount or less, or put the credit on the next invoice.',
      to_char(v_open_total / 100.0, 'FM$999,999,990.00') using errcode = 'check_violation';
  end if;
  return n;
end
$$;

revoke all on function public.issue_account_credit(uuid, bigint, text) from public, anon;
grant execute on function public.issue_account_credit(uuid, bigint, text) to authenticated, service_role;

notify pgrst, 'reload schema';
