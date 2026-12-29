-- Kaizen Billing: moving a property from one property management company to another.
-- Balances, invoices and contacts stay with the property. Payments that were applied
-- only to that property's invoices move with it, so each client's payment list stays true.

create function public.move_property_to_client(p_account_id uuid, p_customer_id uuid, p_customer_name text) returns uuid
language plpgsql
set search_path = ''
as $$
declare
  v_to uuid := p_customer_id;
  v_from uuid;
  v_name text := nullif(trim(coalesce(p_customer_name, '')), '');
begin
  if not private.is_billing_admin() then
    raise exception 'Only a billing admin can move a property.' using errcode = 'insufficient_privilege';
  end if;
  select customer_id into v_from from public.billing_accounts where id = p_account_id;
  if v_from is null then
    raise exception 'That property was not found.' using errcode = 'no_data_found';
  end if;
  if v_to is null then
    if v_name is null then
      raise exception 'Choose a property management company or type a new name.' using errcode = 'check_violation';
    end if;
    -- A name that is already here is reused, never duplicated.
    select id into v_to from public.customers where lower(trim(name)) = lower(v_name) order by created_at limit 1;
    if v_to is null then
      insert into public.customers (name) values (v_name) returning id into v_to;
    end if;
  elsif not exists (select 1 from public.customers where id = v_to) then
    raise exception 'That property management company was not found.' using errcode = 'no_data_found';
  end if;
  if v_to = v_from then return v_to; end if;

  update public.billing_accounts set customer_id = v_to where id = p_account_id;
  update public.payments p set customer_id = v_to
   where p.customer_id = v_from
     and exists (select 1 from public.payment_applications pa where pa.payment_id = p.id and pa.account_id = p_account_id)
     and not exists (select 1 from public.payment_applications pa where pa.payment_id = p.id and pa.account_id <> p_account_id);
  return v_to;
end
$$;

revoke all on function public.move_property_to_client(uuid, uuid, text) from public, anon;
grant execute on function public.move_property_to_client(uuid, uuid, text) to authenticated, service_role;

-- Zenn at Skyview is managed by Hightower Asset Management, not Stellar Residential
-- (Pierce, 2026-12-28). Its contacts are not changed here.
do $do$
declare
  v_account uuid;
  v_from uuid;
  v_to uuid;
begin
  select a.id, a.customer_id into v_account, v_from
    from public.billing_accounts a join public.properties p on p.id = a.property_id
   where p.name = 'Zenn at Skyview' and a.status = 'active' limit 1;
  if v_account is null then return; end if;
  select id into v_to from public.customers where lower(name) like 'hightower%' order by created_at limit 1;
  if v_to is null then
    insert into public.customers (name) values ('Hightower Asset Management') returning id into v_to;
  end if;
  if v_to = v_from then return; end if;
  update public.billing_accounts set customer_id = v_to where id = v_account;
  update public.payments p set customer_id = v_to
   where p.customer_id = v_from
     and exists (select 1 from public.payment_applications pa where pa.payment_id = p.id and pa.account_id = v_account)
     and not exists (select 1 from public.payment_applications pa where pa.payment_id = p.id and pa.account_id <> v_account);
end
$do$;

notify pgrst, 'reload schema';
