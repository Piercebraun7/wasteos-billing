-- Checks are now mailed to the Tempe address. The date of the change is kept so an
-- invoice approved before it, and not yet sent, is redrawn with the new address when sent.
alter table public.app_settings add column if not exists remittance_notice text;
alter table public.app_settings add column if not exists remittance_changed_at timestamptz;

update public.app_settings
   set remittance_address = '441 S 48th St, Tempe, AZ 85281',
       remittance_notice = 'Notice: our payment remittance address has changed. Please mail all checks to Kaizen Waste, LLC, 441 S 48th St, Tempe, AZ 85281.',
       remittance_changed_at = now(),
       email_templates = replace(coalesce(email_templates, '{}'::jsonb)::text, '3459 E Pasadena Ave, Phoenix, AZ 85018', '441 S 48th St, Tempe, AZ 85281')::jsonb
 where singleton = true;

notify pgrst, 'reload schema';
