-- Every QuickBooks audit leaves its report in the database's own log as well
-- as on the QuickBooks page, so a run can be confirmed after the fact from
-- outside the app. Nothing is stored in a table and nothing is changed.
create function public.log_audit_report(p_note text) returns void
language plpgsql security definer
set search_path = ''
as $$
begin
  if not private.is_billing_admin() then
    raise exception 'Only a billing admin can record an audit report.' using errcode = 'insufficient_privilege';
  end if;
  raise log 'qbo-audit-report: %', left(coalesce(p_note, ''), 6000);
end
$$;
revoke all on function public.log_audit_report(text) from public, anon;
grant execute on function public.log_audit_report(text) to authenticated, service_role;
notify pgrst, 'reload schema';
