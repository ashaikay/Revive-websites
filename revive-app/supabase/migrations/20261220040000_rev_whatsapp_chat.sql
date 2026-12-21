-- REV WhatsApp chat (Meta WhatsApp Business Platform, Cloud API).
-- Each business connects its own WhatsApp number; Meta bills that business. Messages arrive through the
-- rev-whatsapp-webhook function (signed by Meta) and replies go out through rev-whatsapp-send.
-- Free-form replies are only allowed within 24 hours of the customer's last message (Meta's rule).
create table public.whatsapp_settings (
 workspace_id uuid primary key references public.workspaces(id) on delete cascade,
 phone_number_id text not null unique check (phone_number_id ~ '^[0-9]{5,30}$'),
 display_number text check (display_number is null or char_length(display_number) between 4 and 30),
 enabled boolean not null default false,
 monthly_limit integer not null default 1000 check (monthly_limit between 0 and 100000),
 version bigint not null default 1,
 updated_by_user_id uuid,
 updated_at timestamptz not null default now()
);

create table public.whatsapp_conversations (
 id uuid primary key default gen_random_uuid(),
 workspace_id uuid not null references public.workspaces(id) on delete cascade,
 wa_id text not null check (wa_id ~ '^[0-9]{6,20}$'),
 profile_name text check (profile_name is null or char_length(profile_name) <= 200),
 contact_id uuid,
 last_inbound_at timestamptz,
 last_message_at timestamptz not null default now(),
 unread integer not null default 0 check (unread >= 0),
 unique (workspace_id, wa_id),
 unique (workspace_id, id)
);

create table public.whatsapp_messages (
 id uuid primary key default gen_random_uuid(),
 workspace_id uuid not null references public.workspaces(id) on delete cascade,
 conversation_id uuid not null,
 direction text not null check (direction in ('inbound', 'outbound')),
 wa_message_id text unique check (wa_message_id is null or char_length(wa_message_id) between 1 and 200),
 kind text not null default 'text' check (kind in ('text', 'image', 'document', 'audio', 'video', 'sticker', 'location', 'contacts', 'button', 'interactive', 'reaction', 'template', 'other')),
 body text check (body is null or char_length(body) <= 4096),
 status text not null check (status in ('received', 'sending', 'sent', 'delivered', 'read', 'failed')),
 sent_by_user_id uuid,
 created_at timestamptz not null default now(),
 foreign key (workspace_id, conversation_id) references public.whatsapp_conversations(workspace_id, id) on delete cascade
);
create index whatsapp_messages_conversation on public.whatsapp_messages(conversation_id, created_at);
create index whatsapp_conversations_recent on public.whatsapp_conversations(workspace_id, last_message_at desc);

-- RLS: members with Growth access read; all writes go through service-role functions.
do $$ declare t text; begin
 foreach t in array array['whatsapp_settings','whatsapp_conversations','whatsapp_messages'] loop
  execute format('alter table public.%I enable row level security', t);
  execute format('revoke all on public.%I from public, anon, authenticated', t);
  execute format('grant select on public.%I to authenticated', t);
  execute format('grant all on public.%I to service_role', t);
  execute format('create policy rev_module_access_guard on public.%I as restrictive for all to authenticated using (public.can_use_rev_module(workspace_id, %L)) with check (public.can_use_rev_module(workspace_id, %L))', t, 'growth', 'growth');
  execute format('create policy members_read on public.%I for select to authenticated using (public.is_active_workspace_member(workspace_id))', t);
 end loop; end $$;

-- Owner/admin connects the number (phone number ID from Meta's WhatsApp > API Setup page).
create function public.save_rev_whatsapp_settings(target_workspace_id uuid, initiating_user_id uuid, target_phone_number_id text,
 target_display_number text, target_enabled boolean, target_monthly_limit integer, expected_version bigint)
returns jsonb language plpgsql security definer set search_path='' as $$
declare saved public.whatsapp_settings; cur public.whatsapp_settings;
begin
 if target_workspace_id is null or initiating_user_id is null or target_phone_number_id is null or target_enabled is null or target_monthly_limit is null or expected_version is null then raise exception 'Valid settings required'; end if;
 if not exists (select 1 from public.workspace_members m where m.workspace_id = target_workspace_id and m.user_id = initiating_user_id and m.status = 'active' and m.role in ('owner','admin'))
  or not public.has_rev_module_access(target_workspace_id, initiating_user_id, 'growth') then raise exception 'Owner or admin required'; end if;
 if exists (select 1 from public.whatsapp_settings s where s.phone_number_id = target_phone_number_id and s.workspace_id <> target_workspace_id) then raise exception 'Number in use'; end if;
 select * into cur from public.whatsapp_settings s where s.workspace_id = target_workspace_id for update;
 if coalesce(cur.version, 0) <> expected_version then raise exception 'Settings changed'; end if;
 insert into public.whatsapp_settings as s (workspace_id, phone_number_id, display_number, enabled, monthly_limit, updated_by_user_id)
  values (target_workspace_id, target_phone_number_id, target_display_number, target_enabled, target_monthly_limit, initiating_user_id)
  on conflict (workspace_id) do update set phone_number_id = excluded.phone_number_id, display_number = excluded.display_number, enabled = excluded.enabled,
   monthly_limit = excluded.monthly_limit, updated_by_user_id = excluded.updated_by_user_id, updated_at = now(), version = s.version + 1
  returning * into saved;
 insert into public.audit_log(workspace_id, actor_user_id, actor_type, action, resource_type, resource_id, metadata)
  values (target_workspace_id, initiating_user_id, 'user', 'whatsapp.settings.saved', 'workspace', target_workspace_id, pg_catalog.jsonb_build_object('enabled', saved.enabled, 'monthly_limit', saved.monthly_limit));
 return pg_catalog.jsonb_build_object('workspace_id', saved.workspace_id, 'version', saved.version, 'enabled', saved.enabled);
end $$;

-- Webhook: one incoming message. Idempotent on Meta's message id. Matches a contact by phone number when it can.
create function public.record_rev_whatsapp_inbound(target_phone_number_id text, target_wa_id text, target_profile_name text,
 target_wa_message_id text, target_kind text, target_body text, target_sent_at timestamptz)
returns jsonb language plpgsql security definer set search_path='' as $$
declare st public.whatsapp_settings; conv public.whatsapp_conversations; mid uuid; matched uuid;
begin
 select * into st from public.whatsapp_settings s where s.phone_number_id = target_phone_number_id;
 if st.workspace_id is null then return pg_catalog.jsonb_build_object('status', 'unknown_number'); end if;
 if target_wa_id !~ '^[0-9]{6,20}$' or target_wa_message_id is null then raise exception 'Valid message required'; end if;
 if exists (select 1 from public.whatsapp_messages m where m.wa_message_id = target_wa_message_id) then return pg_catalog.jsonb_build_object('status', 'duplicate'); end if;
 select k.id into matched from public.contacts k where k.workspace_id = st.workspace_id and k.phone is not null
  and pg_catalog.regexp_replace(pg_catalog.regexp_replace(k.phone, '[^0-9]', '', 'g'), '^0', '44') = target_wa_id limit 1;
 insert into public.whatsapp_conversations as c (workspace_id, wa_id, profile_name, contact_id, last_inbound_at, last_message_at, unread)
  values (st.workspace_id, target_wa_id, left(target_profile_name, 200), matched, coalesce(target_sent_at, now()), now(), 1)
  on conflict (workspace_id, wa_id) do update set profile_name = coalesce(excluded.profile_name, c.profile_name), contact_id = coalesce(c.contact_id, excluded.contact_id),
   last_inbound_at = greatest(coalesce(c.last_inbound_at, excluded.last_inbound_at), excluded.last_inbound_at), last_message_at = now(), unread = c.unread + 1
  returning * into conv;
 insert into public.whatsapp_messages(workspace_id, conversation_id, direction, wa_message_id, kind, body, status, created_at)
  values (st.workspace_id, conv.id, 'inbound', target_wa_message_id, case when target_kind in ('text','image','document','audio','video','sticker','location','contacts','button','interactive','reaction') then target_kind else 'other' end,
   left(target_body, 4096), 'received', coalesce(target_sent_at, now()))
  on conflict (wa_message_id) do nothing returning id into mid;
 return pg_catalog.jsonb_build_object('status', 'stored', 'conversation_id', conv.id, 'message_id', mid);
end $$;

-- Webhook: delivery receipts for our own messages. Status only moves forward.
create function public.record_rev_whatsapp_status(target_phone_number_id text, target_wa_message_id text, target_status text)
returns void language plpgsql security definer set search_path='' as $$
begin
 if target_status not in ('sent','delivered','read','failed') then return; end if;
 update public.whatsapp_messages m set status = target_status
  from public.whatsapp_settings s
  where s.phone_number_id = target_phone_number_id and m.workspace_id = s.workspace_id and m.wa_message_id = target_wa_message_id and m.direction = 'outbound'
   and (target_status = 'failed' or array_position(array['sending','sent','delivered','read'], m.status) < array_position(array['sending','sent','delivered','read'], target_status));
end $$;

-- Send step 1: check the rules and write the message BEFORE it goes to Meta (no double sends).
-- Any active member with Growth access can reply. Refuses when the 24-hour window is closed or the monthly limit is used.
create function public.begin_rev_whatsapp_send(target_workspace_id uuid, initiating_user_id uuid, target_conversation_id uuid, target_request_id uuid, target_body text)
returns jsonb language plpgsql security definer set search_path='' as $$
declare st public.whatsapp_settings; conv public.whatsapp_conversations; used int; existing public.whatsapp_messages;
begin
 if target_workspace_id is null or initiating_user_id is null or target_conversation_id is null or target_request_id is null
  or target_body is null or char_length(pg_catalog.btrim(target_body)) = 0 or char_length(target_body) > 4096 then raise exception 'Valid message required'; end if;
 if not exists (select 1 from public.workspace_members m where m.workspace_id = target_workspace_id and m.user_id = initiating_user_id and m.status = 'active')
  or not public.has_rev_module_access(target_workspace_id, initiating_user_id, 'growth') then raise exception 'Growth access required'; end if;
 select * into existing from public.whatsapp_messages m where m.id = target_request_id;
 if existing.id is not null then
  if existing.workspace_id <> target_workspace_id or existing.conversation_id <> target_conversation_id then raise exception 'Valid message required'; end if;
  return pg_catalog.jsonb_build_object('message_id', existing.id, 'status', existing.status, 'replay', true);
 end if;
 select * into st from public.whatsapp_settings s where s.workspace_id = target_workspace_id;
 if st.workspace_id is null or not st.enabled then raise exception 'WhatsApp off'; end if;
 select * into conv from public.whatsapp_conversations c where c.workspace_id = target_workspace_id and c.id = target_conversation_id for update;
 if conv.id is null then raise exception 'Conversation unavailable'; end if;
 if conv.last_inbound_at is null or conv.last_inbound_at < now() - interval '24 hours' then raise exception 'Window closed'; end if;
 perform pg_catalog.pg_advisory_xact_lock(pg_catalog.hashtextextended('whatsapp-month:' || target_workspace_id::text, 0));
 select count(*) into used from public.whatsapp_messages m where m.workspace_id = target_workspace_id and m.direction = 'outbound' and m.created_at >= pg_catalog.date_trunc('month', now());
 if used >= st.monthly_limit then raise exception 'Monthly limit reached'; end if;
 insert into public.whatsapp_messages(id, workspace_id, conversation_id, direction, kind, body, status, sent_by_user_id)
  values (target_request_id, target_workspace_id, conv.id, 'outbound', 'text', target_body, 'sending', initiating_user_id);
 update public.whatsapp_conversations c set last_message_at = now(), unread = 0 where c.id = conv.id;
 return pg_catalog.jsonb_build_object('message_id', target_request_id, 'status', 'sending', 'to', conv.wa_id, 'phone_number_id', st.phone_number_id, 'replay', false);
end $$;

-- Send step 2: record what Meta said.
create function public.finish_rev_whatsapp_send(target_message_id uuid, target_wa_message_id text, target_ok boolean)
returns void language plpgsql security definer set search_path='' as $$
begin
 update public.whatsapp_messages m set status = case when target_ok then 'sent' else 'failed' end, wa_message_id = coalesce(target_wa_message_id, m.wa_message_id)
  where m.id = target_message_id and m.direction = 'outbound' and m.status = 'sending';
end $$;

-- Opening a chat marks it read.
create function public.mark_rev_whatsapp_read(target_workspace_id uuid, initiating_user_id uuid, target_conversation_id uuid)
returns void language plpgsql security definer set search_path='' as $$
begin
 if not exists (select 1 from public.workspace_members m where m.workspace_id = target_workspace_id and m.user_id = initiating_user_id and m.status = 'active')
  or not public.has_rev_module_access(target_workspace_id, initiating_user_id, 'growth') then raise exception 'Growth access required'; end if;
 update public.whatsapp_conversations c set unread = 0 where c.workspace_id = target_workspace_id and c.id = target_conversation_id;
end $$;

do $$ declare f text; begin
 foreach f in array array['save_rev_whatsapp_settings(uuid,uuid,text,text,boolean,integer,bigint)', 'record_rev_whatsapp_inbound(text,text,text,text,text,text,timestamptz)',
  'record_rev_whatsapp_status(text,text,text)', 'begin_rev_whatsapp_send(uuid,uuid,uuid,uuid,text)', 'finish_rev_whatsapp_send(uuid,text,boolean)', 'mark_rev_whatsapp_read(uuid,uuid,uuid)'] loop
  execute format('revoke all on function public.%s from public, anon, authenticated', f);
  execute format('grant execute on function public.%s to service_role', f);
 end loop; end $$;
