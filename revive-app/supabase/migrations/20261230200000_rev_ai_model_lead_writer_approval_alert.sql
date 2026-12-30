begin;
-- 1. OpenAI closes gpt-4.1-mini on 14 January 2027. Job documents move to gpt-6-luna; old records keep their old name.
alter table public.scheduling_job_document_analyses drop constraint scheduling_job_document_analyses_model_check;
alter table public.scheduling_job_document_analyses add constraint scheduling_job_document_analyses_model_check
 check (model in ('gpt-4.1-mini-2025-04-14', 'gpt-6-luna'));
do $$
declare body text;
begin
 select pg_catalog.pg_get_functiondef(p.oid) into strict body from pg_catalog.pg_proc p join pg_catalog.pg_namespace n on n.oid = p.pronamespace
  where n.nspname = 'public' and p.proname = 'claim_rev_scheduling_job_document_analysis';
 if body not like '%gpt-4.1-mini-2025-04-14%' then raise exception 'Unexpected analysis function'; end if;
 execute pg_catalog.replace(body, 'gpt-4.1-mini-2025-04-14', 'gpt-6-luna');
end $$;

-- 2. AI help for one lead: a call brief and a first email. It only suggests; a person saves and approves as before.
create table rev_leads_private.ai_writes (
 id bigint generated always as identity primary key,
 workspace_id uuid not null references public.workspaces(id) on delete cascade,
 opportunity_id uuid not null,
 user_id uuid not null,
 created_at timestamptz not null default now()
);
create index ai_writes_day on rev_leads_private.ai_writes(workspace_id, created_at desc);
alter table rev_leads_private.ai_writes enable row level security;
revoke all on rev_leads_private.ai_writes from public, anon, authenticated;

/** Checks the person and the daily limit, counts the use, and returns only what the writer needs. No contact details. */
create function public.claim_rev_lead_ai_write(target_workspace_id uuid, initiating_user_id uuid, target_opportunity_id uuid) returns jsonb
language plpgsql security definer set search_path='' as $$
declare o public.opportunities; l rev_leads_private.lead_sales; p public.business_profiles;
begin
 if not rev_leads_private.can_work_leads(target_workspace_id, initiating_user_id) or not rev_leads_private.pipeline_on(target_workspace_id) then raise exception 'Sales unavailable'; end if;
 select * into o from public.opportunities x where x.workspace_id = target_workspace_id and x.id = target_opportunity_id and x.opportunity_type = 'commercial_lead';
 if not found then raise exception 'Lead not found'; end if;
 if exists (select 1 from public.contact_suppressions s where s.workspace_id = target_workspace_id and s.contact_id = o.contact_id) then raise exception 'On do-not-contact list'; end if;
 perform pg_catalog.pg_advisory_xact_lock(pg_catalog.hashtextextended('lead-ai:' || target_workspace_id::text, 0));
 if (select count(*) from rev_leads_private.ai_writes w where w.workspace_id = target_workspace_id and w.created_at > now() - interval '24 hours') >= 30 then raise exception 'Daily limit reached'; end if;
 insert into rev_leads_private.ai_writes(workspace_id, opportunity_id, user_id) values (target_workspace_id, o.id, initiating_user_id);
 select * into l from rev_leads_private.lead_sales x where x.workspace_id = target_workspace_id and x.opportunity_id = o.id;
 select * into p from public.business_profiles x where x.workspace_id = target_workspace_id;
 return pg_catalog.jsonb_build_object(
  'lead', pg_catalog.jsonb_build_object('business', (select coalesce(c.company, c.name) from public.contacts c where c.workspace_id = target_workspace_id and c.id = o.contact_id),
   'website', o.metadata->>'website', 'industry', l.industry, 'location', l.location, 'observation', l.observation, 'improvement', l.improvement, 'package', l.package),
  'seller', pg_catalog.jsonb_build_object('name', coalesce(p.business_name, (select w.name from public.workspaces w where w.id = target_workspace_id)), 'description', p.description,
   'serviceAreas', p.service_areas, 'tone', p.tone, 'neverSay', p.never_say, 'signature', p.email_signature,
   'services', coalesce((select pg_catalog.jsonb_agg(pg_catalog.jsonb_build_object('name', s.name, 'description', s.description, 'price', s.price_information) order by s.name)
     from public.business_services s where s.workspace_id = target_workspace_id and s.active), '[]'::jsonb)));
end $$;
revoke all on function public.claim_rev_lead_ai_write(uuid, uuid, uuid) from public, anon, authenticated;
grant execute on function public.claim_rev_lead_ai_write(uuid, uuid, uuid) to service_role;

-- 3. One Telegram message each working morning listing the emails waiting for approval.
-- It goes to REV's own Telegram chat, so a business is only ever added here by hand. A customer's leads must never be.
create table rev_leads_private.approval_alerts (
 workspace_id uuid primary key references public.workspaces(id) on delete cascade,
 enabled boolean not null default false,
 last_sent_on date
);
alter table rev_leads_private.approval_alerts enable row level security;
revoke all on rev_leads_private.approval_alerts from public, anon, authenticated;

create function public.claim_rev_approval_alerts() returns jsonb
language plpgsql security definer set search_path='' as $$
declare a record; out jsonb := '[]'::jsonb; here timestamp := now() at time zone 'Europe/London'; total integer; names jsonb;
begin
 if extract(hour from here) not between 8 and 16 or rev_email_private.is_quiet_day('Europe/London') then return out; end if;
 for a in select x.workspace_id, w.name from rev_leads_private.approval_alerts x join public.workspaces w on w.id = x.workspace_id and w.status = 'active'
   where x.enabled and x.last_sent_on is distinct from here::date for update of x skip locked loop
  with waiting as (
   select coalesce(c.company, c.name) as business, l.updated_at
   from rev_leads_private.lead_sales l join public.opportunities o on o.workspace_id = l.workspace_id and o.id = l.opportunity_id
    join public.contacts c on c.workspace_id = o.workspace_id and c.id = o.contact_id
   where l.workspace_id = a.workspace_id and l.approval = 'not_approved' and l.email_body is not null and not l.on_hold
    and rev_leads_private.sales_stage(a.workspace_id, o, l.stage) in ('proposal_drafted', 'awaiting_approval'))
  select count(*), (select coalesce(pg_catalog.jsonb_agg(t.business), '[]'::jsonb) from (select business from waiting order by updated_at limit 10) t) into total, names from waiting;
  if total > 0 then
   update rev_leads_private.approval_alerts x set last_sent_on = here::date where x.workspace_id = a.workspace_id;
   out := out || pg_catalog.jsonb_build_object('workspaceId', a.workspace_id, 'workspace', a.name, 'total', total, 'names', names);
  end if;
 end loop;
 return out;
end $$;
/** Telegram definitely said no, so today's message may be tried again. */
create function public.release_rev_approval_alert(target_workspace_id uuid) returns void
language sql security definer set search_path='' as $$ update rev_leads_private.approval_alerts set last_sent_on = null where workspace_id = target_workspace_id $$;
revoke all on function public.claim_rev_approval_alerts() from public, anon, authenticated;
revoke all on function public.release_rev_approval_alert(uuid) from public, anon, authenticated;
grant execute on function public.claim_rev_approval_alerts() to service_role;
grant execute on function public.release_rev_approval_alert(uuid) to service_role;
commit;
notify pgrst, 'reload schema';
