-- Stellar Residential: every invoice email now goes to one central address,
-- billing@stellarresidential.com. The on-site teams and anyone else listed
-- on a Stellar property are removed. Remembered recipient lists for those
-- properties are cleared too, so an old address can never be reused.
do $do$
declare
  r record;
begin
  for r in
    select a.id
    from public.billing_accounts a join public.customers c on c.id = a.customer_id
    where lower(c.name) like 'stellar residential%'
  loop
    delete from public.billing_contacts where account_id = r.id and lower(email) <> 'billing@stellarresidential.com';
    if not exists (select 1 from public.billing_contacts where account_id = r.id and lower(email) = 'billing@stellarresidential.com') then
      insert into public.billing_contacts (account_id, name, email, role, source, delivery, confirmed_at)
      values (r.id, 'Stellar Residential billing', 'billing@stellarresidential.com', 'Receives invoices', 'Pierce', 'to', now());
    else
      update public.billing_contacts set delivery = 'to', is_active = true, confirmed_at = coalesce(confirmed_at, now())
       where account_id = r.id and lower(email) = 'billing@stellarresidential.com';
    end if;
    delete from public.account_send_defaults where account_id = r.id;
  end loop;
end
$do$;
