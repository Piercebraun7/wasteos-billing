-- Who is copied on customer emails becomes a set of rules edited in Settings:
-- for every customer email, and separately for invoices, reminders and rate
-- increase notices, a CC list and a BCC list.
--
-- The default is a blind copy (BCC) to the people who were being copied before:
-- the standing copy list and the "send to JR" address. They move from CC to
-- BCC, so customers no longer see them on the email.
alter table public.app_settings add column email_rules jsonb not null default '{}'::jsonb;

update public.app_settings
   set email_rules = jsonb_build_object('all', jsonb_build_object(
         'cc', '[]'::jsonb,
         'bcc', (select coalesce(jsonb_agg(distinct lower(e)), '[]'::jsonb)
                   from unnest(coalesce(always_cc, '{}') || case when coalesce(trim(copy_address), '') = '' then '{}'::text[] else array[trim(copy_address)] end) e
                  where e like '%_@_%'))),
       always_cc = '{}'
 where singleton;
notify pgrst, 'reload schema';
