-- REV sales on autopilot: check the company and its website, write the first email, schedule it for the
-- next working morning, and send it unless someone presses Stop. No approval for each email.
-- Off for every business until its owner turns it on. "practice" checks and writes but schedules nothing.
-- Everything goes through the follow-up emails REV already has, so the do-not-contact list, replies, bounces,
-- quiet days, sending hours and the daily limit all still apply.
begin;

create table if not exists rev_leads_private.sales_auto_settings (
 workspace_id uuid primary key references public.workspaces(id) on delete cascade,
 mode text not null default 'off' check (mode in ('off','practice','on')),
 daily_new integer not null default 5 check (daily_new between 1 and 20),
 -- Said in every first email after the thing REV found: who we are, the offer, and how to say no.
 closing text check (char_length(closing) between 20 and 1500),
 sequence_id uuid,
 -- Leads for a different campaign: any of these words in the industry, package, name or import batch, and autopilot leaves them alone.
 skip_words text[] not null default '{}',
 paused_reason text check (paused_reason in ('bounces','opt_outs')),
 turned_on_by uuid references auth.users(id) on delete set null,
 version bigint not null default 1,
 updated_at timestamptz not null default now(),
 foreign key (workspace_id, sequence_id) references public.email_sequences(workspace_id, id)
);
create table if not exists rev_leads_private.sales_auto_leads (
 workspace_id uuid not null,
 opportunity_id uuid not null,
 status text not null check (status in ('checking','practice','scheduled','needs_you','stopped','by_hand')),
 reason text check (char_length(reason) between 1 and 80),
 finding text check (char_length(finding) between 1 and 40),
 evidence jsonb,
 enrolment_id uuid,
 lead_version bigint,
 claimed_at timestamptz not null default now(),
 decided_at timestamptz,
 primary key (workspace_id, opportunity_id),
 foreign key (workspace_id, opportunity_id) references public.opportunities(workspace_id, id) on delete cascade
);
alter table rev_leads_private.sales_auto_settings enable row level security;
alter table rev_leads_private.sales_auto_leads enable row level security;
revoke all on rev_leads_private.sales_auto_settings, rev_leads_private.sales_auto_leads from public, anon, authenticated;

-- A first email written for one lead. Without it, a sequence's own first email is used as before.
alter table public.email_sequence_enrolments
 add column if not exists first_subject text check (char_length(first_subject) between 1 and 150),
 add column if not exists first_body text check (char_length(first_body) between 1 and 5000);

-- Same as before, except that the first email can be the one written for this lead.
create or replace function public.claim_rev_email_sequence_sends(target_limit integer, target_workspace_id uuid default null)
returns jsonb language plpgsql security definer set search_path='' as $$
declare out jsonb := '[]'::jsonb; recent int; e record; st public.email_sequence_steps; sent_today int; local_hour int; sid uuid; c public.contacts; files jsonb; own boolean;
begin
 if target_limit is null or target_limit not between 1 and 200 then raise exception 'Valid limit required'; end if;
 perform rev_email_private.end_finished_enrolments();
 for e in select x.*, s.daily_limit, s.send_from_hour, s.send_until_hour, s.timezone, s.sender_name, s.business_address, s.signature
   from public.email_sequence_enrolments x join public.email_sending_settings s on s.workspace_id = x.workspace_id and s.enabled
   join public.email_sequences q on q.workspace_id = x.workspace_id and q.id = x.sequence_id and q.active
   where x.status = 'active' and x.next_send_at <= now() and (target_workspace_id is null or x.workspace_id = target_workspace_id) order by x.next_send_at limit target_limit for update of x skip locked loop
  local_hour = extract(hour from now() at time zone e.timezone);
  if local_hour < e.send_from_hour or local_hour >= e.send_until_hour or rev_email_private.is_quiet_day(e.timezone) then continue; end if;
  perform pg_catalog.pg_advisory_xact_lock(pg_catalog.hashtextextended('email-daily:' || e.workspace_id::text, 0));
  select count(*) into sent_today from public.email_sequence_sends d where d.workspace_id = e.workspace_id
   and d.claimed_at >= (pg_catalog.date_trunc('day', now() at time zone e.timezone) at time zone e.timezone);
  if sent_today >= e.daily_limit then continue; end if;
  select count(*) into recent from public.email_sequence_sends d where d.workspace_id = e.workspace_id and d.claimed_at > now() - interval '14 minutes';
  if recent >= greatest(1, ceil(e.daily_limit::numeric * 15 / ((e.send_until_hour - e.send_from_hour) * 60))) then continue; end if;
  if exists (select 1 from public.contact_suppressions x where x.workspace_id = e.workspace_id and x.contact_id = e.contact_id) then continue; end if;
  select * into st from public.email_sequence_steps t where t.sequence_id = e.sequence_id and t.position = e.next_position;
  if not found then
   update public.email_sequence_enrolments x set status = 'completed', ended_at = now(), next_send_at = null, version = x.version + 1 where x.id = e.id;
   continue;
  end if;
  own = e.next_position = 1 and e.first_subject is not null and e.first_body is not null;
  if own then st.subject = e.first_subject; st.body = e.first_body; st.attachment_ids = '{}'; end if;
  select * into c from public.contacts k where k.workspace_id = e.workspace_id and k.id = e.contact_id;
  select coalesce(pg_catalog.jsonb_agg(pg_catalog.jsonb_build_object('name', a.original_name, 'mime_type', a.mime_type, 'size_bytes', a.size_bytes, 'storage_path', a.storage_path) order by f.o), '[]'::jsonb)
   into files from unnest(st.attachment_ids) with ordinality as f(id, o) join public.email_attachments a on a.workspace_id = e.workspace_id and a.id = f.id;
  insert into public.email_sequence_sends(workspace_id, enrolment_id, position, subject) values (e.workspace_id, e.id, st.position, st.subject)
   on conflict (enrolment_id, position) do nothing returning id into sid;
  if sid is null then continue; end if;
  update public.email_sequence_enrolments x set next_position = st.position + 1,
   next_send_at = coalesce(now() + pg_catalog.make_interval(days => (select n.delay_days - st.delay_days from public.email_sequence_steps n where n.sequence_id = e.sequence_id and n.position = st.position + 1)), now()),
   version = x.version + 1 where x.id = e.id;
  out = out || pg_catalog.jsonb_build_object('send_id', sid, 'workspace_id', e.workspace_id, 'enrolment_id', e.id, 'to', e.email,
   'subject', st.subject, 'body', st.body, 'contact_name', c.name, 'company', c.company, 'sender_name', e.sender_name,
   'business_address', e.business_address, 'signature', e.signature, 'unsubscribe_token', e.unsubscribe_token, 'attachments', files,
   'opener', (select o.metadata->>'opener' from public.opportunities o where o.workspace_id = e.workspace_id and o.id = e.opportunity_id));
 end loop;
 return out;
end $$;

-- Once a sales lead's email has gone, the lead moves to Contacted by itself.
create or replace function rev_leads_private.sales_email_sent() returns trigger language plpgsql security definer set search_path='' as $$
declare opp uuid;
begin
 select e.opportunity_id into opp from public.email_sequence_enrolments e where e.workspace_id = new.workspace_id and e.id = new.enrolment_id;
 if opp is null or not rev_leads_private.pipeline_on(new.workspace_id) then return null; end if;
 update rev_leads_private.lead_sales l set stage = 'contacted', version = l.version + 1, updated_at = now()
  where l.workspace_id = new.workspace_id and l.opportunity_id = opp and l.stage in ('new_lead','verification_required','qualified','proposal_drafted','awaiting_approval','approved_for_outreach');
 if found then
  update public.opportunities o set stage = 'contacted', last_activity_at = now(), updated_at = now()
   where o.workspace_id = new.workspace_id and o.id = opp and o.stage in ('new','qualified');
 end if;
 return null;
end $$;
drop trigger if exists sales_lead_contacted_on_send on public.email_sequence_sends;
create trigger sales_lead_contacted_on_send after update of status on public.email_sequence_sends for each row
 when (new.status = 'sent' and old.status is distinct from 'sent') execute function rev_leads_private.sales_email_sent();

-- Spoken to them, emailed them by hand or heard back before the first email went? Then it doesn't go.
create or replace function rev_leads_private.stop_first_email_if_moved_on() returns trigger language plpgsql security definer set search_path='' as $$
begin
 update public.email_sequence_enrolments e set status = 'stopped', ended_at = now(), next_send_at = null, version = e.version + 1
  where e.workspace_id = new.workspace_id and e.opportunity_id = new.id and e.status = 'active' and e.first_subject is not null
   and not exists (select 1 from public.email_sequence_sends d where d.workspace_id = e.workspace_id and d.enrolment_id = e.id);
 return null;
end $$;
drop trigger if exists first_email_stops_when_moved_on on public.opportunities;
create trigger first_email_stops_when_moved_on after update on public.opportunities for each row
 when ((new.stage is distinct from old.stage and new.stage not in ('new','qualified')) or new.metadata->>'last_outcome_at' is distinct from old.metadata->>'last_outcome_at') execute function rev_leads_private.stop_first_email_if_moved_on();

-- Have we already been in touch, by any route REV knows about?
create or replace function rev_leads_private.in_touch(ws uuid, target_contact_id uuid) returns boolean
language sql stable security definer set search_path='' as $$
 with same as (select k.id from public.contacts k join public.contacts c on c.workspace_id = ws and c.id = target_contact_id
   where k.workspace_id = ws and (k.id = c.id or pg_catalog.lower(pg_catalog.btrim(k.email)) = pg_catalog.lower(pg_catalog.btrim(c.email))))
 select exists (select 1 from public.email_sequence_sends d join public.email_sequence_enrolments e on e.workspace_id = d.workspace_id and e.id = d.enrolment_id
    where d.workspace_id = ws and e.contact_id in (select id from same) and d.status <> 'failed')
  or exists (select 1 from public.email_sequence_enrolments e where e.workspace_id = ws and e.contact_id in (select id from same) and e.status = 'active')
  or exists (select 1 from public.email_campaign_recipients r where r.workspace_id = ws and r.contact_id in (select id from same) and not r.is_test and r.status not in ('skipped','failed'))
  or exists (select 1 from public.lead_inbox_messages i where i.workspace_id = ws and i.contact_id in (select id from same)) $$;

-- Only leads that came in through a sales import. Leads you added yourself, website enquiries, customers,
-- anyone past the first stages and anyone on hold are never picked up.
create or replace function rev_leads_private.auto_candidates(ws uuid) returns setof uuid
language sql stable security definer set search_path='' as $$
 select o.id from rev_leads_private.lead_sales l join public.opportunities o on o.workspace_id = l.workspace_id and o.id = l.opportunity_id
  where l.workspace_id = ws and l.needs_approval and not l.on_hold and l.approval <> 'approved' and o.opportunity_type = 'commercial_lead' and o.stage in ('new','qualified') and o.metadata->>'last_outcome_at' is null
   and l.stage in ('new_lead','verification_required','qualified','proposal_drafted','awaiting_approval')
   and not exists (select 1 from rev_leads_private.sales_auto_leads a where a.workspace_id = ws and a.opportunity_id = o.id)
   and not exists (select 1 from public.contact_suppressions s where s.workspace_id = ws and s.contact_id = o.contact_id)
   and not exists (select 1 from rev_leads_private.sales_auto_settings g cross join unnest(g.skip_words) k(word) join public.contacts c on c.workspace_id = ws and c.id = o.contact_id where g.workspace_id = ws
    and pg_catalog.strpos(pg_catalog.lower(pg_catalog.concat_ws(' ', l.industry, l.package, c.company, c.name, o.metadata->>'sector', o.metadata->>'import_batch')), pg_catalog.lower(k.word)) > 0)
  order by o.created_at desc, o.id $$;

create or replace function rev_leads_private.auto_sending_ready(ws uuid) returns boolean
language sql stable security definer set search_path='' as $$
 select exists (select 1 from rev_leads_private.sales_auto_settings a join public.email_sequences q on q.workspace_id = a.workspace_id and q.id = a.sequence_id and q.active
   join public.email_sequence_steps t on t.sequence_id = q.id and t.position = 1
   join public.email_sending_settings s on s.workspace_id = a.workspace_id and s.enabled and s.sender_name is not null and s.business_address is not null and s.sender_connection_id is not null
  where a.workspace_id = ws and rev_leads_private.pipeline_on(ws)) $$;

create or replace function rev_leads_private.next_send_morning(ws uuid) returns timestamptz
language plpgsql stable security definer set search_path='' as $$
declare s public.email_sending_settings; d date; at timestamptz;
begin
 select * into s from public.email_sending_settings x where x.workspace_id = ws;
 d := (now() at time zone s.timezone)::date;
 for i in 1..14 loop
  at := ((d + i) + pg_catalog.make_time(s.send_from_hour, 0, 0)) at time zone s.timezone;
  if not rev_email_private.is_quiet_day(s.timezone, at) then return at; end if;
 end loop;
 raise exception 'No working day found';
end $$;

-- Puts the lead's saved email in the queue for the next working morning. Null = done, otherwise why not.
create or replace function rev_leads_private.schedule_sales_email(ws uuid, target_opportunity_id uuid, actor uuid, how text) returns text
language plpgsql security definer set search_path='' as $$
declare cfg rev_leads_private.sales_auto_settings; l rev_leads_private.lead_sales; o public.opportunities; em text; why text; eid uuid; at timestamptz;
begin
 if not rev_leads_private.auto_sending_ready(ws) then return 'Sending is off'; end if;
 select * into cfg from rev_leads_private.sales_auto_settings a where a.workspace_id = ws;
 select * into o from public.opportunities x where x.workspace_id = ws and x.id = target_opportunity_id;
 why := rev_leads_private.not_ready(ws, target_opportunity_id);
 if why is not null then return why; end if;
 if rev_leads_private.in_touch(ws, o.contact_id) then return 'Already in touch'; end if;
 select pg_catalog.lower(pg_catalog.btrim(c.email)) into em from public.contacts c where c.workspace_id = ws and c.id = o.contact_id;
 if em !~ '^[^@\s]+@[^@\s]+\.[^@\s]+$' then return 'Email address needed'; end if;
 at := rev_leads_private.next_send_morning(ws);
 update rev_leads_private.lead_sales x set approval = 'approved', approved_email = em, approved_at = now(), approved_by_user_id = actor, stage = 'approved_for_outreach', version = x.version + 1, updated_at = now()
  where x.workspace_id = ws and x.opportunity_id = target_opportunity_id returning * into l;
 update public.opportunities x set stage = 'qualified', updated_at = now() where x.workspace_id = ws and x.id = target_opportunity_id;
 insert into public.email_sequence_enrolments(workspace_id, sequence_id, opportunity_id, contact_id, email, next_send_at, enrolled_by_user_id, first_subject, first_body)
  values (ws, cfg.sequence_id, target_opportunity_id, o.contact_id, em, at, coalesce(actor, cfg.turned_on_by), l.email_subject, l.email_body) returning id into eid;
 insert into rev_leads_private.sales_auto_leads(workspace_id, opportunity_id, status, enrolment_id, decided_at) values (ws, target_opportunity_id, 'scheduled', eid, now())
  on conflict (workspace_id, opportunity_id) do update set status = 'scheduled', reason = null, enrolment_id = eid, decided_at = now();
 perform rev_leads_private.sales_log(ws, actor, target_opportunity_id, pg_catalog.jsonb_build_object('event', 'scheduled', 'how', how, 'at', at));
 return null;
end $$;

-- Everything lined up stops, follow-ups included. Unsent leads go back in the pile for next time.
create or replace function rev_leads_private.stop_all_auto(ws uuid) returns integer
language plpgsql security definer set search_path='' as $$
declare r record; n int := 0;
begin
 for r in select a.opportunity_id, a.enrolment_id, exists (select 1 from public.email_sequence_sends d where d.workspace_id = ws and d.enrolment_id = a.enrolment_id) started
   from rev_leads_private.sales_auto_leads a join public.email_sequence_enrolments e on e.workspace_id = ws and e.id = a.enrolment_id and e.status = 'active'
   where a.workspace_id = ws and a.status = 'scheduled' loop
  update public.email_sequence_enrolments e set status = 'stopped', ended_at = now(), next_send_at = null, version = e.version + 1 where e.workspace_id = ws and e.id = r.enrolment_id and e.status = 'active';
  if not r.started then
   delete from rev_leads_private.sales_auto_leads a where a.workspace_id = ws and a.opportunity_id = r.opportunity_id;
   update rev_leads_private.lead_sales l set approval = 'not_approved', approved_email = null, approved_at = null, approved_by_user_id = null, stage = 'proposal_drafted', version = l.version + 1, updated_at = now()
    where l.workspace_id = ws and l.opportunity_id = r.opportunity_id;
   perform rev_leads_private.sales_log(ws, auth.uid(), r.opportunity_id, '{"event":"unscheduled"}');
  end if;
  n := n + 1;
 end loop;
 delete from rev_leads_private.sales_auto_leads a where a.workspace_id = ws and a.status = 'checking';
 return n;
end $$;

-- For the checker function only: the next few leads to look at.
create or replace function public.claim_rev_sales_auto(target_limit integer) returns jsonb
language plpgsql security definer set search_path='' as $$
declare cfg rev_leads_private.sales_auto_settings; s public.email_sending_settings; out jsonb := '[]'; oid uuid; room int; day_start timestamptz; bounced int; opted int; hr int; l rev_leads_private.lead_sales;
begin
 if target_limit is null or target_limit not between 1 and 10 then raise exception 'Valid limit required'; end if;
 for cfg in select * from rev_leads_private.sales_auto_settings a where a.mode <> 'off' order by a.workspace_id for update skip locked loop
  if cfg.closing is null or not rev_leads_private.auto_sending_ready(cfg.workspace_id) then continue; end if;
  select * into s from public.email_sending_settings x where x.workspace_id = cfg.workspace_id;
  -- The brake: too many dead addresses or "no thanks" since it was turned on, and it turns itself off.
  select count(*) filter (where x.source = 'bounce'), count(*) filter (where x.source in ('reply','link')) into bounced, opted
   from rev_leads_private.sales_auto_leads a join public.opportunities o on o.workspace_id = a.workspace_id and o.id = a.opportunity_id
   join public.contact_suppressions x on x.workspace_id = a.workspace_id and x.contact_id = o.contact_id
   where a.workspace_id = cfg.workspace_id and a.enrolment_id is not null and x.recorded_at > greatest(cfg.updated_at, now() - interval '7 days');
  if bounced >= 3 or opted >= 5 then
   update rev_leads_private.sales_auto_settings a set mode = 'off', paused_reason = case when bounced >= 3 then 'bounces' else 'opt_outs' end, version = a.version + 1, updated_at = now() where a.workspace_id = cfg.workspace_id;
   perform rev_leads_private.stop_all_auto(cfg.workspace_id);
   continue;
  end if;
  -- Written during a working day, so there is always an afternoon and evening to press Stop.
  hr := extract(hour from now() at time zone s.timezone);
  if hr < 8 or hr >= 17 or rev_email_private.is_quiet_day(s.timezone) then continue; end if;
  update rev_leads_private.sales_auto_leads a set status = 'needs_you', reason = 'check_failed', decided_at = now()
   where a.workspace_id = cfg.workspace_id and a.status = 'checking' and a.claimed_at < now() - interval '20 minutes';
  day_start := pg_catalog.date_trunc('day', now() at time zone s.timezone) at time zone s.timezone;
  room := least(target_limit - pg_catalog.jsonb_array_length(out),
   cfg.daily_new - (select count(*) from rev_leads_private.sales_auto_leads a where a.workspace_id = cfg.workspace_id and (a.status = 'checking' or (a.status in ('practice','scheduled','stopped') and a.decided_at >= day_start))),
   60 - (select count(*) from rev_leads_private.sales_auto_leads a where a.workspace_id = cfg.workspace_id and a.claimed_at >= day_start));
  if room <= 0 then continue; end if;
  for oid in select c from rev_leads_private.auto_candidates(cfg.workspace_id) c limit 50 loop
   exit when room <= 0;
   select * into l from rev_leads_private.lead_sales x where x.workspace_id = cfg.workspace_id and x.opportunity_id = oid for update skip locked;
   if not found then continue; end if;
   -- An email a person wrote is never replaced, and a lead we've spoken to is never started again.
   if exists (select 1 from public.audit_log g where g.workspace_id = cfg.workspace_id and g.resource_type = 'opportunity' and g.resource_id = oid and g.action = 'lead.sales' and g.metadata->>'event' = 'details'
      and g.metadata->'fields' ?| array['emailSubject','emailBody']) and l.email_body is not null then
    insert into rev_leads_private.sales_auto_leads(workspace_id, opportunity_id, status, reason, decided_at) values (cfg.workspace_id, oid, 'needs_you', 'own_draft', now()); continue;
   end if;
   if rev_leads_private.in_touch(cfg.workspace_id, (select o.contact_id from public.opportunities o where o.workspace_id = cfg.workspace_id and o.id = oid)) then
    insert into rev_leads_private.sales_auto_leads(workspace_id, opportunity_id, status, reason, decided_at) values (cfg.workspace_id, oid, 'needs_you', 'in_touch', now()); continue;
   end if;
   insert into rev_leads_private.sales_auto_leads(workspace_id, opportunity_id, status, lead_version) values (cfg.workspace_id, oid, 'checking', l.version);
   out := out || (select pg_catalog.jsonb_build_object('workspaceId', cfg.workspace_id, 'opportunityId', oid, 'business', coalesce(c.company, c.name), 'email', nullif(pg_catalog.lower(pg_catalog.btrim(c.email)), ''),
     'website', o.metadata->>'website', 'companyNumber', o.metadata->>'company_number', 'companyConfirmed', rev_leads_private.corporate(l.corporate_status, o.metadata) = 'company',
     'notCompany', rev_leads_private.corporate(l.corporate_status, o.metadata) = 'not_company', 'closing', cfg.closing)
    from public.opportunities o join public.contacts c on c.workspace_id = o.workspace_id and c.id = o.contact_id where o.workspace_id = cfg.workspace_id and o.id = oid);
   room := room - 1;
  end loop;
 end loop;
 return out;
end $$;

-- For the checker function only: what it found. The database decides whether it is scheduled.
create or replace function public.finish_rev_sales_auto(target_workspace_id uuid, target_opportunity_id uuid, result jsonb) returns text
language plpgsql security definer set search_path='' as $$
declare a rev_leads_private.sales_auto_leads; cfg rev_leads_private.sales_auto_settings; l rev_leads_private.lead_sales; o public.opportunities; c public.contacts; why text; num text := result->>'companyNumber'; em text := pg_catalog.lower(result->>'email');
begin
 select * into cfg from rev_leads_private.sales_auto_settings x where x.workspace_id = target_workspace_id for update;
 select * into a from rev_leads_private.sales_auto_leads x where x.workspace_id = target_workspace_id and x.opportunity_id = target_opportunity_id and x.status = 'checking' for update;
 if not found or cfg.workspace_id is null then return 'gone'; end if;
 select * into l from rev_leads_private.lead_sales x where x.workspace_id = target_workspace_id and x.opportunity_id = target_opportunity_id for update;
 -- Turned off, or the lead was changed by a person meanwhile: leave it alone and look again another time.
 if cfg.mode = 'off' or l.version is distinct from a.lead_version then
  delete from rev_leads_private.sales_auto_leads x where x.workspace_id = target_workspace_id and x.opportunity_id = target_opportunity_id; return 'changed';
 end if;
 select * into o from public.opportunities x where x.workspace_id = target_workspace_id and x.id = target_opportunity_id;
 select * into c from public.contacts x where x.workspace_id = target_workspace_id and x.id = o.contact_id;
 if num ~ '^[A-Z0-9]{8}$' and coalesce(result->>'companyOk', '') = 'true' then
  update public.opportunities x set metadata = coalesce(x.metadata, '{}') || pg_catalog.jsonb_build_object('company_number', num, 'is_company', 'true'), updated_at = now() where x.workspace_id = target_workspace_id and x.id = o.id;
  l.corporate_status := 'company';
 end if;
 if coalesce(pg_catalog.btrim(c.email), '') = '' and em ~ '^[^@\s]+@[^@\s]+\.[^@\s]+$' and char_length(em) <= 254 then
  update public.contacts x set email = em, updated_at = now() where x.workspace_id = target_workspace_id and x.id = c.id;
 end if;
 if result->>'websiteStatus' in ('works','needs_work') and l.website_status = 'not_checked' then l.website_status := result->>'websiteStatus'; end if;
 why := nullif(pg_catalog.left(result->>'reason', 80), '');
 if o.stage not in ('new','qualified') or o.metadata->>'last_outcome_at' is not null then why := 'in_touch'; end if;
 if why is null then
  if char_length(result->>'subject') between 1 and 150 and char_length(result->>'body') between 1 and 5000 and char_length(result->>'observation') between 1 and 500 then
   l.email_subject := result->>'subject'; l.email_body := result->>'body'; l.observation := result->>'observation'; l.stage := 'proposal_drafted';
  else why := 'check_failed'; end if;
 end if;
 update rev_leads_private.lead_sales x set corporate_status = l.corporate_status, website_status = l.website_status, email_subject = l.email_subject, email_body = l.email_body, observation = l.observation, stage = l.stage,
  version = x.version + 1, updated_at = now() where x.workspace_id = target_workspace_id and x.opportunity_id = target_opportunity_id;
 if why is null and l.stage = 'proposal_drafted' then update public.opportunities x set stage = 'qualified', updated_at = now() where x.workspace_id = target_workspace_id and x.id = o.id; end if;
 update rev_leads_private.sales_auto_leads x set finding = pg_catalog.left(result->>'finding', 40), evidence = result->'evidence' where x.workspace_id = target_workspace_id and x.opportunity_id = target_opportunity_id;
 if why is null and cfg.mode = 'on' then why := rev_leads_private.schedule_sales_email(target_workspace_id, target_opportunity_id, null, 'auto'); if why is null then return 'scheduled'; end if; end if;
 -- Practice still says so when a real run would have been refused.
 if why is null then why := rev_leads_private.not_ready(target_workspace_id, target_opportunity_id); end if;
 update rev_leads_private.sales_auto_leads x set status = case when why is null then 'practice' else 'needs_you' end, reason = why, decided_at = now()
  where x.workspace_id = target_workspace_id and x.opportunity_id = target_opportunity_id;
 return case when why is null then 'practice' else 'needs_you' end;
end $$;

-- The panel on the Sales page.
create or replace function public.get_rev_sales_auto(target_workspace_id uuid) returns jsonb
language plpgsql stable security definer set search_path='' as $$
declare cfg rev_leads_private.sales_auto_settings; actor uuid := rev_leads_private.need_sales(target_workspace_id);
begin
 select * into cfg from rev_leads_private.sales_auto_settings a where a.workspace_id = target_workspace_id;
 if not found then return pg_catalog.jsonb_build_object('enabled', false); end if;
 return pg_catalog.jsonb_build_object('enabled', true, 'canChange', rev_leads_private.is_owner(target_workspace_id, actor), 'mode', cfg.mode, 'dailyNew', cfg.daily_new, 'closing', cfg.closing, 'version', cfg.version,
  'pausedReason', cfg.paused_reason, 'sendingReady', rev_leads_private.auto_sending_ready(target_workspace_id),
  'followUps', (select greatest(count(*) - 1, 0) from public.email_sequence_steps t where t.sequence_id = cfg.sequence_id),
  'nextMorning', case when rev_leads_private.auto_sending_ready(target_workspace_id) then rev_leads_private.next_send_morning(target_workspace_id) end,
  'waiting', (select count(*) from rev_leads_private.auto_candidates(target_workspace_id)),
  'leads', coalesce((select pg_catalog.jsonb_agg(q.j order by q.rank, q.at desc) from (
    select case z.st when 'scheduled' then 1 when 'practice' then 2 when 'needs_you' then 3 else 4 end rank, z.at,
     pg_catalog.jsonb_build_object('opportunityId', z.opportunity_id, 'business', z.business, 'email', z.email, 'status', z.st, 'reason', z.reason, 'subject', z.email_subject, 'body', z.email_body, 'at', z.at) j from (
     select a.opportunity_id, coalesce(c.company, c.name) business, c.email, a.reason, l.email_subject, l.email_body,
      case when a.status <> 'scheduled' then a.status when d.first_sent is not null then 'sent' when e.status = 'active' then 'scheduled' else 'stopped' end st,
      case when a.status = 'scheduled' and d.first_sent is not null then d.first_sent when a.status = 'scheduled' and e.status = 'active' then e.next_send_at else coalesce(e.ended_at, a.decided_at) end at
      from rev_leads_private.sales_auto_leads a join public.opportunities o on o.workspace_id = a.workspace_id and o.id = a.opportunity_id
      join public.contacts c on c.workspace_id = o.workspace_id and c.id = o.contact_id join rev_leads_private.lead_sales l on l.workspace_id = a.workspace_id and l.opportunity_id = a.opportunity_id
      left join public.email_sequence_enrolments e on e.workspace_id = a.workspace_id and e.id = a.enrolment_id
      left join lateral (select min(coalesce(x.finished_at, x.claimed_at)) first_sent from public.email_sequence_sends x where x.workspace_id = a.workspace_id and x.enrolment_id = a.enrolment_id and x.status <> 'failed') d on true
      where a.workspace_id = target_workspace_id and a.status not in ('checking','by_hand')) z
    where z.st <> 'sent' or z.at > now() - interval '14 days' order by 1, 2 desc limit 200) q), '[]'::jsonb));
end $$;

create or replace function public.set_rev_sales_auto(target_workspace_id uuid, expected_version bigint, new_mode text, new_daily integer, new_closing text) returns jsonb
language plpgsql security definer set search_path='' as $$
declare actor uuid := rev_leads_private.need_sales(target_workspace_id); cfg rev_leads_private.sales_auto_settings; txt text := nullif(pg_catalog.btrim(new_closing), ''); stopped int := 0;
begin
 if not rev_leads_private.is_owner(target_workspace_id, actor) then raise exception 'Owner required'; end if;
 select * into cfg from rev_leads_private.sales_auto_settings a where a.workspace_id = target_workspace_id for update;
 if not found then raise exception 'Sales unavailable'; end if;
 if cfg.version is distinct from expected_version then raise exception 'Settings changed'; end if;
 if new_mode is null or new_mode not in ('off','practice','on') or new_daily is null or new_daily not between 1 and 20 or char_length(txt) not between 20 and 1500 or txt ~ '[\[\]{}]' then raise exception 'Invalid details'; end if;
 if new_mode <> 'off' then
  if txt is null or txt !~* '(let me know|no thanks|unsubscribe)' then raise exception 'Opt-out line needed'; end if;
  if not rev_leads_private.auto_sending_ready(target_workspace_id) then raise exception 'Sending is off'; end if;
 end if;
 if new_mode <> 'on' and cfg.mode = 'on' then stopped := rev_leads_private.stop_all_auto(target_workspace_id); end if;
 -- Practice emails are written again, freshly checked, once it is really on.
 if new_mode = 'on' and cfg.mode <> 'on' then delete from rev_leads_private.sales_auto_leads a where a.workspace_id = target_workspace_id and a.status in ('practice','checking'); end if;
 update rev_leads_private.sales_auto_settings a set mode = new_mode, daily_new = new_daily, closing = txt, paused_reason = null, turned_on_by = case when new_mode = 'off' then a.turned_on_by else actor end,
  version = a.version + 1, updated_at = case when a.mode = new_mode then a.updated_at else now() end where a.workspace_id = target_workspace_id returning * into cfg;
 insert into public.audit_log(workspace_id, actor_user_id, actor_type, action, resource_type, metadata)
  values (target_workspace_id, actor, 'user', 'lead.sales_auto', 'workspace', pg_catalog.jsonb_build_object('mode', new_mode, 'daily', new_daily, 'stopped', stopped));
 return pg_catalog.jsonb_build_object('version', cfg.version, 'stopped', stopped);
end $$;

-- Stop one email. It stays stopped until someone sends it or asks REV to check again.
create or replace function public.stop_rev_sales_auto(target_workspace_id uuid, target_opportunity_id uuid) returns jsonb
language plpgsql security definer set search_path='' as $$
declare actor uuid := rev_leads_private.need_sales(target_workspace_id); a rev_leads_private.sales_auto_leads; sent boolean;
begin
 select * into a from rev_leads_private.sales_auto_leads x where x.workspace_id = target_workspace_id and x.opportunity_id = target_opportunity_id and x.status = 'scheduled' for update;
 if not found then raise exception 'Lead changed'; end if;
 update public.email_sequence_enrolments e set status = 'stopped', ended_at = now(), next_send_at = null, version = e.version + 1 where e.workspace_id = target_workspace_id and e.id = a.enrolment_id and e.status = 'active';
 sent := exists (select 1 from public.email_sequence_sends d where d.workspace_id = target_workspace_id and d.enrolment_id = a.enrolment_id);
 if not sent then
  update rev_leads_private.sales_auto_leads x set status = 'stopped', decided_at = now() where x.workspace_id = target_workspace_id and x.opportunity_id = target_opportunity_id;
  update rev_leads_private.lead_sales l set approval = 'not_approved', approved_email = null, approved_at = null, approved_by_user_id = null, stage = 'proposal_drafted', version = l.version + 1, updated_at = now()
   where l.workspace_id = target_workspace_id and l.opportunity_id = target_opportunity_id;
 end if;
 perform rev_leads_private.sales_log(target_workspace_id, actor, target_opportunity_id, '{"event":"unscheduled"}');
 return pg_catalog.jsonb_build_object('alreadySent', sent);
end $$;

-- Look at this lead again, after someone fixed what was missing.
create or replace function public.recheck_rev_sales_auto(target_workspace_id uuid, target_opportunity_id uuid) returns jsonb
language plpgsql security definer set search_path='' as $$
begin
 perform rev_leads_private.need_sales(target_workspace_id);
 delete from rev_leads_private.sales_auto_leads a where a.workspace_id = target_workspace_id and a.opportunity_id = target_opportunity_id and (a.status in ('needs_you','stopped','practice')
   or (a.status = 'scheduled' and exists (select 1 from public.email_sequence_enrolments e where e.workspace_id = a.workspace_id and e.id = a.enrolment_id and e.status <> 'active')
    and not exists (select 1 from public.email_sequence_sends d where d.workspace_id = a.workspace_id and d.enrolment_id = a.enrolment_id)));
 if not found then raise exception 'Lead changed'; end if;
 return '{"queued":true}'::jsonb;
end $$;

-- The owner sends the email saved on this lead, next working morning.
create or replace function public.send_rev_sales_email(target_workspace_id uuid, target_opportunity_id uuid, expected_version bigint) returns jsonb
language plpgsql security definer set search_path='' as $$
declare actor uuid := rev_leads_private.need_sales(target_workspace_id); l rev_leads_private.lead_sales; o public.opportunities; why text;
begin
 if not rev_leads_private.is_owner(target_workspace_id, actor) then raise exception 'Owner required'; end if;
 l := rev_leads_private.sales_row(target_workspace_id, target_opportunity_id);
 if l.version is distinct from expected_version then raise exception 'Lead changed'; end if;
 select * into o from public.opportunities x where x.workspace_id = target_workspace_id and x.id = target_opportunity_id;
 if o.stage not in ('new','qualified') then raise exception 'Already in touch'; end if;
 if exists (select 1 from rev_leads_private.sales_auto_leads a where a.workspace_id = target_workspace_id and a.opportunity_id = target_opportunity_id and a.status = 'by_hand') then raise exception 'Already in touch'; end if;
 why := rev_leads_private.schedule_sales_email(target_workspace_id, target_opportunity_id, actor, 'person');
 if why is not null then raise exception '%', why; end if;
 return pg_catalog.jsonb_build_object('sendAt', rev_leads_private.next_send_morning(target_workspace_id));
end $$;

revoke all on function rev_leads_private.sales_email_sent() from public, anon, authenticated;
revoke all on function rev_leads_private.stop_first_email_if_moved_on() from public, anon, authenticated;
revoke all on function rev_leads_private.in_touch(uuid, uuid) from public, anon, authenticated;
revoke all on function rev_leads_private.auto_candidates(uuid) from public, anon, authenticated;
revoke all on function rev_leads_private.auto_sending_ready(uuid) from public, anon, authenticated;
revoke all on function rev_leads_private.next_send_morning(uuid) from public, anon, authenticated;
revoke all on function rev_leads_private.schedule_sales_email(uuid, uuid, uuid, text) from public, anon, authenticated;
revoke all on function rev_leads_private.stop_all_auto(uuid) from public, anon, authenticated;
revoke all on function public.claim_rev_email_sequence_sends(integer, uuid) from public, anon, authenticated;
grant execute on function public.claim_rev_email_sequence_sends(integer, uuid) to service_role;
revoke all on function public.claim_rev_sales_auto(integer) from public, anon, authenticated;
grant execute on function public.claim_rev_sales_auto(integer) to service_role;
revoke all on function public.finish_rev_sales_auto(uuid, uuid, jsonb) from public, anon, authenticated;
grant execute on function public.finish_rev_sales_auto(uuid, uuid, jsonb) to service_role;
revoke all on function public.get_rev_sales_auto(uuid) from public, anon, authenticated;
grant execute on function public.get_rev_sales_auto(uuid) to authenticated;
revoke all on function public.set_rev_sales_auto(uuid, bigint, text, integer, text) from public, anon, authenticated;
grant execute on function public.set_rev_sales_auto(uuid, bigint, text, integer, text) to authenticated;
revoke all on function public.stop_rev_sales_auto(uuid, uuid) from public, anon, authenticated;
grant execute on function public.stop_rev_sales_auto(uuid, uuid) to authenticated;
revoke all on function public.recheck_rev_sales_auto(uuid, uuid) from public, anon, authenticated;
grant execute on function public.recheck_rev_sales_auto(uuid, uuid) to authenticated;
revoke all on function public.send_rev_sales_email(uuid, uuid, bigint) from public, anon, authenticated;
grant execute on function public.send_rev_sales_email(uuid, uuid, bigint) to authenticated;
commit;
notify pgrst, 'reload schema';
