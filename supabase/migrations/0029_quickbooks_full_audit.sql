-- The QuickBooks check becomes a full audit. Every invoice linked to
-- QuickBooks is compared with QuickBooks each time, and brought into line:
--
--   * An invoice that came FROM QuickBooks is a mirror of it. If its total,
--     dates, lines or payments change there, or it is voided or deleted
--     there, the copy here changes to match.
--   * An invoice issued BY THIS APP is never edited (hard rule 6). Payments
--     on it follow QuickBooks in both directions; any other difference is
--     reported for a person to decide (hard rule 8).
--
-- The ledger stays append-only: every change is a new entry, never an edit.

-- Posted invoices stay locked, except that a QuickBooks mirror may be
-- updated by the audit itself, which raises a flag for the length of its
-- own transaction only.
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

create or replace function private.protect_posted_lines() returns trigger
language plpgsql security definer
set search_path = ''
as $$
declare
  v_invoice public.invoices;
begin
  select * into v_invoice from public.invoices
  where id = case when tg_op = 'DELETE' then old.invoice_id else new.invoice_id end;
  if v_invoice.origin = 'quickbooks_import' and coalesce(current_setting('app.qbo_mirror', true), '') = 'on' then
    if tg_op = 'DELETE' then return old; end if;
    return new;
  end if;
  -- History imported from QuickBooks arrives already posted; its lines may be added once.
  if v_invoice.status <> 'draft'
     and not (tg_op = 'INSERT' and v_invoice.origin = 'quickbooks_import') then
    raise exception 'Invoice % has been posted, so its lines cannot be changed.', coalesce(v_invoice.invoice_number::text, '')
      using errcode = 'restrict_violation';
  end if;
  if tg_op = 'DELETE' then return old; end if;
  return new;
end
$$;

-- Makes what is recorded as paid on an invoice equal to what QuickBooks shows
-- as paid, up or down. Returns the change in cents (positive = more paid).
create function private.set_qbo_paid(p_invoice public.invoices, p_paid_cents bigint, p_date date, p_reference text, p_qbo_payment_id text)
returns bigint
language plpgsql
set search_path = ''
as $$
declare
  v_recorded bigint;
  v_credited bigint;
  v_target bigint;
  v_delta bigint;
  v_customer uuid;
  v_payment uuid;
  v_left bigint;
  v_qbo_id text := nullif(trim(coalesce(p_qbo_payment_id, '')), '');
  a record;
begin
  select coalesce(sum(amount_cents), 0) into v_recorded from public.payment_applications where invoice_id = p_invoice.id;
  select coalesce(sum(amount_cents), 0) into v_credited from public.credit_memos where invoice_id = p_invoice.id;
  -- Never more than the invoice can hold here, never less than nothing.
  v_target := greatest(0, least(p_paid_cents, p_invoice.total_cents - v_credited));
  v_delta := v_target - v_recorded;
  if v_delta = 0 then return 0; end if;

  if v_delta > 0 then
    select customer_id into v_customer from public.billing_accounts where id = p_invoice.account_id;
    if v_qbo_id is not null and exists (select 1 from public.payments where qbo_payment_id = v_qbo_id) then
      v_qbo_id := v_qbo_id || ':' || p_invoice.invoice_number;
      if exists (select 1 from public.payments where qbo_payment_id = v_qbo_id) then v_qbo_id := null; end if;
    end if;
    insert into public.payments (customer_id, method, amount_cents, received_date, check_number, origin, qbo_payment_id)
    values (v_customer, case when nullif(trim(coalesce(p_reference, '')), '') is null then 'other' else 'check' end,
            v_delta, p_date, nullif(trim(coalesce(p_reference, '')), ''), 'quickbooks_pull', v_qbo_id)
    returning id into v_payment;
    insert into public.payment_applications (payment_id, invoice_id, account_id, amount_cents)
    values (v_payment, p_invoice.id, p_invoice.account_id, v_delta);
    insert into public.ledger_entries (account_id, entry_date, entry_type, amount_cents, source_table, source_id, description)
    values (p_invoice.account_id, p_date, 'payment', -v_delta, 'payments', v_payment,
            'Payment on invoice ' || p_invoice.invoice_number || ' (recorded in QuickBooks)');
    return v_delta;
  end if;

  -- QuickBooks now shows less paid than before: a payment was removed or moved there.
  -- The newest payments recorded here come off first, and the ledger gets a matching entry.
  v_left := -v_delta;
  for a in select * from public.payment_applications where invoice_id = p_invoice.id order by created_at desc, id desc loop
    exit when v_left <= 0;
    if a.amount_cents <= v_left then
      v_left := v_left - a.amount_cents;
      delete from public.payment_applications where id = a.id;
      delete from public.payments where id = a.payment_id and not exists (select 1 from public.payment_applications where payment_id = a.payment_id);
    else
      update public.payment_applications set amount_cents = a.amount_cents - v_left where id = a.id;
      update public.payments set amount_cents = amount_cents - v_left where id = a.payment_id and amount_cents > v_left;
      v_left := 0;
    end if;
  end loop;
  insert into public.ledger_entries (account_id, entry_date, entry_type, amount_cents, source_table, source_id, description)
  values (p_invoice.account_id, (now() at time zone 'America/Phoenix')::date, 'payment', -v_delta, 'invoices', p_invoice.id,
          'Payment removed in QuickBooks from invoice ' || p_invoice.invoice_number);
  return v_delta;
end
$$;
revoke all on function private.set_qbo_paid(public.invoices, bigint, date, text, text) from public, anon, authenticated;

-- Audits one invoice against QuickBooks and brings it into line.
-- p: { qbo_id, exists, voided, total_cents, open_cents, invoice_date, due_date, lines: [...],
--      payment_date, payment_reference, payment_id }
-- Returns a short code saying what happened, for the report.
create function public.audit_qbo_invoice(p jsonb) returns text
language plpgsql security definer
set search_path = ''
as $$
declare
  v public.invoices;
  v_today date := (now() at time zone 'America/Phoenix')::date;
  v_exists boolean := coalesce((p ->> 'exists')::boolean, true) and not coalesce((p ->> 'voided')::boolean, false);
  v_total bigint := coalesce((p ->> 'total_cents')::bigint, 0);
  v_open bigint := coalesce((p ->> 'open_cents')::bigint, 0);
  v_pay_date date := coalesce(nullif(p ->> 'payment_date', '')::date, v_today);
  v_changed text[] := '{}';
  v_delta bigint;
  v_paid_delta bigint;
  v_lines_now jsonb;
  l jsonb;
  i integer := 0;
begin
  if not private.is_billing_admin() then
    raise exception 'Only a billing admin can run the QuickBooks audit.' using errcode = 'insufficient_privilege';
  end if;
  select * into v from public.invoices where qbo_invoice_id = p ->> 'qbo_id' for update;
  if not found then return 'unknown'; end if;
  if v.status = 'void' or v.status = 'draft' then return 'unchanged'; end if;

  -- ------------------------------------------------------------------
  -- An invoice this app issued: never edited. Payments follow QuickBooks.
  -- ------------------------------------------------------------------
  if v.origin <> 'quickbooks_import' then
    if not v_exists then return 'differs:it is no longer in QuickBooks (voided or deleted there). Void it here too if that was intended.'; end if;
    v_paid_delta := private.set_qbo_paid(v, v_total - v_open, v_pay_date, p ->> 'payment_reference', p ->> 'payment_id');
    select * into v from public.invoices where id = v.id;
    if v_paid_delta <> 0 then
      update public.invoices set status = case
          when (select coalesce(sum(amount_cents), 0) from public.payment_applications where invoice_id = v.id)
             + (select coalesce(sum(amount_cents), 0) from public.credit_memos where invoice_id = v.id) >= v.total_cents then 'paid'
          when (select coalesce(sum(amount_cents), 0) from public.payment_applications where invoice_id = v.id) > 0 then 'partially_paid'
          else 'sent' end
       where id = v.id and status <> 'approved';
    end if;
    if v_total <> v.total_cents then
      return 'differs:its total is ' || to_char(v_total / 100.0, 'FM$999,999,990.00') || ' in QuickBooks and ' || to_char(v.total_cents / 100.0, 'FM$999,999,990.00') || ' here. An invoice issued here is not changed automatically.';
    end if;
    return case when v_paid_delta > 0 then 'paid:' || v_paid_delta when v_paid_delta < 0 then 'unpaid:' || (-v_paid_delta) else 'unchanged' end;
  end if;

  -- ------------------------------------------------------------------
  -- An invoice that came from QuickBooks: a mirror. It follows QuickBooks.
  -- ------------------------------------------------------------------
  perform set_config('app.qbo_mirror', 'on', true);

  if not v_exists then
    -- Gone from QuickBooks: take everything it added off the balance, and mark it void.
    v_paid_delta := private.set_qbo_paid(v, 0, v_today, null, null);
    insert into public.ledger_entries (account_id, entry_date, entry_type, amount_cents, source_table, source_id, description)
    values (v.account_id, v_today, 'invoice', -v.total_cents, 'invoices', v.id, 'Invoice ' || v.invoice_number || ' voided or deleted in QuickBooks');
    update public.invoices set status = 'void', void_reason = 'Voided or deleted in QuickBooks' where id = v.id;
    perform set_config('app.qbo_mirror', 'off', true);
    return 'voided';
  end if;

  -- The amount.
  v_delta := v_total - v.total_cents;
  if v_delta <> 0 then
    insert into public.ledger_entries (account_id, entry_date, entry_type, amount_cents, source_table, source_id, description)
    values (v.account_id, v_today, 'adjustment', v_delta, 'invoices', v.id,
            'Invoice ' || v.invoice_number || ' changed in QuickBooks from ' || to_char(v.total_cents / 100.0, 'FM$999,999,990.00') || ' to ' || to_char(v_total / 100.0, 'FM$999,999,990.00'));
    v_changed := array_append(v_changed, 'amount');
  end if;

  -- The lines, when they are not what QuickBooks has now.
  select coalesce(jsonb_agg(jsonb_build_object('d', description, 'a', amount_cents) order by sort_order), '[]'::jsonb)
    into v_lines_now from public.invoice_lines where invoice_id = v.id;
  if v_lines_now is distinct from (select coalesce(jsonb_agg(jsonb_build_object('d', x ->> 'description', 'a', (x ->> 'amount_cents')::bigint)), '[]'::jsonb) from jsonb_array_elements(coalesce(p -> 'lines', '[]'::jsonb)) x)
     and jsonb_array_length(coalesce(p -> 'lines', '[]'::jsonb)) > 0 then
    delete from public.invoice_lines where invoice_id = v.id;
    for l in select * from jsonb_array_elements(p -> 'lines') loop
      insert into public.invoice_lines (invoice_id, line_type, description, quantity, unit_price_cents, amount_cents, sort_order)
      values (v.id, l ->> 'line_type', l ->> 'description', (l ->> 'quantity')::numeric, (l ->> 'unit_price_cents')::bigint, (l ->> 'amount_cents')::bigint, i);
      i := i + 1;
    end loop;
    if not ('amount' = any (v_changed)) then v_changed := array_append(v_changed, 'lines'); end if;
  end if;

  if nullif(p ->> 'invoice_date', '')::date is distinct from v.invoice_date or nullif(p ->> 'due_date', '')::date is distinct from v.due_date then
    v_changed := array_append(v_changed, 'dates');
  end if;

  update public.invoices
     set total_cents = v_total, subtotal_cents = v_total, tax_cents = 0,
         invoice_date = coalesce(nullif(p ->> 'invoice_date', '')::date, invoice_date),
         due_date = coalesce(nullif(p ->> 'due_date', '')::date, due_date)
   where id = v.id;
  select * into v from public.invoices where id = v.id;

  -- What has been paid.
  v_paid_delta := private.set_qbo_paid(v, v_total - v_open, v_pay_date, p ->> 'payment_reference', p ->> 'payment_id');
  if v_paid_delta > 0 then v_changed := array_append(v_changed, 'paid'); elsif v_paid_delta < 0 then v_changed := array_append(v_changed, 'unpaid'); end if;

  update public.invoices
     set status = case when v_open <= 0 then 'paid' when v_open < v_total then 'partially_paid' else 'sent' end
   where id = v.id;
  perform set_config('app.qbo_mirror', 'off', true);

  if array_length(v_changed, 1) is null then return 'unchanged'; end if;
  return 'changed:' || array_to_string(v_changed, ',') || case when v_paid_delta <> 0 then ':' || v_paid_delta else '' end;
end
$$;
revoke all on function public.audit_qbo_invoice(jsonb) from public, anon;
grant execute on function public.audit_qbo_invoice(jsonb) to authenticated, service_role;
