-- The wording of customer emails can be changed in Settings. Only wording that
-- differs from the standard is stored here: { key: { subject, body } }.
alter table public.app_settings add column email_templates jsonb not null default '{}'::jsonb;
notify pgrst, 'reload schema';
