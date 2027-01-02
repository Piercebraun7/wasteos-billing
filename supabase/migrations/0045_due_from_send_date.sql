-- Kaizen Billing: an invoice is due its net days after the day it is SENT.
-- Runs as one transaction: if any statement fails, nothing changes.

begin;

-- Every contract bills net 30.
update public.contracts set net_days = 30 where net_days <> 30;
update public.recurring_invoices set net_days = 30 where net_days <> 30;

-- An approved invoice that has not been sent yet may have its two dates moved
-- to the day it goes out. Nothing else about a posted invoice can change.
create or replace function private.protect_posted_invoice() returns trigger
language plpgsql
set search_path = ''
as $$
begin
  if old.status = 'draft' then
    if tg_op = 'DELETE' then return old; end if;
    return new;
  end if;
  if tg_op = 'DELETE' then
    raise exception 'Invoice % has been posted and cannot be deleted. Use a credit memo, an adjustment, or void and reissue.', coalesce(old.invoice_number::text, '')
      using errcode = 'restrict_violation';
  end if;
  if old.origin = 'quickbooks_import' and coalesce(current_setting('app.qbo_mirror', true), '') = 'on' then
    if new.status = 'draft' then
      raise exception 'A posted invoice cannot go back to draft.' using errcode = 'restrict_violation';
    end if;
    return new;
  end if;
  if old.status = 'approved' and new.status = 'approved' and old.sent_at is null
     and coalesce(current_setting('app.send_dating', true), '') = 'on'
     and (to_jsonb(new) - 'invoice_date' - 'due_date') is not distinct from (to_jsonb(old) - 'invoice_date' - 'due_date') then
    return new;
  end if;
  -- After posting, only the status and delivery or sync details may change.
  if (to_jsonb(new) - 'status' - 'sent_at' - 'void_reason' - 'qbo_invoice_id')
     is distinct from (to_jsonb(old) - 'status' - 'sent_at' - 'void_reason' - 'qbo_invoice_id') then
    raise exception 'Invoice % has been posted and cannot be edited. Use a credit memo, an adjustment, or void and reissue.', coalesce(old.invoice_number::text, '')
      using errcode = 'restrict_violation';
  end if;
  if new.status = 'draft' then
    raise exception 'A posted invoice cannot go back to draft.' using errcode = 'restrict_violation';
  end if;
  return new;
end
$$;

-- Called just before an invoice is emailed. The due date becomes today plus
-- the same number of days the invoice already allowed. A monthly invoice is
-- also dated today; a one-off keeps the date of the work.
create or replace function public.date_invoice_for_sending(p_invoice_id uuid)
returns table (changed boolean, invoice_date date, due_date date)
language plpgsql
set search_path = ''
as $$
declare
  v public.invoices;
  v_today date := (now() at time zone 'America/Phoenix')::date;
  v_date date;
  v_due date;
begin
  if not private.is_billing_admin() then
    raise exception 'Only a billing admin can send invoices.' using errcode = 'insufficient_privilege';
  end if;
  select * into v from public.invoices i where i.id = p_invoice_id for update;
  if not found then
    raise exception 'Invoice not found.' using errcode = 'no_data_found';
  end if;
  if v.status <> 'approved' or v.sent_at is not null or v.origin <> 'app' then
    return query select false, v.invoice_date, v.due_date;
    return;
  end if;
  v_date := case when v.kind = 'scheduled' then v_today else v.invoice_date end;
  v_due := v_today + (v.due_date - v.invoice_date);
  if v_date = v.invoice_date and v_due = v.due_date then
    return query select false, v.invoice_date, v.due_date;
    return;
  end if;
  perform set_config('app.send_dating', 'on', true);
  update public.invoices i set invoice_date = v_date, due_date = v_due where i.id = v.id;
  perform set_config('app.send_dating', 'off', true);
  return query select true, v_date, v_due;
end
$$;
revoke all on function public.date_invoice_for_sending(uuid) from public, anon;
grant execute on function public.date_invoice_for_sending(uuid) to authenticated, service_role;

-- Drafts waiting for review were given a planned date of the 1st of next month.
-- They are dated today instead, keeping the days each one allows (now 30 for
-- monthly invoices).
update public.invoices i
   set invoice_date = (now() at time zone 'America/Phoenix')::date,
       due_date = (now() at time zone 'America/Phoenix')::date + 30
 where i.status = 'draft' and i.kind = 'scheduled' and i.origin = 'app';

notify pgrst, 'reload schema';

commit;
