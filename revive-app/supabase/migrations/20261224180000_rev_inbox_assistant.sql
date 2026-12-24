-- Inbox assistant: reads a customer's message and prepares a reply for a person to check and send.
-- It never sends anything. OFF for every business until an owner or admin turns it on, and the
-- function also needs REV_INBOX_ASSISTANT=on plus an AI key. A monthly limit caps the cost.
begin;

create table public.inbox_assistant_settings (
 workspace_id uuid primary key references public.workspaces(id) on delete cascade,
 enabled boolean not null default false,
 monthly_limit integer not null default 200 check (monthly_limit between 0 and 5000),
 updated_by_user_id uuid references auth.users(id),
 updated_at timestamptz not null default now()
);

create table public.inbox_assistant_drafts (
 id uuid primary key default gen_random_uuid(),
 workspace_id uuid not null references public.workspaces(id) on delete cascade,
 message_id uuid not null references public.lead_inbox_messages(id) on delete cascade,
 requested_by_user_id uuid not null references auth.users(id),
 status text not null default 'preparing' check (status in ('preparing', 'ready', 'failed')),
 kind text check (kind in ('sales', 'service', 'needs_you')),
 urgent boolean not null default false,
 reason text check (char_length(reason) <= 300),
 next_step text check (char_length(next_step) <= 300),
 reply text check (char_length(reply) <= 5000),
 model text check (char_length(model) <= 80),
 input_tokens integer check (input_tokens >= 0),
 output_tokens integer check (output_tokens >= 0),
 created_at timestamptz not null default now(),
 finished_at timestamptz,
 check (status <> 'ready' or (kind is not null and reason is not null and reply is not null))
);
create index inbox_assistant_drafts_message_idx on public.inbox_assistant_drafts (workspace_id, message_id, created_at desc);
create index inbox_assistant_drafts_month_idx on public.inbox_assistant_drafts (workspace_id, created_at);

alter table public.inbox_assistant_settings enable row level security;
alter table public.inbox_assistant_drafts enable row level security;
create policy rev_module_access_guard on public.inbox_assistant_drafts as restrictive for all to authenticated
 using (public.can_use_rev_module(workspace_id, 'growth')) with check (public.can_use_rev_module(workspace_id, 'growth'));
create policy members_read on public.inbox_assistant_drafts for select to authenticated using (public.is_active_workspace_member(workspace_id));
create policy members_read on public.inbox_assistant_settings for select to authenticated using (public.is_active_workspace_member(workspace_id));
revoke all on public.inbox_assistant_settings, public.inbox_assistant_drafts from anon, authenticated;
grant select on public.inbox_assistant_settings, public.inbox_assistant_drafts to authenticated;
grant all on public.inbox_assistant_settings, public.inbox_assistant_drafts to service_role;

-- On/off switch. Owners and admins only.
create function public.set_rev_inbox_assistant(target_workspace_id uuid, target_enabled boolean) returns jsonb
language plpgsql security definer set search_path = '' as $$
declare actor uuid := auth.uid();
begin
 if actor is null or target_enabled is null or not public.has_workspace_role(target_workspace_id, array['owner', 'admin'])
  or not public.has_rev_module_access(target_workspace_id, actor, 'growth') then raise exception 'Owner or admin required'; end if;
 insert into public.inbox_assistant_settings as s (workspace_id, enabled, updated_by_user_id) values (target_workspace_id, target_enabled, actor)
  on conflict (workspace_id) do update set enabled = excluded.enabled, updated_by_user_id = actor, updated_at = now();
 insert into public.audit_log(workspace_id, actor_user_id, actor_type, action, resource_type, resource_id, metadata)
  values (target_workspace_id, actor, 'user', 'inbox.assistant.' || case when target_enabled then 'on' else 'off' end, 'workspace', target_workspace_id, '{}'::jsonb);
 return pg_catalog.jsonb_build_object('enabled', target_enabled);
end $$;

-- Step 1: check the person and the limits, reserve one use, and hand back only what the reply needs.
create function public.begin_rev_inbox_assist(target_workspace_id uuid, initiating_user_id uuid, target_message_id uuid) returns jsonb
language plpgsql security definer set search_path = '' as $$
declare s public.inbox_assistant_settings; m public.lead_inbox_messages; p public.business_profiles; c public.contacts; used integer; new_id uuid; deal_stage text;
begin
 if target_workspace_id is null or initiating_user_id is null or target_message_id is null then raise exception 'Valid message required'; end if;
 if not exists (select 1 from public.workspace_members wm where wm.workspace_id = target_workspace_id and wm.user_id = initiating_user_id and wm.status = 'active')
  or not public.has_rev_module_access(target_workspace_id, initiating_user_id, 'growth') then raise exception 'Growth access required'; end if;
 -- The lock makes two people (or two taps) take turns, so the limit can't be passed.
 select * into s from public.inbox_assistant_settings x where x.workspace_id = target_workspace_id for update;
 if not found or not s.enabled then raise exception 'Assistant off'; end if;
 select * into m from public.lead_inbox_messages x where x.workspace_id = target_workspace_id and x.id = target_message_id and x.direction = 'in';
 if not found then raise exception 'Message not found'; end if;
 select * into p from public.business_profiles x where x.workspace_id = target_workspace_id;
 if not found then raise exception 'Business details required'; end if;
 if exists (select 1 from public.inbox_assistant_drafts d where d.workspace_id = target_workspace_id and d.message_id = m.id
  and d.status = 'preparing' and d.created_at > now() - interval '2 minutes') then raise exception 'Already preparing'; end if;
 select count(*) into used from public.inbox_assistant_drafts d where d.workspace_id = target_workspace_id and d.created_at >= pg_catalog.date_trunc('month', now());
 if used >= s.monthly_limit then raise exception 'Monthly limit reached'; end if;

 insert into public.inbox_assistant_drafts (workspace_id, message_id, requested_by_user_id) values (target_workspace_id, m.id, initiating_user_id) returning id into new_id;
 select * into c from public.contacts x where x.workspace_id = target_workspace_id and x.id = m.contact_id;
 select o.stage into deal_stage from public.opportunities o where o.workspace_id = target_workspace_id and o.id = m.opportunity_id;
 return pg_catalog.jsonb_build_object('draftId', new_id,
  'business', pg_catalog.jsonb_build_object('name', p.business_name, 'description', p.description, 'website', p.website, 'serviceAreas', p.service_areas,
    'openingHours', p.opening_hours, 'phone', p.phone, 'contactEmail', p.contact_email, 'address', p.address, 'tone', p.tone, 'brandVoice', p.brand_voice,
    'faqs', p.faqs, 'neverSay', p.never_say,
    'services', coalesce((select pg_catalog.jsonb_agg(pg_catalog.jsonb_build_object('name', x.name, 'description', x.description, 'price', x.price_information) order by x.name)
      from public.business_services x where x.workspace_id = target_workspace_id and x.active), '[]'::jsonb)),
  'person', pg_catalog.jsonb_build_object('name', c.name, 'company', c.company, 'isCustomer', coalesce(deal_stage = 'won' or c.lifecycle = 'customer', false),
    'doNotContact', exists (select 1 from public.contact_suppressions x where x.workspace_id = target_workspace_id and x.contact_id = m.contact_id)),
  'messageId', m.id,
  'messages', (select pg_catalog.jsonb_agg(pg_catalog.jsonb_build_object('id', t.id, 'direction', t.direction, 'subject', t.subject, 'body', pg_catalog.left(t.body, 4000), 'at', t.received_at) order by t.received_at, t.id)
    from (select * from public.lead_inbox_messages x where x.workspace_id = target_workspace_id and x.contact_id = m.contact_id
      and x.received_at <= m.received_at and (x.direction = 'in' or x.status = 'sent') order by (x.id = m.id) desc, x.received_at desc limit 10) t));
end $$;

-- Step 2: keep the result. target_result null = it did not work. A failed try still counts towards the limit, because it may have cost money.
create function public.finish_rev_inbox_assist(target_workspace_id uuid, target_draft_id uuid, target_result jsonb) returns jsonb
language plpgsql security definer set search_path = '' as $$
declare d public.inbox_assistant_drafts;
begin
 update public.inbox_assistant_drafts x set status = case when target_result is null then 'failed' else 'ready' end, finished_at = now(),
   kind = target_result->>'kind', urgent = coalesce((target_result->>'urgent')::boolean, false), reason = pg_catalog.left(target_result->>'reason', 300),
   next_step = pg_catalog.left(target_result->>'nextStep', 300), reply = pg_catalog.left(target_result->>'reply', 5000), model = pg_catalog.left(target_result->>'model', 80),
   input_tokens = (target_result->>'inputTokens')::integer, output_tokens = (target_result->>'outputTokens')::integer
  where x.workspace_id = target_workspace_id and x.id = target_draft_id and x.status = 'preparing' returning * into d;
 if not found then raise exception 'Draft unavailable'; end if;
 return pg_catalog.jsonb_build_object('status', d.status);
end $$;

revoke all on function public.set_rev_inbox_assistant(uuid, boolean) from public, anon;
grant execute on function public.set_rev_inbox_assistant(uuid, boolean) to authenticated;
revoke all on function public.begin_rev_inbox_assist(uuid, uuid, uuid) from public, anon, authenticated;
revoke all on function public.finish_rev_inbox_assist(uuid, uuid, jsonb) from public, anon, authenticated;
grant execute on function public.begin_rev_inbox_assist(uuid, uuid, uuid) to service_role;
grant execute on function public.finish_rev_inbox_assist(uuid, uuid, jsonb) to service_role;

commit;
