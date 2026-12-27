-- REV sales stages, checks, proposal drafts, owner approval, and a safe lead import.
-- Off for every business until a row exists in rev_leads_private.pipeline_settings, so a business
-- without one (Family Legacy, say) keeps its leads, follow-ups and campaigns exactly as they are.
-- Nothing here sends anything. Imported leads can't be put on emails until the owner approves them.
begin;

create table if not exists rev_leads_private.pipeline_settings (
 workspace_id uuid primary key references public.workspaces(id) on delete cascade,
 import_on boolean not null default false,
 daily_limit integer not null default 20 check (daily_limit between 1 and 100),
 created_at timestamptz not null default now()
);
-- The ChatGPT key opens one business only.
create unique index if not exists pipeline_settings_one_import on rev_leads_private.pipeline_settings (import_on) where import_on;

create table if not exists rev_leads_private.lead_sales (
 workspace_id uuid not null,
 opportunity_id uuid not null,
 stage text not null default 'new_lead' check (stage in ('new_lead','verification_required','qualified','proposal_drafted','awaiting_approval','approved_for_outreach',
  'contacted','response_received','consultation_booked','quotation_sent','deposit_received','customer_won','customer_lost')),
 needs_approval boolean not null default false,
 on_hold boolean not null default false,
 industry text check (char_length(industry) between 1 and 80),
 location text check (char_length(location) between 1 and 120),
 corporate_status text not null default 'not_checked' check (corporate_status in ('not_checked','company','not_company')),
 website_status text not null default 'not_checked' check (website_status in ('not_checked','works','needs_work','not_found')),
 phone_status text not null default 'not_checked' check (phone_status in ('not_checked','clear','listed')),
 observation text check (char_length(observation) between 1 and 500),
 improvement text check (char_length(improvement) between 1 and 500),
 package text check (char_length(package) between 1 and 80),
 assigned_to text check (char_length(assigned_to) between 1 and 80),
 source_url text check (char_length(source_url) <= 500 and source_url ~* '^https?://[^\s]+$'),
 research_date date,
 research_report text check (char_length(research_report) between 1 and 8000),
 email_subject text check (char_length(email_subject) between 1 and 150),
 email_body text check (char_length(email_body) between 1 and 5000),
 approval text not null default 'not_approved' check (approval in ('not_approved','approved')),
 approved_email text, approved_at timestamptz, approved_by_user_id uuid references auth.users(id) on delete set null,
 version bigint not null default 1,
 updated_at timestamptz not null default now(),
 primary key (workspace_id, opportunity_id),
 foreign key (workspace_id, opportunity_id) references public.opportunities(workspace_id, id) on delete cascade
);

create table if not exists rev_leads_private.lead_imports (
 id uuid primary key default gen_random_uuid(),
 workspace_id uuid not null references public.workspaces(id) on delete cascade,
 batch_id text not null, preview boolean not null, channel text not null check (channel in ('api','app')),
 actor_user_id uuid references auth.users(id) on delete set null,
 payload_hash text not null, result jsonb not null, added integer not null default 0,
 created_at timestamptz not null default now()
);
create unique index if not exists lead_imports_batch on rev_leads_private.lead_imports (workspace_id, batch_id) where not preview;
create index if not exists lead_imports_recent on rev_leads_private.lead_imports (workspace_id, created_at desc);
alter table rev_leads_private.pipeline_settings enable row level security;
alter table rev_leads_private.lead_sales enable row level security;
alter table rev_leads_private.lead_imports enable row level security;
revoke all on rev_leads_private.pipeline_settings, rev_leads_private.lead_sales, rev_leads_private.lead_imports from public, anon, authenticated;

create or replace function rev_leads_private.pipeline_on(ws uuid) returns boolean
language sql stable security definer set search_path='' as $$ select exists (select 1 from rev_leads_private.pipeline_settings p where p.workspace_id = ws) $$;

-- The 14 stages sit on top of the lead's own stage, which the rest of REV keeps using.
create or replace function rev_leads_private.base_stage(s text) returns text language sql immutable set search_path='' as $$
 select case s when 'new_lead' then 'new' when 'verification_required' then 'new' when 'qualified' then 'qualified' when 'proposal_drafted' then 'qualified'
  when 'awaiting_approval' then 'qualified' when 'approved_for_outreach' then 'qualified' when 'contacted' then 'contacted' when 'response_received' then 'conversation'
  when 'consultation_booked' then 'appointment' when 'quotation_sent' then 'quote' when 'deposit_received' then 'quote' when 'customer_won' then 'won' when 'customer_lost' then 'lost' end $$;

-- What to show. If a call, a reply or a win moved the lead since, that wins over the stored stage.
create or replace function rev_leads_private.sales_stage(ws uuid, o public.opportunities, stored text) returns text
language sql stable security definer set search_path='' as $$
 select case when exists (select 1 from public.contact_suppressions s where s.workspace_id = ws and s.contact_id = o.contact_id and coalesce(s.source, 'link') <> 'bounce') then 'do_not_contact'
  when stored is not null and rev_leads_private.base_stage(stored) = o.stage then stored
  else case o.stage when 'qualified' then 'qualified' when 'contacted' then 'contacted' when 'follow_up' then 'contacted' when 'dormant' then 'contacted' when 'conversation' then 'response_received'
   when 'appointment' then 'consultation_booked' when 'quote' then 'quotation_sent' when 'won' then 'customer_won' when 'lost' then 'customer_lost' else 'new_lead' end end $$;

-- True when this lead still needs the owner's yes before any email. Changing the address asks again.
create or replace function rev_leads_private.awaiting_ok(ws uuid, target_opportunity_id uuid) returns boolean
language sql stable security definer set search_path='' as $$
 select exists (select 1 from rev_leads_private.lead_sales l join public.opportunities o on o.workspace_id = l.workspace_id and o.id = l.opportunity_id
   join public.contacts c on c.workspace_id = o.workspace_id and c.id = o.contact_id
  where l.workspace_id = ws and l.opportunity_id = target_opportunity_id and rev_leads_private.pipeline_on(ws)
   and (l.on_hold or (l.needs_approval and (l.approval <> 'approved' or l.approved_email is distinct from pg_catalog.lower(pg_catalog.btrim(c.email)))))) $$;

-- Every way onto an email list: a lead without approval is left out. Same functions as before with one more check.
create or replace function public.enrol_rev_email_sequence(target_workspace_id uuid, initiating_user_id uuid, target_request_id uuid,
 target_sequence_id uuid, target_opportunity_ids uuid[])
returns jsonb language plpgsql security definer set search_path='' as $$
declare inp jsonb; prior jsonb; oid uuid; opp public.opportunities; c public.contacts; skipped jsonb := '[]'::jsonb; n int := 0; res jsonb;
begin
 if target_workspace_id is null or initiating_user_id is null or target_request_id is null or target_sequence_id is null
  or target_opportunity_ids is null or pg_catalog.cardinality(target_opportunity_ids) not between 1 and 100 then raise exception 'Valid enrolment required'; end if;
 if not exists (select 1 from public.workspace_members m where m.workspace_id = target_workspace_id and m.user_id = initiating_user_id and m.status = 'active')
  or not public.has_rev_module_access(target_workspace_id, initiating_user_id, 'growth') then raise exception 'Growth access required'; end if;
 inp = pg_catalog.jsonb_build_object('sequence', target_sequence_id, 'ids', pg_catalog.to_jsonb(target_opportunity_ids));
 prior = rev_email_private.replay(target_request_id, target_workspace_id, initiating_user_id, 'enrol', inp);
 if prior is not null then return prior; end if;
 if not exists (select 1 from public.email_sequences s where s.workspace_id = target_workspace_id and s.id = target_sequence_id and s.active) then raise exception 'Sequence unavailable'; end if;
 foreach oid in array target_opportunity_ids loop
  select * into opp from public.opportunities o where o.workspace_id = target_workspace_id and o.id = oid;
  if not found then skipped = skipped || pg_catalog.jsonb_build_object('opportunityId', oid, 'reason', 'not_found'); continue; end if;
  select * into c from public.contacts k where k.workspace_id = target_workspace_id and k.id = opp.contact_id;
  if c.email is null or c.email !~* '^[^@\s]+@[^@\s]+\.[^@\s]+$' then skipped = skipped || pg_catalog.jsonb_build_object('opportunityId', oid, 'reason', 'no_email'); continue; end if;
  if exists (select 1 from public.contact_suppressions x where x.workspace_id = target_workspace_id and x.contact_id = c.id) then skipped = skipped || pg_catalog.jsonb_build_object('opportunityId', oid, 'reason', 'suppressed'); continue; end if;
  if coalesce(opp.metadata->>'company_number', '') = '' and coalesce(opp.metadata->>'is_company', '') <> 'true' then skipped = skipped || pg_catalog.jsonb_build_object('opportunityId', oid, 'reason', 'not_company'); continue; end if;
  if rev_leads_private.awaiting_ok(target_workspace_id, oid) then skipped = skipped || pg_catalog.jsonb_build_object('opportunityId', oid, 'reason', 'not_approved'); continue; end if;
  if exists (select 1 from public.email_sequence_enrolments e where e.workspace_id = target_workspace_id and e.contact_id = c.id and e.status = 'active') then skipped = skipped || pg_catalog.jsonb_build_object('opportunityId', oid, 'reason', 'already_enrolled'); continue; end if;
  insert into public.email_sequence_enrolments(workspace_id, sequence_id, opportunity_id, contact_id, email, next_send_at, enrolled_by_user_id)
   values (target_workspace_id, target_sequence_id, oid, c.id, pg_catalog.lower(pg_catalog.btrim(c.email)), now(), initiating_user_id);
  n = n + 1;
 end loop;
 res = pg_catalog.jsonb_build_object('enrolled', n, 'skipped', skipped);
 insert into public.audit_log(workspace_id, actor_user_id, actor_type, action, resource_type, resource_id, metadata)
  values (target_workspace_id, initiating_user_id, 'user', 'email.sequence.enrolled', 'email_sequence', target_sequence_id, pg_catalog.jsonb_build_object('enrolled', n));
 insert into rev_email_private.request_log values (target_request_id, target_workspace_id, initiating_user_id, 'enrol', inp, res);
 return res;
end $$;

create or replace function rev_email_private.campaign_people(ws uuid, audience jsonb)
returns table(contact_id uuid, opportunity_id uuid, email text, contact_name text, company text, opener text, reason text)
language plpgsql stable security definer set search_path='' as $$
begin
 return query select a.contact_id, a.opportunity_id, a.email, a.contact_name, a.company, a.opener,
  case when a.reason is null and exists (select 1 from public.opportunities o where o.workspace_id = ws and o.id = a.opportunity_id and o.stage = 'lost')
    and not rev_email_private.is_customer(ws, a.contact_id) then 'closed'
   when a.reason is null and rev_leads_private.awaiting_ok(ws, a.opportunity_id) and not rev_email_private.is_customer(ws, a.contact_id) then 'not_company'
   else a.reason end
  from rev_email_private.campaign_audience(ws, audience) a;
end $$;

-- Approval taken back, a hold, or a new address: emails already lined up stop too.
create or replace function rev_leads_private.stop_unapproved(ws uuid, target_opportunity_id uuid) returns void
language plpgsql security definer set search_path='' as $$
begin
 if not rev_leads_private.awaiting_ok(ws, target_opportunity_id) then return; end if;
 update public.email_sequence_enrolments e set status = 'stopped', ended_at = now(), next_send_at = null, version = e.version + 1
  where e.workspace_id = ws and e.opportunity_id = target_opportunity_id and e.status = 'active';
 update public.email_campaign_recipients r set status = 'skipped', skip_reason = 'closed', finished_at = now()
  where r.workspace_id = ws and r.opportunity_id = target_opportunity_id and r.status = 'queued' and not r.is_test;
end $$;
create or replace function rev_leads_private.sales_changed() returns trigger language plpgsql security definer set search_path='' as $$
begin perform rev_leads_private.stop_unapproved(new.workspace_id, new.opportunity_id); return null; end $$;
drop trigger if exists lead_sales_stops_emails on rev_leads_private.lead_sales;
create trigger lead_sales_stops_emails after insert or update on rev_leads_private.lead_sales for each row execute function rev_leads_private.sales_changed();
create or replace function rev_leads_private.sales_email_changed() returns trigger language plpgsql security definer set search_path='' as $$
declare k uuid;
begin
 for k in select l.opportunity_id from rev_leads_private.lead_sales l join public.opportunities o on o.workspace_id = l.workspace_id and o.id = l.opportunity_id
  where l.workspace_id = new.workspace_id and o.contact_id = new.id loop
  perform rev_leads_private.stop_unapproved(new.workspace_id, k);
 end loop;
 return null;
end $$;
drop trigger if exists contact_email_needs_new_ok on public.contacts;
create trigger contact_email_needs_new_ok after update of email on public.contacts for each row when (new.email is distinct from old.email)
 execute function rev_leads_private.sales_email_changed();

create or replace function rev_leads_private.is_owner(ws uuid, person uuid) returns boolean
language sql stable security definer set search_path='' as $$
 select exists (select 1 from public.workspace_members m where m.workspace_id = ws and m.user_id = person and m.status = 'active' and m.role = 'owner') $$;

create or replace function rev_leads_private.need_sales(ws uuid) returns uuid
language plpgsql stable security definer set search_path='' as $$
declare actor uuid := auth.uid();
begin
 if actor is null or ws is null or not rev_leads_private.can_work_leads(ws, actor) or not rev_leads_private.pipeline_on(ws) then raise exception 'Sales unavailable'; end if;
 return actor;
end $$;

create or replace function rev_leads_private.sales_row(ws uuid, target_opportunity_id uuid) returns rev_leads_private.lead_sales
language plpgsql security definer set search_path='' as $$
declare o public.opportunities; l rev_leads_private.lead_sales;
begin
 select * into o from public.opportunities x where x.workspace_id = ws and x.id = target_opportunity_id and x.opportunity_type = 'commercial_lead' for update;
 if not found then raise exception 'Lead not found'; end if;
 insert into rev_leads_private.lead_sales(workspace_id, opportunity_id, stage) values (ws, o.id, case when rev_leads_private.sales_stage(ws, o, null) = 'do_not_contact' then 'customer_lost' else rev_leads_private.sales_stage(ws, o, null) end)
  on conflict do nothing;
 select * into l from rev_leads_private.lead_sales x where x.workspace_id = ws and x.opportunity_id = o.id for update;
 return l;
end $$;

create or replace function rev_leads_private.sales_log(ws uuid, actor uuid, target_opportunity_id uuid, what jsonb) returns void
language sql security definer set search_path='' as $$
 insert into public.audit_log(workspace_id, actor_user_id, actor_type, action, resource_type, resource_id, metadata)
 values (ws, actor, case when actor is null then 'system' else 'user' end, 'lead.sales', 'opportunity', target_opportunity_id, what) $$;

-- One page of the pipeline, with counts for the filters.
create or replace function public.list_rev_sales(target_workspace_id uuid, stage_filter text default null, industry_filter text default null,
 search text default null, page_offset integer default 0, target_opportunity_id uuid default null) returns jsonb
language plpgsql stable security definer set search_path='' as $$
declare q text := nullif(pg_catalog.lower(pg_catalog.btrim(search)), ''); digits text; res jsonb;
begin
 if auth.uid() is null or not rev_leads_private.can_work_leads(target_workspace_id, auth.uid()) then raise exception 'Lead finder unavailable'; end if;
 if not rev_leads_private.pipeline_on(target_workspace_id) then return pg_catalog.jsonb_build_object('enabled', false); end if;
 if char_length(q) > 100 or page_offset < 0 or page_offset is null then raise exception 'Invalid list'; end if;
 digits := nullif(pg_catalog.regexp_replace(coalesce(q, ''), '[^0-9]', '', 'g'), '');
 with base as (
  select o.id, o.created_at, o.next_action_at, o.estimated_value, o.metadata, o.description, o.contact_id, c.name, c.company, c.email, c.phone, l,
   rev_leads_private.sales_stage(target_workspace_id, o, l.stage) st, coalesce(l.industry, nullif(pg_catalog.replace(o.metadata->>'sector', '_', ' '), '')) ind
  from public.opportunities o join public.contacts c on c.workspace_id = o.workspace_id and c.id = o.contact_id
  left join rev_leads_private.lead_sales l on l.workspace_id = o.workspace_id and l.opportunity_id = o.id
  where o.workspace_id = target_workspace_id and o.opportunity_type = 'commercial_lead'
 ), hit as (
  select * from base b where (target_opportunity_id is null or b.id = target_opportunity_id)
   and (stage_filter is null or b.st = stage_filter) and (industry_filter is null or b.ind = industry_filter)
   and (q is null or pg_catalog.strpos(pg_catalog.lower(pg_catalog.concat_ws(' ', b.company, b.name, b.email, b.metadata->>'website', (b.l).location)), q) > 0
    or (char_length(digits) >= 4 and pg_catalog.strpos(pg_catalog.regexp_replace(coalesce(b.phone, ''), '[^0-9]', '', 'g'), digits) > 0))
 )
 select pg_catalog.jsonb_build_object('enabled', true, 'canApprove', rev_leads_private.is_owner(target_workspace_id, auth.uid()),
  'total', (select count(*) from hit),
  'stages', coalesce((select pg_catalog.jsonb_object_agg(s.st, s.n) from (select b.st, count(*) n from base b group by 1) s), '{}'::jsonb),
  'industries', coalesce((select pg_catalog.jsonb_agg(i.ind order by i.ind) from (select distinct b.ind from base b where b.ind is not null) i), '[]'::jsonb),
  'leads', coalesce((select pg_catalog.jsonb_agg(p.j order by p.rn) from (
    select pg_catalog.row_number() over (order by h.created_at desc, h.id) rn, pg_catalog.jsonb_build_object('opportunityId', h.id, 'version', coalesce((h.l).version, 0), 'stage', h.st,
     'business', coalesce(h.company, h.name), 'contactPerson', case when h.name is distinct from h.company then h.name end, 'email', h.email, 'phone', h.phone,
     'website', h.metadata->>'website', 'industry', h.ind, 'location', (h.l).location, 'companyNumber', h.metadata->>'company_number',
     'corporateStatus', rev_leads_private.corporate((h.l).corporate_status, h.metadata), 'websiteStatus', coalesce((h.l).website_status, 'not_checked'), 'phoneStatus', coalesce((h.l).phone_status, 'not_checked'),
     'emailRule', case rev_leads_private.corporate((h.l).corporate_status, h.metadata) when 'company' then 'allowed_with_opt_out' when 'not_company' then 'consent_needed' else 'not_checked' end,
     'observation', (h.l).observation, 'improvement', (h.l).improvement, 'package', (h.l).package, 'value', h.estimated_value, 'assignedTo', (h.l).assigned_to,
     'sourceUrl', coalesce((h.l).source_url, h.metadata->>'source_url'), 'researchDate', (h.l).research_date, 'researchReport', (h.l).research_report,
     'emailSubject', (h.l).email_subject, 'emailBody', (h.l).email_body, 'needsApproval', coalesce((h.l).needs_approval, false), 'onHold', coalesce((h.l).on_hold, false),
     'approved', coalesce((h.l).approval, '') = 'approved' and (h.l).approved_email is not distinct from pg_catalog.lower(pg_catalog.btrim(h.email)), 'approvedAt', (h.l).approved_at,
     'followUpOn', (h.next_action_at at time zone 'Europe/London')::date, 'note', h.description, 'opener', h.metadata->>'opener', 'createdAt', h.created_at) j
    from hit h order by h.created_at desc, h.id offset page_offset limit 25) p), '[]'::jsonb)) into res;
 return res;
end $$;

-- A tick for "Limited company" made on the lead itself counts as checked.
create or replace function rev_leads_private.corporate(stored text, metadata jsonb) returns text language sql immutable set search_path='' as $$
 select case when coalesce(stored, 'not_checked') <> 'not_checked' then stored when metadata->>'is_company' = 'true' then 'company' else 'not_checked' end $$;

-- Save the checks, research and proposal draft. Changing what was approved takes the approval away.
create or replace function public.save_rev_sales(target_workspace_id uuid, target_opportunity_id uuid, expected_version bigint, details jsonb) returns jsonb
language plpgsql security definer set search_path='' as $$
declare actor uuid := rev_leads_private.need_sales(target_workspace_id); l rev_leads_private.lead_sales; b rev_leads_private.lead_sales; k text; on_date date; money numeric; meta jsonb; company_no text;
begin
 l := rev_leads_private.sales_row(target_workspace_id, target_opportunity_id);
 if expected_version is null or (expected_version <> 0 and l.version <> expected_version) or (expected_version = 0 and l.version <> 1) then raise exception 'Lead changed'; end if;
 if details is null or pg_catalog.jsonb_typeof(details) <> 'object' then raise exception 'Invalid details'; end if;
 for k in select pg_catalog.jsonb_object_keys(details) loop
  if k not in ('industry','location','companyNumber','corporateStatus','websiteStatus','phoneStatus','observation','improvement','package','value','assignedTo','sourceUrl','researchDate','emailSubject','emailBody','onHold','followUpOn') then raise exception 'Invalid details'; end if;
 end loop;
 b := l;
 begin
  if details ? 'industry' then l.industry := nullif(pg_catalog.btrim(details->>'industry'), ''); end if;
  if details ? 'location' then l.location := nullif(pg_catalog.btrim(details->>'location'), ''); end if;
  if details ? 'corporateStatus' then l.corporate_status := details->>'corporateStatus'; end if;
  if details ? 'websiteStatus' then l.website_status := details->>'websiteStatus'; end if;
  if details ? 'phoneStatus' then l.phone_status := details->>'phoneStatus'; end if;
  if details ? 'observation' then l.observation := nullif(pg_catalog.btrim(details->>'observation'), ''); end if;
  if details ? 'improvement' then l.improvement := nullif(pg_catalog.btrim(details->>'improvement'), ''); end if;
  if details ? 'package' then l.package := nullif(pg_catalog.btrim(details->>'package'), ''); end if;
  if details ? 'assignedTo' then l.assigned_to := nullif(pg_catalog.btrim(details->>'assignedTo'), ''); end if;
  if details ? 'sourceUrl' then l.source_url := nullif(pg_catalog.btrim(details->>'sourceUrl'), ''); end if;
  if details ? 'researchDate' then l.research_date := nullif(details->>'researchDate', '')::date; end if;
  if details ? 'emailSubject' then l.email_subject := nullif(pg_catalog.btrim(details->>'emailSubject'), ''); end if;
  if details ? 'emailBody' then l.email_body := nullif(pg_catalog.btrim(details->>'emailBody'), ''); end if;
  if details ? 'onHold' then l.on_hold := (details->>'onHold')::boolean; end if;
  on_date := nullif(details->>'followUpOn', '')::date; money := nullif(details->>'value', '')::numeric;
  company_no := nullif(pg_catalog.upper(pg_catalog.regexp_replace(coalesce(details->>'companyNumber', ''), '\s', '', 'g')), '');
  if company_no is not null and company_no !~ '^[A-Z0-9]{8}$' then raise exception 'x'; end if;
  if on_date is not null and on_date not between current_date - 366 and current_date + 732 then raise exception 'x'; end if;
  if money is not null and (money < 0 or money > 10000000) then raise exception 'x'; end if;
  if l.approval = 'approved' and ((l.email_subject, l.email_body) is distinct from (b.email_subject, b.email_body) or l.corporate_status <> b.corporate_status) then
   l.approval := 'not_approved'; l.approved_email := null; l.approved_at := null; l.approved_by_user_id := null;
   if l.stage = 'approved_for_outreach' then l.stage := 'proposal_drafted'; end if;
  end if;
  if l.stage = 'awaiting_approval' and (l.email_subject, l.email_body) is distinct from (b.email_subject, b.email_body) then l.stage := 'proposal_drafted'; end if;
  update rev_leads_private.lead_sales x set industry = l.industry, location = l.location, corporate_status = l.corporate_status, website_status = l.website_status, phone_status = l.phone_status,
   observation = l.observation, improvement = l.improvement, package = l.package, assigned_to = l.assigned_to, source_url = l.source_url, research_date = l.research_date,
   email_subject = l.email_subject, email_body = l.email_body, on_hold = l.on_hold, stage = l.stage, approval = l.approval, approved_email = l.approved_email, approved_at = l.approved_at,
   approved_by_user_id = l.approved_by_user_id, version = x.version + 1, updated_at = now()
   where x.workspace_id = target_workspace_id and x.opportunity_id = target_opportunity_id returning * into l;
 exception when others then raise exception 'Invalid details'; end;
 select coalesce(o.metadata, '{}'::jsonb) into meta from public.opportunities o where o.workspace_id = target_workspace_id and o.id = target_opportunity_id;
 if details ? 'corporateStatus' then meta := (meta - 'is_company') || case when l.corporate_status = 'company' then '{"is_company":"true"}'::jsonb else '{}'::jsonb end; end if;
 if details ? 'companyNumber' then meta := (meta - 'company_number') || case when company_no is null then '{}'::jsonb else pg_catalog.jsonb_build_object('company_number', company_no) end; end if;
 update public.opportunities o set metadata = meta, updated_at = now(),
  estimated_value = case when details ? 'value' then money else o.estimated_value end,
  next_action_at = case when not details ? 'followUpOn' then o.next_action_at when on_date is null then null else (on_date + time '09:00') at time zone 'Europe/London' end
  where o.workspace_id = target_workspace_id and o.id = target_opportunity_id;
 if b.approval = 'approved' and l.approval <> 'approved' then perform rev_leads_private.sales_log(target_workspace_id, actor, target_opportunity_id, '{"event":"approval_removed"}'); end if;
 perform rev_leads_private.sales_log(target_workspace_id, actor, target_opportunity_id, pg_catalog.jsonb_build_object('event', 'details', 'fields', (select pg_catalog.jsonb_agg(x) from pg_catalog.jsonb_object_keys(details) x)));
 return pg_catalog.jsonb_build_object('version', l.version, 'stage', l.stage);
end $$;

-- What still stands between a lead and an approved email. Null means ready.
create or replace function rev_leads_private.not_ready(ws uuid, target_opportunity_id uuid) returns text
language sql stable security definer set search_path='' as $$
 select case when exists (select 1 from public.contact_suppressions s where s.workspace_id = ws and s.contact_id = c.id) then 'On do-not-contact list'
  when l.on_hold then 'On hold'
  when rev_leads_private.corporate(l.corporate_status, o.metadata) <> 'company' then 'Company check needed'
  when l.website_status = 'not_checked' then 'Website check needed'
  when c.email is null or pg_catalog.btrim(c.email) = '' then 'Email address needed'
  when l.email_subject is null or l.email_body is null then 'Draft needed'
  when l.email_subject ~ '[\[\]{}]' or l.email_body ~ '[\[\]{}]' then 'Draft has gaps'
  when l.email_body !~* '(let me know|no thanks|unsubscribe|won.t contact you)' then 'Opt-out line needed' end
 from rev_leads_private.lead_sales l join public.opportunities o on o.workspace_id = l.workspace_id and o.id = l.opportunity_id
  join public.contacts c on c.workspace_id = o.workspace_id and c.id = o.contact_id where l.workspace_id = ws and l.opportunity_id = target_opportunity_id $$;

create or replace function public.set_rev_sales_stage(target_workspace_id uuid, target_opportunity_id uuid, new_stage text) returns jsonb
language plpgsql security definer set search_path='' as $$
declare actor uuid := rev_leads_private.need_sales(target_workspace_id); l rev_leads_private.lead_sales; o public.opportunities; was text; b text; why text;
begin
 l := rev_leads_private.sales_row(target_workspace_id, target_opportunity_id);
 select * into o from public.opportunities x where x.workspace_id = target_workspace_id and x.id = target_opportunity_id;
 was := rev_leads_private.sales_stage(target_workspace_id, o, l.stage);
 if new_stage is null or (rev_leads_private.base_stage(new_stage) is null and new_stage <> 'do_not_contact') then raise exception 'Invalid stage'; end if;
 if was = new_stage then return pg_catalog.jsonb_build_object('stage', was); end if;
 if was = 'do_not_contact' then raise exception 'On do-not-contact list'; end if;
 if new_stage = 'approved_for_outreach' then raise exception 'Approval needed'; end if;
 if new_stage = 'do_not_contact' then
  perform public.add_rev_do_not_contact(target_workspace_id, target_opportunity_id, null);
 else
  if new_stage = 'proposal_drafted' and (l.email_subject is null or l.email_body is null) then raise exception 'Draft needed'; end if;
  if new_stage = 'awaiting_approval' then why := rev_leads_private.not_ready(target_workspace_id, target_opportunity_id); if why is not null then raise exception '%', why; end if; end if;
  if new_stage = 'contacted' and rev_leads_private.awaiting_ok(target_workspace_id, target_opportunity_id) then raise exception 'Approval needed'; end if;
  b := rev_leads_private.base_stage(new_stage);
  -- Going back before approval takes the approval away.
  update rev_leads_private.lead_sales x set stage = new_stage, version = x.version + 1, updated_at = now(),
   approval = case when new_stage in ('new_lead','verification_required','qualified','proposal_drafted','awaiting_approval') then 'not_approved' else x.approval end
   where x.workspace_id = target_workspace_id and x.opportunity_id = target_opportunity_id;
  update public.opportunities x set stage = b, updated_at = now(), last_activity_at = now(),
   next_action_at = case when b in ('won','lost') then null when b in ('new','qualified') then x.next_action_at else now() + interval '3 days' end,
   won_at = case when b = 'won' then coalesce(x.won_at, now()) end, lost_at = case when b = 'lost' then coalesce(x.lost_at, now()) end
   where x.workspace_id = target_workspace_id and x.id = target_opportunity_id;
 end if;
 perform rev_leads_private.sales_log(target_workspace_id, actor, target_opportunity_id, pg_catalog.jsonb_build_object('event', 'stage', 'from', was, 'to', new_stage));
 return pg_catalog.jsonb_build_object('stage', new_stage);
end $$;

-- Only the owner can approve. This records the yes; it doesn't send.
create or replace function public.approve_rev_sales(target_workspace_id uuid, target_opportunity_id uuid, expected_version bigint, approve boolean) returns jsonb
language plpgsql security definer set search_path='' as $$
declare actor uuid := rev_leads_private.need_sales(target_workspace_id); l rev_leads_private.lead_sales; o public.opportunities; why text; em text; early boolean;
begin
 if not rev_leads_private.is_owner(target_workspace_id, actor) then raise exception 'Owner required'; end if;
 l := rev_leads_private.sales_row(target_workspace_id, target_opportunity_id);
 if approve is null or l.version is distinct from expected_version then raise exception 'Lead changed'; end if;
 select * into o from public.opportunities x where x.workspace_id = target_workspace_id and x.id = target_opportunity_id;
 early := rev_leads_private.sales_stage(target_workspace_id, o, l.stage) in ('new_lead','verification_required','qualified','proposal_drafted','awaiting_approval','approved_for_outreach');
 if approve then
  why := rev_leads_private.not_ready(target_workspace_id, target_opportunity_id);
  if why is not null then raise exception '%', why; end if;
  select pg_catalog.lower(pg_catalog.btrim(c.email)) into em from public.contacts c where c.workspace_id = target_workspace_id and c.id = o.contact_id;
 end if;
 update rev_leads_private.lead_sales x set approval = case when approve then 'approved' else 'not_approved' end, approved_email = em,
  approved_at = case when approve then now() end, approved_by_user_id = case when approve then actor end,
  stage = case when not early then x.stage when approve then 'approved_for_outreach' else 'proposal_drafted' end, version = x.version + 1, updated_at = now()
  where x.workspace_id = target_workspace_id and x.opportunity_id = target_opportunity_id returning * into l;
 if early then update public.opportunities x set stage = 'qualified', updated_at = now() where x.workspace_id = target_workspace_id and x.id = target_opportunity_id; end if;
 perform rev_leads_private.sales_log(target_workspace_id, actor, target_opportunity_id, pg_catalog.jsonb_build_object('event', case when approve then 'approved' else 'approval_removed' end));
 return pg_catalog.jsonb_build_object('stage', l.stage, 'version', l.version);
end $$;

-- Import. Checks every row, never sends, and marks everything it adds as needing verification and approval.
create or replace function rev_leads_private.import_leads(ws uuid, actor uuid, batch text, rows_in jsonb, dry boolean, via text) returns jsonb
language plpgsql security definer set search_path='' as $$
declare
 cfg rev_leads_private.pipeline_settings; prior rev_leads_private.lead_imports; h text; boss uuid; hits jsonb := '{}'; seen jsonb := '{}'; r jsonb; n int := 0; left_today int; out_rows jsonb := '[]'; res jsonb;
 nm text; web text; host text; em text; ph text; person text; num text; bad text; hit jsonb; keys text[]; allkeys text[]; k text; cid uuid; oid uuid; val numeric; rdate date; kt jsonb := '{}'; added int := 0; status text; why text; ignored jsonb;
 known constant text[] := array['businessName','industry','location','website','email','phone','contactPerson','companyNumber','observation','improvement','recommendedPackage','potentialValue','emailSubject','emailBody','sourceUrl','researchDate','researchReport'];
begin
 select * into cfg from rev_leads_private.pipeline_settings p where p.workspace_id = ws;
 if not found then raise exception 'Sales unavailable'; end if;
 if batch is null or batch !~ '^[A-Za-z0-9][A-Za-z0-9._:-]{2,79}$' then raise exception 'Invalid batch'; end if;
 if rows_in is null or pg_catalog.jsonb_typeof(rows_in) <> 'array' or pg_catalog.jsonb_array_length(rows_in) not between 1 and 100 or dry is null then raise exception 'Invalid leads'; end if;
 perform pg_catalog.pg_advisory_xact_lock(pg_catalog.hashtextextended('rev_lead_finder:' || ws::text, 0));
 h := pg_catalog.encode(pg_catalog.sha256(pg_catalog.convert_to(rows_in::text, 'UTF8')), 'hex');
 select * into prior from rev_leads_private.lead_imports i where i.workspace_id = ws and i.batch_id = batch and not i.preview;
 if found then
  if prior.payload_hash <> h then raise exception 'Batch already used'; end if;
  return prior.result || '{"repeat":true}'::jsonb;
 end if;
 if (select count(*) from rev_leads_private.lead_imports i where i.workspace_id = ws and i.created_at > now() - interval '1 hour') >= 60 then raise exception 'Too many imports'; end if;
 left_today := case when via = 'api' then cfg.daily_limit else 200 end - (select coalesce(sum(i.added), 0) from rev_leads_private.lead_imports i where i.workspace_id = ws and i.channel = via and not i.preview
  and i.created_at >= pg_catalog.date_trunc('day', now() at time zone 'Europe/London') at time zone 'Europe/London');
 select m.user_id into boss from public.workspace_members m where m.workspace_id = ws and m.role = 'owner' and m.status = 'active' order by m.user_id limit 1;

 -- Everything we could match on, for the whole file, so the leads list is read once.
 for r in select * from pg_catalog.jsonb_array_elements(rows_in) loop
  n := n + 1;
  if pg_catalog.jsonb_typeof(r) <> 'object' then continue; end if;
  keys := '{}'; nm := nullif(pg_catalog.btrim(r->>'businessName'), ''); em := nullif(pg_catalog.lower(pg_catalog.btrim(r->>'email')), '');
  host := rev_email_private.site_host(nullif(pg_catalog.btrim(r->>'website'), '')); ph := nullif(pg_catalog.btrim(r->>'phone'), '');
  num := nullif(pg_catalog.upper(pg_catalog.regexp_replace(coalesce(r->>'companyNumber', ''), '\s', '', 'g')), '');
  if em is not null then keys := keys || ('email:' || em); if pg_catalog.split_part(em, '@', 2) <> '' and not rev_email_private.is_shared_domain(pg_catalog.split_part(em, '@', 2)) then keys := keys || ('domain:' || pg_catalog.split_part(em, '@', 2)); end if; end if;
  if num is not null then keys := keys || ('number:' || num); end if;
  if host is not null and host <> '' and not rev_email_private.is_shared_domain(host) then keys := keys || ('domain:' || host); end if;
  if char_length(pg_catalog.regexp_replace(coalesce(ph, ''), '[^0-9]', '', 'g')) >= 10 then keys := keys || ('phone:' || rev_leads_private.phone_key(ph)); end if;
  if char_length(rev_email_private.name_key(nm)) >= 4 then keys := keys || ('name:' || rev_email_private.name_key(nm)); end if;
  kt := kt || pg_catalog.jsonb_build_object(n::text, pg_catalog.to_jsonb(keys)); allkeys := allkeys || keys;
 end loop;
 select coalesce(pg_catalog.jsonb_object_agg(z.kv, pg_catalog.jsonb_build_object('blocked', z.blocked, 'here', z.here)), '{}') into hits from (
  select x.kv, pg_catalog.bool_or(x.blocked) blocked, pg_catalog.bool_or(x.here) here from (
   select q.kind || ':' || q.value kv, exists (select 1 from public.contact_suppressions s where s.workspace_id = c.workspace_id and s.contact_id = c.id and coalesce(s.source, 'link') <> 'bounce') blocked, c.workspace_id = ws here
    from public.contacts c cross join lateral rev_email_private.contact_keys(c.workspace_id, c.id, false) q
    -- This business, and any other business the same owner runs in REV, so one company isn't approached by both.
    where c.workspace_id = ws or c.workspace_id in (select m.workspace_id from public.workspace_members m where m.user_id = boss and m.role = 'owner' and m.status = 'active')
   union all select o.kind || ':' || o.value, true, o.workspace_id = ws from rev_email_private.opt_out_keys o
    where o.workspace_id = ws or o.workspace_id in (select m.workspace_id from public.workspace_members m where m.user_id = boss and m.role = 'owner' and m.status = 'active')
  ) x where x.kv = any(allkeys) group by x.kv) z;

 n := 0;
 for r in select * from pg_catalog.jsonb_array_elements(rows_in) loop
  n := n + 1; bad := null; status := null; why := null; nm := null; hit := null; cid := null; oid := null; val := null; rdate := null; ignored := '[]';
  if pg_catalog.jsonb_typeof(r) <> 'object' then out_rows := out_rows || pg_catalog.jsonb_build_object('row', n, 'result', 'invalid', 'reason', 'not a lead'); continue; end if;
  select coalesce(pg_catalog.jsonb_agg(x order by x), '[]') into ignored from pg_catalog.jsonb_object_keys(r) x where x <> all(known);
  if exists (select 1 from pg_catalog.jsonb_each(r) x where x.key = any(known) and pg_catalog.jsonb_typeof(x.value) not in ('string','null') and not (x.key = 'potentialValue' and pg_catalog.jsonb_typeof(x.value) = 'number')) then bad := 'every field must be text'; end if;
  nm := nullif(pg_catalog.btrim(r->>'businessName'), ''); em := nullif(pg_catalog.lower(pg_catalog.btrim(r->>'email')), ''); ph := nullif(pg_catalog.btrim(r->>'phone'), '');
  web := nullif(pg_catalog.btrim(r->>'website'), ''); person := nullif(pg_catalog.btrim(r->>'contactPerson'), '');
  num := nullif(pg_catalog.upper(pg_catalog.regexp_replace(coalesce(r->>'companyNumber', ''), '\s', '', 'g')), '');
  if web is not null and web !~* '^https?://' then web := 'https://' || web; end if;
  bad := coalesce(bad, case when nm is null then 'businessName is missing' when char_length(nm) > 160 then 'businessName is too long'
   when em is null and ph is null and web is null then 'needs a website, email or phone'
   when em is not null and (char_length(em) > 254 or em !~ '^[^\s@]+@[^\s@.]+(\.[^\s@.]+)+$') then 'email is not valid'
   when ph is not null and ph !~ '^\+?[0-9 ()-]{7,20}$' then 'phone is not valid'
   when web is not null and (char_length(web) > 300 or web !~* '^https?://[a-z0-9-]+(\.[a-z0-9-]+)+([/?#][^\s]*)?$') then 'website is not valid'
   when num is not null and num !~ '^[A-Z0-9]{8}$' then 'companyNumber must be 8 letters or numbers'
   when char_length(person) > 120 then 'contactPerson is too long' when char_length(r->>'industry') > 80 then 'industry is too long' when char_length(r->>'location') > 120 then 'location is too long'
   when char_length(r->>'observation') > 500 then 'observation is too long' when char_length(r->>'improvement') > 500 then 'improvement is too long' when char_length(r->>'recommendedPackage') > 80 then 'recommendedPackage is too long'
   when char_length(r->>'emailSubject') > 150 then 'emailSubject is too long' when char_length(r->>'emailBody') > 5000 then 'emailBody is too long' when char_length(r->>'researchReport') > 8000 then 'researchReport is too long'
   when nullif(pg_catalog.btrim(r->>'sourceUrl'), '') is not null and (char_length(r->>'sourceUrl') > 500 or pg_catalog.btrim(r->>'sourceUrl') !~* '^https?://[^\s]+$') then 'sourceUrl is not valid' end);
  if bad is null then
   begin val := nullif(pg_catalog.btrim(r->>'potentialValue'), '')::numeric; if val < 0 or val > 10000000 or val = 'NaN'::numeric then raise exception 'x'; end if; exception when others then bad := 'potentialValue must be a number'; end;
   begin
    if nullif(pg_catalog.btrim(r->>'researchDate'), '') !~ '^\d{4}-\d{2}-\d{2}$' then raise exception 'x'; end if;
    rdate := nullif(pg_catalog.btrim(r->>'researchDate'), '')::date; if rdate > current_date + 1 then raise exception 'x'; end if;
   exception when others then bad := coalesce(bad, 'researchDate must be a past date like 2026-12-27'); end;
  end if;
  if bad is not null then status := 'invalid'; why := bad;
  else
   for k in select x from pg_catalog.jsonb_array_elements_text(kt->n::text) x loop
    if hits ? k and (hit is null or ((hits->k->>'blocked')::boolean and not (hit->>'blocked')::boolean)) then hit := (hits->k) || pg_catalog.jsonb_build_object('on', pg_catalog.split_part(k, ':', 1)); end if;
    if seen ? k and why is null then why := 'same ' || pg_catalog.replace(pg_catalog.split_part(k, ':', 1), 'domain', 'website or email domain') || ' as row ' || (seen->>k); end if;
   end loop;
   if hit is not null then
    status := case when (hit->>'blocked')::boolean then 'do_not_contact' else 'duplicate' end;
    why := 'same ' || pg_catalog.replace(hit->>'on', 'domain', 'website or email domain') || case when status = 'do_not_contact' then ' as a company that opted out' when (hit->>'here')::boolean then ' as a lead you have' else ' as a lead in your other business' end;
   elsif why is not null then status := 'duplicate';
   elsif left_today <= 0 then status := 'over_limit'; why := 'today''s limit is reached';
   end if;
  end if;
  if status is null then
   left_today := left_today - 1; added := added + 1; status := case when dry then 'would_add' else 'added' end;
   for k in select x from pg_catalog.jsonb_array_elements_text(kt->n::text) x loop seen := seen || pg_catalog.jsonb_build_object(k, n); end loop;
   if not dry then
    insert into public.contacts(workspace_id, lifecycle, name, company, email, phone, source, owner_user_id) values (ws, 'lead', coalesce(person, nm), nm, em, ph, 'research_import', boss) returning id into cid;
    insert into public.opportunities(workspace_id, contact_id, title, description, opportunity_type, stage, source, attribution, created_by_type, estimated_value, metadata)
     values (ws, cid, pg_catalog.left(nm || ' - new lead', 200), 'NEEDS VERIFICATION. From research import ' || batch || '.', 'commercial_lead', 'new', 'other', 'unattributed', 'system', val,
      pg_catalog.jsonb_strip_nulls(pg_catalog.jsonb_build_object('found_via', 'research_import', 'import_batch', batch, 'lead_kind', 'business', 'website', web, 'company_number', num))) returning id into oid;
    insert into rev_leads_private.lead_sales(workspace_id, opportunity_id, stage, needs_approval, industry, location, observation, improvement, package, source_url, research_date, research_report, email_subject, email_body)
     values (ws, oid, 'verification_required', true, nullif(pg_catalog.btrim(r->>'industry'), ''), nullif(pg_catalog.btrim(r->>'location'), ''), nullif(pg_catalog.btrim(r->>'observation'), ''), nullif(pg_catalog.btrim(r->>'improvement'), ''),
      nullif(pg_catalog.btrim(r->>'recommendedPackage'), ''), nullif(pg_catalog.btrim(r->>'sourceUrl'), ''), rdate, nullif(pg_catalog.btrim(r->>'researchReport'), ''), nullif(pg_catalog.btrim(r->>'emailSubject'), ''), nullif(pg_catalog.btrim(r->>'emailBody'), ''));
    perform rev_leads_private.sales_log(ws, actor, oid, pg_catalog.jsonb_build_object('event', 'imported', 'batch', batch));
   end if;
  end if;
  out_rows := out_rows || pg_catalog.jsonb_strip_nulls(pg_catalog.jsonb_build_object('row', n, 'businessName', pg_catalog.left(nm, 160), 'result', status, 'reason', why, 'ignoredFields', nullif(ignored, '[]'::jsonb)));
 end loop;
 select pg_catalog.jsonb_build_object('batchId', batch, 'preview', dry, 'repeat', false, 'received', n, 'added', case when dry then 0 else added end, 'wouldAdd', case when dry then added else 0 end,
  'duplicates', count(*) filter (where x->>'result' = 'duplicate'), 'doNotContact', count(*) filter (where x->>'result' = 'do_not_contact'), 'invalid', count(*) filter (where x->>'result' = 'invalid'),
  'overLimit', count(*) filter (where x->>'result' = 'over_limit'), 'needVerification', case when dry then 0 else added end, 'emailsSent', 0, 'rows', out_rows) into res from pg_catalog.jsonb_array_elements(out_rows) x;
 insert into rev_leads_private.lead_imports(workspace_id, batch_id, preview, channel, actor_user_id, payload_hash, result, added) values (ws, batch, dry, via, actor, h, res, case when dry then 0 else added end);
 insert into public.audit_log(workspace_id, actor_user_id, actor_type, action, resource_type, metadata) values (ws, actor, case when actor is null then 'system' else 'user' end,
  case when dry then 'leads.import_previewed' else 'leads.imported' end, 'opportunity', (res - 'rows') || pg_catalog.jsonb_build_object('batch', batch, 'channel', via));
 return res;
end $$;

create or replace function public.import_rev_leads(target_workspace_id uuid, batch_id text, leads jsonb, preview boolean) returns jsonb
language plpgsql security definer set search_path='' as $$
declare actor uuid := rev_leads_private.need_sales(target_workspace_id);
begin return rev_leads_private.import_leads(target_workspace_id, actor, batch_id, leads, preview, 'app'); end $$;

-- For the import endpoint only. The caller never chooses the business.
create or replace function public.import_rev_leads_api(batch_id text, leads jsonb, preview boolean) returns jsonb
language plpgsql security definer set search_path='' as $$
declare ws uuid;
begin
 select p.workspace_id into ws from rev_leads_private.pipeline_settings p where p.import_on;
 if ws is null then raise exception 'Import is off'; end if;
 return rev_leads_private.import_leads(ws, null, batch_id, leads, preview, 'api');
end $$;

create or replace function public.list_rev_lead_imports(target_workspace_id uuid) returns jsonb
language plpgsql stable security definer set search_path='' as $$
begin
 perform rev_leads_private.need_sales(target_workspace_id);
 return coalesce((select pg_catalog.jsonb_agg(x.j order by x.at desc) from (select i.created_at at, (i.result - 'rows') || pg_catalog.jsonb_build_object('at', i.created_at, 'channel', i.channel) j
  from rev_leads_private.lead_imports i where i.workspace_id = target_workspace_id and not i.preview order by i.created_at desc limit 10) x), '[]'::jsonb);
end $$;

-- Your leads: shows more than 300, and says which leads still need the owner's yes.
create or replace function public.list_rev_leads(target_workspace_id uuid, which text default 'open') returns jsonb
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
      'isCompany', (o.metadata ? 'company_number' or coalesce(o.metadata->>'is_company', '') = 'true'),
      'companyNumber', o.metadata->>'company_number', 'opener', o.metadata->>'opener',
      'needsApproval', rev_leads_private.awaiting_ok(target_workspace_id, o.id),
      'blocked', (select pg_catalog.jsonb_build_object('source', s.source, 'match', rev_email_private.match_info(s)) from public.contact_suppressions s where s.workspace_id = c.workspace_id and s.contact_id = c.id),
      'kind', coalesce(o.metadata->>'lead_kind', case when c.company is null then 'person' else 'business' end)) x
      from public.opportunities o join public.contacts c on c.workspace_id = o.workspace_id and c.id = o.contact_id
     where o.workspace_id = target_workspace_id and o.opportunity_type = 'commercial_lead'
       and case when which = 'won' then o.stage = 'won' else o.stage not in ('won', 'lost') end
     order by o.won_at desc nulls last, o.created_at desc limit 1000) q), '[]'::jsonb);
end;
$$;

-- Lead history: the sales steps and messages too.
create or replace function public.get_rev_lead_timeline(target_workspace_id uuid, target_opportunity_id uuid) returns jsonb
language plpgsql stable security definer set search_path = '' as $$
declare o public.opportunities;
begin
  if auth.uid() is null or not rev_leads_private.can_work_leads(target_workspace_id, auth.uid()) then raise exception 'Lead finder unavailable'; end if;
  select * into o from public.opportunities
   where workspace_id = target_workspace_id and id = target_opportunity_id and opportunity_type = 'commercial_lead';
  if not found then raise exception 'Lead not found'; end if;
  return coalesce((select pg_catalog.jsonb_agg(ev order by (ev->>'at')::timestamptz desc) from (
    select ev from (
      select pg_catalog.jsonb_build_object('at', o.created_at, 'kind', 'added') ev
      union all
      select pg_catalog.jsonb_strip_nulls(pg_catalog.jsonb_build_object('at', x->>'at', 'kind', 'call', 'outcome', x->>'outcome', 'note', x->>'note',
        'by', (select u.email from auth.users u where u.id::text = x->>'by')))
        from pg_catalog.jsonb_array_elements(case when pg_catalog.jsonb_typeof(o.metadata->'outcomes') = 'array' then o.metadata->'outcomes' else '[]'::jsonb end) x
       where x->>'at' is not null and x->>'outcome' in ('no_answer', 'call_back', 'interested', 'not_for_us')
      union all
      select pg_catalog.jsonb_build_object('at', a.timestamp, 'kind', 'edited')
        from public.audit_log a
       where a.workspace_id = target_workspace_id and a.resource_type = 'opportunity' and a.resource_id = o.id and a.action = 'lead.updated'
      union all
      select pg_catalog.jsonb_build_object('at', e.enrolled_at, 'kind', 'emails_started', 'sequence', s.name)
        from public.email_sequence_enrolments e join public.email_sequences s on s.workspace_id = e.workspace_id and s.id = e.sequence_id
       where e.workspace_id = target_workspace_id and e.opportunity_id = o.id
      union all
      select pg_catalog.jsonb_build_object('at', e.ended_at, 'kind', 'emails_ended', 'status', e.status, 'sequence', s.name)
        from public.email_sequence_enrolments e join public.email_sequences s on s.workspace_id = e.workspace_id and s.id = e.sequence_id
       where e.workspace_id = target_workspace_id and e.opportunity_id = o.id and e.ended_at is not null
      union all
      select pg_catalog.jsonb_build_object('at', d.finished_at, 'kind', 'email_sent', 'subject', d.subject, 'step', d.position)
        from public.email_sequence_sends d join public.email_sequence_enrolments e on e.workspace_id = d.workspace_id and e.id = d.enrolment_id
       where d.workspace_id = target_workspace_id and e.opportunity_id = o.id and d.status = 'sent' and d.finished_at is not null
      union all
      select pg_catalog.jsonb_strip_nulls(pg_catalog.jsonb_build_object('at', a.timestamp, 'kind', 'sales', 'event', a.metadata->>'event', 'stage', a.metadata->>'to', 'batch', a.metadata->>'batch',
        'by', (select u.email from auth.users u where u.id = a.actor_user_id)))
        from public.audit_log a
       where a.workspace_id = target_workspace_id and a.resource_type = 'opportunity' and a.resource_id = o.id and a.action = 'lead.sales'
      union all
      select pg_catalog.jsonb_strip_nulls(pg_catalog.jsonb_build_object('at', i.received_at, 'kind', case when i.direction = 'in' then 'message_in' else 'message_out' end, 'subject', i.subject))
        from public.lead_inbox_messages i where i.workspace_id = target_workspace_id and i.contact_id = o.contact_id and i.received_at is not null and (i.direction = 'in' or i.status = 'sent')
      union all
      select pg_catalog.jsonb_build_object('at', o.won_at, 'kind', 'won') where o.won_at is not null
      union all
      select pg_catalog.jsonb_build_object('at', o.lost_at, 'kind', 'lost') where o.lost_at is not null
    ) all_events order by (ev->>'at')::timestamptz desc limit 60) q), '[]'::jsonb);
end;
$$;

revoke all on function rev_leads_private.pipeline_on(uuid) from public, anon, authenticated;
revoke all on function rev_leads_private.base_stage(text) from public, anon, authenticated;
revoke all on function rev_leads_private.sales_stage(uuid, public.opportunities, text) from public, anon, authenticated;
revoke all on function rev_leads_private.awaiting_ok(uuid, uuid) from public, anon, authenticated;
revoke all on function public.enrol_rev_email_sequence(uuid, uuid, uuid, uuid, uuid[]) from public, anon, authenticated;
grant execute on function public.enrol_rev_email_sequence(uuid, uuid, uuid, uuid, uuid[]) to service_role;
revoke all on function rev_email_private.campaign_people(uuid, jsonb) from public, anon, authenticated;
revoke all on function rev_leads_private.stop_unapproved(uuid, uuid) from public, anon, authenticated;
revoke all on function rev_leads_private.sales_changed() from public, anon, authenticated;
revoke all on function rev_leads_private.sales_email_changed() from public, anon, authenticated;
revoke all on function rev_leads_private.is_owner(uuid, uuid) from public, anon, authenticated;
revoke all on function rev_leads_private.need_sales(uuid) from public, anon, authenticated;
revoke all on function rev_leads_private.sales_row(uuid, uuid) from public, anon, authenticated;
revoke all on function rev_leads_private.sales_log(uuid, uuid, uuid, jsonb) from public, anon, authenticated;
revoke all on function public.list_rev_sales(uuid, text, text, text, integer, uuid) from public, anon, authenticated;
grant execute on function public.list_rev_sales(uuid, text, text, text, integer, uuid) to authenticated;
revoke all on function rev_leads_private.corporate(text, jsonb) from public, anon, authenticated;
revoke all on function public.save_rev_sales(uuid, uuid, bigint, jsonb) from public, anon, authenticated;
grant execute on function public.save_rev_sales(uuid, uuid, bigint, jsonb) to authenticated;
revoke all on function rev_leads_private.not_ready(uuid, uuid) from public, anon, authenticated;
revoke all on function public.set_rev_sales_stage(uuid, uuid, text) from public, anon, authenticated;
grant execute on function public.set_rev_sales_stage(uuid, uuid, text) to authenticated;
revoke all on function public.approve_rev_sales(uuid, uuid, bigint, boolean) from public, anon, authenticated;
grant execute on function public.approve_rev_sales(uuid, uuid, bigint, boolean) to authenticated;
revoke all on function rev_leads_private.import_leads(uuid, uuid, text, jsonb, boolean, text) from public, anon, authenticated;
revoke all on function public.import_rev_leads(uuid, text, jsonb, boolean) from public, anon, authenticated;
grant execute on function public.import_rev_leads(uuid, text, jsonb, boolean) to authenticated;
revoke all on function public.import_rev_leads_api(text, jsonb, boolean) from public, anon, authenticated;
grant execute on function public.import_rev_leads_api(text, jsonb, boolean) to service_role;
revoke all on function public.list_rev_lead_imports(uuid) from public, anon, authenticated;
grant execute on function public.list_rev_lead_imports(uuid) to authenticated;
commit;
notify pgrst, 'reload schema';
