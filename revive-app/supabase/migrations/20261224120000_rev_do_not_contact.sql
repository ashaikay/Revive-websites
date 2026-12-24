-- REV do-not-contact list.
--  1. A clear "no thanks" reply puts the sender on the list by itself, stops their emails and closes the lead.
--  2. A Do not contact button and a list, shared by leads, the inbox, follow-ups and campaigns.
--  3. Closing a lead (Lost, Not for us) or winning it ends its follow-ups, and closed leads are left out of campaigns.
-- Safe to run before or after the campaign lists update (20261221140000): it never replaces campaign_audience.
begin;

-- How they got on the list. link = pressed Unsubscribe, reply = wrote "no thanks", button = your team added them.
alter table public.contact_suppressions add column if not exists source text;
alter table public.contact_suppressions drop constraint if exists contact_suppressions_source_check;
alter table public.contact_suppressions add constraint contact_suppressions_source_check check (source is null or source in ('link','reply','button'));

-- Members can see the list. Changes only go through the functions below, so an opt-out can't be quietly deleted.
drop policy if exists contact_suppressions_tenant on public.contact_suppressions;
drop policy if exists contact_suppressions_read on public.contact_suppressions;
create policy contact_suppressions_read on public.contact_suppressions for select to authenticated using (public.is_active_workspace_member(workspace_id));
revoke all on public.contact_suppressions from anon;
revoke insert, update, delete, truncate on public.contact_suppressions from authenticated;

-- Does this reply clearly say "stop"? Only the words they typed count: quoted emails, our own footer and
-- legal small print are cut off first. "No thanks" followed by a question or "but call me" is left for a person to read.
create or replace function rev_email_private.is_opt_out(subject text, body text) returns boolean
language plpgsql immutable set search_path='' as $$
declare t text; w text; tail text;
begin
 t = pg_catalog.replace(pg_catalog.lower(coalesce(body, '')), chr(8217), '''');
 t = pg_catalog.regexp_replace(t, '((^|\n)\s*>|(^|\n)-- ?\n|-{3,}\s*original message|_{8,}|(^|\s)on (mon|tue|wed|thu|fri|sat|sun|[0-9]{1,2})[^\n]{4,120}wrote:|(^|\s)from: |don''t want these emails\?|this (e-?mail|message) (and any|is (confidential|intended|private))|confidentiality notice).*$', '');
 -- A new email (not a reply) may say it all in the subject.
 if coalesce(subject, '') !~* '^\s*(re|fw|fwd)\s*:' then t = pg_catalog.lower(coalesce(subject, '')) || E'\n' || t; end if;
 t = pg_catalog.btrim(pg_catalog.left(pg_catalog.btrim(t), 500));
 if t = '' then return false; end if;
 if t ~ '(^|\n)\s*(please |pls )?(stop|unsubscribe|remove|opt[ -]?out)( please| thanks| thank you)?[\s.!]*(\n|$)'
  or t ~ '\m(please|pls|can you|could you|just|kindly) unsubscribe\M'
  or t ~ '\munsubscribe (me|us)\M'
  or t ~ '\m(want|like|wish|need|ask|asked|trying) to (unsubscribe|opt[ -]?out)\M'
  or t ~ '\mopt(ed|ing)? (me|us) out\M'
  or t ~ '\m(remove|delete) (me|us)\M'
  or t ~ '\m(remove|delete|take) (my|our|this) [^\n]{0,40}(list|database|mailing|records|system)\M'
  or t ~ '\mtake (me|us) off\M'
  or t ~ '\m(do not|don''?t|never) (e-?mail|contact|message|write to|call) (me|us|this|here|again)\M'
  or t ~ '\m(stop|quit) (e-?mailing|contacting|messaging|sending|writing|spamming|calling)\M'
  or t ~ '\m(stop|no more) (these |the |your |all |this |any |further |more )?(e-?mails?|messages?|spam|contact)\M'
  or t ~ '\mleave (me|us) alone\M' then return true; end if;
 -- Softer words: only near the start, and not when they go on to ask for something.
 w = pg_catalog.substring(pg_catalog.left(t, 300), '\m(no,? ?(thanks|thank you|thankyou|thx|ta)(?! (needed|necessary|required|to))|not interested|no longer interested|no interest|don''?t want (this|these|it|any)|not for (us|me)|not something (we|i))\M');
 if w is null then return false; end if;
 tail = pg_catalog.substr(t, pg_catalog.strpos(t, w) + char_length(w));
 return tail !~ '\?' and tail !~ '\m(but|however|though|instead|although)\M.*\m(interested|call|ring|send|price|prices|quote|would|could|can|maybe|later|meet|chat|talk|speak)\M';
end $$;

-- Put someone on the list: every contact in this business with the same email address, their follow-ups,
-- and any campaign email still waiting. "No thanks" and the button also close the lead; the unsubscribe link only stops emails.
create or replace function rev_email_private.opt_out(ws uuid, target_contact_id uuid, how text, actor uuid) returns integer
language plpgsql security definer set search_path='' as $$
declare em text; ids uuid[]; k uuid; added int := 0; n int;
begin
 select nullif(pg_catalog.lower(pg_catalog.btrim(c.email)), '') into em from public.contacts c where c.workspace_id = ws and c.id = target_contact_id;
 if not found then raise exception 'Contact not found'; end if;
 select pg_catalog.array_agg(c.id) into ids from public.contacts c where c.workspace_id = ws
  and (c.id = target_contact_id or (em is not null and pg_catalog.lower(pg_catalog.btrim(c.email)) = em));
 foreach k in array ids loop
  -- Their own word outranks ours: link, then reply, then button. The first date is kept once they have opted out.
  insert into public.contact_suppressions as x (workspace_id, contact_id, reason, source)
   values (ws, k, case when how = 'link' then 'unsubscribed' else 'do_not_contact' end, how)
   on conflict (workspace_id, contact_id) do update set reason = excluded.reason, source = excluded.source,
    recorded_at = case when x.reason in ('unsubscribed','do_not_contact') then x.recorded_at else excluded.recorded_at end
   where x.reason not in ('unsubscribed','do_not_contact')
    or (x.source = 'button' and excluded.source in ('reply','link')) or (x.source = 'reply' and excluded.source = 'link');
  get diagnostics n = row_count;
  if n > 0 then
   added = added + 1;
   insert into public.audit_log(workspace_id, actor_user_id, actor_type, action, resource_type, resource_id, metadata)
    values (ws, actor, case when actor is null then 'system' else 'user' end, 'contact.opted_out', 'contact', k, pg_catalog.jsonb_build_object('how', how));
  end if;
 end loop;
 update public.email_sequence_enrolments e set status = 'unsubscribed', ended_at = now(), next_send_at = null, version = e.version + 1
  where e.workspace_id = ws and e.contact_id = any(ids) and e.status = 'active';
 update public.email_campaign_recipients r set status = 'skipped', skip_reason = 'suppressed', finished_at = now()
  where r.workspace_id = ws and r.contact_id = any(ids) and r.status = 'queued';
 if how <> 'link' then
  update public.opportunities o set stage = 'lost', lost_at = now(), next_action_at = null, updated_at = now(), last_activity_at = now()
   where o.workspace_id = ws and o.contact_id = any(ids) and o.opportunity_type = 'commercial_lead' and o.stage not in ('won','lost');
 end if;
 return added;
end $$;

-- 1. Replies. Runs as each reply is saved to the Leads inbox, before the sender picks the next emails.
create or replace function rev_email_private.opt_out_on_reply() returns trigger
language plpgsql security definer set search_path='' as $$
begin
 if rev_email_private.is_opt_out(new.subject, new.body) then perform rev_email_private.opt_out(new.workspace_id, new.contact_id, 'reply', null); end if;
 return null;
end $$;
drop trigger if exists lead_inbox_opt_out on public.lead_inbox_messages;
create trigger lead_inbox_opt_out after insert on public.lead_inbox_messages for each row when (new.direction = 'in') execute function rev_email_private.opt_out_on_reply();

-- The unsubscribe link: as before, and now for every contact with the same address.
create or replace function public.unsubscribe_rev_email(target_token uuid)
returns jsonb language plpgsql security definer set search_path='' as $$
declare ws uuid; contact uuid;
begin
 select e.workspace_id, e.contact_id into ws, contact from public.email_sequence_enrolments e where e.unsubscribe_token = target_token;
 if not found then
  select r.workspace_id, r.contact_id into ws, contact from public.email_campaign_recipients r where r.unsubscribe_token = target_token;
  if not found then raise exception 'Link unavailable'; end if;
 end if;
 if contact is not null then perform rev_email_private.opt_out(ws, contact, 'link', null); end if;
 perform rev_email_private.end_finished_enrolments();
 return pg_catalog.jsonb_build_object('unsubscribed', true);
end $$;

-- 2. The button (on a lead or an inbox conversation). Anyone who works the leads can press it.
create or replace function public.add_rev_do_not_contact(target_workspace_id uuid, target_opportunity_id uuid default null, target_contact_id uuid default null)
returns jsonb language plpgsql security definer set search_path='' as $$
declare actor uuid := auth.uid(); k uuid;
begin
 if actor is null or target_workspace_id is null or not public.is_active_workspace_member(target_workspace_id)
  or not (public.has_rev_module_access(target_workspace_id, actor, 'growth') or public.has_rev_module_access(target_workspace_id, actor, 'customers')) then raise exception 'Leads access required'; end if;
 if (target_opportunity_id is null) = (target_contact_id is null) then raise exception 'Contact not found'; end if;
 select c.id into k from public.contacts c where c.workspace_id = target_workspace_id
  and c.id = coalesce(target_contact_id, (select o.contact_id from public.opportunities o where o.workspace_id = target_workspace_id and o.id = target_opportunity_id));
 if k is null then raise exception 'Contact not found'; end if;
 perform rev_email_private.opt_out(target_workspace_id, k, 'button', actor);
 return pg_catalog.jsonb_build_object('contactId', k);
end $$;

-- The list. "said" is the reply that put them on it, so a misread one is easy to spot.
create or replace function public.list_rev_do_not_contact(target_workspace_id uuid) returns jsonb
language plpgsql stable security definer set search_path='' as $$
declare actor uuid := auth.uid();
begin
 if actor is null or target_workspace_id is null or not public.is_active_workspace_member(target_workspace_id)
  or not (public.has_rev_module_access(target_workspace_id, actor, 'growth') or public.has_rev_module_access(target_workspace_id, actor, 'customers')) then raise exception 'Leads access required'; end if;
 return coalesce((select pg_catalog.jsonb_agg(q.x) from (
  select pg_catalog.jsonb_build_object('contactId', c.id, 'name', c.name, 'company', c.company, 'email', c.email, 'phone', c.phone,
   'reason', s.reason, 'source', s.source, 'at', s.recorded_at,
   'said', case when s.source = 'reply' then (select pg_catalog.left(coalesce(nullif(m.body, ''), m.subject), 200) from public.lead_inbox_messages m
     where m.workspace_id = s.workspace_id and m.contact_id = s.contact_id and m.direction = 'in' and rev_email_private.is_opt_out(m.subject, m.body)
     order by m.received_at desc limit 1) end) x
   from public.contact_suppressions s join public.contacts c on c.workspace_id = s.workspace_id and c.id = s.contact_id
  where s.workspace_id = target_workspace_id order by s.recorded_at desc, c.id limit 1000) q), '[]'::jsonb);
end $$;

-- Undo a slip or a misread reply (owner or admin). Someone who pressed Unsubscribe themselves always stays on the list.
create or replace function public.remove_rev_do_not_contact(target_workspace_id uuid, target_contact_id uuid) returns jsonb
language plpgsql security definer set search_path='' as $$
declare actor uuid := auth.uid(); s public.contact_suppressions; em text; k uuid;
begin
 if actor is null or not rev_leads_private.can_work_leads(target_workspace_id, actor) then raise exception 'Owner or admin required'; end if;
 select * into s from public.contact_suppressions x where x.workspace_id = target_workspace_id and x.contact_id = target_contact_id for update;
 if not found then raise exception 'Contact not found'; end if;
 if s.source is null or s.source not in ('reply','button') then raise exception 'They opted out'; end if;
 select nullif(pg_catalog.lower(pg_catalog.btrim(c.email)), '') into em from public.contacts c where c.workspace_id = target_workspace_id and c.id = target_contact_id;
 for k in delete from public.contact_suppressions x using public.contacts c
   where x.workspace_id = target_workspace_id and c.workspace_id = x.workspace_id and c.id = x.contact_id and x.source in ('reply','button')
    and (c.id = target_contact_id or (em is not null and pg_catalog.lower(pg_catalog.btrim(c.email)) = em)) returning x.contact_id loop
  -- Reopen only the lead this entry closed (same moment), ready to call tomorrow. Emails stay off until someone starts them.
  update public.opportunities o set stage = 'contacted', lost_at = null, next_action_at = now() + interval '1 day', updated_at = now()
   where o.workspace_id = target_workspace_id and o.contact_id = k and o.stage = 'lost' and o.lost_at = s.recorded_at;
  insert into public.audit_log(workspace_id, actor_user_id, actor_type, action, resource_type, resource_id, metadata)
   values (target_workspace_id, actor, 'user', 'contact.opt_out_removed', 'contact', k, pg_catalog.jsonb_build_object('was', s.source, 'since', s.recorded_at));
 end loop;
 return pg_catalog.jsonb_build_object('contactId', target_contact_id);
end $$;

-- 3. Closing or winning a lead ends its follow-ups straight away. A closed lead also leaves any campaign still sending.
alter table public.email_campaign_recipients drop constraint if exists email_campaign_recipients_skip_reason_check;
alter table public.email_campaign_recipients add constraint email_campaign_recipients_skip_reason_check check (skip_reason is null or skip_reason in ('suppressed','closed'));

create or replace function rev_email_private.stop_emails_on_close() returns trigger
language plpgsql security definer set search_path='' as $$
begin
 update public.email_sequence_enrolments e set status = 'stopped', ended_at = now(), next_send_at = null, version = e.version + 1
  where e.workspace_id = new.workspace_id and e.opportunity_id = new.id and e.status = 'active';
 if new.stage = 'lost' then
  update public.email_campaign_recipients r set status = 'skipped', skip_reason = 'closed', finished_at = now()
   where r.workspace_id = new.workspace_id and r.opportunity_id = new.id and r.status = 'queued'
    and not rev_email_private.is_customer(new.workspace_id, r.contact_id);
 end if;
 return null;
end $$;

create or replace function rev_email_private.is_customer(ws uuid, target_contact_id uuid) returns boolean
language sql stable security definer set search_path='' as $$
 select exists (select 1 from public.contacts c where c.workspace_id = ws and c.id = target_contact_id and c.lifecycle in ('customer','former_customer'))
  or exists (select 1 from public.opportunities o where o.workspace_id = ws and o.contact_id = target_contact_id and o.stage = 'won')
$$;
drop trigger if exists opportunity_close_stops_emails on public.opportunities;
create trigger opportunity_close_stops_emails after update of stage on public.opportunities for each row
 when (new.stage in ('won','lost') and new.stage is distinct from old.stage) execute function rev_email_private.stop_emails_on_close();

-- The same rule before every send, for leads closed before this update or put on emails after closing.
create or replace function rev_email_private.end_finished_enrolments() returns integer
language plpgsql security definer set search_path='' as $$
declare n1 int; n2 int; n3 int;
begin
 update public.email_sequence_enrolments e set status = 'unsubscribed', ended_at = now(), next_send_at = null, version = e.version + 1
  where e.status = 'active' and exists (select 1 from public.contact_suppressions x where x.workspace_id = e.workspace_id and x.contact_id = e.contact_id);
 get diagnostics n1 = row_count;
 update public.email_sequence_enrolments e set status = 'replied', ended_at = now(), next_send_at = null, version = e.version + 1
  where e.status = 'active' and exists (select 1 from public.rev_email_messages m where m.workspace_id = e.workspace_id and m.direction = 'inbound'
   and (m.contact_id = e.contact_id or pg_catalog.lower(m.sender_email) = e.email) and m.received_at >= e.enrolled_at);
 get diagnostics n2 = row_count;
 update public.email_sequence_enrolments e set status = 'stopped', ended_at = now(), next_send_at = null, version = e.version + 1
  where e.status = 'active' and exists (select 1 from public.opportunities o where o.workspace_id = e.workspace_id and o.id = e.opportunity_id
   and (o.stage = 'lost' or (o.stage = 'won' and o.won_at >= e.enrolled_at)));
 get diagnostics n3 = row_count;
 return n1 + n2 + n3;
end $$;

-- Who a campaign reaches, with closed leads taken out. Wraps campaign_audience and reads only the columns
-- every version of it has.
create or replace function rev_email_private.campaign_people(ws uuid, audience jsonb)
returns table(contact_id uuid, opportunity_id uuid, email text, contact_name text, company text, opener text, reason text)
language plpgsql stable security definer set search_path='' as $$
begin
 return query select a.contact_id, a.opportunity_id, a.email, a.contact_name, a.company, a.opener,
  case when a.reason is null and exists (select 1 from public.opportunities o where o.workspace_id = ws and o.id = a.opportunity_id and o.stage = 'lost')
    and not rev_email_private.is_customer(ws, a.contact_id) then 'closed' else a.reason end
  from rev_email_private.campaign_audience(ws, audience) a;
end $$;

-- Preview, start and test: unchanged except that they use campaign_people and count closed leads.
create or replace function public.preview_rev_email_campaign_audience(target_workspace_id uuid, initiating_user_id uuid, target_audience jsonb)
returns jsonb language plpgsql security definer set search_path='' as $$
declare res jsonb;
begin
 if target_workspace_id is null or initiating_user_id is null or target_audience is null then raise exception 'Valid campaign required'; end if;
 perform rev_email_private.require_manager(target_workspace_id, initiating_user_id);
 select pg_catalog.jsonb_build_object(
  'will_send', count(*) filter (where a.reason is null),
  'skipped', pg_catalog.jsonb_build_object('suppressed', count(*) filter (where a.reason = 'suppressed'), 'not_company', count(*) filter (where a.reason = 'not_company'), 'in_sequence', count(*) filter (where a.reason = 'in_sequence'), 'closed', count(*) filter (where a.reason = 'closed')),
  'sample', coalesce((select pg_catalog.jsonb_agg(pg_catalog.jsonb_build_object('email', s.email, 'contact_name', s.contact_name, 'company', s.company, 'opener', s.opener))
   from (select * from rev_email_private.campaign_people(target_workspace_id, target_audience) b where b.reason is null order by b.company nulls last, b.email limit 3) s), '[]'::jsonb))
  into res from rev_email_private.campaign_people(target_workspace_id, target_audience) a;
 return res;
end $$;

create or replace function public.start_rev_email_campaign(target_workspace_id uuid, initiating_user_id uuid, target_request_id uuid, target_campaign_id uuid,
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
 select count(*) into n from rev_email_private.campaign_people(target_workspace_id, cmp.audience) a where a.reason is null;
 if n = 0 then raise exception 'Nobody to send to'; end if;
 if n > 2000 then raise exception 'Too many people'; end if;
 insert into public.email_campaign_recipients(workspace_id, campaign_id, contact_id, opportunity_id, email, contact_name, company, opener)
  select target_workspace_id, cmp.id, a.contact_id, a.opportunity_id, a.email, a.contact_name, a.company, a.opener
  from rev_email_private.campaign_people(target_workspace_id, cmp.audience) a where a.reason is null order by a.email
  on conflict do nothing;
 get diagnostics n = row_count;
 select pg_catalog.jsonb_build_object('suppressed', count(*) filter (where a.reason = 'suppressed'), 'not_company', count(*) filter (where a.reason = 'not_company'), 'in_sequence', count(*) filter (where a.reason = 'in_sequence'), 'closed', count(*) filter (where a.reason = 'closed'))
  into sk from rev_email_private.campaign_people(target_workspace_id, cmp.audience) a;
 update public.email_campaigns c set status = 'sending', send_after = coalesce(target_send_after, now()), started_at = now(), skipped = sk,
  version = c.version + 1, updated_at = now() where c.id = cmp.id returning * into cmp;
 res = pg_catalog.jsonb_build_object('campaign_id', cmp.id, 'status', cmp.status, 'recipients', n, 'version', cmp.version, 'skipped', sk);
 insert into public.audit_log(workspace_id, actor_user_id, actor_type, action, resource_type, resource_id, metadata)
  values (target_workspace_id, initiating_user_id, 'user', 'email.campaign.started', 'email_campaign', cmp.id, pg_catalog.jsonb_build_object('recipients', n, 'send_after', cmp.send_after));
 insert into rev_email_private.request_log values (target_request_id, target_workspace_id, initiating_user_id, 'campaign-start', inp, res);
 return res;
end $$;

create or replace function public.queue_rev_email_campaign_test(target_workspace_id uuid, initiating_user_id uuid, target_campaign_id uuid)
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
 select a.contact_name, a.company, a.opener into who from rev_email_private.campaign_people(target_workspace_id, cmp.audience) a where a.reason is null order by a.company nulls last, a.email limit 1;
 insert into public.email_campaign_recipients(workspace_id, campaign_id, email, contact_name, company, opener, is_test)
  values (target_workspace_id, cmp.id, pg_catalog.lower(pg_catalog.btrim(s.sender_email)), who.contact_name, who.company, who.opener, true) returning id into rid;
 insert into public.audit_log(workspace_id, actor_user_id, actor_type, action, resource_type, resource_id, metadata)
  values (target_workspace_id, initiating_user_id, 'user', 'email.campaign.test', 'email_campaign', cmp.id, '{}'::jsonb);
 return pg_catalog.jsonb_build_object('campaign_id', cmp.id, 'test_id', rid, 'to', s.sender_email);
end $$;

-- Tidy what is already there: past "no thanks" replies, then follow-ups and campaign emails for closed leads.
do $$ declare m record; begin
 for m in select distinct x.workspace_id, x.contact_id from public.lead_inbox_messages x where x.direction = 'in' and rev_email_private.is_opt_out(x.subject, x.body) loop
  perform rev_email_private.opt_out(m.workspace_id, m.contact_id, 'reply', null);
 end loop;
 perform rev_email_private.end_finished_enrolments();
 update public.email_campaign_recipients r set status = 'skipped', skip_reason = 'closed', finished_at = now()
  where r.status = 'queued' and not r.is_test and not rev_email_private.is_customer(r.workspace_id, r.contact_id)
   and exists (select 1 from public.opportunities o where o.workspace_id = r.workspace_id and o.id = r.opportunity_id and o.stage = 'lost');
end $$;

revoke all on function rev_email_private.is_opt_out(text, text) from public, anon, authenticated;
revoke all on function rev_email_private.opt_out(uuid, uuid, text, uuid) from public, anon, authenticated;
revoke all on function rev_email_private.opt_out_on_reply() from public, anon, authenticated;
revoke all on function rev_email_private.stop_emails_on_close() from public, anon, authenticated;
revoke all on function rev_email_private.is_customer(uuid, uuid) from public, anon, authenticated;
revoke all on function rev_email_private.campaign_people(uuid, jsonb) from public, anon, authenticated;
revoke all on function public.add_rev_do_not_contact(uuid, uuid, uuid) from public, anon;
revoke all on function public.list_rev_do_not_contact(uuid) from public, anon;
revoke all on function public.remove_rev_do_not_contact(uuid, uuid) from public, anon;
grant execute on function public.add_rev_do_not_contact(uuid, uuid, uuid) to authenticated;
grant execute on function public.list_rev_do_not_contact(uuid) to authenticated;
grant execute on function public.remove_rev_do_not_contact(uuid, uuid) to authenticated;

commit;
notify pgrst, 'reload schema';
