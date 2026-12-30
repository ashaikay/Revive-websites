-- 11: Business page free in every plan, and Email Automation no longer sold on its own.
-- Safe to run twice, and before or after file 10. No prices, payments or saved records change.

begin;

-- The Business page is free with every plan, for accounts already bought and new ones. It is added
-- where access is read, so no stored plan, price or purchase changes. A paused account still has nothing.
create or replace function public.rev_workspace_entitled_modules(target_workspace_id uuid)
returns text[] language sql stable security definer set search_path = '' as $$
  select coalesce(
    (select case when e.status = 'active' then array(select distinct m from unnest(e.modules || array['business']) m order by 1) else array[]::text[] end
       from public.workspace_entitlements e where e.workspace_id = target_workspace_id),
    array['programme','scheduling','rev','customers','growth','business']::text[]);
$$;
revoke all on function public.rev_workspace_entitled_modules(uuid) from public, anon, authenticated;

-- Email Automation opens no email screen without a lead plan, so it is not sold on its own for now.
-- The Complete Suite still includes it.
update rev_billing_private.catalogue set on_sale = false, updated_at = now() where product = 'email_automation';

commit;

