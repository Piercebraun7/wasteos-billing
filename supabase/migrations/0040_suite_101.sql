-- Kaizen Billing: the address gains its suite number, everywhere a customer sees it:
-- the invoice's payment section and notice, and any email wording saved in Settings.
-- Safe to run more than once.

update public.app_settings
   set remittance_address = replace(remittance_address, '441 S 48th St, Tempe', '441 S 48th St, Ste. 101, Tempe'),
       remittance_notice = replace(remittance_notice, '441 S 48th St, Tempe', '441 S 48th St, Ste. 101, Tempe'),
       email_templates = replace(coalesce(email_templates, '{}'::jsonb)::text, '441 S 48th St, Tempe', '441 S 48th St, Ste. 101, Tempe')::jsonb,
       -- Approved invoices not yet sent are redrawn with the suite number when they go out.
       remittance_changed_at = now()
 where singleton = true
   and (remittance_address like '%441 S 48th St, Tempe%'
     or remittance_notice like '%441 S 48th St, Tempe%'
     or coalesce(email_templates, '{}'::jsonb)::text like '%441 S 48th St, Tempe%');
