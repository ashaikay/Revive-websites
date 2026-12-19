-- REV Leads: one-tap call outcomes that set the next follow-up, and a weekly auto-find.
-- Outcomes (owner/admin with Lead Generation or Customers):
--   no_answer   try again in 2 days (a week after 4 tries in a row)
--   call_back   on the day given (default tomorrow), 9am UK time
--   interested  follow up tomorrow
--   not_for_us  lead closed as lost
-- Each outcome is kept on the lead (last 20) with who and when. Nothing is sent to anyone.
-- Auto-find: the saved brief runs once a week on the chosen day (UK time), for 5, 10 or 20 leads,
-- through the same limits, caps and audit log as a search by hand. The rev-lead-finder-search
-- function runs it when called by the scheduler with REV_LEAD_AUTOFIND_SECRET.
begin;

create function public.log_rev_lead_outcome(target_workspace_id uuid, target_opportunity_id uuid, outcome text,
  call_back_on date default null, outcome_note text default null)
returns jsonb
language plpgsql security definer set search_path = '' as $$
declare
  actor uuid := auth.uid(); o public.opportunities; tries integer; next_at timestamptz; new_stage text;
  note text := nullif(pg_catalog.btrim(outcome_note), ''); today date := (now() at time zone 'Europe/London')::date;
begin
  if actor is null or not rev_leads_private.can_work_leads(target_workspace_id, actor) then raise exception 'Lead finder unavailable'; end if;
  if outcome not in ('no_answer', 'call_back', 'interested', 'not_for_us') then raise exception 'Invalid outcome'; end if;
  if note is not null and char_length(note) > 300 then raise exception 'Invalid outcome'; end if;
  if call_back_on is not null and (outcome <> 'call_back' or call_back_on < today or call_back_on > today + 366) then raise exception 'Invalid date'; end if;
  select * into o from public.opportunities
   where workspace_id = target_workspace_id and id = target_opportunity_id and opportunity_type = 'commercial_lead' for update;
  if not found or o.stage in ('won', 'lost') then raise exception 'Lead not found'; end if;
  tries := case when outcome = 'no_answer' then coalesce((o.metadata->>'no_answer_count')::int, 0) + 1 else 0 end;
  next_at := case outcome
    when 'no_answer' then ((today + case when tries >= 4 then 7 else 2 end) + time '09:00') at time zone 'Europe/London'
    when 'call_back' then ((coalesce(call_back_on, today + 1)) + time '09:00') at time zone 'Europe/London'
    when 'interested' then ((today + 1) + time '09:00') at time zone 'Europe/London'
    else null end;
  new_stage := case when outcome = 'not_for_us' then 'lost' when o.stage = 'new' then 'contacted' else o.stage end;
  update public.opportunities set stage = new_stage, next_action_at = next_at, updated_at = now(), last_activity_at = now(),
    lost_at = case when new_stage = 'lost' then now() else lost_at end,
    metadata = coalesce(metadata, '{}'::jsonb) || pg_catalog.jsonb_build_object(
      'last_outcome', outcome, 'last_outcome_at', now(), 'no_answer_count', tries,
      'outcomes', (select coalesce(pg_catalog.jsonb_agg(e), '[]'::jsonb) from (
        select e from pg_catalog.jsonb_array_elements(
          pg_catalog.jsonb_build_array(pg_catalog.jsonb_strip_nulls(pg_catalog.jsonb_build_object('at', now(), 'outcome', outcome, 'note', note, 'by', actor)))
          || coalesce(o.metadata->'outcomes', '[]'::jsonb)) with ordinality t(e, n) where n <= 20 order by n) q))
   where id = o.id
  returning * into o;
  return pg_catalog.jsonb_build_object('opportunityId', o.id, 'stage', o.stage, 'nextActionAt', o.next_action_at, 'attempts', tries);
end;
$$;
revoke all on function public.log_rev_lead_outcome(uuid, uuid, text, date, text) from public, anon;
grant execute on function public.log_rev_lead_outcome(uuid, uuid, text, date, text) to authenticated;

-- Weekly auto-find settings, one per business. Read directly; saved through the RPC.
create table public.lead_autofind (
  workspace_id uuid primary key references public.workspaces(id) on delete cascade,
  enabled boolean not null default false,
  weekday integer not null default 1 check (weekday between 1 and 7),
  lead_count integer not null default 10 check (lead_count in (5, 10, 20)),
  run_as_user_id uuid not null references auth.users(id),
  last_run_on date,
  last_status text check (last_status is null or last_status ~ '^[a-z_]{2,40}$'),
  last_added integer,
  updated_at timestamptz not null default now()
);
alter table public.lead_autofind enable row level security;
revoke all on public.lead_autofind from public, anon, authenticated;
grant select on public.lead_autofind to authenticated;
grant all on public.lead_autofind to service_role;
create policy rev_module_access_guard on public.lead_autofind as restrictive for all to authenticated
  using (public.can_use_rev_module(workspace_id, 'growth')) with check (public.can_use_rev_module(workspace_id, 'growth'));
create policy lead_autofind_managers_read on public.lead_autofind for select to authenticated
  using (public.has_workspace_role(workspace_id, array['owner', 'admin']));

-- Turn auto-find on or off. Needs a saved brief. Runs as the person who turned it on.
create function public.set_rev_lead_autofind(target_workspace_id uuid, turn_on boolean, run_weekday integer, run_count integer)
returns jsonb
language plpgsql security definer set search_path = '' as $$
declare actor uuid := auth.uid();
begin
  if actor is null or not rev_leads_private.can_manage(target_workspace_id, actor) then raise exception 'Lead finder unavailable'; end if;
  if turn_on is null or run_weekday not between 1 and 7 or run_count not in (5, 10, 20) then raise exception 'Invalid setting'; end if;
  if turn_on and not exists (select 1 from public.lead_briefs b where b.workspace_id = target_workspace_id) then raise exception 'Brief needed'; end if;
  insert into public.lead_autofind (workspace_id, enabled, weekday, lead_count, run_as_user_id)
  values (target_workspace_id, turn_on, run_weekday, run_count, actor)
  on conflict (workspace_id) do update set enabled = excluded.enabled, weekday = excluded.weekday, lead_count = excluded.lead_count,
    run_as_user_id = actor, updated_at = now();
  return pg_catalog.jsonb_build_object('enabled', turn_on, 'weekday', run_weekday, 'count', run_count);
end;
$$;
revoke all on function public.set_rev_lead_autofind(uuid, boolean, integer, integer) from public, anon;
grant execute on function public.set_rev_lead_autofind(uuid, boolean, integer, integer) to authenticated;

-- Scheduler (service role): the auto-finds due today that haven't run yet, with their brief.
-- Each is claimed (last_run_on = today) as it is handed out, so it runs at most once a day.
create function public.claim_rev_lead_autofind(max_rows integer default 20) returns jsonb
language plpgsql security definer set search_path = '' as $$
declare today date := (now() at time zone 'Europe/London')::date; out jsonb;
begin
  with due as (
    select a.workspace_id from public.lead_autofind a join public.lead_briefs b on b.workspace_id = a.workspace_id
     where a.enabled and a.weekday = extract(isodow from today)::int and (a.last_run_on is null or a.last_run_on < today)
       and rev_leads_private.can_manage(a.workspace_id, a.run_as_user_id)
     order by a.workspace_id limit greatest(1, least(coalesce(max_rows, 20), 50))
     for update of a skip locked
  ), claimed as (
    update public.lead_autofind a set last_run_on = today, last_status = 'running', last_added = null, updated_at = now()
      from due where a.workspace_id = due.workspace_id
    returning a.workspace_id, a.run_as_user_id, a.lead_count
  )
  select coalesce(pg_catalog.jsonb_agg(pg_catalog.jsonb_build_object('workspaceId', c.workspace_id, 'userId', c.run_as_user_id,
    'count', c.lead_count, 'brief', b.brief)), '[]'::jsonb) into out
    from claimed c join public.lead_briefs b on b.workspace_id = c.workspace_id;
  return out;
end;
$$;
revoke all on function public.claim_rev_lead_autofind(integer) from public, anon, authenticated;
grant execute on function public.claim_rev_lead_autofind(integer) to service_role;

create function public.finish_rev_lead_autofind(target_workspace_id uuid, run_status text, added integer) returns void
language sql security definer set search_path = '' as $$
  update public.lead_autofind set last_status = left(run_status, 40), last_added = greatest(0, coalesce(added, 0)), updated_at = now()
   where workspace_id = target_workspace_id and last_status = 'running' and run_status ~ '^[a-z_]{2,40}$';
$$;
revoke all on function public.finish_rev_lead_autofind(uuid, text, integer) from public, anon, authenticated;
grant execute on function public.finish_rev_lead_autofind(uuid, text, integer) to service_role;

commit;
