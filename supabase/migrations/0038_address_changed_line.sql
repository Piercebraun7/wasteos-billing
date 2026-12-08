-- Email wording saved in Settings also gets "Our address has changed!" ahead of the mailing address.
-- Wording that already says it is left alone.
update public.app_settings
   set email_templates = replace(
         replace(email_templates::text, 'Our address has changed! Checks can be mailed to Kaizen Waste, LLC, 441', 'Checks can be mailed to Kaizen Waste, LLC, 441'),
         'Checks can be mailed to Kaizen Waste, LLC, 441', 'Our address has changed! Checks can be mailed to Kaizen Waste, LLC, 441')::jsonb
 where singleton = true and email_templates is not null;
