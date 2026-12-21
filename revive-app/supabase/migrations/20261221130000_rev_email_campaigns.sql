-- REV Email Campaigns: one email, written once, sent to hundreds of leads and customers.
-- Each person gets their OWN email (only their address in "To"), personalised with their name and company,
-- from the business's own Outlook mailbox, so nobody sees anyone else and it reads like a personal note.
-- Safety: nothing sends until the owner/admin presses Send; sending is spread evenly across the sending
-- hours under a daily cap (Microsoft 365 is not built for mass mail); unsubscribed and blocked people are
-- skipped now and at the moment of sending; cold leads must be companies (UK PECR); nobody gets the same
-- campaign twice; every email carries the unsubscribe link (the runner adds it, as for sequences).
begin;

-- Campaigns' own daily cap. Follow-up sequence emails sent today count toward it too, and go first.
alter table public.email_sending_settings
 add column campaign_daily_limit integer not null default 300 check (campaign_daily_limit between 1 and 500);

create table public.email_campaigns (
 id uuid primary key default gen_random_uuid(),
 workspace_id uuid not null references public.workspaces(id) on delete cascade,
 name text not null check (char_length(name) between 1 and 80 and name = btrim(name)),
 subject text not null check (char_length(subject) between 1 and 150),
 body text not null check (char_length(body) between 1 and 10000),
 attachment_ids uuid[] not null default '{}' check (cardinality(attachment_ids) <= 3),
 audience jsonb not null default '{"groups":["leads"],"stages":[],"skip_in_sequence":true}'::jsonb,
 status text not null default 'draft' check (status in ('draft','sending','paused','done','cancelled')),
 send_after timestamptz,
 skipped jsonb not null default '{}'::jsonb,
 version bigint not null default 1,
 created_by_user_id uuid not null,
 created_at timestamptz not null default now(),
 updated_at timestamptz not null default now(),
 started_at timestamptz,
 finished_at timestamptz,
 unique (workspace_id, id),
 check ((status = 'draft') = (started_at is null))
);
create index email_campaigns_sending on public.email_campaigns(workspace_id) where status = 'sending';

-- One row per person. Name, company and opening line are copied when the campaign starts, so the
-- email matches the preview. A test row (is_test) goes to the business's own mailbox only.
create table public.email_campaign_recipients (
 id uuid primary key default gen_random_uuid(),
 workspace_id uuid not null,
 campaign_id uuid not null,
 contact_id uuid,
 opportunity_id uuid,
 email text not null check (char_length(email) between 3 and 320 and email = lower(btrim(email))),
 contact_name text,
 company text,
 opener text,
 is_test boolean not null default false,
 status text not null default 'queued' check (status in ('queued','claimed','sent','failed','unknown','skipped','cancelled')),
 skip_reason text check (skip_reason is null or skip_reason in ('suppressed')),
 unsubscribe_token uuid not null default gen_random_uuid() unique,
 provider_message_id text,
 created_at timestamptz not null default now(),
 claimed_at timestamptz,
 finished_at timestamptz,
 unique (workspace_id, id),
 foreign key (workspace_id, campaign_id) references public.email_campaigns(workspace_id, id) on delete cascade,
 foreign key (workspace_id, contact_id) references public.contacts(workspace_id, id),
 check (is_test or contact_id is not null),
 check ((status = 'skipped') = (skip_reason is not null))
);
-- Nobody gets the same campaign twice (tests excepted: they go to the business itself).
create unique index email_campaign_recipients_once on public.email_campaign_recipients(campaign_id, email) where not is_test;
create index email_campaign_recipients_queue on public.email_campaign_recipients(campaign_id, created_at) where status = 'queued';
create index email_campaign_recipients_daily on public.email_campaign_recipients(workspace_id, claimed_at) where not is_test;

do $$ declare t text; begin
 foreach t in array array['email_campaigns','email_campaign_recipients'] loop
  execute format('alter table public.%I enable row level security', t);
  execute format('revoke all on public.%I from public, anon, authenticated', t);
  execute format('grant select on public.%I to authenticated', t);
  execute format('grant all on public.%I to service_role', t);
  execute format('create policy rev_module_access_guard on public.%I as restrictive for all to authenticated using (public.can_use_rev_module(workspace_id, %L)) with check (public.can_use_rev_module(workspace_id, %L))', t, 'growth', 'growth');
  execute format('create policy members_read on public.%I for select to authenticated using (public.is_active_workspace_member(workspace_id))', t);
 end loop; end $$;

-- Who a campaign would reach, and why anyone is left out. reason null = will get the email.
-- Customers: contacts marked customer/former customer, or with a won deal (soft opt-in).
-- Leads: everyone else, and only if the lead is a company (UK PECR: no cold email to individuals or sole traders).
create function rev_email_private.campaign_audience(ws uuid, audience jsonb)
returns table(contact_id uuid, opportunity_id uuid, email text, contact_name text, company text, opener text, reason text)
language plpgsql stable security definer set search_path='' as $$
declare grps text[]; stages text[]; skip_seq boolean;
begin
 if pg_catalog.jsonb_typeof(audience) <> 'object' or pg_catalog.jsonb_typeof(audience->'groups') <> 'array'
  or pg_catalog.jsonb_typeof(coalesce(audience->'stages', '[]'::jsonb)) <> 'array' then raise exception 'Valid campaign required'; end if;
 select coalesce(pg_catalog.array_agg(g), '{}') into grps from pg_catalog.jsonb_array_elements_text(audience->'groups') g;
 select coalesce(pg_catalog.array_agg(s), '{}') into stages from pg_catalog.jsonb_array_elements_text(coalesce(audience->'stages', '[]'::jsonb)) s;
 skip_seq = coalesce((audience->>'skip_in_sequence')::boolean, true);
 if pg_catalog.cardinality(grps) = 0 or not grps <@ array['leads','customers'] or pg_catalog.cardinality(stages) > 10 then raise exception 'Valid campaign required'; end if;
 return query
 with people as (
  select c.id, pg_catalog.lower(pg_catalog.btrim(c.email)) as em, c.name, c.company, c.lifecycle, c.updated_at, o.id as opp_id, o.stage, o.metadata,
   (c.lifecycle in ('customer','former_customer') or exists (select 1 from public.opportunities w where w.workspace_id = ws and w.contact_id = c.id and w.stage = 'won')) as is_customer
  from public.contacts c
  left join lateral (select x.id, x.stage, x.metadata from public.opportunities x where x.workspace_id = ws and x.contact_id = c.id
   order by (x.opportunity_type = 'commercial_lead') desc, x.created_at desc limit 1) o on true
  where c.workspace_id = ws and c.email is not null and pg_catalog.btrim(c.email) ~* '^[^@\s]+@[^@\s.]+(\.[^@\s.]+)+$'
 ), picked as (
  -- One email per address: if two contacts share an address, the most recently updated one is used.
  select distinct on (p.em) p.* from people p
  where ((p.is_customer and 'customers' = any(grps)) or (not p.is_customer and 'leads' = any(grps)))
   and (pg_catalog.cardinality(stages) = 0 or p.is_customer or p.stage = any(stages))
  order by p.em, p.updated_at desc
 )
 select p.id, p.opp_id, p.em, p.name, p.company, nullif(pg_catalog.btrim(p.metadata->>'opener'), ''),
  case
   when exists (select 1 from public.contact_suppressions x join public.contacts k on k.workspace_id = x.workspace_id and k.id = x.contact_id
     where x.workspace_id = ws and pg_catalog.lower(pg_catalog.btrim(k.email)) = p.em) then 'suppressed'
   when not p.is_customer and coalesce(p.metadata->>'company_number', '') = '' and coalesce(p.metadata->>'is_company', '') <> 'true' then 'not_company'
   when skip_seq and exists (select 1 from public.email_sequence_enrolments e where e.workspace_id = ws and e.status = 'active' and e.email = p.em) then 'in_sequence'
   else null end
 from picked p;
end $$;

-- Save a draft (create or update). Only drafts can be changed.
create function public.save_rev_email_campaign(target_workspace_id uuid, initiating_user_id uuid, target_request_id uuid, target_campaign_id uuid,
 target_name text, target_subject text, target_body text, target_attachment_ids uuid[], target_audience jsonb, expected_version bigint)
returns jsonb language plpgsql security definer set search_path='' as $$
declare inp jsonb; prior jsonb; cmp public.email_campaigns; res jsonb;
begin
 if target_workspace_id is null or initiating_user_id is null or target_request_id is null or target_name is null or target_subject is null
  or target_body is null or pg_catalog.btrim(target_body) = '' or target_audience is null or expected_version is null
  or target_attachment_ids is null or pg_catalog.cardinality(target_attachment_ids) > 3 then raise exception 'Valid campaign required'; end if;
 perform rev_email_private.require_manager(target_workspace_id, initiating_user_id);
 inp = pg_catalog.jsonb_build_object('id',target_campaign_id,'name',target_name,'subject',target_subject,'body',target_body,'files',pg_catalog.to_jsonb(target_attachment_ids),'audience',target_audience,'v',expected_version);
 prior = rev_email_private.replay(target_request_id, target_workspace_id, initiating_user_id, 'campaign', inp);
 if prior is not null then return prior; end if;
 perform count(*) from rev_email_private.campaign_audience(target_workspace_id, target_audience); -- refuses a bad audience
 if (select count(*) from public.email_attachments a where a.workspace_id = target_workspace_id and a.id = any(target_attachment_ids)) <> pg_catalog.cardinality(target_attachment_ids)
  or (select coalesce(sum(a.size_bytes), 0) from public.email_attachments a where a.workspace_id = target_workspace_id and a.id = any(target_attachment_ids)) > 2621440 then raise exception 'Valid campaign required'; end if;
 if target_campaign_id is null then
  if expected_version <> 0 then raise exception 'Campaign changed'; end if;
  insert into public.email_campaigns(workspace_id, name, subject, body, attachment_ids, audience, created_by_user_id)
   values (target_workspace_id, target_name, target_subject, target_body, target_attachment_ids, target_audience, initiating_user_id) returning * into cmp;
 else
  update public.email_campaigns c set name = target_name, subject = target_subject, body = target_body, attachment_ids = target_attachment_ids,
   audience = target_audience, version = c.version + 1, updated_at = now()
   where c.workspace_id = target_workspace_id and c.id = target_campaign_id and c.version = expected_version and c.status = 'draft' returning * into cmp;
  if cmp.id is null then raise exception 'Campaign changed'; end if;
 end if;
 res = pg_catalog.jsonb_build_object('campaign_id', cmp.id, 'workspace_id', cmp.workspace_id, 'version', cmp.version);
 insert into public.audit_log(workspace_id, actor_user_id, actor_type, action, resource_type, resource_id, metadata)
  values (target_workspace_id, initiating_user_id, 'user', 'email.campaign.saved', 'email_campaign', cmp.id, pg_catalog.jsonb_build_object('files', pg_catalog.cardinality(target_attachment_ids)));
 insert into rev_email_private.request_log values (target_request_id, target_workspace_id, initiating_user_id, 'campaign', inp, res);
 return res;
end $$;

-- Who it would go to: totals, the reasons anyone is left out, and 3 people for the preview.
create function public.preview_rev_email_campaign_audience(target_workspace_id uuid, initiating_user_id uuid, target_audience jsonb)
returns jsonb language plpgsql security definer set search_path='' as $$
declare res jsonb;
begin
 if target_workspace_id is null or initiating_user_id is null or target_audience is null then raise exception 'Valid campaign required'; end if;
 perform rev_email_private.require_manager(target_workspace_id, initiating_user_id);
 select pg_catalog.jsonb_build_object(
  'will_send', count(*) filter (where a.reason is null),
  'skipped', pg_catalog.jsonb_build_object('suppressed', count(*) filter (where a.reason = 'suppressed'), 'not_company', count(*) filter (where a.reason = 'not_company'), 'in_sequence', count(*) filter (where a.reason = 'in_sequence')),
  'sample', coalesce((select pg_catalog.jsonb_agg(pg_catalog.jsonb_build_object('email', s.email, 'contact_name', s.contact_name, 'company', s.company, 'opener', s.opener))
   from (select * from rev_email_private.campaign_audience(target_workspace_id, target_audience) b where b.reason is null order by b.company nulls last, b.email limit 3) s), '[]'::jsonb))
  into res from rev_email_private.campaign_audience(target_workspace_id, target_audience) a;
 return res;
end $$;

-- Press Send: fix the list of people now (up to 2,000) and start. Sending is spread out by the runner.
create function public.start_rev_email_campaign(target_workspace_id uuid, initiating_user_id uuid, target_request_id uuid, target_campaign_id uuid,
 target_send_after timestamptz, expected_version bigint)
returns jsonb language plpgsql security definer set search_path='' as $$
declare inp jsonb; prior jsonb; cmp public.email_campaigns; s public.email_sending_settings; n int; sk jsonb; res jsonb;
begin
 if target_workspace_id is null or initiating_user_id is null or target_request_id is null or target_campaign_id is null or expected_version is null
  or (target_send_after is not null and target_send_after > now() + interval '60 days') then raise exception 'Valid campaign required'; end if;
 perform rev_email_private.require_manager(target_workspace_id, initiating_user_id);
 inp = pg_catalog.jsonb_build_object('id', target_campaign_id, 'after', target_send_after, 'v', expected_version);
 prior = rev_email_private.replay(target_request_id, target_workspace_id, initiating_user_id, 'campaign-start', inp);
 if prior is not null then return prior; end if;
 select * into s from public.email_sending_settings x where x.workspace_id = target_workspace_id;
 if not found or s.sender_name is null or s.business_address is null then raise exception 'Sender name and business address required'; end if;
 if s.sender_connection_id is null then raise exception 'Mailbox unavailable'; end if;
 select * into cmp from public.email_campaigns c where c.workspace_id = target_workspace_id and c.id = target_campaign_id for update;
 if not found or cmp.version <> expected_version or cmp.status <> 'draft' then raise exception 'Campaign changed'; end if;
 select count(*) into n from rev_email_private.campaign_audience(target_workspace_id, cmp.audience) a where a.reason is null;
 if n = 0 then raise exception 'Nobody to send to'; end if;
 if n > 2000 then raise exception 'Too many people'; end if;
 insert into public.email_campaign_recipients(workspace_id, campaign_id, contact_id, opportunity_id, email, contact_name, company, opener)
  select target_workspace_id, cmp.id, a.contact_id, a.opportunity_id, a.email, a.contact_name, a.company, a.opener
  from rev_email_private.campaign_audience(target_workspace_id, cmp.audience) a where a.reason is null order by a.email
  on conflict do nothing;
 get diagnostics n = row_count;
 select pg_catalog.jsonb_build_object('suppressed', count(*) filter (where a.reason = 'suppressed'), 'not_company', count(*) filter (where a.reason = 'not_company'), 'in_sequence', count(*) filter (where a.reason = 'in_sequence'))
  into sk from rev_email_private.campaign_audience(target_workspace_id, cmp.audience) a;
 update public.email_campaigns c set status = 'sending', send_after = coalesce(target_send_after, now()), started_at = now(), skipped = sk,
  version = c.version + 1, updated_at = now() where c.id = cmp.id returning * into cmp;
 res = pg_catalog.jsonb_build_object('campaign_id', cmp.id, 'status', cmp.status, 'recipients', n, 'version', cmp.version, 'skipped', sk);
 insert into public.audit_log(workspace_id, actor_user_id, actor_type, action, resource_type, resource_id, metadata)
  values (target_workspace_id, initiating_user_id, 'user', 'email.campaign.started', 'email_campaign', cmp.id, pg_catalog.jsonb_build_object('recipients', n, 'send_after', cmp.send_after));
 insert into rev_email_private.request_log values (target_request_id, target_workspace_id, initiating_user_id, 'campaign-start', inp, res);
 return res;
end $$;

-- Pause, carry on, or stop for good (stop = nobody still waiting gets it).
create function public.set_rev_email_campaign_status(target_workspace_id uuid, initiating_user_id uuid, target_campaign_id uuid, target_action text)
returns jsonb language plpgsql security definer set search_path='' as $$
declare cmp public.email_campaigns;
begin
 if target_workspace_id is null or initiating_user_id is null or target_campaign_id is null or target_action not in ('pause','resume','cancel') then raise exception 'Valid campaign required'; end if;
 perform rev_email_private.require_manager(target_workspace_id, initiating_user_id);
 update public.email_campaigns c set status = case target_action when 'pause' then 'paused' when 'resume' then 'sending' else 'cancelled' end,
  finished_at = case when target_action = 'cancel' then now() else null end, version = c.version + 1, updated_at = now()
  where c.workspace_id = target_workspace_id and c.id = target_campaign_id
   and ((target_action = 'pause' and c.status = 'sending') or (target_action = 'resume' and c.status = 'paused') or (target_action = 'cancel' and c.status in ('draft','sending','paused')))
  returning * into cmp;
 if cmp.id is null then raise exception 'Campaign changed'; end if;
 if target_action = 'cancel' then
  update public.email_campaign_recipients r set status = 'cancelled', finished_at = now() where r.campaign_id = cmp.id and r.status = 'queued';
 end if;
 insert into public.audit_log(workspace_id, actor_user_id, actor_type, action, resource_type, resource_id, metadata)
  values (target_workspace_id, initiating_user_id, 'user', 'email.campaign.' || target_action, 'email_campaign', cmp.id, '{}'::jsonb);
 return pg_catalog.jsonb_build_object('campaign_id', cmp.id, 'status', cmp.status, 'version', cmp.version);
end $$;

-- Send a test to the business's own sending mailbox, personalised as the first person on the list.
-- At most 5 tests a day; they don't count toward the daily cap.
create function public.queue_rev_email_campaign_test(target_workspace_id uuid, initiating_user_id uuid, target_campaign_id uuid)
returns jsonb language plpgsql security definer set search_path='' as $$
declare cmp public.email_campaigns; s public.email_sending_settings; who record; rid uuid;
begin
 if target_workspace_id is null or initiating_user_id is null or target_campaign_id is null then raise exception 'Valid campaign required'; end if;
 perform rev_email_private.require_manager(target_workspace_id, initiating_user_id);
 select * into s from public.email_sending_settings x where x.workspace_id = target_workspace_id;
 if not found or s.sender_email is null or s.sender_connection_id is null then raise exception 'Mailbox unavailable'; end if;
 if s.sender_name is null or s.business_address is null then raise exception 'Sender name and business address required'; end if;
 select * into cmp from public.email_campaigns c where c.workspace_id = target_workspace_id and c.id = target_campaign_id and c.status <> 'cancelled';
 if not found then raise exception 'Campaign changed'; end if;
 perform pg_catalog.pg_advisory_xact_lock(pg_catalog.hashtextextended('email-test:' || target_workspace_id::text, 0));
 if (select count(*) from public.email_campaign_recipients r where r.workspace_id = target_workspace_id and r.is_test and r.created_at > now() - interval '1 day') >= 5 then raise exception 'Too many tests'; end if;
 select a.contact_name, a.company, a.opener into who from rev_email_private.campaign_audience(target_workspace_id, cmp.audience) a where a.reason is null order by a.company nulls last, a.email limit 1;
 insert into public.email_campaign_recipients(workspace_id, campaign_id, email, contact_name, company, opener, is_test)
  values (target_workspace_id, cmp.id, pg_catalog.lower(pg_catalog.btrim(s.sender_email)), who.contact_name, who.company, who.opener, true) returning id into rid;
 insert into public.audit_log(workspace_id, actor_user_id, actor_type, action, resource_type, resource_id, metadata)
  values (target_workspace_id, initiating_user_id, 'user', 'email.campaign.test', 'email_campaign', cmp.id, '{}'::jsonb);
 return pg_catalog.jsonb_build_object('campaign_id', cmp.id, 'test_id', rid, 'to', s.sender_email);
end $$;

-- Change the campaigns' daily cap (1 to 500).
create function public.save_rev_email_campaign_limit(target_workspace_id uuid, initiating_user_id uuid, target_limit integer)
returns jsonb language plpgsql security definer set search_path='' as $$
declare saved public.email_sending_settings;
begin
 if target_workspace_id is null or initiating_user_id is null or target_limit is null or target_limit not between 1 and 500 then raise exception 'Valid settings required'; end if;
 perform rev_email_private.require_manager(target_workspace_id, initiating_user_id);
 insert into public.email_sending_settings as s (workspace_id, campaign_daily_limit, updated_by_user_id) values (target_workspace_id, target_limit, initiating_user_id)
  on conflict (workspace_id) do update set campaign_daily_limit = excluded.campaign_daily_limit, updated_by_user_id = excluded.updated_by_user_id, updated_at = now(), version = s.version + 1
  returning * into saved;
 return pg_catalog.jsonb_build_object('workspace_id', saved.workspace_id, 'campaign_daily_limit', saved.campaign_daily_limit, 'version', saved.version);
end $$;

-- The runner claims the next few campaign emails for one business. All checks happen in one transaction,
-- and each row is marked claimed BEFORE it is sent, so nobody can get it twice.
--  * only inside the business's sending hours, and only with sending switched on;
--  * sequence + campaign emails today stay under campaign_daily_limit;
--  * an even spread: at most limit*15/window-minutes (and never more than 25) in any 15 minutes;
--  * the unsubscribe/blocked check is repeated for every person right before sending.
create function public.claim_rev_email_campaign_sends(target_limit integer, target_workspace_id uuid)
returns jsonb language plpgsql security definer set search_path='' as $$
declare out jsonb := '[]'::jsonb; s public.email_sending_settings; cmp public.email_campaigns; r public.email_campaign_recipients;
 local_hour int; day_start timestamptz; today int; recent int; per_slot int; room int; files jsonb;
begin
 if target_limit is null or target_limit not between 1 and 50 or target_workspace_id is null then raise exception 'Valid limit required'; end if;
 select * into s from public.email_sending_settings x where x.workspace_id = target_workspace_id and x.enabled
  and x.sender_name is not null and x.business_address is not null and x.sender_connection_id is not null;
 if not found then return out; end if;
 perform pg_catalog.pg_advisory_xact_lock(pg_catalog.hashtextextended('email-daily:' || target_workspace_id::text, 0));
 -- A claim the runner never reported back on (it stopped mid-run) may or may not have gone out: mark it
 -- 'unknown' and never send it again, so nobody is emailed twice.
 update public.email_campaign_recipients x set status = 'unknown', finished_at = now()
  where x.workspace_id = target_workspace_id and x.status = 'claimed' and x.claimed_at < now() - interval '1 hour';
 perform rev_email_private.finish_campaign_if_done(c.id) from public.email_campaigns c where c.workspace_id = target_workspace_id and c.status = 'sending';
 -- Tests first: straight to the business's own mailbox, any time.
 for r in select * from public.email_campaign_recipients x where x.workspace_id = target_workspace_id and x.is_test and x.status = 'queued'
   order by x.created_at limit 5 for update skip locked loop
  select * into cmp from public.email_campaigns c where c.id = r.campaign_id;
  update public.email_campaign_recipients x set status = 'claimed', claimed_at = now() where x.id = r.id;
  out = out || rev_email_private.campaign_claim_row(r, cmp, s, true);
 end loop;
 local_hour = extract(hour from now() at time zone s.timezone);
 if local_hour < s.send_from_hour or local_hour >= s.send_until_hour then return out; end if;
 day_start = pg_catalog.date_trunc('day', now() at time zone s.timezone) at time zone s.timezone;
 select (select count(*) from public.email_sequence_sends d where d.workspace_id = target_workspace_id and d.claimed_at >= day_start)
  + (select count(*) from public.email_campaign_recipients d where d.workspace_id = target_workspace_id and not d.is_test and d.claimed_at >= day_start) into today;
 select (select count(*) from public.email_sequence_sends d where d.workspace_id = target_workspace_id and d.claimed_at > now() - interval '14 minutes')
  + (select count(*) from public.email_campaign_recipients d where d.workspace_id = target_workspace_id and not d.is_test and d.claimed_at > now() - interval '14 minutes') into recent;
 per_slot = least(25, greatest(1, ceil(s.campaign_daily_limit::numeric * 15 / ((s.send_until_hour - s.send_from_hour) * 60))::int));
 room = least(target_limit, s.campaign_daily_limit - today, per_slot - recent);
 for cmp in select * from public.email_campaigns c where c.workspace_id = target_workspace_id and c.status = 'sending' and c.send_after <= now()
   order by c.started_at for update skip locked loop
  for r in select * from public.email_campaign_recipients x where x.campaign_id = cmp.id and x.status = 'queued' and not x.is_test
    order by x.created_at, x.email limit greatest(room, 0) + 50 for update skip locked loop
   exit when room <= 0;
   if exists (select 1 from public.contact_suppressions z join public.contacts k on k.workspace_id = z.workspace_id and k.id = z.contact_id
     where z.workspace_id = target_workspace_id and (z.contact_id = r.contact_id or pg_catalog.lower(pg_catalog.btrim(k.email)) = r.email)) then
    update public.email_campaign_recipients x set status = 'skipped', skip_reason = 'suppressed', finished_at = now() where x.id = r.id;
    continue;
   end if;
   update public.email_campaign_recipients x set status = 'claimed', claimed_at = now() where x.id = r.id;
   out = out || rev_email_private.campaign_claim_row(r, cmp, s, false);
   room = room - 1;
  end loop;
  perform rev_email_private.finish_campaign_if_done(cmp.id);
  exit when room <= 0;
 end loop;
 return out;
end $$;

create function rev_email_private.campaign_claim_row(r public.email_campaign_recipients, cmp public.email_campaigns, s public.email_sending_settings, test boolean)
returns jsonb language sql stable security definer set search_path='' as $$
 select pg_catalog.jsonb_build_array(pg_catalog.jsonb_build_object('kind', 'campaign', 'send_id', r.id, 'workspace_id', r.workspace_id, 'enrolment_id', cmp.id, 'to', r.email,
  'subject', case when test then '[Test] ' || cmp.subject else cmp.subject end, 'body', cmp.body, 'contact_name', r.contact_name, 'company', r.company, 'opener', r.opener,
  'sender_name', s.sender_name, 'business_address', s.business_address, 'signature', s.signature, 'unsubscribe_token', r.unsubscribe_token,
  'attachments', coalesce((select pg_catalog.jsonb_agg(pg_catalog.jsonb_build_object('name', a.original_name, 'mime_type', a.mime_type, 'size_bytes', a.size_bytes, 'storage_path', a.storage_path) order by f.o)
   from unnest(cmp.attachment_ids) with ordinality as f(id, o) join public.email_attachments a on a.workspace_id = cmp.workspace_id and a.id = f.id), '[]'::jsonb)))
$$;

create function rev_email_private.finish_campaign_if_done(target_campaign_id uuid) returns void
language sql security definer set search_path='' as $$
 update public.email_campaigns c set status = 'done', finished_at = now(), version = c.version + 1, updated_at = now()
  where c.id = target_campaign_id and c.status = 'sending'
   and not exists (select 1 from public.email_campaign_recipients r where r.campaign_id = c.id and not r.is_test and r.status in ('queued','claimed'));
$$;

-- The runner reports what happened to each claimed email. A failure never retries on its own
-- (the email may have gone out), so a person is never emailed twice.
create function public.record_rev_email_campaign_send(target_send_id uuid, target_outcome text, target_provider_message_id text)
returns jsonb language plpgsql security definer set search_path='' as $$
declare r public.email_campaign_recipients;
begin
 if target_outcome not in ('sent','failed') then raise exception 'Valid outcome required'; end if;
 update public.email_campaign_recipients x set status = target_outcome, provider_message_id = target_provider_message_id, finished_at = now()
  where x.id = target_send_id and x.status = 'claimed' returning * into r;
 if r.id is null then raise exception 'Send unavailable'; end if;
 if r.contact_id is not null and target_outcome = 'sent' then
  update public.contacts k set last_interaction_at = greatest(coalesce(k.last_interaction_at, now()), now()) where k.workspace_id = r.workspace_id and k.id = r.contact_id;
 end if;
 perform rev_email_private.finish_campaign_if_done(r.campaign_id);
 return pg_catalog.jsonb_build_object('send_id', r.id, 'status', r.status);
end $$;

-- Campaigns with their numbers, for the Campaigns page (any member with Growth access can see them).
-- Replied = wrote back to the inbox after their email; unsubscribed = blocked after their email.
create function public.list_rev_email_campaigns(target_workspace_id uuid)
returns jsonb language plpgsql stable security definer set search_path='' as $$
begin
 if target_workspace_id is null or not public.is_active_workspace_member(target_workspace_id) or not public.has_rev_module_access(target_workspace_id, auth.uid(), 'growth') then raise exception 'Growth access required'; end if;
 return coalesce((select pg_catalog.jsonb_agg(x order by x->>'createdAt' desc) from (
  select pg_catalog.jsonb_build_object('id', c.id, 'name', c.name, 'subject', c.subject, 'body', c.body, 'attachmentIds', pg_catalog.to_jsonb(c.attachment_ids), 'audience', c.audience,
   'status', c.status, 'sendAfter', c.send_after, 'skipped', c.skipped, 'version', c.version, 'createdAt', c.created_at, 'startedAt', c.started_at, 'finishedAt', c.finished_at,
   'total', (select count(*) from public.email_campaign_recipients r where r.campaign_id = c.id and not r.is_test),
   'waiting', (select count(*) from public.email_campaign_recipients r where r.campaign_id = c.id and not r.is_test and r.status in ('queued','claimed')),
   'sent', (select count(*) from public.email_campaign_recipients r where r.campaign_id = c.id and not r.is_test and r.status = 'sent'),
   'failed', (select count(*) from public.email_campaign_recipients r where r.campaign_id = c.id and not r.is_test and r.status in ('failed','unknown')),
   'blocked', (select count(*) from public.email_campaign_recipients r where r.campaign_id = c.id and not r.is_test and r.status = 'skipped'),
   'replied', (select count(*) from public.email_campaign_recipients r where r.campaign_id = c.id and not r.is_test and r.status = 'sent'
     and exists (select 1 from public.lead_inbox_messages m where m.workspace_id = r.workspace_id and m.contact_id = r.contact_id and m.direction = 'in' and m.received_at >= r.finished_at)),
   'unsubscribed', (select count(*) from public.email_campaign_recipients r where r.campaign_id = c.id and not r.is_test and r.status = 'sent'
     and exists (select 1 from public.contact_suppressions z where z.workspace_id = r.workspace_id and z.contact_id = r.contact_id and z.recorded_at >= r.finished_at)),
   'testsWaiting', (select count(*) from public.email_campaign_recipients r where r.campaign_id = c.id and r.is_test and r.status in ('queued','claimed'))) x
  from public.email_campaigns c where c.workspace_id = target_workspace_id order by c.created_at desc limit 50) q), '[]'::jsonb);
end $$;

-- The runner now also visits businesses with a campaign (or a test) waiting, not only due sequence emails.
create or replace function public.list_rev_email_sender_workspaces()
returns jsonb language sql stable security definer set search_path='' as $$
 select coalesce(pg_catalog.jsonb_agg(s.workspace_id), '[]'::jsonb) from public.email_sending_settings s
 join public.workspace_calendar_connections c on c.workspace_id = s.workspace_id and c.id = s.sender_connection_id
  and c.connection_status = 'connected' and c.revoked_at is null
 where s.enabled and (exists (select 1 from public.email_sequence_enrolments e where e.workspace_id = s.workspace_id and e.status = 'active' and e.next_send_at <= now())
  or exists (select 1 from public.email_campaigns m where m.workspace_id = s.workspace_id and m.status = 'sending' and m.send_after <= now())
  or exists (select 1 from public.email_campaign_recipients r where r.workspace_id = s.workspace_id and r.is_test and r.status = 'queued'));
$$;

-- The unsubscribe link works for campaign emails too (same page, same one-click header). Idempotent.
create or replace function public.unsubscribe_rev_email(target_token uuid)
returns jsonb language plpgsql security definer set search_path='' as $$
declare ws uuid; contact uuid;
begin
 select e.workspace_id, e.contact_id into ws, contact from public.email_sequence_enrolments e where e.unsubscribe_token = target_token;
 if not found then
  select r.workspace_id, r.contact_id into ws, contact from public.email_campaign_recipients r where r.unsubscribe_token = target_token;
  if not found then raise exception 'Link unavailable'; end if;
 end if;
 if contact is not null then
  insert into public.contact_suppressions(workspace_id, contact_id, reason) values (ws, contact, 'unsubscribed') on conflict do nothing;
  -- Anyone still waiting for a campaign email from this business is skipped too.
  update public.email_campaign_recipients r set status = 'skipped', skip_reason = 'suppressed', finished_at = now()
   where r.workspace_id = ws and r.contact_id = contact and r.status = 'queued';
 end if;
 perform rev_email_private.end_finished_enrolments();
 return pg_catalog.jsonb_build_object('unsubscribed', true);
end $$;

revoke all on function rev_email_private.campaign_audience(uuid, jsonb) from public, anon, authenticated;
revoke all on function rev_email_private.campaign_claim_row(public.email_campaign_recipients, public.email_campaigns, public.email_sending_settings, boolean) from public, anon, authenticated;
revoke all on function rev_email_private.finish_campaign_if_done(uuid) from public, anon, authenticated;
revoke all on function public.save_rev_email_campaign(uuid,uuid,uuid,uuid,text,text,text,uuid[],jsonb,bigint) from public, anon, authenticated;
revoke all on function public.preview_rev_email_campaign_audience(uuid,uuid,jsonb) from public, anon, authenticated;
revoke all on function public.start_rev_email_campaign(uuid,uuid,uuid,uuid,timestamptz,bigint) from public, anon, authenticated;
revoke all on function public.set_rev_email_campaign_status(uuid,uuid,uuid,text) from public, anon, authenticated;
revoke all on function public.queue_rev_email_campaign_test(uuid,uuid,uuid) from public, anon, authenticated;
revoke all on function public.save_rev_email_campaign_limit(uuid,uuid,integer) from public, anon, authenticated;
revoke all on function public.claim_rev_email_campaign_sends(integer,uuid) from public, anon, authenticated;
revoke all on function public.record_rev_email_campaign_send(uuid,text,text) from public, anon, authenticated;
revoke all on function public.list_rev_email_campaigns(uuid) from public, anon;
revoke all on function public.list_rev_email_sender_workspaces() from public, anon, authenticated;
revoke all on function public.unsubscribe_rev_email(uuid) from public, anon, authenticated;
grant execute on function public.save_rev_email_campaign(uuid,uuid,uuid,uuid,text,text,text,uuid[],jsonb,bigint) to service_role;
grant execute on function public.preview_rev_email_campaign_audience(uuid,uuid,jsonb) to service_role;
grant execute on function public.start_rev_email_campaign(uuid,uuid,uuid,uuid,timestamptz,bigint) to service_role;
grant execute on function public.set_rev_email_campaign_status(uuid,uuid,uuid,text) to service_role;
grant execute on function public.queue_rev_email_campaign_test(uuid,uuid,uuid) to service_role;
grant execute on function public.save_rev_email_campaign_limit(uuid,uuid,integer) to service_role;
grant execute on function public.claim_rev_email_campaign_sends(integer,uuid) to service_role;
grant execute on function public.record_rev_email_campaign_send(uuid,text,text) to service_role;
grant execute on function public.list_rev_email_campaigns(uuid) to authenticated;
grant execute on function public.list_rev_email_sender_workspaces() to service_role;
grant execute on function public.unsubscribe_rev_email(uuid) to service_role;

commit;
