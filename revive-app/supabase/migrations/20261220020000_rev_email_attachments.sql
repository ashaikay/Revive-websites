-- REV Email Automation: attach images and documents to sequence emails.
-- Files live in a private bucket and are uploaded only through the rev-email-attachment-upload function.
-- Up to 3 files per email and 2.5 MB in total, so each email stays inside Outlook's 4 MB send limit.
insert into storage.buckets (id, name, public, file_size_limit, allowed_mime_types)
values ('rev-email-attachments', 'rev-email-attachments', false, 2621440, array[
 'application/pdf', 'image/png', 'image/jpeg', 'image/gif', 'text/plain', 'text/csv',
 'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
 'application/vnd.openxmlformats-officedocument.presentationml.presentation'])
on conflict (id) do nothing;
do $$ begin
 if not exists (select 1 from storage.buckets where id = 'rev-email-attachments' and public = false and file_size_limit = 2621440) then
  raise exception 'Email attachment bucket configuration conflict'; end if;
end $$;

create table public.email_attachments (
 id uuid primary key,
 workspace_id uuid not null references public.workspaces(id),
 original_name text not null check (char_length(original_name) between 1 and 180 and original_name !~ '[\\/[:cntrl:]]'),
 mime_type text not null check (mime_type in ('application/pdf', 'image/png', 'image/jpeg', 'image/gif', 'text/plain', 'text/csv',
  'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
  'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
  'application/vnd.openxmlformats-officedocument.presentationml.presentation')),
 size_bytes integer not null check (size_bytes between 1 and 2621440),
 sha256 text not null check (sha256 ~ '^[0-9a-f]{64}$'),
 storage_path text not null unique check (storage_path like workspace_id::text || '/' || id::text || '.%' and storage_path not like '%..%'),
 created_by_user_id uuid not null,
 created_at timestamptz not null default now(),
 unique (workspace_id, id)
);
alter table public.email_attachments enable row level security;
revoke all on public.email_attachments from public, anon, authenticated;
grant select on public.email_attachments to authenticated;
grant all on public.email_attachments to service_role;
create policy rev_module_access_guard on public.email_attachments as restrictive for all to authenticated
 using (public.can_use_rev_module(workspace_id, 'growth')) with check (public.can_use_rev_module(workspace_id, 'growth'));
create policy members_read on public.email_attachments for select to authenticated using (public.is_active_workspace_member(workspace_id));

-- Which files go with each email (in order). Checked against the workspace when the sequence is saved.
alter table public.email_sequence_steps add column attachment_ids uuid[] not null default '{}'
 check (cardinality(attachment_ids) <= 3);

-- Called by the upload function after it has stored the file (service role only).
create function public.save_rev_email_attachment(target_workspace_id uuid, initiating_user_id uuid, target_attachment_id uuid,
 target_original_name text, target_mime_type text, target_size_bytes integer, target_sha256 text, target_storage_path text)
returns jsonb language plpgsql security definer set search_path='' as $$
declare saved public.email_attachments;
begin
 if target_workspace_id is null or initiating_user_id is null or target_attachment_id is null then raise exception 'Valid attachment required'; end if;
 perform rev_email_private.require_manager(target_workspace_id, initiating_user_id);
 select * into saved from public.email_attachments a where a.id = target_attachment_id;
 if saved.id is not null then
  -- Same request retried: return it only if it is the same file.
  if saved.workspace_id <> target_workspace_id or saved.sha256 <> target_sha256 or saved.storage_path <> target_storage_path then raise exception 'Valid attachment required'; end if;
 else
  insert into public.email_attachments(id, workspace_id, original_name, mime_type, size_bytes, sha256, storage_path, created_by_user_id)
   values (target_attachment_id, target_workspace_id, target_original_name, target_mime_type, target_size_bytes, target_sha256, target_storage_path, initiating_user_id)
   returning * into saved;
  insert into public.audit_log(workspace_id, actor_user_id, actor_type, action, resource_type, resource_id, metadata)
   values (target_workspace_id, initiating_user_id, 'user', 'email.attachment.uploaded', 'email_attachment', saved.id,
    pg_catalog.jsonb_build_object('mime_type', saved.mime_type, 'size_bytes', saved.size_bytes));
 end if;
 return pg_catalog.jsonb_build_object('attachment_id', saved.id, 'workspace_id', saved.workspace_id, 'original_name', saved.original_name,
  'mime_type', saved.mime_type, 'size_bytes', saved.size_bytes);
end $$;
revoke all on function public.save_rev_email_attachment(uuid,uuid,uuid,text,text,integer,text,text) from public, anon, authenticated;
grant execute on function public.save_rev_email_attachment(uuid,uuid,uuid,text,text,integer,text,text) to service_role;

-- Same function as 20261220010000, plus each step's attachment_ids (up to 3, this workspace's, 2.5 MB in total).
create or replace function public.save_rev_email_sequence(target_workspace_id uuid, initiating_user_id uuid, target_request_id uuid,
 target_sequence_id uuid, target_name text, target_active boolean, target_steps jsonb, expected_version bigint)
returns jsonb language plpgsql security definer set search_path='' as $$
declare inp jsonb; prior jsonb; seq public.email_sequences; res jsonb; step jsonb; pos int := 0; prev_delay int := -1; files uuid[]; found_count int; total bigint;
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
  files = '{}';
  if step ? 'attachment_ids' then
   if pg_catalog.jsonb_typeof(step->'attachment_ids') <> 'array' or pg_catalog.jsonb_array_length(step->'attachment_ids') > 3 then raise exception 'Valid sequence required'; end if;
   select coalesce(array_agg(v::uuid order by o), '{}') into files from pg_catalog.jsonb_array_elements_text(step->'attachment_ids') with ordinality as x(v, o);
   select count(*), coalesce(sum(a.size_bytes), 0) into found_count, total from public.email_attachments a where a.workspace_id = target_workspace_id and a.id = any(files);
   if found_count <> cardinality(files) or (select count(distinct f) from unnest(files) f) <> cardinality(files) or total > 2621440 then raise exception 'Valid sequence required'; end if;
  end if;
  insert into public.email_sequence_steps(workspace_id, sequence_id, position, delay_days, subject, body, attachment_ids)
   values (target_workspace_id, seq.id, pos, (step->>'delay_days')::smallint, step->>'subject', step->>'body', files);
 end loop;
 res = pg_catalog.jsonb_build_object('sequence_id', seq.id, 'workspace_id', seq.workspace_id, 'version', seq.version, 'steps', pos);
 insert into public.audit_log(workspace_id, actor_user_id, actor_type, action, resource_type, resource_id, metadata)
  values (target_workspace_id, initiating_user_id, 'user', 'email.sequence.saved', 'email_sequence', seq.id, pg_catalog.jsonb_build_object('steps', pos, 'active', target_active));
 insert into rev_email_private.request_log values (target_request_id, target_workspace_id, initiating_user_id, 'sequence', inp, res);
 return res;
end $$;

-- Same claim as 20261220010000, plus the step's files (name, type and where they are stored).
create or replace function public.claim_rev_email_sequence_sends(target_limit integer, target_workspace_id uuid default null)
returns jsonb language plpgsql security definer set search_path='' as $$
declare out jsonb := '[]'::jsonb; recent int; e record; st public.email_sequence_steps; sent_today int; local_hour int; sid uuid; c public.contacts; files jsonb;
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
  select count(*) into recent from public.email_sequence_sends d where d.workspace_id = e.workspace_id and d.claimed_at > now() - interval '14 minutes';
  if recent >= greatest(1, ceil(e.daily_limit::numeric * 15 / ((e.send_until_hour - e.send_from_hour) * 60))) then continue; end if;
  if exists (select 1 from public.contact_suppressions x where x.workspace_id = e.workspace_id and x.contact_id = e.contact_id) then continue; end if;
  select * into st from public.email_sequence_steps t where t.sequence_id = e.sequence_id and t.position = e.next_position;
  if not found then
   update public.email_sequence_enrolments x set status = 'completed', ended_at = now(), next_send_at = null, version = x.version + 1 where x.id = e.id;
   continue;
  end if;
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
   'business_address', e.business_address, 'signature', e.signature, 'unsubscribe_token', e.unsubscribe_token, 'attachments', files);
 end loop;
 return out;
end $$;
