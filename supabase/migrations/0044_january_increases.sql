-- Kaizen Billing: rate increases as the signed contracts state them.
-- Runs as one transaction: if any statement fails, nothing changes.

begin;

-- When the yearly increase lands. Most older contracts say the notice goes out
-- "3 months prior to the start of next calendar year", so the increase lands on
-- January 1. The rest rise each year in the month service started.
alter table public.contracts
  add column escalation_basis text not null default 'anniversary'
    check (escalation_basis in ('anniversary', 'calendar_year'));

-- The fourteen contracts that tie the increase to the calendar year. Their
-- notice is due October 1, which is 92 days before January 1.
update public.contracts c
   set escalation_basis = 'calendar_year', rate_notice_days = 92
  from public.billing_accounts a join public.properties p on p.id = a.property_id
 where a.id = c.account_id
   and c.billing_model not in ('per_event', 'as_needed')
   and (p.name in (
     'Avalon Townhomes', 'Broadstone Portland', 'Bungalows on Sarival', 'Rainbow Road', 'Shorehaven', 'The Bergen',
     'Village at Bronco Trail', 'Village at Carver Mtn.', 'Village at Liberty Farms', 'Village at Pleasant River',
     'Village at San Tan', 'Village at Skyline Ranch', 'Village at Sonoran Vista', 'Zenn at Skyview')
     -- Carver Mountain is matched loosely: the app does not spell it the way Notion does.
     or p.name ilike '%Carver%');

-- Caps written in the contracts, set again here in case any was missed.
update public.contracts c set escalation_cap_bps = v.cap
  from public.billing_accounts a join public.properties p on p.id = a.property_id,
       (values ('Ascend at Black Canyon', 300), ('Bungalows on Sarival', 300), ('Jefferson Drove', 300), ('Terra', 300),
               ('The Rowen', 300), ('Cielo at Tramonto', 350), ('Village at Paseo de Luces', 350), ('The Storey', 350),
               ('ELUX at McQueen', 500), ('Derby', 500)) as v(name, cap)
 where a.id = c.account_id and p.name = v.name and c.billing_model not in ('per_event', 'as_needed');

-- Contracts that require 30 days' notice.
update public.contracts c set rate_notice_days = 30
  from public.billing_accounts a join public.properties p on p.id = a.property_id
 where a.id = c.account_id and c.billing_model not in ('per_event', 'as_needed')
   and p.name in ('Ascend at Black Canyon', 'Village at Borgata', 'ELUX at McQueen', 'Jefferson Drove', 'ONE Camelback', 'Terra',
                  'The Rowen', 'Cielo at Tramonto', 'Village at Paseo de Luces', 'The Storey', 'Derby');

-- The five properties given notice on October 1, 2026 ("Service Fee
-- Escalation") of a 3% increase effective January 1, 2027.
create temporary table noticed on commit drop as
  select c.id as contract_id
    from public.contracts c
    join public.billing_accounts a on a.id = c.account_id
    join public.properties p on p.id = a.property_id
   where c.billing_model not in ('per_event', 'as_needed') and c.status <> 'ended'
     and (p.name in ('Village at Liberty Farms', 'Village at Pleasant River', 'Village at Skyline Ranch', 'Village at Sonoran Vista')
          or p.name ilike '%Carver%');

-- Stop, changing nothing, if the five are not all found exactly once. (A
-- database with no properties loaded, such as a test copy, is let through.)
do $$
begin
  if (select count(*) from public.properties) > 10 and (select count(*) from noticed) <> 5 then
    raise exception 'Expected one contract for each of the five noticed properties, found %: %', (select count(*) from noticed),
      (select string_agg(v.name || ' = ' || coalesce((
                select string_agg(c.billing_model || '/' || c.status, ', ')
                  from public.properties p join public.billing_accounts a on a.property_id = p.id
                  join public.contracts c on c.account_id = a.id where p.name ilike v.name), 'no such property or contract'), '; ')
         from (values ('%Carver%'), ('Village at Liberty Farms'), ('Village at Pleasant River'),
                      ('Village at Skyline Ranch'), ('Village at Sonoran Vista')) as v(name));
  end if;
  if (select count(*) from public.properties) > 10 and (
       select count(distinct a.property_id) from public.contracts c join public.billing_accounts a on a.id = c.account_id
        where c.escalation_basis = 'calendar_year') <> 14 then
    raise exception 'Expected fourteen properties on the January 1 rule';
  end if;
end $$;

-- All five were billed at $12.50 a unit through December 2026, so no earlier
-- increase ever took effect. Any other increase marked confirmed before 2028
-- is set aside, so January's 3% is the only one and nothing compounds.
update public.rate_increases r
   set status = 'skipped', notice_note = left(coalesce(r.notice_note || '. ', '') || 'Set aside: replaced by the January 1, 2027 increase', 200)
 where r.contract_id in (select contract_id from noticed)
   and r.status = 'confirmed'
   and r.effective_month <> date '2027-01-01'
   and r.effective_month < date '2028-01-01';

insert into public.rate_increases (contract_id, effective_month, percent_bps, status, notice_sent_at, notice_note)
select contract_id, date '2027-01-01', 300, 'confirmed', timestamptz '2026-10-01 20:31:24+00',
       'Notice emailed October 1, 2026, subject Service Fee Escalation'
  from noticed
on conflict (contract_id, effective_month) do update
   set percent_bps = 300, status = 'confirmed', notice_sent_at = excluded.notice_sent_at, notice_note = excluded.notice_note;

notify pgrst, 'reload schema';

commit;
