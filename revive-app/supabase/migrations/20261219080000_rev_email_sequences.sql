-- Email follow-up sequences for leads (Email Automation module).
-- A business writes up to 5 steps; leads are enrolled; a scheduler sends due steps from the business's
-- own mailbox. Safety: sending is OFF until the business switches it on, a daily limit applies,
-- every email carries an unsubscribe link, suppressions are checked before every send, a reply stops
-- the sequence, and only companies can be enrolled (UK PECR). Nothing here talks to a mail provider.
begin;

create schema if not exists rev_email_private;
revoke all on schema rev_email_private from public, anon, authenticated;

-- Per-workspace switch and limits. Absent row = sending off.
create table public.email_sending_settings (
 workspace_id uuid primary key references public.workspaces(id) on delete cascade,
 enabled boolean not null default false,
 daily_limit integer not null default 30 check (daily_limit between 1 and 200),
 send_from_hour smallint not null default 9 check (send_from_hour between 0 and 23),
 send_until_hour smallint not null default 17 check (send_until_hour between 1 and 24),
 timezone text not null default 'Europe/London',
 sender_name text check (sender_name is null or char_length(sender_name) between 1 and 80),
 business_address text check (business_address is null or char_length(business_address) between 1 and 300),
 version bigint not null default 1,
 updated_by_user_id uuid,
 updated_at timestamptz not null default now(),
 check (send_until_hour > send_from_hour)
);

create table public.email_sequences (
 id uuid primary key default gen_random_uuid(),
 workspace_id uuid not null references public.workspaces(id) on delete cascade,
 name text not null check (char_length(name) between 1 and 80 and name = btrim(name)),
 active boolean not null default true,
 version bigint not null default 1,
 created_by_user_id uuid not null,
 created_at timestamptz not null default now(),
 updated_at timestamptz not null default now(),
 unique (workspace_id, id)
);

create table public.email_sequence_steps (
 workspace_id uuid not null,
 sequence_id uuid not null,
 position smallint not null check (position between 1 and 5),
 delay_days smallint not null check (delay_days between 0 and 30),
 subject text not null check (char_length(subject) between 1 and 150),
 body text not null check (char_length(body) between 1 and 5000),
 primary key (sequence_id, position),
 foreign key (workspace_id, sequence_id) references public.email_sequences(workspace_id, id) on delete cascade
);

create table public.email_sequence_enrolments (
 id uuid primary key default gen_random_uuid(),
 workspace_id uuid not null,
 sequence_id uuid not null,
 opportunity_id uuid not null,
 contact_id uuid not null,
 email text not null,
 status text not null default 'active' check (status in ('active','completed','replied','unsubscribed','stopped','failed')),
 next_position smallint not null default 1 check (next_position between 1 and 6),
 next_send_at timestamptz,
 enrolled_by_user_id uuid not null,
 enrolled_at timestamptz not null default now(),
 ended_at timestamptz,
 unsubscribe_token uuid not null default gen_random_uuid() unique,
 version bigint not null default 1,
 unique (workspace_id, id),
 foreign key (workspace_id, sequence_id) references public.email_sequences(workspace_id, id),
 foreign key (workspace_id, contact_id) references public.contacts(workspace_id, id),
 check ((status = 'active') = (ended_at is null))
);
create unique index email_sequence_enrolments_one_active on public.email_sequence_enrolments(workspace_id, contact_id) where status = 'active';
create index email_sequence_enrolments_due on public.email_sequence_enrolments(next_send_at) where status = 'active';

create table public.email_sequence_sends (
 id uuid primary key default gen_random_uuid(),
 workspace_id uuid not null,
 enrolment_id uuid not null,
 position smallint not null,
 status text not null default 'claimed' check (status in ('claimed','sent','failed','unknown')),
 subject text not null,
 provider_message_id text,
 claimed_at timestamptz not null default now(),
 finished_at timestamptz,
 unique (enrolment_id, position),
 foreign key (workspace_id, enrolment_id) references public.email_sequence_enrolments(workspace_id, id) on delete cascade
);
create index email_sequence_sends_daily on public.email_sequence_sends(workspace_id, claimed_at);

create table rev_email_private.request_log (
 request_id uuid primary key,
 workspace_id uuid not null,
 actor_user_id uuid not null,
 action text not null,
 input jsonb not null,
 result jsonb not null,
 created_at timestamptz not null default now()
);
revoke all on rev_email_private.request_log from public, anon, authenticated, service_role;

-- RLS: members with Growth access read; all writes go through service-role functions.
do $$ declare t text; begin
 foreach t in array array['email_sending_settings','email_sequences','email_sequence_steps','email_sequence_enrolments','email_sequence_sends'] loop
  execute format('alter table public.%I enable row level security', t);
  execute format('revoke all on public.%I from public, anon, authenticated', t);
  execute format('grant select on public.%I to authenticated', t);
  execute format('grant all on public.%I to service_role', t);
  execute format('create policy rev_module_access_guard on public.%I as restrictive for all to authenticated using (public.can_use_rev_module(workspace_id, %L)) with check (public.can_use_rev_module(workspace_id, %L))', t, 'growth', 'growth');
  execute format('create policy members_read on public.%I for select to authenticated using (public.is_active_workspace_member(workspace_id))', t);
 end loop; end $$;

create function rev_email_private.require_manager(ws uuid, actor uuid) returns void
language plpgsql stable security definer set search_path='' as $$
begin
 if not exists (select 1 from public.workspace_members m where m.workspace_id = ws and m.user_id = actor and m.status = 'active' and m.role in ('owner','admin'))
  or not public.has_rev_module_access(ws, actor, 'growth') then raise exception 'Owner or admin required'; end if;
end $$;

create function rev_email_private.replay(rid uuid, ws uuid, actor uuid, act text, inp jsonb) returns jsonb
language plpgsql security definer set search_path='' as $$
declare r rev_email_private.request_log;
begin
 perform pg_catalog.pg_advisory_xact_lock(pg_catalog.hashtextextended(rid::text, 0));
 select * into r from rev_email_private.request_log l where l.request_id = rid;
 if not found then return null; end if;
 if r.workspace_id <> ws or r.actor_user_id <> actor or r.action <> act or r.input <> inp then raise exception 'Request unavailable'; end if;
 return r.result;
end $$;

-- Save settings (the on/off switch lives here).
create function public.save_rev_email_sending_settings(target_workspace_id uuid, initiating_user_id uuid, target_request_id uuid,
 target_enabled boolean, target_daily_limit integer, target_send_from_hour smallint, target_send_until_hour smallint,
 target_sender_name text, target_business_address text, expected_version bigint)
returns jsonb language plpgsql security definer set search_path='' as $$
declare inp jsonb; prior jsonb; cur public.email_sending_settings; saved public.email_sending_settings; res jsonb;
begin
 if target_workspace_id is null or initiating_user_id is null or target_request_id is null or target_enabled is null or expected_version is null then raise exception 'Valid settings required'; end if;
 perform rev_email_private.require_manager(target_workspace_id, initiating_user_id);
 inp = pg_catalog.jsonb_build_object('enabled',target_enabled,'daily_limit',target_daily_limit,'from',target_send_from_hour,'until',target_send_until_hour,'sender',target_sender_name,'address',target_business_address,'v',expected_version);
 prior = rev_email_private.replay(target_request_id, target_workspace_id, initiating_user_id, 'settings', inp);
 if prior is not null then return prior; end if;
 if target_enabled and (target_business_address is null or target_sender_name is null) then raise exception 'Sender name and business address required'; end if;
 select * into cur from public.email_sending_settings s where s.workspace_id = target_workspace_id for update;
 if coalesce(cur.version, 0) <> expected_version then raise exception 'Settings changed'; end if;
 insert into public.email_sending_settings as s (workspace_id, enabled, daily_limit, send_from_hour, send_until_hour, sender_name, business_address, updated_by_user_id)
  values (target_workspace_id, target_enabled, target_daily_limit, target_send_from_hour, target_send_until_hour, target_sender_name, target_business_address, initiating_user_id)
  on conflict (workspace_id) do update set enabled = excluded.enabled, daily_limit = excluded.daily_limit, send_from_hour = excluded.send_from_hour,
   send_until_hour = excluded.send_until_hour, sender_name = excluded.sender_name, business_address = excluded.business_address,
   updated_by_user_id = excluded.updated_by_user_id, updated_at = now(), version = s.version + 1
  returning * into saved;
 res = pg_catalog.jsonb_build_object('workspace_id', saved.workspace_id, 'enabled', saved.enabled, 'version', saved.version);
 insert into public.audit_log(workspace_id, actor_user_id, actor_type, action, resource_type, resource_id, metadata)
  values (target_workspace_id, initiating_user_id, 'user', case when target_enabled then 'email.sending.enabled' else 'email.sending.disabled' end, 'workspace', target_workspace_id, pg_catalog.jsonb_build_object('daily_limit', saved.daily_limit));
 insert into rev_email_private.request_log values (target_request_id, target_workspace_id, initiating_user_id, 'settings', inp, res);
 return res;
end $$;

-- Create or update a sequence with all its steps at once.
create function public.save_rev_email_sequence(target_workspace_id uuid, initiating_user_id uuid, target_request_id uuid,
 target_sequence_id uuid, target_name text, target_active boolean, target_steps jsonb, expected_version bigint)
returns jsonb language plpgsql security definer set search_path='' as $$
declare inp jsonb; prior jsonb; seq public.email_sequences; res jsonb; step jsonb; pos int := 0; prev_delay int := -1;
begin
 if target_workspace_id is null or initiating_user_id is null or target_request_id is null or target_name is null or target_active is null
  or expected_version is null or pg_catalog.jsonb_typeof(target_steps) <> 'array' or pg_catalog.jsonb_array_length(target_steps) not between 1 and 5 then raise exception 'Valid sequence required'; end if;
 perform rev_email_private.require_manager(target_workspace_id, initiating_user_id);
 inp = pg_catalog.jsonb_build_object('id',target_sequence_id,'name',target_name,'active',target_active,'steps',target_steps,'v',expected_version);
 prior = rev_email_private.replay(target_request_id, target_workspace_id, initiating_user_id, 'sequence', inp);
 if prior is not null then return prior; end if;
 if target_sequence_id is null then
  if expected_version <> 0 then raise exception 'Sequence changed'; end if;
  insert into public.email_sequences(workspace_id, name, active, created_by_user_id) values (target_workspace_id, target_name, target_active, initiating_user_id) returning * into seq;
 else
  update public.email_sequences s set name = target_name, active = target_active, version = s.version + 1, updated_at = now()
   where s.workspace_id = target_workspace_id and s.id = target_sequence_id and s.version = expected_version returning * into seq;
  if seq.id is null then raise exception 'Sequence changed'; end if;
  delete from public.email_sequence_steps t where t.sequence_id = seq.id;
 end if;
 for step in select * from pg_catalog.jsonb_array_elements(target_steps) loop
  pos = pos + 1;
  if (step->>'delay_days')::int < prev_delay or (pos = 1 and (step->>'delay_days')::int <> 0) then raise exception 'Valid sequence required'; end if;
  prev_delay = (step->>'delay_days')::int;
  insert into public.email_sequence_steps(workspace_id, sequence_id, position, delay_days, subject, body)
   values (target_workspace_id, seq.id, pos, (step->>'delay_days')::smallint, step->>'subject', step->>'body');
 end loop;
 res = pg_catalog.jsonb_build_object('sequence_id', seq.id, 'workspace_id', seq.workspace_id, 'version', seq.version, 'steps', pos);
 insert into public.audit_log(workspace_id, actor_user_id, actor_type, action, resource_type, resource_id, metadata)
  values (target_workspace_id, initiating_user_id, 'user', 'email.sequence.saved', 'email_sequence', seq.id, pg_catalog.jsonb_build_object('steps', pos, 'active', target_active));
 insert into rev_email_private.request_log values (target_request_id, target_workspace_id, initiating_user_id, 'sequence', inp, res);
 return res;
end $$;

-- Enrol leads. Skips (never errors on) leads that are not safe to email.
create function public.enrol_rev_email_sequence(target_workspace_id uuid, initiating_user_id uuid, target_request_id uuid,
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

-- Stop one enrolment by hand.
create function public.stop_rev_email_enrolment(target_workspace_id uuid, initiating_user_id uuid, target_enrolment_id uuid)
returns jsonb language plpgsql security definer set search_path='' as $$
declare e public.email_sequence_enrolments;
begin
 if not exists (select 1 from public.workspace_members m where m.workspace_id = target_workspace_id and m.user_id = initiating_user_id and m.status = 'active')
  or not public.has_rev_module_access(target_workspace_id, initiating_user_id, 'growth') then raise exception 'Growth access required'; end if;
 update public.email_sequence_enrolments x set status = 'stopped', ended_at = now(), next_send_at = null, version = x.version + 1
  where x.workspace_id = target_workspace_id and x.id = target_enrolment_id and x.status = 'active' returning * into e;
 if e.id is null then raise exception 'Enrolment unavailable'; end if;
 return pg_catalog.jsonb_build_object('enrolment_id', e.id, 'status', e.status);
end $$;

-- Ends enrolments whose contact replied, unsubscribed or was suppressed. Safe to call any time.
create function rev_email_private.end_finished_enrolments() returns integer
language plpgsql security definer set search_path='' as $$
declare n1 int; n2 int;
begin
 update public.email_sequence_enrolments e set status = 'unsubscribed', ended_at = now(), next_send_at = null, version = e.version + 1
  where e.status = 'active' and exists (select 1 from public.contact_suppressions x where x.workspace_id = e.workspace_id and x.contact_id = e.contact_id);
 get diagnostics n1 = row_count;
 update public.email_sequence_enrolments e set status = 'replied', ended_at = now(), next_send_at = null, version = e.version + 1
  where e.status = 'active' and exists (select 1 from public.rev_email_messages m where m.workspace_id = e.workspace_id and m.direction = 'inbound'
   and (m.contact_id = e.contact_id or pg_catalog.lower(m.sender_email) = e.email) and m.received_at >= e.enrolled_at);
 get diagnostics n2 = row_count;
 return n1 + n2;
end $$;

-- The sender claims due steps. Checks the switch, the hour window, the daily limit and suppressions
-- inside one transaction, and writes the send row BEFORE anything is sent (no double sends).
create function public.claim_rev_email_sequence_sends(target_limit integer, target_workspace_id uuid default null)
returns jsonb language plpgsql security definer set search_path='' as $$
declare out jsonb := '[]'::jsonb; e record; st public.email_sequence_steps; sent_today int; local_hour int; sid uuid; c public.contacts;
begin
 if target_limit is null or target_limit not between 1 and 200 then raise exception 'Valid limit required'; end if;
 perform rev_email_private.end_finished_enrolments();
 for e in select x.*, s.daily_limit, s.send_from_hour, s.send_until_hour, s.timezone, s.sender_name, s.business_address
   from public.email_sequence_enrolments x join public.email_sending_settings s on s.workspace_id = x.workspace_id and s.enabled
   join public.email_sequences q on q.workspace_id = x.workspace_id and q.id = x.sequence_id and q.active
   where x.status = 'active' and x.next_send_at <= now() and (target_workspace_id is null or x.workspace_id = target_workspace_id) order by x.next_send_at limit target_limit for update of x skip locked loop
  local_hour = extract(hour from now() at time zone e.timezone);
  if local_hour < e.send_from_hour or local_hour >= e.send_until_hour then continue; end if;
  perform pg_catalog.pg_advisory_xact_lock(pg_catalog.hashtextextended('email-daily:' || e.workspace_id::text, 0));
  select count(*) into sent_today from public.email_sequence_sends d where d.workspace_id = e.workspace_id
   and d.claimed_at >= (pg_catalog.date_trunc('day', now() at time zone e.timezone) at time zone e.timezone);
  if sent_today >= e.daily_limit then continue; end if;
  if exists (select 1 from public.contact_suppressions x where x.workspace_id = e.workspace_id and x.contact_id = e.contact_id) then continue; end if;
  select * into st from public.email_sequence_steps t where t.sequence_id = e.sequence_id and t.position = e.next_position;
  if not found then
   update public.email_sequence_enrolments x set status = 'completed', ended_at = now(), next_send_at = null, version = x.version + 1 where x.id = e.id;
   continue;
  end if;
  select * into c from public.contacts k where k.workspace_id = e.workspace_id and k.id = e.contact_id;
  insert into public.email_sequence_sends(workspace_id, enrolment_id, position, subject) values (e.workspace_id, e.id, st.position, st.subject)
   on conflict (enrolment_id, position) do nothing returning id into sid;
  if sid is null then continue; end if;
  update public.email_sequence_enrolments x set next_position = st.position + 1,
   next_send_at = coalesce(now() + pg_catalog.make_interval(days => (select n.delay_days - st.delay_days from public.email_sequence_steps n where n.sequence_id = e.sequence_id and n.position = st.position + 1)), now()),
   version = x.version + 1 where x.id = e.id;
  out = out || pg_catalog.jsonb_build_object('send_id', sid, 'workspace_id', e.workspace_id, 'enrolment_id', e.id, 'to', e.email,
   'subject', st.subject, 'body', st.body, 'contact_name', c.name, 'company', c.company, 'sender_name', e.sender_name,
   'business_address', e.business_address, 'unsubscribe_token', e.unsubscribe_token);
 end loop;
 return out;
end $$;

create function public.record_rev_email_sequence_send(target_send_id uuid, target_outcome text, target_provider_message_id text)
returns jsonb language plpgsql security definer set search_path='' as $$
declare d public.email_sequence_sends;
begin
 if target_outcome not in ('sent','failed','unknown') then raise exception 'Valid outcome required'; end if;
 update public.email_sequence_sends s set status = target_outcome, provider_message_id = target_provider_message_id, finished_at = now()
  where s.id = target_send_id and s.status = 'claimed' returning * into d;
 if d.id is null then raise exception 'Send unavailable'; end if;
 if target_outcome = 'failed' then
  update public.email_sequence_enrolments x set status = 'failed', ended_at = now(), next_send_at = null, version = x.version + 1 where x.id = d.enrolment_id and x.status = 'active';
 end if;
 return pg_catalog.jsonb_build_object('send_id', d.id, 'status', d.status);
end $$;

-- Public unsubscribe by token (the link in every email). Idempotent.
create function public.unsubscribe_rev_email(target_token uuid)
returns jsonb language plpgsql security definer set search_path='' as $$
declare e public.email_sequence_enrolments;
begin
 select * into e from public.email_sequence_enrolments x where x.unsubscribe_token = target_token;
 if not found then raise exception 'Link unavailable'; end if;
 insert into public.contact_suppressions(workspace_id, contact_id, reason) values (e.workspace_id, e.contact_id, 'unsubscribed') on conflict do nothing;
 perform rev_email_private.end_finished_enrolments();
 return pg_catalog.jsonb_build_object('unsubscribed', true);
end $$;

revoke all on function public.save_rev_email_sending_settings(uuid,uuid,uuid,boolean,integer,smallint,smallint,text,text,bigint) from public, anon, authenticated;
revoke all on function public.save_rev_email_sequence(uuid,uuid,uuid,uuid,text,boolean,jsonb,bigint) from public, anon, authenticated;
revoke all on function public.enrol_rev_email_sequence(uuid,uuid,uuid,uuid,uuid[]) from public, anon, authenticated;
revoke all on function public.stop_rev_email_enrolment(uuid,uuid,uuid) from public, anon, authenticated;
revoke all on function public.claim_rev_email_sequence_sends(integer,uuid) from public, anon, authenticated;
revoke all on function public.record_rev_email_sequence_send(uuid,text,text) from public, anon, authenticated;
revoke all on function public.unsubscribe_rev_email(uuid) from public, anon, authenticated;
revoke all on function rev_email_private.require_manager(uuid,uuid) from public, anon, authenticated;
revoke all on function rev_email_private.replay(uuid,uuid,uuid,text,jsonb) from public, anon, authenticated;
revoke all on function rev_email_private.end_finished_enrolments() from public, anon, authenticated;
grant execute on function public.save_rev_email_sending_settings(uuid,uuid,uuid,boolean,integer,smallint,smallint,text,text,bigint) to service_role;
grant execute on function public.save_rev_email_sequence(uuid,uuid,uuid,uuid,text,boolean,jsonb,bigint) to service_role;
grant execute on function public.enrol_rev_email_sequence(uuid,uuid,uuid,uuid,uuid[]) to service_role;
grant execute on function public.stop_rev_email_enrolment(uuid,uuid,uuid) to service_role;
grant execute on function public.claim_rev_email_sequence_sends(integer,uuid) to service_role;
grant execute on function public.record_rev_email_sequence_send(uuid,text,text) to service_role;
grant execute on function public.unsubscribe_rev_email(uuid) to service_role;

commit;
