-- Customer sign-in. A person is given a login by Pierce or JR, and sees only the
-- properties ticked for them. Everything they can reach is read-only, and they
-- never see drafts, unsent invoices, or voided invoices (rules from 0001).

create table public.portal_users (
  user_id uuid primary key,
  email text not null unique check (email = lower(email) and email like '%_@_%'),
  name text,
  last_link_sent_at timestamptz,
  last_seen_at timestamptz,
  created_at timestamptz not null default now(),
  created_by uuid default auth.uid()
);
create table public.portal_access (
  user_id uuid not null references public.portal_users (user_id) on delete cascade,
  account_id uuid not null references public.billing_accounts (id) on delete cascade,
  created_at timestamptz not null default now(),
  created_by uuid default auth.uid(),
  primary key (user_id, account_id)
);
create index portal_access_account_idx on public.portal_access (account_id);

-- A question or dispute a customer raises on an invoice. It changes nothing on the
-- invoice: it is a note for Pierce and JR to act on.
create table public.portal_messages (
  id uuid primary key default gen_random_uuid(),
  account_id uuid not null references public.billing_accounts (id) on delete cascade,
  invoice_id uuid not null references public.invoices (id),
  user_id uuid not null,
  email text not null,
  kind text not null check (kind in ('question', 'dispute')),
  message text not null check (length(trim(message)) between 1 and 2000),
  created_at timestamptz not null default now(),
  handled_at timestamptz,
  handled_by uuid
);
create index portal_messages_open_idx on public.portal_messages (created_at) where handled_at is null;

do $$
declare t text;
begin
  foreach t in array array['portal_users', 'portal_access', 'portal_messages'] loop
    execute format('alter table public.%I enable row level security', t);
    execute format('create policy billing_admin_all on public.%I for all to authenticated using (private.is_billing_admin()) with check (private.is_billing_admin())', t);
    execute format('create policy customer_read_own on public.%I for select to authenticated using (user_id = auth.uid())', t);
    execute format('revoke all on public.%I from public, anon, authenticated', t);
    execute format('grant select, insert, update, delete on public.%I to authenticated', t);
    execute format('grant all on public.%I to service_role', t);
    execute format('create trigger %I after insert or update or delete on public.%I for each row execute function private.audit_row()', t || '_audit', t);
  end loop;
end
$$;

-- The properties a signed-in customer may see: those of a customer they belong to
-- (the original rule), plus each property ticked for them.
create or replace function private.my_account_ids() returns setof uuid
language sql stable security definer
set search_path = ''
as $$
  select ba.id
  from public.billing_accounts ba
  join public.customer_users cu on cu.customer_id = ba.customer_id
  where cu.user_id = auth.uid()
  union
  select pa.account_id from public.portal_access pa where pa.user_id = auth.uid()
$$;

-- A customer raises a question or dispute on an invoice they can see.
create function public.submit_portal_message(p_invoice_id uuid, p_kind text, p_message text) returns uuid
language plpgsql security definer
set search_path = ''
as $$
declare
  v_account uuid;
  v_id uuid;
begin
  if auth.uid() is null then
    raise exception 'Sign in first.' using errcode = 'insufficient_privilege';
  end if;
  select i.account_id into v_account from public.invoices i
   where i.id = p_invoice_id and i.status in ('sent', 'partially_paid', 'paid')
     and i.account_id in (select private.my_account_ids());
  if v_account is null then
    raise exception 'Invoice not found.' using errcode = 'no_data_found';
  end if;
  if p_kind not in ('question', 'dispute') or length(trim(coalesce(p_message, ''))) not between 1 and 2000 then
    raise exception 'Write a message of up to 2,000 characters.' using errcode = 'check_violation';
  end if;
  if (select count(*) from public.portal_messages m where m.user_id = auth.uid() and m.created_at > now() - interval '1 day') >= 20 then
    raise exception 'That is a lot of messages in one day. Please call or email us instead.' using errcode = 'restrict_violation';
  end if;
  insert into public.portal_messages (account_id, invoice_id, user_id, email, kind, message)
  values (v_account, p_invoice_id, auth.uid(), lower(coalesce(auth.jwt() ->> 'email', '')), p_kind, trim(p_message))
  returning id into v_id;
  return v_id;
end
$$;
revoke all on function public.submit_portal_message(uuid, text, text) from public, anon;
grant execute on function public.submit_portal_message(uuid, text, text) to authenticated, service_role;

notify pgrst, 'reload schema';
