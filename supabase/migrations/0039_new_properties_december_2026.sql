-- Kaizen Billing: five properties from Notion's Managed Properties that were not here yet,
-- each with the schedule of billing from its signed contract (Appendix A and B).
--
-- Decisions Pierce made on 2026-12-28 where the sources disagreed:
--   Start dates: the Notion Service Start Date is used, not the contract's commencement date.
--   Derby: 211 units at $12.50, as signed (Notion's MRR figure was higher).
--   The Rowen: months are calendar months and December 2026 is month 1; every step is
--   units x $8.00 (the two totals printed in Appendix B for months 11 and 12 were wrong).
--
-- A mid-month start needs no special row: the first month is prorated by the days in
-- service from the contract's start date.
--
-- Safe to run more than once. A property that is already here is left untouched.
-- Billing is left OFF for everything this adds.

do $do$
declare
  r record;
  ph record;
  v_customer uuid;
  v_owner uuid;
  v_property uuid;
  v_account uuid;
  v_contract uuid;
  v_template uuid;
begin
  -- Only for Kaizen's live data: skipped on an empty database (for example in tests).
  if not exists (select 1 from public.properties where name = 'Village at Liberty Farms') then
    return;
  end if;
  select id into v_template from public.late_fee_templates where name = '3% monthly';

  for r in select * from (values
    ('Cielo at Tramonto', '%cielo%tramonto%', 'Stellar Residential', 'stellar residential%', 'Empire Tramonto Lvc, LLC',
      '35035 N. North Valley Pkwy', 'Phoenix', 'AZ', '85086', 138, date '2026-12-22', date '2026-12-01',
      1250, 0, 350, 'Vanessa Cintron', 'vcintron@stellarresidential.com',
      'https://app.notion.com/p/42833c9b6e1680f98742fd84481f8a9a'),
    ('Village at Paseo de Luces', '%paseo de luces%', 'Stellar Residential', 'stellar residential%', 'Empire Village at Paseo de Luces, LLC',
      '9802 W Van Buren St', 'Tolleson', 'AZ', '85353', 272, date '2026-12-22', date '2026-12-01',
      1250, 0, 350, 'Ian Heckart', 'iheckart@stellarresidential.com',
      'https://app.notion.com/p/42833c9b6e1680d89718dd4509cdf61c'),
    ('Derby', 'derby%', 'RPM Living', 'rpm living%', 'Ascentris',
      '800 N 2nd St', 'Phoenix', 'AZ', '85004', 211, date '2027-01-01', date '2027-01-01',
      1250, 0, 500, 'Mia Gillis', 'mia.gillis@rpmliving.com',
      'https://app.notion.com/p/42833c9b6e1680389251e6c96dbccd6c'),
    ('The Rowen', '%rowen%', 'ZRS Management', 'zrs%', 'OHT-CCI Rowlett JV LLC',
      '4151 Llano St', 'Rowlett', 'TX', '75088', 300, date '2026-12-15', date '2026-12-01',
      800, 0, 300, 'Jenny Naugle', 'rowen@zrsmanagement.com',
      'https://app.notion.com/p/42133c9b6e1680f2be1aea9178bef1a4'),
    -- The Storey's contract adds 8.25% sales tax on top of $3,768.00 ($310.86).
    ('The Storey', '%storey%', 'Avenue5 Residential', 'avenue5%', 'OHT Stemmons LLC',
      '8001 N Stemmons Fwy', 'Dallas', 'TX', '75247', 471, date '2026-12-13', date '2026-12-01',
      800, 825, 350, 'The Storey office', 'pm.storey@avenue5apt.com',
      'https://app.notion.com/p/42133c9b6e1680869354ff54b0a7b028')
  ) as v(property_name, name_like, client_name, client_like, owner_name,
         address, city, state, zip, units, start_date, first_month,
         rate_cents, tax_bps, cap_bps, contact_name, email, notion_url) loop

    if exists (select 1 from public.properties where name ilike r.name_like) then continue; end if;

    select id into v_customer from public.customers where name ilike r.client_like order by created_at limit 1;
    if v_customer is null then
      insert into public.customers (name) values (r.client_name) returning id into v_customer;
    end if;

    select id into v_owner from public.owner_entities where lower(legal_name) = lower(r.owner_name) limit 1;
    if v_owner is null then
      insert into public.owner_entities (legal_name) values (r.owner_name) returning id into v_owner;
    end if;

    insert into public.properties (name, address_line1, city, state, postal_code, unit_count)
    values (r.property_name, r.address, r.city, r.state, r.zip, r.units) returning id into v_property;

    insert into public.billing_accounts (property_id, customer_id, owner_entity_id, go_live_service_month)
    values (v_property, v_customer, v_owner, r.first_month) returning id into v_account;

    insert into public.contracts
      (account_id, status, billing_model, service_category, quoted_basis, net_days, late_fee_template_id,
       tax_enabled, tax_rate_bps, start_date, notion_url, escalation_cap_bps, rate_notice_days)
    values
      (v_account, 'draft', 'per_unit_valet', 'valet', 'pre_tax', 30, v_template,
       r.tax_bps > 0, r.tax_bps, r.start_date, r.notion_url, r.cap_bps, 30)
    returning id into v_contract;

    if r.property_name = 'The Rowen' then
      -- Appendix B: months 1 to 3 free, then 20 more units each month, full count from month 13.
      for ph in select * from (values
        ('Months 1 to 3: free', date '2026-12-15', 300, 0),
        ('Month 4: 20 units', date '2027-03-01', 20, 800),
        ('Month 5: 40 units', date '2027-04-01', 40, 800),
        ('Month 6: 60 units', date '2027-05-01', 60, 800),
        ('Month 7: 80 units', date '2027-06-01', 80, 800),
        ('Month 8: 100 units', date '2027-07-01', 100, 800),
        ('Month 9: 120 units', date '2027-08-01', 120, 800),
        ('Month 10: 140 units', date '2027-09-01', 140, 800),
        ('Month 11: 160 units', date '2027-10-01', 160, 800),
        ('Month 12: 180 units', date '2027-11-01', 180, 800),
        ('Month 13 on: full service fee', date '2027-12-01', 300, 800)
      ) as p(label, effective_start, units, rate_cents) loop
        insert into public.contract_phases (contract_id, label, effective_start, billable_units, rate_per_unit_cents)
        values (v_contract, ph.label, ph.effective_start, ph.units, ph.rate_cents);
      end loop;
    else
      insert into public.contract_phases (contract_id, label, effective_start, billable_units, rate_per_unit_cents)
      values (v_contract, 'Full service fee', r.start_date, r.units, r.rate_cents);
    end if;

    -- The billing contact named on the signed contract. Unconfirmed until checked on the Contacts page.
    insert into public.billing_contacts (account_id, name, email, role, source)
    values (v_account, r.contact_name, r.email, 'Receives invoices', 'Signed contract');
  end loop;
end
$do$;

notify pgrst, 'reload schema';
