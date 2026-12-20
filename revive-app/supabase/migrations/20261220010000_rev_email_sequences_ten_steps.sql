-- REV Email Automation: up to 10 emails per sequence over up to 90 days, each at least a day apart;
-- sends spread across the sending window; an optional signature on every email.
-- delay_days stays "days after the first email" (cumulative), so a 10-email sequence can run for 3 months.
alter table public.email_sequence_steps drop constraint email_sequence_steps_position_check;
alter table public.email_sequence_steps add constraint email_sequence_steps_position_check check (position between 1 and 10);
alter table public.email_sequence_steps drop constraint email_sequence_steps_delay_days_check;
alter table public.email_sequence_steps add constraint email_sequence_steps_delay_days_check check (delay_days between 0 and 90);
alter table public.email_sequence_enrolments drop constraint email_sequence_enrolments_next_position_check;
alter table public.email_sequence_enrolments add constraint email_sequence_enrolments_next_position_check check (next_position between 1 and 11);

-- Same function as 20261219080000, with the step limit raised from 5 to 10.
create or replace function public.save_rev_email_sequence(target_workspace_id uuid, initiating_user_id uuid, target_request_id uuid,
 target_sequence_id uuid, target_name text, target_active boolean, target_steps jsonb, expected_version bigint)
returns jsonb language plpgsql security definer set search_path='' as $$
declare inp jsonb; prior jsonb; seq public.email_sequences; res jsonb; step jsonb; pos int := 0; prev_delay int := -1;
begin
 if target_workspace_id is null or initiating_user_id is null or target_request_id is null or target_name is null or target_active is null
  or expected_version is null or pg_catalog.jsonb_typeof(target_steps) <> 'array' or pg_catalog.jsonb_array_length(target_steps) not between 1 and 10 then raise exception 'Valid sequence required'; end if;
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
  if (step->>'delay_days')::int <= prev_delay or (pos = 1 and (step->>'delay_days')::int <> 0) then raise exception 'Valid sequence required'; end if;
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

-- The business's own signature (plain text, links allowed), shown above the address and unsubscribe line.
alter table public.email_sending_settings add column signature text check (signature is null or char_length(signature) between 1 and 1000);

create function public.save_rev_email_signature(target_workspace_id uuid, initiating_user_id uuid, target_signature text)
returns jsonb language plpgsql security definer set search_path='' as $$
declare saved public.email_sending_settings;
begin
 if target_workspace_id is null or initiating_user_id is null or (target_signature is not null and char_length(target_signature) not between 1 and 1000) then raise exception 'Valid settings required'; end if;
 perform rev_email_private.require_manager(target_workspace_id, initiating_user_id);
 insert into public.email_sending_settings as s (workspace_id, signature, updated_by_user_id) values (target_workspace_id, target_signature, initiating_user_id)
  on conflict (workspace_id) do update set signature = excluded.signature, updated_by_user_id = excluded.updated_by_user_id, updated_at = now(), version = s.version + 1
  returning * into saved;
 insert into public.audit_log(workspace_id, actor_user_id, actor_type, action, resource_type, resource_id, metadata)
  values (target_workspace_id, initiating_user_id, 'user', 'email.signature.saved', 'workspace', target_workspace_id, pg_catalog.jsonb_build_object('has_signature', saved.signature is not null));
 return pg_catalog.jsonb_build_object('workspace_id', saved.workspace_id, 'version', saved.version);
end $$;
revoke all on function public.save_rev_email_signature(uuid,uuid,text) from public, anon, authenticated;
grant execute on function public.save_rev_email_signature(uuid,uuid,text) to service_role;

-- Same claim as 20261219080000, plus the even spread and the signature.
create or replace function public.claim_rev_email_sequence_sends(target_limit integer, target_workspace_id uuid default null)
returns jsonb language plpgsql security definer set search_path='' as $$
declare out jsonb := '[]'::jsonb; recent int; e record; st public.email_sequence_steps; sent_today int; local_hour int; sid uuid; c public.contacts;
begin
 if target_limit is null or target_limit not between 1 and 200 then raise exception 'Valid limit required'; end if;
 perform rev_email_private.end_finished_enrolments();
 for e in select x.*, s.daily_limit, s.send_from_hour, s.send_until_hour, s.timezone, s.sender_name, s.business_address, s.signature
   from public.email_sequence_enrolments x join public.email_sending_settings s on s.workspace_id = x.workspace_id and s.enabled
   join public.email_sequences q on q.workspace_id = x.workspace_id and q.id = x.sequence_id and q.active
   where x.status = 'active' and x.next_send_at <= now() and (target_workspace_id is null or x.workspace_id = target_workspace_id) order by x.next_send_at limit target_limit for update of x skip locked loop
  local_hour = extract(hour from now() at time zone e.timezone);
  if local_hour < e.send_from_hour or local_hour >= e.send_until_hour then continue; end if;
  perform pg_catalog.pg_advisory_xact_lock(pg_catalog.hashtextextended('email-daily:' || e.workspace_id::text, 0));
  select count(*) into sent_today from public.email_sequence_sends d where d.workspace_id = e.workspace_id
   and d.claimed_at >= (pg_catalog.date_trunc('day', now() at time zone e.timezone) at time zone e.timezone);
  if sent_today >= e.daily_limit then continue; end if;
  -- Spread sends across the sending window: at most this business's daily limit divided evenly into
  -- 15-minute runs (at least 1), so a big batch of leads never goes out back to back.
  select count(*) into recent from public.email_sequence_sends d where d.workspace_id = e.workspace_id and d.claimed_at > now() - interval '14 minutes';
  if recent >= greatest(1, ceil(e.daily_limit::numeric * 15 / ((e.send_until_hour - e.send_from_hour) * 60))) then continue; end if;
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
   'business_address', e.business_address, 'signature', e.signature, 'unsubscribe_token', e.unsubscribe_token);
 end loop;
 return out;
end $$;
