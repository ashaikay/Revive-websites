-- REV Lead Generation.
-- A business saves a lead brief (who they sell to, where, what a good lead looks like) and asks
-- REV to find 5, 10 or 20 leads. The rev-lead-finder-search function looks them up (Companies
-- House for the UK, Google Places worldwide, or sample companies while testing), scores each
-- one 0-100 with plain reasons, and saves them here. Each is checked against the business's
-- existing contacts (duplicate) and opt-outs and held if either matches or it has closed.
-- Keep adds it to Leads (one contact + one opportunity, once). Every search is logged.
-- Limits per business (fair use): 100 kept leads a calendar month (UK time), 30 searches a day,
-- 5 a minute, 200 hand-added leads a day. Raise a business's limits in rev_leads_private.workspace_limits.
-- Paid providers have a hard monthly call cap across all businesses (rev_leads_private.provider_caps).
-- Nothing here sends, contacts or drafts anything. Separate from programme/IPS discovery.
-- Google Places rules (Maps Platform terms): only the place ID is stored. Name, phone, website,
-- address and rating are shown live and never saved (a check constraint enforces it). Fresh
-- details cost one call each and count against the allowance. Results not kept are deleted after
-- 30 days. On Keep the business types the contact details in themselves.
-- Each business also has a monthly allowance of paid provider calls (default 120, about $4).
begin;

create schema if not exists rev_leads_private;
revoke all on schema rev_leads_private from public, anon, authenticated;

-- Searches: the audit log. A row is reserved before any provider is called (so limits and the
-- provider cap hold even if the search fails) and finished with what it found.
create table rev_leads_private.searches (
  id bigint generated always as identity primary key,
  workspace_id uuid not null references public.workspaces(id) on delete cascade,
  user_id uuid not null,
  source text not null check (source in ('companies_house', 'google_places', 'sample')),
  kind text not null default 'search' check (kind in ('search', 'details')),
  brief jsonb not null,
  wanted integer not null check (wanted between 1 and 20),
  reserved_calls integer not null check (reserved_calls between 0 and 10),
  provider_calls integer,
  status text not null default 'running' check (status in ('running', 'done', 'failed')),
  error_code text check (error_code is null or error_code ~ '^[a-z_]{2,40}$'),
  found integer,
  added integer,
  searched_at timestamptz not null default now(),
  finished_at timestamptz
);
create index searches_workspace_day on rev_leads_private.searches(workspace_id, searched_at);
create index searches_source_month on rev_leads_private.searches(source, searched_at);
revoke all on rev_leads_private.searches from public, anon, authenticated, service_role;

-- Per-business limits. Defaults: 100 kept leads a month, 30 searches a day.
-- A bigger plan = a row here (no code change).
create table rev_leads_private.workspace_limits (
  workspace_id uuid primary key references public.workspaces(id) on delete cascade,
  monthly_leads integer not null default 100 check (monthly_leads between 0 and 5000),
  daily_searches integer not null default 30 check (daily_searches between 0 and 500),
  monthly_calls integer not null default 120 check (monthly_calls between 0 and 100000),
  updated_at timestamptz not null default now()
);
revoke all on rev_leads_private.workspace_limits from public, anon, authenticated, service_role;

-- Hard cap on provider calls per calendar month across all businesses. Google Places gives
-- 1,000 Enterprise text searches free a month, so the default keeps it free. 0 = switched off.
create table rev_leads_private.provider_caps (
  source text primary key check (source in ('companies_house', 'google_places', 'sample')),
  monthly_calls integer not null check (monthly_calls between 0 and 1000000),
  updated_at timestamptz not null default now()
);
insert into rev_leads_private.provider_caps (source, monthly_calls) values
  ('google_places', 1000), ('companies_house', 100000), ('sample', 100000);
revoke all on rev_leads_private.provider_caps from public, anon, authenticated, service_role;

create function rev_leads_private.limits(target_workspace_id uuid, out monthly_leads integer, out daily_searches integer,
  out monthly_calls integer)
language sql stable security definer set search_path = '' as $$
  select coalesce((select l.monthly_leads from rev_leads_private.workspace_limits l where l.workspace_id = target_workspace_id), 100),
         coalesce((select l.daily_searches from rev_leads_private.workspace_limits l where l.workspace_id = target_workspace_id), 30),
         coalesce((select l.monthly_calls from rev_leads_private.workspace_limits l where l.workspace_id = target_workspace_id), 120);
$$;
revoke all on function rev_leads_private.limits(uuid) from public, anon, authenticated;

create table public.lead_finder_results (
  id uuid primary key default gen_random_uuid(),
  workspace_id uuid not null references public.workspaces(id) on delete cascade,
  search_id bigint references rev_leads_private.searches(id) on delete set null,
  source text not null check (source in ('companies_house', 'google_places', 'sample')),
  source_ref text not null check (source_ref ~ '^[A-Za-z0-9_:-]+$' and char_length(source_ref) between 4 and 300),
  company_number text check (company_number is null or company_number ~ '^[A-Z0-9]{6,10}$'),
  company_name text check (company_name is null or char_length(company_name) between 1 and 160),
  company_status text not null check (company_status in ('active', 'temporarily_closed', 'closed')),
  address text check (address is null or char_length(address) <= 300),
  postcode text check (postcode is null or char_length(postcode) <= 12),
  country text not null check (country ~ '^[A-Z]{2}$'),
  phone text check (phone is null or phone ~ '^\+?[0-9 ()-]{6,24}$'),
  website text check (website is null or (website ~ '^https?://' and char_length(website) <= 300)),
  rating numeric(2,1) check (rating is null or rating between 0 and 5),
  review_count integer check (review_count is null or review_count >= 0),
  sic_codes text[] not null default '{}' check (cardinality(sic_codes) <= 8),
  incorporated_on date,
  source_url text not null check (source_url ~ '^https://' and char_length(source_url) <= 500),
  sector text not null check (sector ~ '^[a-z_]{2,40}$'),
  search_location text not null check (char_length(search_location) between 2 and 80),
  quality_score integer not null check (quality_score between 0 and 100),
  quality_reasons text[] not null default '{}' check (cardinality(quality_reasons) <= 8),
  checked_at timestamptz not null default now(),
  status text not null default 'new' check (status in ('new', 'held', 'kept', 'skipped')),
  hold_reason text check (hold_reason in ('already_in_leads', 'opted_out', 'not_active')),
  matched_contact_id uuid,
  contact_id uuid,
  opportunity_id uuid,
  found_by_user_id uuid not null references auth.users(id),
  decided_by_user_id uuid references auth.users(id),
  found_at timestamptz not null default now(),
  decided_at timestamptz,
  unique (workspace_id, id),
  unique (workspace_id, source, source_ref),
  check ((status = 'held') = (hold_reason is not null)),
  -- Google Places: place ID only. Nothing else Google returns may be stored.
  check (source = 'google_places' or company_name is not null),
  check (source <> 'google_places' or (company_name is null and address is null and postcode is null and phone is null
    and website is null and rating is null and review_count is null and incorporated_on is null and cardinality(sic_codes) = 0
    and company_number is null and source_ref ~ '^gp:')),
  check ((status = 'kept') = (contact_id is not null and opportunity_id is not null)),
  check ((status in ('kept', 'skipped')) = (decided_at is not null)),
  foreign key (workspace_id, contact_id) references public.contacts(workspace_id, id),
  foreign key (workspace_id, opportunity_id) references public.opportunities(workspace_id, id)
);
create index lead_finder_results_queue on public.lead_finder_results(workspace_id, status, quality_score desc);
create index lead_finder_results_kept_month on public.lead_finder_results(workspace_id, decided_at) where status = 'kept';
create index lead_finder_results_expiry on public.lead_finder_results(found_at) where status <> 'kept';

alter table public.lead_finder_results enable row level security;
revoke all on public.lead_finder_results from public, anon, authenticated;
grant select on public.lead_finder_results to authenticated;
grant all on public.lead_finder_results to service_role;
create policy rev_module_access_guard on public.lead_finder_results as restrictive for all to authenticated
  using (public.can_use_rev_module(workspace_id, 'growth')) with check (public.can_use_rev_module(workspace_id, 'growth'));
create policy lead_finder_results_managers_read on public.lead_finder_results for select to authenticated
  using (public.has_workspace_role(workspace_id, array['owner', 'admin'])
         and (status = 'kept' or found_at >= now() - interval '30 days'));

-- Found leads not kept are deleted after 30 days. Runs at the start of every search and details
-- look-up; can also be scheduled (service role): select public.purge_rev_lead_finder_results();
create function public.purge_rev_lead_finder_results() returns integer
language sql security definer set search_path = '' as $$
  with gone as (delete from public.lead_finder_results where status <> 'kept' and found_at < now() - interval '30 days' returning 1)
  select count(*)::int from gone;
$$;
revoke all on function public.purge_rev_lead_finder_results() from public, anon, authenticated;
grant execute on function public.purge_rev_lead_finder_results() to service_role;

-- The business's lead brief (one per business). Read directly; saved through save_rev_lead_brief.
create table public.lead_briefs (
  workspace_id uuid primary key references public.workspaces(id) on delete cascade,
  brief jsonb not null check (pg_catalog.jsonb_typeof(brief) = 'object' and pg_column_size(brief) <= 4000),
  updated_by_user_id uuid not null references auth.users(id),
  updated_at timestamptz not null default now()
);
alter table public.lead_briefs enable row level security;
revoke all on public.lead_briefs from public, anon, authenticated;
grant select on public.lead_briefs to authenticated;
grant all on public.lead_briefs to service_role;
create policy rev_module_access_guard on public.lead_briefs as restrictive for all to authenticated
  using (public.can_use_rev_module(workspace_id, 'growth')) with check (public.can_use_rev_module(workspace_id, 'growth'));
create policy lead_briefs_managers_read on public.lead_briefs for select to authenticated
  using (public.has_workspace_role(workspace_id, array['owner', 'admin']));

-- Same company? Compare names without case, punctuation or "ltd"/"limited" endings.
create function rev_leads_private.company_key(value text) returns text
language sql immutable set search_path = '' as $$
  select nullif(pg_catalog.regexp_replace(
    pg_catalog.regexp_replace(pg_catalog.lower(coalesce(value, '')), '[^a-z0-9 ]', ' ', 'g'),
    '(\s+(ltd|limited|plc|llp|uk|the|co|company|inc|llc|gmbh|pty))+\s*$|^\s*the\s+|\s+', '', 'g'), '');
$$;

-- Last 9 digits of a phone number, so +44 113 496 0000 and 0113 4960000 match.
create function rev_leads_private.phone_key(value text) returns text
language sql immutable set search_path = '' as $$
  select case when char_length(d) >= 7 then pg_catalog.right(d, 9) end
    from (select pg_catalog.regexp_replace(coalesce(value, ''), '[^0-9]', '', 'g') d) x;
$$;

-- Existing contact for this lead (same source record, company number, phone or name), and
-- whether that contact has opted out. Callers hold the workspace lock.
create function rev_leads_private.match_contact(target_workspace_id uuid, target_source_ref text, target_company_number text,
  target_company_name text, target_phone text)
returns table (contact_id uuid, suppressed boolean)
language sql stable security definer set search_path = '' as $$
  with matched as (
    select r.contact_id as id from public.lead_finder_results r
     where r.workspace_id = target_workspace_id and r.status = 'kept'
       and (r.source_ref = target_source_ref or (target_company_number is not null and r.company_number = target_company_number))
    union
    select o.contact_id from public.opportunities o
     where o.workspace_id = target_workspace_id
       and (o.metadata->>'source_ref' = target_source_ref or (target_company_number is not null and o.metadata->>'company_number' = target_company_number))
    union
    select c.id from public.contacts c
     where c.workspace_id = target_workspace_id
       and ((rev_leads_private.company_key(target_company_name) is not null
             and (rev_leads_private.company_key(c.company) = rev_leads_private.company_key(target_company_name)
               or rev_leads_private.company_key(c.name) = rev_leads_private.company_key(target_company_name)))
         or (rev_leads_private.phone_key(target_phone) is not null and rev_leads_private.phone_key(c.phone) = rev_leads_private.phone_key(target_phone)))
  )
  select m.id, exists (select 1 from public.contact_suppressions s where s.workspace_id = target_workspace_id and s.contact_id = m.id)
    from matched m where m.id is not null
   order by 2 desc, 1 limit 1;
$$;
revoke all on function rev_leads_private.match_contact(uuid, text, text, text, text) from public, anon, authenticated;

create function rev_leads_private.can_manage(target_workspace_id uuid, target_user_id uuid) returns boolean
language sql stable security definer set search_path = '' as $$
  select public.has_rev_module_access(target_workspace_id, target_user_id, 'growth')
     and exists (select 1 from public.workspace_members m
                  where m.workspace_id = target_workspace_id and m.user_id = target_user_id
                    and m.status = 'active' and m.role in ('owner', 'admin'));
$$;
revoke all on function rev_leads_private.can_manage(uuid, uuid) from public, anon, authenticated;

-- Working the lead list (Your leads, Customers, add, stages) needs Lead Generation or Customers
-- (CRM). Finding new leads needs Lead Generation.
create function rev_leads_private.can_work_leads(target_workspace_id uuid, target_user_id uuid) returns boolean
language sql stable security definer set search_path = '' as $$
  select (public.has_rev_module_access(target_workspace_id, target_user_id, 'growth')
          or public.has_rev_module_access(target_workspace_id, target_user_id, 'customers'))
     and exists (select 1 from public.workspace_members m
                  where m.workspace_id = target_workspace_id and m.user_id = target_user_id
                    and m.status = 'active' and m.role in ('owner', 'admin'));
$$;
revoke all on function rev_leads_private.can_work_leads(uuid, uuid) from public, anon, authenticated;

create function rev_leads_private.month_start() returns timestamptz
language sql stable set search_path = '' as $$
  select (pg_catalog.date_trunc('month', now() at time zone 'Europe/London')) at time zone 'Europe/London';
$$;

-- Paid (Google) calls this business has used this month: searches and fresh details.
create function rev_leads_private.calls_used(target_workspace_id uuid) returns integer
language sql stable security definer set search_path = '' as $$
  select coalesce(sum(coalesce(s.provider_calls, s.reserved_calls)), 0)::int from rev_leads_private.searches s
   where s.workspace_id = target_workspace_id and s.source = 'google_places' and s.searched_at >= rev_leads_private.month_start();
$$;
revoke all on function rev_leads_private.calls_used(uuid) from public, anon, authenticated;

-- Shared checks before any paid call: the business's monthly allowance and the provider's cap.
create function rev_leads_private.check_calls(target_workspace_id uuid, target_source text, max_calls integer) returns void
language plpgsql security definer set search_path = '' as $$
declare cap integer;
begin
  perform pg_advisory_xact_lock(pg_catalog.hashtextextended('rev_lead_provider:' || target_source, 0));
  if target_source = 'google_places' and rev_leads_private.calls_used(target_workspace_id) + max_calls
       > (rev_leads_private.limits(target_workspace_id)).monthly_calls then
    raise exception 'Monthly allowance reached';
  end if;
  select c.monthly_calls into cap from rev_leads_private.provider_caps c where c.source = target_source;
  if coalesce(cap, 0) < max_calls + coalesce((select sum(coalesce(s.provider_calls, s.reserved_calls)) from rev_leads_private.searches s
       where s.source = target_source and s.searched_at >= rev_leads_private.month_start()), 0) then
    raise exception 'Provider cap reached';
  end if;
end;
$$;
revoke all on function rev_leads_private.check_calls(uuid, text, integer) from public, anon, authenticated;

-- Used and left this month. Owner/admin with the Lead Generation module only.
create function public.get_rev_lead_finder_allowance(target_workspace_id uuid) returns jsonb
language plpgsql stable security definer set search_path = '' as $$
declare used integer; searches integer; lim record;
begin
  if not rev_leads_private.can_manage(target_workspace_id, auth.uid()) then raise exception 'Lead finder unavailable'; end if;
  lim := rev_leads_private.limits(target_workspace_id);
  select count(*) into used from public.lead_finder_results
   where workspace_id = target_workspace_id and status = 'kept' and decided_at >= rev_leads_private.month_start();
  select count(*) into searches from rev_leads_private.searches s
   where s.workspace_id = target_workspace_id and s.kind = 'search' and s.searched_at >= now() - interval '1 day';
  return pg_catalog.jsonb_build_object('used', used, 'limit', lim.monthly_leads, 'left', greatest(0, lim.monthly_leads - used),
    'searchesToday', searches, 'searchLimit', lim.daily_searches,
    'callsUsed', rev_leads_private.calls_used(target_workspace_id), 'callsLimit', lim.monthly_calls,
    'resetsOn', (rev_leads_private.month_start() at time zone 'Europe/London' + interval '1 month')::date);
end;
$$;
revoke all on function public.get_rev_lead_finder_allowance(uuid) from public, anon;
grant execute on function public.get_rev_lead_finder_allowance(uuid) to authenticated;

-- Save the lead brief. Shape is checked by the app and the search function; here only size and owner.
create function public.save_rev_lead_brief(target_workspace_id uuid, new_brief jsonb) returns jsonb
language plpgsql security definer set search_path = '' as $$
declare actor uuid := auth.uid();
begin
  if actor is null or not rev_leads_private.can_manage(target_workspace_id, actor) then raise exception 'Lead finder unavailable'; end if;
  if new_brief is null or pg_catalog.jsonb_typeof(new_brief) <> 'object' or pg_column_size(new_brief) > 4000 then raise exception 'Invalid brief'; end if;
  insert into public.lead_briefs (workspace_id, brief, updated_by_user_id) values (target_workspace_id, new_brief, actor)
  on conflict (workspace_id) do update set brief = excluded.brief, updated_by_user_id = actor, updated_at = now();
  return pg_catalog.jsonb_build_object('workspaceId', target_workspace_id, 'saved', true);
end;
$$;
revoke all on function public.save_rev_lead_brief(uuid, jsonb) from public, anon;
grant execute on function public.save_rev_lead_brief(uuid, jsonb) to authenticated;

-- Step 1 of a search (rev-lead-finder-search, service role): check every limit and reserve the
-- provider calls. Fair use per business (a day, a minute) and a hard monthly cap per provider.
create function public.begin_rev_lead_search(target_workspace_id uuid, initiating_user_id uuid, target_source text,
  target_brief jsonb, wanted integer, max_calls integer) returns bigint
language plpgsql security definer set search_path = '' as $$
declare new_id bigint;
begin
  if not rev_leads_private.can_manage(target_workspace_id, initiating_user_id) then raise exception 'Lead finder unavailable'; end if;
  if wanted not between 1 and 20 or max_calls not between 0 and 10 or pg_catalog.jsonb_typeof(target_brief) <> 'object' then raise exception 'Invalid search'; end if;
  perform public.purge_rev_lead_finder_results();
  perform pg_advisory_xact_lock(pg_catalog.hashtextextended('rev_lead_finder:' || target_workspace_id::text, 0));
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
revoke all on function public.begin_rev_lead_search(uuid, uuid, text, jsonb, integer, integer) from public, anon, authenticated;
grant execute on function public.begin_rev_lead_search(uuid, uuid, text, jsonb, integer, integer) to service_role;

-- Step 2: a failed search is logged with its reason and the calls it actually used.
create function public.fail_rev_lead_search(target_search_id bigint, initiating_user_id uuid, code text, calls_used integer)
returns void
language sql security definer set search_path = '' as $$
  update rev_leads_private.searches set status = 'failed', error_code = left(code, 40), provider_calls = greatest(0, least(calls_used, reserved_calls)),
         finished_at = now(), found = 0, added = 0
   where id = target_search_id and user_id = initiating_user_id and status = 'running';
$$;
revoke all on function public.fail_rev_lead_search(bigint, uuid, text, integer) from public, anon, authenticated;
grant execute on function public.fail_rev_lead_search(bigint, uuid, text, integer) to service_role;

-- Fresh details for Google leads (rev-lead-finder-search, action "details", service role).
-- Up to 10 leads at once, one paid call each, logged like a search and counted against the
-- business's allowance and the provider cap. Returns the place IDs to look up.
create function public.begin_rev_lead_details(target_workspace_id uuid, initiating_user_id uuid, result_ids uuid[]) returns jsonb
language plpgsql security definer set search_path = '' as $$
declare new_id bigint; places jsonb; n integer;
begin
  if not rev_leads_private.can_manage(target_workspace_id, initiating_user_id) then raise exception 'Lead finder unavailable'; end if;
  if result_ids is null or cardinality(result_ids) not between 1 and 10 then raise exception 'Invalid search'; end if;
  perform public.purge_rev_lead_finder_results();
  perform pg_advisory_xact_lock(pg_catalog.hashtextextended('rev_lead_finder:' || target_workspace_id::text, 0));
  select pg_catalog.jsonb_agg(pg_catalog.jsonb_build_object('resultId', r.id, 'placeId', pg_catalog.substr(r.source_ref, 4))), count(*)
    into places, n
    from public.lead_finder_results r
   where r.workspace_id = target_workspace_id and r.id = any(result_ids) and r.source = 'google_places';
  if coalesce(n, 0) = 0 then raise exception 'Lead not found'; end if;
  if (select count(*) from rev_leads_private.searches s
       where s.workspace_id = target_workspace_id and s.kind = 'details' and s.searched_at >= now() - interval '1 minute') >= 10 then
    raise exception 'Too many searches';
  end if;
  perform rev_leads_private.check_calls(target_workspace_id, 'google_places', n);
  insert into rev_leads_private.searches (workspace_id, user_id, source, kind, brief, wanted, reserved_calls)
  values (target_workspace_id, initiating_user_id, 'google_places', 'details', '{}'::jsonb, n, n)
  returning id into new_id;
  return pg_catalog.jsonb_build_object('searchId', new_id, 'places', places);
end;
$$;
revoke all on function public.begin_rev_lead_details(uuid, uuid, uuid[]) from public, anon, authenticated;
grant execute on function public.begin_rev_lead_details(uuid, uuid, uuid[]) to service_role;

create function public.finish_rev_lead_details(target_search_id bigint, initiating_user_id uuid, calls_used integer) returns void
language sql security definer set search_path = '' as $$
  update rev_leads_private.searches set status = 'done', provider_calls = greatest(0, least(calls_used, reserved_calls)),
         found = greatest(0, least(calls_used, reserved_calls)), added = 0, finished_at = now()
   where id = target_search_id and user_id = initiating_user_id and kind = 'details' and status = 'running';
$$;
revoke all on function public.finish_rev_lead_details(bigint, uuid, integer) from public, anon, authenticated;
grant execute on function public.finish_rev_lead_details(bigint, uuid, integer) to service_role;

-- Step 2: save what was found, best first, until the wanted number of new leads is reached.
-- A lead already in the queue (any status) is not added again. For Google only the place ID,
-- score and reasons are stored; the name and phone are used to check duplicates, then dropped.
create function public.save_rev_lead_finder_results(target_search_id bigint, initiating_user_id uuid, results jsonb, calls_used integer)
returns jsonb
language plpgsql security definer set search_path = '' as $$
declare
  s rev_leads_private.searches; item jsonb; n_added integer := 0; n_held integer := 0; m record; new_status text; new_reason text; inserted uuid;
  b jsonb; g boolean;
begin
  select * into s from rev_leads_private.searches where id = target_search_id and user_id = initiating_user_id and status = 'running'
     and kind = 'search' for update;
  if not found then raise exception 'Search not found'; end if;
  if not rev_leads_private.can_manage(s.workspace_id, initiating_user_id) then raise exception 'Lead finder unavailable'; end if;
  if pg_catalog.jsonb_typeof(results) <> 'array' or pg_catalog.jsonb_array_length(results) > 60 then raise exception 'Invalid results'; end if;
  perform pg_advisory_xact_lock(pg_catalog.hashtextextended('rev_lead_finder:' || s.workspace_id::text, 0));
  b := s.brief; g := s.source = 'google_places';
  for item in select x from pg_catalog.jsonb_array_elements(results) x
               order by (x->>'qualityScore')::int desc nulls last loop
    exit when n_added >= s.wanted;
    select * into m from rev_leads_private.match_contact(s.workspace_id, item->>'sourceRef', nullif(item->>'companyNumber', ''),
      item->>'companyName', nullif(item->>'phone', ''));
    new_status := 'new'; new_reason := null;
    if m.contact_id is not null and m.suppressed then new_status := 'held'; new_reason := 'opted_out';
    elsif m.contact_id is not null then new_status := 'held'; new_reason := 'already_in_leads';
    elsif item->>'companyStatus' <> 'active' then new_status := 'held'; new_reason := 'not_active';
    end if;
    insert into public.lead_finder_results (workspace_id, search_id, source, source_ref, company_number, company_name, company_status,
      address, postcode, country, phone, website, rating, review_count, sic_codes, incorporated_on, source_url, sector, search_location,
      quality_score, quality_reasons, status, hold_reason, matched_contact_id, found_by_user_id)
    values (s.workspace_id, s.id, s.source, item->>'sourceRef',
      case when g then null else nullif(item->>'companyNumber', '') end, case when g then null else item->>'companyName' end,
      item->>'companyStatus',
      case when g then null else nullif(item->>'address', '') end, case when g then null else nullif(item->>'postcode', '') end,
      coalesce(nullif(item->>'country', ''), b->>'country'),
      case when g then null else nullif(item->>'phone', '') end, case when g then null else nullif(item->>'website', '') end,
      case when g then null else (item->>'rating')::numeric end, case when g then null else (item->>'reviewCount')::int end,
      case when g then '{}' else coalesce(array(select pg_catalog.jsonb_array_elements_text(coalesce(item->'sicCodes', '[]'::jsonb))), '{}') end,
      case when g then null else (nullif(item->>'incorporatedOn', ''))::date end,
      case when g then 'https://www.google.com/maps/place/?q=place_id:' || pg_catalog.substr(item->>'sourceRef', 4) else item->>'sourceUrl' end, coalesce(b->>'sector', 'custom'),
      left(coalesce(b->>'area', '') || ', ' || coalesce(b->>'country', ''), 80),
      (item->>'qualityScore')::int,
      coalesce(array(select pg_catalog.jsonb_array_elements_text(coalesce(item->'qualityReasons', '[]'::jsonb))), '{}'),
      new_status, new_reason, m.contact_id, initiating_user_id)
    on conflict (workspace_id, source, source_ref) do nothing
    returning id into inserted;
    if inserted is not null then
      if new_status = 'held' then n_held := n_held + 1; else n_added := n_added + 1; end if;
    end if;
    inserted := null;
  end loop;
  update rev_leads_private.searches set status = 'done', provider_calls = greatest(0, least(calls_used, reserved_calls)),
         found = pg_catalog.jsonb_array_length(results), added = n_added, finished_at = now()
   where id = s.id;
  return pg_catalog.jsonb_build_object('workspaceId', s.workspace_id, 'searchId', s.id, 'found', pg_catalog.jsonb_array_length(results),
    'added', n_added, 'held', n_held);
end;
$$;
revoke all on function public.save_rev_lead_finder_results(bigint, uuid, jsonb, integer) from public, anon, authenticated;
grant execute on function public.save_rev_lead_finder_results(bigint, uuid, jsonb, integer) to service_role;

-- The activity log for owners/admins: the last 50 searches, who ran them and what came back.
create function public.list_rev_lead_activity(target_workspace_id uuid) returns jsonb
language plpgsql stable security definer set search_path = '' as $$
begin
  if not rev_leads_private.can_manage(target_workspace_id, auth.uid()) then raise exception 'Lead finder unavailable'; end if;
  return coalesce((select pg_catalog.jsonb_agg(x order by (x->>'id')::bigint desc) from (
    select pg_catalog.jsonb_build_object('id', s.id, 'at', s.searched_at, 'by', coalesce(u.email, 'Unknown'), 'source', s.source, 'kind', s.kind,
      'wanted', s.wanted, 'found', s.found, 'added', s.added, 'status', s.status, 'error', s.error_code,
      'what', pg_catalog.concat_ws(' · ', nullif(s.brief->>'keywords', ''), nullif(s.brief->>'sectorLabel', ''), nullif(s.brief->>'area', ''), nullif(s.brief->>'country', ''))) x
      from rev_leads_private.searches s left join auth.users u on u.id = s.user_id
     where s.workspace_id = target_workspace_id order by s.id desc limit 50) q), '[]'::jsonb);
end;
$$;
revoke all on function public.list_rev_lead_activity(uuid) from public, anon;
grant execute on function public.list_rev_lead_activity(uuid) to authenticated;

-- Keep, skip or bring back one lead. Owner/admin with the Lead Generation module.
-- Keep re-checks duplicates and opt-outs, counts against the monthly limit, and creates one
-- contact (prospect) and one opportunity (new commercial lead). Repeating a keep is harmless.
-- lead_details {name, phone, email, note}: what the business typed in. Required for Google
-- leads (name at least), because nothing from Google may be copied into Leads.
create function public.decide_rev_lead_finder_result(target_workspace_id uuid, target_result_id uuid, decision text,
  lead_details jsonb default null)
returns jsonb
language plpgsql security definer set search_path = '' as $$
declare
  actor uuid := auth.uid(); r public.lead_finder_results; m record; used integer; new_contact uuid; new_opportunity uuid;
  d jsonb := coalesce(lead_details, '{}'::jsonb); n text; ph text; e text; note text;
begin
  if actor is null or not rev_leads_private.can_manage(target_workspace_id, actor) then raise exception 'Lead finder unavailable'; end if;
  if decision not in ('keep', 'skip', 'restore') then raise exception 'Invalid decision'; end if;
  if pg_catalog.jsonb_typeof(d) <> 'object' then raise exception 'Invalid lead'; end if;
  perform pg_advisory_xact_lock(pg_catalog.hashtextextended('rev_lead_finder:' || target_workspace_id::text, 0));
  select * into r from public.lead_finder_results where workspace_id = target_workspace_id and id = target_result_id for update;
  if not found or (r.status <> 'kept' and r.found_at < now() - interval '30 days') then raise exception 'Lead not found'; end if;

  if decision = 'keep' then
    if r.status = 'kept' then return pg_catalog.jsonb_build_object('status', 'kept', 'resultId', r.id, 'contactId', r.contact_id, 'opportunityId', r.opportunity_id); end if;
    if r.status = 'skipped' then raise exception 'Lead skipped'; end if;
    n := coalesce(nullif(pg_catalog.btrim(d->>'name'), ''), r.company_name);
    ph := coalesce(nullif(pg_catalog.btrim(d->>'phone'), ''), r.phone);
    e := nullif(pg_catalog.lower(pg_catalog.btrim(d->>'email')), '');
    note := nullif(pg_catalog.btrim(d->>'note'), '');
    if n is null then raise exception 'Business name needed'; end if;
    if char_length(n) > 160 or (note is not null and char_length(note) > 500)
       or (ph is not null and ph !~ '^\+?[0-9 ()-]{6,24}$')
       or (e is not null and (char_length(e) > 254 or e !~ '^[^\s@]+@[^\s@.]+(\.[^\s@.]+)+$')) then raise exception 'Invalid lead'; end if;
    select * into m from rev_leads_private.match_contact(target_workspace_id, r.source_ref, r.company_number, n, ph);
    if m.contact_id is null and e is not null then
      select c.id as contact_id, exists (select 1 from public.contact_suppressions x where x.workspace_id = c.workspace_id and x.contact_id = c.id) as suppressed
        into m from public.contacts c where c.workspace_id = target_workspace_id and pg_catalog.lower(c.email) = e order by 2 desc limit 1;
    end if;
    if m.contact_id is not null then
      update public.lead_finder_results set status = 'held', hold_reason = case when m.suppressed then 'opted_out' else 'already_in_leads' end,
             matched_contact_id = m.contact_id where id = r.id;
      raise exception '%', case when m.suppressed then 'Opted out' else 'Already in leads' end;
    end if;
    if r.company_status <> 'active' then raise exception 'Company not active'; end if;
    select count(*) into used from public.lead_finder_results
     where workspace_id = target_workspace_id and status = 'kept' and decided_at >= rev_leads_private.month_start();
    if used >= (rev_leads_private.limits(target_workspace_id)).monthly_leads then raise exception 'Monthly limit reached'; end if;

    insert into public.contacts (workspace_id, lifecycle, name, company, email, phone, source, next_action_at, owner_user_id)
    values (target_workspace_id, 'prospect', n, n, e, ph, 'rev_lead_finder', now() + interval '1 day', actor)
    returning id into new_contact;
    insert into public.opportunities (workspace_id, contact_id, title, description, opportunity_type, stage, source,
      attribution, created_by_type, next_action_at, metadata)
    values (target_workspace_id, new_contact, left(n || ' - new lead', 200),
      coalesce(note, 'Found with Find leads. Next step: find the right person to speak to.'),
      'commercial_lead', 'new', 'rev_prospect_discovery', 'rev_assisted', 'user', now() + interval '1 day',
      pg_catalog.jsonb_strip_nulls(pg_catalog.jsonb_build_object('company_number', r.company_number, 'source_ref', r.source_ref,
        'source_url', r.source_url, 'website', r.website, 'country', r.country, 'sector', r.sector, 'quality_score', r.quality_score,
        'found_via', 'lead_finder', 'lead_finder_source', r.source, 'lead_finder_result_id', r.id)))
    returning id into new_opportunity;
    update public.lead_finder_results set status = 'kept', hold_reason = null, contact_id = new_contact, opportunity_id = new_opportunity,
           decided_by_user_id = actor, decided_at = now() where id = r.id;
    return pg_catalog.jsonb_build_object('status', 'kept', 'resultId', r.id, 'contactId', new_contact, 'opportunityId', new_opportunity);
  end if;

  if r.status = 'kept' then raise exception 'Lead already kept'; end if;
  if decision = 'skip' then
    update public.lead_finder_results set status = 'skipped', hold_reason = null, decided_by_user_id = actor, decided_at = now() where id = r.id;
    return pg_catalog.jsonb_build_object('status', 'skipped', 'resultId', r.id);
  end if;
  -- restore: back to the queue, re-checked.
  select * into m from rev_leads_private.match_contact(target_workspace_id, r.source_ref, r.company_number, r.company_name, r.phone);
  update public.lead_finder_results set
    status = case when m.contact_id is not null or r.company_status <> 'active' then 'held' else 'new' end,
    hold_reason = case when m.contact_id is not null and m.suppressed then 'opted_out' when m.contact_id is not null then 'already_in_leads'
                       when r.company_status <> 'active' then 'not_active' end,
    matched_contact_id = m.contact_id, decided_by_user_id = null, decided_at = null
   where id = r.id returning * into r;
  return pg_catalog.jsonb_build_object('status', r.status, 'resultId', r.id, 'holdReason', r.hold_reason);
end;
$$;
revoke all on function public.decide_rev_lead_finder_result(uuid, uuid, text, jsonb) from public, anon;
grant execute on function public.decide_rev_lead_finder_result(uuid, uuid, text, jsonb) to authenticated;

-- Add a lead by hand: a person (individual customer) or a business. Owner/admin with Lead
-- Generation. Doesn't count towards the 100. Refused if the email or business is already a lead
-- or has opted out. Creates one contact (lead) and one opportunity (new commercial lead).
create function public.add_rev_lead(target_workspace_id uuid, lead_kind text, person_name text, business_name text,
  lead_email text, lead_phone text, lead_note text)
returns jsonb
language plpgsql security definer set search_path = '' as $$
declare
  actor uuid := auth.uid(); n text := nullif(pg_catalog.btrim(person_name), ''); b text := nullif(pg_catalog.btrim(business_name), '');
  e text := nullif(pg_catalog.lower(pg_catalog.btrim(lead_email)), ''); ph text := nullif(pg_catalog.btrim(lead_phone), '');
  note text := nullif(pg_catalog.btrim(lead_note), ''); existing uuid; is_suppressed boolean; new_contact uuid; new_opportunity uuid;
begin
  if actor is null or not rev_leads_private.can_work_leads(target_workspace_id, actor) then raise exception 'Lead finder unavailable'; end if;
  if lead_kind not in ('person', 'business') then raise exception 'Invalid lead'; end if;
  if lead_kind = 'business' and b is null then raise exception 'Business name needed'; end if;
  if lead_kind = 'person' and n is null then raise exception 'Name needed'; end if;
  if e is null and ph is null then raise exception 'Email or phone needed'; end if;
  if (n is not null and char_length(n) > 120) or (b is not null and char_length(b) > 160) or (note is not null and char_length(note) > 500)
     or (ph is not null and ph !~ '^\+?[0-9 ()-]{7,20}$')
     or (e is not null and (char_length(e) > 254 or e !~ '^[^\s@]+@[^\s@.]+(\.[^\s@.]+)+$')) then raise exception 'Invalid lead'; end if;
  perform pg_advisory_xact_lock(pg_catalog.hashtextextended('rev_lead_finder:' || target_workspace_id::text, 0));
  select c.id, exists (select 1 from public.contact_suppressions s where s.workspace_id = c.workspace_id and s.contact_id = c.id)
    into existing, is_suppressed
    from public.contacts c
   where c.workspace_id = target_workspace_id
     and ((e is not null and pg_catalog.lower(c.email) = e)
       or (lead_kind = 'business' and rev_leads_private.company_key(b) is not null
           and (rev_leads_private.company_key(c.company) = rev_leads_private.company_key(b) or rev_leads_private.company_key(c.name) = rev_leads_private.company_key(b))))
   order by 2 desc limit 1;
  if existing is not null then raise exception '%', case when is_suppressed then 'Opted out' else 'Already in leads' end; end if;
  if (select count(*) from public.opportunities o where o.workspace_id = target_workspace_id and o.source = 'manual_lead'
       and o.created_at >= now() - interval '1 day') >= 200 then raise exception 'Daily add limit reached'; end if;
  insert into public.contacts (workspace_id, lifecycle, name, company, email, phone, source, next_action_at, owner_user_id)
  values (target_workspace_id, 'lead', coalesce(n, b), b, e, ph, 'manual_lead', now() + interval '1 day', actor)
  returning id into new_contact;
  insert into public.opportunities (workspace_id, contact_id, title, description, opportunity_type, stage, source,
    attribution, created_by_type, next_action_at, metadata)
  values (target_workspace_id, new_contact, left(coalesce(b, n) || ' - new lead', 200), note,
    'commercial_lead', 'new', 'manual_lead', 'owner_generated', 'user', now() + interval '1 day',
    pg_catalog.jsonb_build_object('found_via', 'added_by_hand', 'lead_kind', lead_kind))
  returning id into new_opportunity;
  return pg_catalog.jsonb_build_object('status', 'added', 'contactId', new_contact, 'opportunityId', new_opportunity);
end;
$$;
revoke all on function public.add_rev_lead(uuid, text, text, text, text, text, text) from public, anon;
grant execute on function public.add_rev_lead(uuid, text, text, text, text, text, text) to authenticated;

-- Your leads: every new-business lead (found, added by hand, or from the website). which = 'open'
-- (not won or lost) or 'won' (your customers, newest win first). Includes the last call outcome.
create function public.list_rev_leads(target_workspace_id uuid, which text default 'open') returns jsonb
language plpgsql stable security definer set search_path = '' as $$
begin
  if not rev_leads_private.can_work_leads(target_workspace_id, auth.uid()) then raise exception 'Lead finder unavailable'; end if;
  if which not in ('open', 'won') then raise exception 'Invalid list'; end if;
  return coalesce((select pg_catalog.jsonb_agg(x order by coalesce(x->>'wonAt', '') desc, x->>'createdAt' desc) from (
    select pg_catalog.jsonb_build_object('opportunityId', o.id, 'title', o.title, 'stage', o.stage, 'source', o.source,
      'createdAt', o.created_at, 'nextActionAt', o.next_action_at, 'wonAt', o.won_at, 'name', c.name, 'company', c.company,
      'email', c.email, 'phone', c.phone, 'sourceUrl', o.metadata->>'source_url', 'website', o.metadata->>'website',
      'qualityScore', (o.metadata->>'quality_score')::int, 'note', o.description,
      'lastOutcome', o.metadata->>'last_outcome', 'lastOutcomeAt', o.metadata->>'last_outcome_at',
      'attempts', coalesce((o.metadata->>'no_answer_count')::int, 0),
      'kind', coalesce(o.metadata->>'lead_kind', case when c.company is null then 'person' else 'business' end)) x
      from public.opportunities o join public.contacts c on c.workspace_id = o.workspace_id and c.id = o.contact_id
     where o.workspace_id = target_workspace_id and o.opportunity_type = 'commercial_lead'
       and case when which = 'won' then o.stage = 'won' else o.stage not in ('won', 'lost') end
     order by o.won_at desc nulls last, o.created_at desc limit 300) q), '[]'::jsonb);
end;
$$;
revoke all on function public.list_rev_leads(uuid, text) from public, anon;
grant execute on function public.list_rev_leads(uuid, text) to authenticated;

-- Move a lead along: new, contacted, quote, won or lost. Sets the next step date (3 days on
-- unless given); won/lost clear it.
create function public.set_rev_lead_stage(target_workspace_id uuid, target_opportunity_id uuid, new_stage text, next_step_on date default null)
returns jsonb
language plpgsql security definer set search_path = '' as $$
declare actor uuid := auth.uid(); o public.opportunities;
begin
  if actor is null or not rev_leads_private.can_work_leads(target_workspace_id, actor) then raise exception 'Lead finder unavailable'; end if;
  if new_stage not in ('new', 'contacted', 'quote', 'won', 'lost') then raise exception 'Invalid stage'; end if;
  update public.opportunities set stage = new_stage, updated_at = now(), last_activity_at = now(),
    next_action_at = case when new_stage in ('won', 'lost') then null
                          when next_step_on is not null then (next_step_on + time '09:00') at time zone 'Europe/London'
                          else now() + interval '3 days' end,
    won_at = case when new_stage = 'won' then now() else null end,
    lost_at = case when new_stage = 'lost' then now() else null end
   where workspace_id = target_workspace_id and id = target_opportunity_id and opportunity_type = 'commercial_lead'
  returning * into o;
  if not found then raise exception 'Lead not found'; end if;
  return pg_catalog.jsonb_build_object('opportunityId', o.id, 'stage', o.stage, 'nextActionAt', o.next_action_at);
end;
$$;
revoke all on function public.set_rev_lead_stage(uuid, uuid, text, date) from public, anon;
grant execute on function public.set_rev_lead_stage(uuid, uuid, text, date) to authenticated;

commit;
