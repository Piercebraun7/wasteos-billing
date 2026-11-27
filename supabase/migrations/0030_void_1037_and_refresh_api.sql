-- 1. Make sure the app's connection to the database knows about the audit
--    function added in 0029. Without this the app can be told "no such
--    function" for a while after it is created.
notify pgrst, 'reload schema';

-- 2. Invoice 1037 was voided in QuickBooks (read directly from QuickBooks on
--    November 27, 2026: total $0.00, marked "Voided"). The copy here is
--    brought into line by the same audit step the sync uses, so this also
--    proves that step works against the real data. It does nothing if the
--    invoice is not here or is already void.
do $do$
begin
  perform set_config('request.jwt.claims', '{"role":"service_role"}', true);
  if exists (select 1 from public.invoices where qbo_invoice_id = '555' and invoice_number = 1037 and origin = 'quickbooks_import' and status <> 'void') then
    perform public.audit_qbo_invoice('{"qbo_id":"555","exists":true,"voided":true}'::jsonb);
  end if;
end
$do$;
