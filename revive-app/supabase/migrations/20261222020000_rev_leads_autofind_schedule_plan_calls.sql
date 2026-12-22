-- REV Leads: (1) the weekly auto-find can prove itself with a secret kept only in the database vault,
-- so nothing has to be copied into function settings; (2) each business's Google allowance follows its plan.
-- The hourly schedule itself (pg_cron + pg_net) is set up by the go-live SQL, not here.
begin;

-- (1) The scheduler sends the vault secret 'rev_lead_autofind_secret'; the search function checks it here.
create function public.verify_rev_lead_autofind_secret(candidate text) returns boolean
language sql stable security definer set search_path = '' as $$
  select candidate is not null and pg_catalog.length(candidate) between 32 and 200 and exists (
    select 1 from vault.decrypted_secrets s where s.name = 'rev_lead_autofind_secret' and s.decrypted_secret = candidate);
$$;
revoke all on function public.verify_rev_lead_autofind_secret(text) from public, anon, authenticated;
grant execute on function public.verify_rev_lead_autofind_secret(text) to service_role;

-- (2) Google calls a month follow the plan's lead allowance: 1.2 calls per lead, at least 60
-- (Taster 30 leads = 60, Starter 100 = 120, Pro 300 = 360). A search uses 1 to 4 calls and usually
-- brings back far more than it keeps, so this leaves room. A hand-set allowance (support raising
-- monthly_calls on its own, or inserting a value other than the old default 120) is kept.
create function rev_leads_private.calls_for_plan() returns trigger
language plpgsql set search_path = '' as $$
begin
  if tg_op = 'INSERT' or new.monthly_leads is distinct from old.monthly_leads then
    if (tg_op = 'INSERT' and new.monthly_calls = 120) or (tg_op = 'UPDATE' and new.monthly_calls is not distinct from old.monthly_calls) then
      new.monthly_calls := least(100000, greatest(60, pg_catalog.ceil(new.monthly_leads * 1.2)::integer));
    end if;
  end if;
  return new;
end;
$$;
revoke all on function rev_leads_private.calls_for_plan() from public, anon, authenticated;

create trigger workspace_limits_calls_for_plan before insert or update of monthly_leads on rev_leads_private.workspace_limits
  for each row execute function rev_leads_private.calls_for_plan();

-- Businesses already on a plan: bring their allowance into line (only where it is still the old default).
update rev_leads_private.workspace_limits
   set monthly_calls = least(100000, greatest(60, pg_catalog.ceil(monthly_leads * 1.2)::integer)), updated_at = now()
 where monthly_calls = 120;

commit;
