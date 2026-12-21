-- REV Leads Inbox: replies from your leads and customers, in one place, answered from your own Outlook.
-- Every 15 minutes the email runner reads the sending mailbox's inbox (Outlook permission Mail.Read) and hands
-- REV the new messages. Only messages from people who are already leads or customers in this business are kept;
-- everything else (newsletters, LinkedIn, strangers) is dropped before it reaches the database.
-- Replies are sent from the same mailbox as a proper Outlook reply, so the conversation stays in one thread.
alter table public.email_sending_settings
 add column inbox_status text check (inbox_status is null or inbox_status in ('on', 'needs_permission')),
 add column inbox_checked_at timestamptz;

create table public.lead_inbox_messages (
 id uuid primary key default gen_random_uuid(),
 workspace_id uuid not null references public.workspaces(id) on delete cascade,
 contact_id uuid not null,
 opportunity_id uuid,
 direction text not null check (direction in ('in', 'out')),
 provider_message_id text check (provider_message_id is null or char_length(provider_message_id) between 1 and 400),
 reply_to_id uuid,
 from_email text not null check (char_length(from_email) between 3 and 320),
 from_name text check (from_name is null or char_length(from_name) <= 200),
 subject text check (subject is null or char_length(subject) <= 500),
 body text not null default '' check (char_length(body) <= 20000),
 received_at timestamptz not null,
 status text not null check (status in ('new', 'done', 'sending', 'sent', 'failed')),
 request_id uuid,
 sent_by_user_id uuid references auth.users(id),
 created_at timestamptz not null default now(),
 updated_at timestamptz not null default now(),
 unique (workspace_id, id),
 unique (workspace_id, provider_message_id),
 unique (workspace_id, request_id),
 foreign key (workspace_id, contact_id) references public.contacts(workspace_id, id) on delete cascade,
 check ((direction = 'in' and provider_message_id is not null and status in ('new', 'done') and request_id is null)
     or (direction = 'out' and reply_to_id is not null and request_id is not null and sent_by_user_id is not null and status in ('sending', 'sent', 'failed')))
);
create index lead_inbox_messages_list_idx on public.lead_inbox_messages (workspace_id, received_at desc);
create index lead_inbox_messages_contact_idx on public.lead_inbox_messages (workspace_id, contact_id, received_at);

alter table public.lead_inbox_messages enable row level security;
create policy rev_module_access_guard on public.lead_inbox_messages as restrictive for all to authenticated
 using (public.can_use_rev_module(workspace_id, 'growth')) with check (public.can_use_rev_module(workspace_id, 'growth'));
create policy members_read on public.lead_inbox_messages for select to authenticated using (public.is_active_workspace_member(workspace_id));
revoke all on public.lead_inbox_messages from anon;
revoke insert, update, delete on public.lead_inbox_messages from authenticated;
grant select on public.lead_inbox_messages to authenticated;

-- From when to read: the last check, at most 14 days back (the first check looks back 14 days).
create function public.get_rev_lead_inbox_since(target_workspace_id uuid)
returns timestamptz language sql stable security definer set search_path='' as $$
 select greatest(coalesce(s.inbox_checked_at, now() - interval '14 days'), now() - interval '14 days')
 from public.email_sending_settings s where s.workspace_id = target_workspace_id
$$;

-- Keep messages from known leads/customers; drop the rest. A first reply moves a new lead to "conversation".
create function public.record_rev_lead_inbox(target_workspace_id uuid, target_messages jsonb, target_checked_at timestamptz, target_status text)
returns jsonb language plpgsql security definer set search_path='' as $$
declare m jsonb; n int := 0; c public.contacts; opp uuid; at timestamptz; own text; inserted uuid;
begin
 if target_workspace_id is null or target_status not in ('on', 'needs_permission') or pg_catalog.jsonb_typeof(coalesce(target_messages, '[]'::jsonb)) <> 'array'
  or pg_catalog.jsonb_array_length(coalesce(target_messages, '[]'::jsonb)) > 500 then raise exception 'Valid messages required'; end if;
 select pg_catalog.lower(s.sender_email) into own from public.email_sending_settings s where s.workspace_id = target_workspace_id;
 for m in select * from pg_catalog.jsonb_array_elements(coalesce(target_messages, '[]'::jsonb)) loop
  if pg_catalog.jsonb_typeof(m->'id') <> 'string' or pg_catalog.jsonb_typeof(m->'email') <> 'string' or pg_catalog.jsonb_typeof(m->'received_at') <> 'string'
   or char_length(m->>'id') not between 1 and 400 then raise exception 'Valid messages required'; end if;
  at = (m->>'received_at')::timestamptz;
  if pg_catalog.lower(m->>'email') = own then continue; end if;
  select x.* into c from public.contacts x where x.workspace_id = target_workspace_id and pg_catalog.lower(x.email) = pg_catalog.lower(m->>'email')
   order by x.updated_at desc limit 1;
  if not found then continue; end if;
  select o.id into opp from public.opportunities o where o.workspace_id = target_workspace_id and o.contact_id = c.id order by o.created_at desc limit 1;
  inserted = null;
  insert into public.lead_inbox_messages (workspace_id, contact_id, opportunity_id, direction, provider_message_id, from_email, from_name, subject, body, received_at, status)
   values (target_workspace_id, c.id, opp, 'in', m->>'id', pg_catalog.lower(m->>'email'),
    nullif(pg_catalog.left(coalesce(m->>'name', ''), 200), ''), nullif(pg_catalog.left(coalesce(m->>'subject', ''), 500), ''),
    pg_catalog.left(coalesce(m->>'body', ''), 20000), at, 'new')
   on conflict (workspace_id, provider_message_id) do nothing returning id into inserted;
  if inserted is null then continue; end if;
  n = n + 1;
  update public.contacts x set last_interaction_at = greatest(coalesce(x.last_interaction_at, at), at) where x.workspace_id = target_workspace_id and x.id = c.id;
  if opp is not null then
   update public.opportunities o set last_activity_at = greatest(coalesce(o.last_activity_at, at), at), updated_at = now(),
    stage = case when o.stage in ('new', 'qualified', 'contacted') then 'conversation' else o.stage end
    where o.workspace_id = target_workspace_id and o.id = opp;
  end if;
  insert into public.audit_log(workspace_id, actor_user_id, actor_type, action, resource_type, resource_id, metadata)
   values (target_workspace_id, null, 'system', 'lead.inbox.received', 'lead_inbox_message', inserted, pg_catalog.jsonb_build_object('received_at', at));
 end loop;
 update public.email_sending_settings s set inbox_status = target_status,
  inbox_checked_at = case when target_status = 'on' and target_checked_at is not null and target_checked_at <= now() + interval '5 minutes'
   then greatest(coalesce(s.inbox_checked_at, target_checked_at), target_checked_at) else s.inbox_checked_at end
  where s.workspace_id = target_workspace_id;
 return pg_catalog.jsonb_build_object('kept', n);
end $$;

-- Reply step 1: check the person may reply, and note the reply before it is sent (replay-safe on request_id).
create function public.begin_rev_lead_inbox_reply(target_workspace_id uuid, initiating_user_id uuid, target_message_id uuid, target_request_id uuid, target_body text)
returns jsonb language plpgsql security definer set search_path='' as $$
declare orig public.lead_inbox_messages; prior public.lead_inbox_messages; s public.email_sending_settings; new_id uuid;
begin
 if target_workspace_id is null or initiating_user_id is null or target_message_id is null or target_request_id is null
  or target_body is null or char_length(pg_catalog.btrim(target_body)) = 0 or char_length(target_body) > 10000 then raise exception 'Valid reply required'; end if;
 if not exists (select 1 from public.workspace_members wm where wm.workspace_id = target_workspace_id and wm.user_id = initiating_user_id and wm.status = 'active')
  or not public.has_rev_module_access(target_workspace_id, initiating_user_id, 'growth') then raise exception 'Growth access required'; end if;
 select * into prior from public.lead_inbox_messages x where x.workspace_id = target_workspace_id and x.request_id = target_request_id;
 if found then
  if prior.reply_to_id <> target_message_id then raise exception 'Valid reply required'; end if;
  select * into orig from public.lead_inbox_messages x where x.workspace_id = target_workspace_id and x.id = prior.reply_to_id;
  return pg_catalog.jsonb_build_object('reply_id', prior.id, 'status', prior.status, 'provider_message_id', orig.provider_message_id, 'replay', true);
 end if;
 select * into orig from public.lead_inbox_messages x where x.workspace_id = target_workspace_id and x.id = target_message_id and x.direction = 'in';
 if not found then raise exception 'Message not found'; end if;
 select * into s from public.email_sending_settings x where x.workspace_id = target_workspace_id and x.enabled and x.sender_connection_id is not null;
 if not found or s.sender_email is null then raise exception 'Mailbox not connected'; end if;
 insert into public.lead_inbox_messages (workspace_id, contact_id, opportunity_id, direction, reply_to_id, from_email, subject, body, received_at, status, request_id, sent_by_user_id)
  values (target_workspace_id, orig.contact_id, orig.opportunity_id, 'out', orig.id, pg_catalog.lower(s.sender_email),
   pg_catalog.left('Re: ' || coalesce(orig.subject, ''), 500), target_body, now(), 'sending', target_request_id, initiating_user_id)
  returning id into new_id;
 insert into public.audit_log(workspace_id, actor_user_id, actor_type, action, resource_type, resource_id, metadata)
  values (target_workspace_id, initiating_user_id, 'user', 'lead.inbox.reply_started', 'lead_inbox_message', new_id, pg_catalog.jsonb_build_object('reply_to', orig.id));
 return pg_catalog.jsonb_build_object('reply_id', new_id, 'status', 'sending', 'provider_message_id', orig.provider_message_id, 'replay', false,
  'signature', s.signature);
end $$;

-- Reply step 2: what Outlook said. A sent reply also marks the message done.
create function public.finish_rev_lead_inbox_reply(target_workspace_id uuid, target_reply_id uuid, target_outcome text)
returns jsonb language plpgsql security definer set search_path='' as $$
declare r public.lead_inbox_messages;
begin
 if target_outcome not in ('sent', 'failed') then raise exception 'Valid outcome required'; end if;
 update public.lead_inbox_messages x set status = target_outcome, updated_at = now()
  where x.workspace_id = target_workspace_id and x.id = target_reply_id and x.direction = 'out' and x.status = 'sending' returning * into r;
 if not found then raise exception 'Reply not found'; end if;
 if target_outcome = 'sent' then
  update public.lead_inbox_messages x set status = 'done', updated_at = now() where x.workspace_id = target_workspace_id and x.id = r.reply_to_id and x.status = 'new';
  update public.contacts x set last_interaction_at = now() where x.workspace_id = target_workspace_id and x.id = r.contact_id;
 end if;
 insert into public.audit_log(workspace_id, actor_user_id, actor_type, action, resource_type, resource_id, metadata)
  values (target_workspace_id, r.sent_by_user_id, 'user', 'lead.inbox.reply_' || target_outcome, 'lead_inbox_message', r.id, '{}'::jsonb);
 return pg_catalog.jsonb_build_object('reply_id', r.id, 'status', r.status);
end $$;

-- Mark a message done (or new again). Any active member with Leads.
create function public.set_rev_lead_inbox_status(target_workspace_id uuid, target_message_id uuid, target_status text)
returns jsonb language plpgsql security definer set search_path='' as $$
declare actor uuid := auth.uid(); r public.lead_inbox_messages;
begin
 if actor is null or target_status not in ('new', 'done') then raise exception 'Valid status required'; end if;
 if not exists (select 1 from public.workspace_members wm where wm.workspace_id = target_workspace_id and wm.user_id = actor and wm.status = 'active')
  or not public.has_rev_module_access(target_workspace_id, actor, 'growth') then raise exception 'Growth access required'; end if;
 update public.lead_inbox_messages x set status = target_status, updated_at = now()
  where x.workspace_id = target_workspace_id and x.id = target_message_id and x.direction = 'in' returning * into r;
 if not found then raise exception 'Message not found'; end if;
 return pg_catalog.jsonb_build_object('id', r.id, 'status', r.status);
end $$;

revoke all on function public.get_rev_lead_inbox_since(uuid) from public, anon, authenticated;
revoke all on function public.record_rev_lead_inbox(uuid, jsonb, timestamptz, text) from public, anon, authenticated;
revoke all on function public.begin_rev_lead_inbox_reply(uuid, uuid, uuid, uuid, text) from public, anon, authenticated;
revoke all on function public.finish_rev_lead_inbox_reply(uuid, uuid, text) from public, anon, authenticated;
revoke all on function public.set_rev_lead_inbox_status(uuid, uuid, text) from public, anon;
grant execute on function public.get_rev_lead_inbox_since(uuid) to service_role;
grant execute on function public.record_rev_lead_inbox(uuid, jsonb, timestamptz, text) to service_role;
grant execute on function public.begin_rev_lead_inbox_reply(uuid, uuid, uuid, uuid, text) to service_role;
grant execute on function public.finish_rev_lead_inbox_reply(uuid, uuid, text) to service_role;
grant execute on function public.set_rev_lead_inbox_status(uuid, uuid, text) to authenticated;
