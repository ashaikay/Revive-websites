-- REV Leads: each lead plan's search area and weekly search are now enforced by the database.
--   Taster: one town a month (up to 25 km around it), no weekly search.
--   Starter: one country a month, no weekly search.
--   Pro and Complete Suite: up to 5 countries a month, weekly search.
-- A business with no plan on record (such as REV WEB's own) keeps everything, as before.
begin;

alter table rev_leads_private.workspace_limits
  add column max_countries integer not null default 5 check (max_countries between 1 and 5),
  add column town_only boolean not null default false,
  add column autofind_allowed boolean not null default true;

create function rev_leads_private.plan_rules(target_workspace_id uuid, out max_countries integer, out town_only boolean, out autofind_allowed boolean)
language sql stable security definer set search_path = '' as $$
  select coalesce((select l.max_countries from rev_leads_private.workspace_limits l where l.workspace_id = target_workspace_id), 5),
         coalesce((select l.town_only from rev_leads_private.workspace_limits l where l.workspace_id = target_workspace_id), false),
         coalesce((select l.autofind_allowed from rev_leads_private.workspace_limits l where l.workspace_id = target_workspace_id), true);
$$;
revoke all on function rev_leads_private.plan_rules(uuid) from public, anon, authenticated;

-- What was bought decides the rules. The biggest plan wins. Nothing lead-related bought: no change.
create function rev_leads_private.apply_plan(target_workspace_id uuid, bought text[]) returns void
language plpgsql security definer set search_path = '' as $$
declare countries integer; town boolean; weekly boolean;
begin
  if bought && array['suite', 'lead_pro'] then countries := 5; town := false; weekly := true;
  elsif bought && array['lead_generation', 'lead_trial'] then countries := 1; town := false; weekly := false;
  elsif bought && array['lead_taster'] then countries := 1; town := true; weekly := false;
  else return; end if;
  insert into rev_leads_private.workspace_limits (workspace_id, max_countries, town_only, autofind_allowed)
  values (target_workspace_id, countries, town, weekly)
  on conflict (workspace_id) do update set max_countries = excluded.max_countries, town_only = excluded.town_only,
    autofind_allowed = excluded.autofind_allowed, updated_at = now();
end;
$$;
revoke all on function rev_leads_private.apply_plan(uuid, text[]) from public, anon, authenticated;

-- Every purchase writes workspace_entitlements, so the rules follow from there and the payment code is untouched.
-- (That table and the purchases live with the payments work, so this part waits until they exist.)
create function rev_leads_private.plan_from_purchase() returns trigger
language plpgsql security definer set search_path = '' as $$
declare bought text[];
begin
  if new.purchase_id is null then return new; end if;
  begin
    execute 'select products from rev_billing_private.purchases where id = $1' into bought using new.purchase_id;
    perform rev_leads_private.apply_plan(new.workspace_id, bought);
  exception when others then
    raise warning 'REV lead plan rules not set for workspace %: %', new.workspace_id, sqlerrm; -- never block a paid account
  end;
  return new;
end;
$$;
revoke all on function rev_leads_private.plan_from_purchase() from public, anon, authenticated;

do $$
declare r record;
begin
  if to_regclass('public.workspace_entitlements') is null or to_regclass('rev_billing_private.purchases') is null then return; end if;
  execute 'create trigger workspace_entitlements_lead_plan after insert or update of purchase_id on public.workspace_entitlements
             for each row execute function rev_leads_private.plan_from_purchase()';
  -- Accounts already bought: set the rules and the lead allowance they should have had.
  for r in execute 'select e.workspace_id, p.products, (select max(c.lead_allowance) from rev_billing_private.catalogue c where c.product = any(p.products)) as leads
                      from public.workspace_entitlements e join rev_billing_private.purchases p on p.id = e.purchase_id' loop
    perform rev_leads_private.apply_plan(r.workspace_id, r.products);
    if r.leads is not null then
      update rev_leads_private.workspace_limits set monthly_leads = r.leads, updated_at = now()
       where workspace_id = r.workspace_id and monthly_leads = 100 and r.leads <> 100;
    end if;
  end loop;
end;
$$;

-- "Walsall", " walsall " and "Walsall, UK" are the same town.
create function rev_leads_private.town_key(area text) returns text
language sql immutable set search_path = '' as $$
  select pg_catalog.lower(pg_catalog.btrim(pg_catalog.regexp_replace(pg_catalog.split_part(coalesce(area, ''), ',', 1), '\s+', ' ', 'g')));
$$;
revoke all on function rev_leads_private.town_key(text) from public, anon, authenticated;

-- Places searched this month that found something. A misspelt town or an empty search does not use up the plan.
create function rev_leads_private.places_used(target_workspace_id uuid) returns table (country text, town text, area text, searched_at timestamptz)
language sql stable security definer set search_path = '' as $$
  select s.brief->>'country', rev_leads_private.town_key(s.brief->>'area'), s.brief->>'area', s.searched_at
    from rev_leads_private.searches s
   where s.workspace_id = target_workspace_id and s.kind = 'search' and s.searched_at >= rev_leads_private.month_start()
     and (coalesce(s.found, 0) > 0 or (s.status = 'running' and s.searched_at >= now() - interval '5 minutes'));
$$;
revoke all on function rev_leads_private.places_used(uuid) from public, anon, authenticated;

create function rev_leads_private.check_area(target_workspace_id uuid, target_brief jsonb) returns void
language plpgsql stable security definer set search_path = '' as $$
declare rules record; radius integer := (target_brief->>'radiusKm')::integer; wanted_country text := target_brief->>'country';
begin
  rules := rev_leads_private.plan_rules(target_workspace_id);
  if rules.town_only then
    if radius is null or radius not between 1 and 25 then raise exception 'Plan covers one town'; end if;
    if exists (select 1 from rev_leads_private.places_used(target_workspace_id) u
                where u.country is distinct from wanted_country or u.town <> rev_leads_private.town_key(target_brief->>'area')) then
      raise exception 'Plan town used';
    end if;
  end if;
  if (select count(distinct c) from (select u.country as c from rev_leads_private.places_used(target_workspace_id) u
        union select wanted_country) x) > rules.max_countries
     and not exists (select 1 from rev_leads_private.places_used(target_workspace_id) u where u.country = wanted_country) then
    raise exception 'Plan countries used';
  end if;
end;
$$;
revoke all on function rev_leads_private.check_area(uuid, jsonb) from public, anon, authenticated;

-- Same as before, plus the area check.
create or replace function public.begin_rev_lead_search(
  target_workspace_id uuid, initiating_user_id uuid, target_source text, target_brief jsonb, wanted integer, max_calls integer
) returns bigint
language plpgsql security definer set search_path = '' as $$
declare new_id bigint;
begin
  if not rev_leads_private.can_manage(target_workspace_id, initiating_user_id) then raise exception 'Lead finder unavailable'; end if;
  if wanted not between 1 and 20 or max_calls not between 0 and 10 or pg_catalog.jsonb_typeof(target_brief) <> 'object' then raise exception 'Invalid search'; end if;
  perform public.purge_rev_lead_finder_results();
  perform pg_advisory_xact_lock(pg_catalog.hashtextextended('rev_lead_finder:' || target_workspace_id::text, 0));
  perform rev_leads_private.check_area(target_workspace_id, target_brief);
  if (select count(*) from rev_leads_private.searches s
       where s.workspace_id = target_workspace_id and s.kind = 'search' and s.searched_at >= now() - interval '1 day')
     >= (rev_leads_private.limits(target_workspace_id)).daily_searches then
    raise exception 'Search limit reached';
  end if;
  if (select count(*) from rev_leads_private.searches s
       where s.workspace_id = target_workspace_id and s.kind = 'search' and s.searched_at >= now() - interval '1 minute') >= 5 then
    raise exception 'Too many searches';
  end if;
  perform rev_leads_private.check_calls(target_workspace_id, target_source, max_calls);
  -- Companies House allows 600 requests per 5 minutes per key; REV keeps well under that.
  if target_source = 'companies_house' and (select count(*) from rev_leads_private.searches s
       where s.source = 'companies_house' and s.searched_at >= now() - interval '5 minutes') >= 400 then
    raise exception 'Too many searches';
  end if;
  insert into rev_leads_private.searches (workspace_id, user_id, source, brief, wanted, reserved_calls)
  values (target_workspace_id, initiating_user_id, target_source, target_brief, wanted, max_calls)
  returning id into new_id;
  return new_id;
end;
$$;

-- Same as before, plus what the plan covers and what has been used of it.
create or replace function public.get_rev_lead_finder_allowance(target_workspace_id uuid) returns jsonb
language plpgsql stable security definer set search_path = '' as $$
declare used integer; searches integer; lim record; rules record;
begin
  if not rev_leads_private.can_manage(target_workspace_id, auth.uid()) then raise exception 'Lead finder unavailable'; end if;
  lim := rev_leads_private.limits(target_workspace_id);
  rules := rev_leads_private.plan_rules(target_workspace_id);
  select count(*) into used from public.lead_finder_results
   where workspace_id = target_workspace_id and status = 'kept' and decided_at >= rev_leads_private.month_start();
  select count(*) into searches from rev_leads_private.searches s
   where s.workspace_id = target_workspace_id and s.kind = 'search' and s.searched_at >= now() - interval '1 day';
  return pg_catalog.jsonb_build_object('used', used, 'limit', lim.monthly_leads, 'left', greatest(0, lim.monthly_leads - used),
    'searchesToday', searches, 'searchLimit', lim.daily_searches,
    'callsUsed', rev_leads_private.calls_used(target_workspace_id), 'callsLimit', lim.monthly_calls,
    'resetsOn', (rev_leads_private.month_start() at time zone 'Europe/London' + interval '1 month')::date,
    'plan', pg_catalog.jsonb_build_object('maxCountries', rules.max_countries, 'townOnly', rules.town_only, 'autoFind', rules.autofind_allowed,
      'countriesUsed', coalesce((select pg_catalog.jsonb_agg(distinct u.country) from rev_leads_private.places_used(target_workspace_id) u), '[]'::jsonb),
      'townUsed', case when rules.town_only then (select u.area from rev_leads_private.places_used(target_workspace_id) u order by u.searched_at limit 1) end));
end;
$$;

-- Weekly search: only on plans that include it, and it remembers the extra countries.
alter table public.lead_autofind add column extra_countries text[] not null default '{}'
  check (cardinality(extra_countries) <= 4 and pg_catalog.array_to_string(extra_countries, '') ~ '^([A-Z]{2})*$');

drop function public.set_rev_lead_autofind(uuid, boolean, integer, integer);
create function public.set_rev_lead_autofind(target_workspace_id uuid, turn_on boolean, run_weekday integer, run_count integer, extras text[] default '{}') returns jsonb
language plpgsql security definer set search_path = '' as $$
declare actor uuid := auth.uid(); rules record; more text[] := coalesce(extras, '{}');
begin
  if actor is null or not rev_leads_private.can_manage(target_workspace_id, actor) then raise exception 'Lead finder unavailable'; end if;
  if turn_on is null or run_weekday not between 1 and 7 or run_count not in (5, 10, 20) then raise exception 'Invalid setting'; end if;
  if cardinality(more) > 4 or exists (select 1 from unnest(more) c where c is null or c !~ '^[A-Z]{2}$') then raise exception 'Invalid setting'; end if;
  rules := rev_leads_private.plan_rules(target_workspace_id);
  if turn_on and not rules.autofind_allowed then raise exception 'Plan has no weekly search'; end if;
  if cardinality(more) > rules.max_countries - 1 then raise exception 'Plan countries used'; end if;
  if turn_on and not exists (select 1 from public.lead_briefs b where b.workspace_id = target_workspace_id) then raise exception 'Brief needed'; end if;
  insert into public.lead_autofind (workspace_id, enabled, weekday, lead_count, run_as_user_id, extra_countries)
  values (target_workspace_id, turn_on, run_weekday, run_count, actor, more)
  on conflict (workspace_id) do update set enabled = excluded.enabled, weekday = excluded.weekday, lead_count = excluded.lead_count,
    run_as_user_id = actor, extra_countries = excluded.extra_countries, updated_at = now();
  return pg_catalog.jsonb_build_object('enabled', turn_on, 'weekday', run_weekday, 'count', run_count);
end;
$$;
revoke all on function public.set_rev_lead_autofind(uuid, boolean, integer, integer, text[]) from public, anon, authenticated;
grant execute on function public.set_rev_lead_autofind(uuid, boolean, integer, integer, text[]) to authenticated, service_role;

create or replace function public.claim_rev_lead_autofind(max_rows integer default 20) returns jsonb
language plpgsql security definer set search_path = '' as $$
declare today date := (now() at time zone 'Europe/London')::date; out jsonb;
begin
  with due as (
    select a.workspace_id from public.lead_autofind a join public.lead_briefs b on b.workspace_id = a.workspace_id
     where a.enabled and a.weekday = extract(isodow from today)::int and (a.last_run_on is null or a.last_run_on < today)
       and rev_leads_private.can_manage(a.workspace_id, a.run_as_user_id)
       and (rev_leads_private.plan_rules(a.workspace_id)).autofind_allowed
     order by a.workspace_id limit greatest(1, least(coalesce(max_rows, 20), 50))
     for update of a skip locked
  ), claimed as (
    update public.lead_autofind a set last_run_on = today, last_status = 'running', last_added = null, updated_at = now()
      from due where a.workspace_id = due.workspace_id
    returning a.workspace_id, a.run_as_user_id, a.lead_count, a.extra_countries
  )
  select coalesce(pg_catalog.jsonb_agg(pg_catalog.jsonb_build_object('workspaceId', c.workspace_id, 'userId', c.run_as_user_id,
    'count', c.lead_count, 'brief', b.brief, 'extraCountries', to_jsonb(c.extra_countries))), '[]'::jsonb) into out
    from claimed c join public.lead_briefs b on b.workspace_id = c.workspace_id;
  return out;
end;
$$;

commit;
