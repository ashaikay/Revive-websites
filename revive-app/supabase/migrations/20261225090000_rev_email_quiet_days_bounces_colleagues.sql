-- REV emails: quiet days, bounces and replies from colleagues.
--  1. Follow-ups and campaigns wait on Saturdays, Sundays and (for UK time businesses) England and Wales bank holidays.
--  2. An address that doesn't exist is never emailed again. Correcting the email on the lead clears it.
--  3. A reply from someone else at the same company counts: it shows in the Inbox, ends the follow-ups, and "no thanks" is honoured.
-- Needs 20261224120000 (do-not-contact). Safe to run twice, and before or after the campaign lists update.
begin;

-- England and Wales bank holidays, worked out by rule (checked against gov.uk for 2024 to 2029). One-off royal days are not included.
create or replace function rev_email_private.is_bank_holiday(d date) returns boolean
language plpgsql immutable set search_path='' as $$
declare y int = extract(year from d); m int = extract(month from d); n int = extract(day from d); dow int = extract(isodow from d);
 a int; b int; c int; h int; l int; k int; easter date;
begin
 if (m = 1 and n = 1) or (m = 1 and n in (2, 3) and dow = 1) or (m = 12 and n in (25, 26)) or (m = 12 and n in (27, 28) and dow in (1, 2)) then return true; end if;
 if (m = 5 and dow = 1 and (n <= 7 or n >= 25)) or (m = 8 and dow = 1 and n >= 25) then return true; end if;
 -- Easter Sunday (Gregorian calendar, anonymous algorithm); Good Friday and Easter Monday sit either side.
 a = y % 19; b = y / 100; c = y % 100;
 h = (19 * a + b - b / 4 - (b - (b + 8) / 25 + 1) / 3 + 15) % 30;
 l = (32 + 2 * (b % 4) + 2 * (c / 4) - h - c % 4) % 7;
 k = (a + 11 * h + 22 * l) / 451;
 easter = pg_catalog.make_date(y, (h + l - 7 * k + 114) / 31, (h + l - 7 * k + 114) % 31 + 1);
 return d in (easter - 2, easter + 1);
end $$;

create or replace function rev_email_private.is_quiet_day(tz text, at timestamptz default now()) returns boolean
language sql stable set search_path='' as $$
 select extract(isodow from at at time zone tz) in (6, 7) or (tz = 'Europe/London' and rev_email_private.is_bank_holiday((at at time zone tz)::date))
$$;

-- The two senders: unchanged except that a quiet day counts as outside sending hours. Test emails still go any time.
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

create or replace function public.claim_rev_email_campaign_sends(target_limit integer, target_workspace_id uuid)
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
 if local_hour < s.send_from_hour or local_hour >= s.send_until_hour or rev_email_private.is_quiet_day(s.timezone) then return out; end if;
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

-- 2. Bounces.
alter table public.contact_suppressions drop constraint if exists contact_suppressions_source_check;
alter table public.contact_suppressions add constraint contact_suppressions_source_check check (source is null or source in ('link','reply','button','bounce'));

-- The runner reports "undeliverable" messages: the addresses named in each, and whether the address doesn't exist (permanent).
-- Only addresses this business really emailed in the two weeks before count. Permanent = on the list. Anything else
-- (mailbox full, blocked) only ends the follow-ups.
create or replace function public.record_rev_email_bounces(target_workspace_id uuid, target_bounces jsonb) returns jsonb
language plpgsql security definer set search_path='' as $$
declare b jsonb; em text; at timestamptz; k uuid; n int; added int := 0; stopped int := 0;
begin
 if target_workspace_id is null or pg_catalog.jsonb_typeof(target_bounces) is distinct from 'array' or pg_catalog.jsonb_array_length(target_bounces) > 500 then raise exception 'Valid bounces required'; end if;
 for b in select * from pg_catalog.jsonb_array_elements(target_bounces) loop
  if pg_catalog.jsonb_typeof(b->'emails') is distinct from 'array' or pg_catalog.jsonb_array_length(b->'emails') > 20 or pg_catalog.jsonb_typeof(b->'permanent') is distinct from 'boolean'
   or pg_catalog.jsonb_typeof(b->'received_at') is distinct from 'string' then raise exception 'Valid bounces required'; end if;
  at = (b->>'received_at')::timestamptz;
  for em in select distinct pg_catalog.lower(pg_catalog.btrim(x)) from pg_catalog.jsonb_array_elements_text(b->'emails') x loop
   if not exists (select 1 from public.email_sequence_sends d join public.email_sequence_enrolments e on e.workspace_id = d.workspace_id and e.id = d.enrolment_id
      where d.workspace_id = target_workspace_id and pg_catalog.lower(e.email) = em and d.claimed_at between at - interval '14 days' and at + interval '5 minutes')
    and not exists (select 1 from public.email_campaign_recipients r where r.workspace_id = target_workspace_id and not r.is_test and r.email = em
      and r.claimed_at between at - interval '14 days' and at + interval '5 minutes') then continue; end if;
   update public.email_sequence_enrolments e set status = 'failed', ended_at = now(), next_send_at = null, version = e.version + 1
    where e.workspace_id = target_workspace_id and pg_catalog.lower(e.email) = em and e.status = 'active';
   get diagnostics n = row_count; stopped = stopped + n;
   if not (b->>'permanent')::boolean then continue; end if;
   update public.email_campaign_recipients r set status = 'skipped', skip_reason = 'suppressed', finished_at = now()
    where r.workspace_id = target_workspace_id and r.email = em and r.status = 'queued' and not r.is_test;
   for k in insert into public.contact_suppressions(workspace_id, contact_id, reason, source)
     select target_workspace_id, c.id, 'bounced', 'bounce' from public.contacts c where c.workspace_id = target_workspace_id and pg_catalog.lower(pg_catalog.btrim(c.email)) = em
     on conflict do nothing returning contact_id loop
    added = added + 1;
    insert into public.audit_log(workspace_id, actor_user_id, actor_type, action, resource_type, resource_id, metadata)
     values (target_workspace_id, null, 'system', 'contact.email_bounced', 'contact', k, pg_catalog.jsonb_build_object('received_at', at));
   end loop;
  end loop;
 end loop;
 return pg_catalog.jsonb_build_object('listed', added, 'stopped', stopped);
end $$;

-- A corrected address gets a fresh start. Opt-outs stay.
create or replace function rev_email_private.clear_bounce_on_new_email() returns trigger
language plpgsql security definer set search_path='' as $$
begin
 delete from public.contact_suppressions x where x.workspace_id = new.workspace_id and x.contact_id = new.id and x.source = 'bounce';
 return null;
end $$;
drop trigger if exists contact_new_email_clears_bounce on public.contacts;
create trigger contact_new_email_clears_bounce after update of email on public.contacts for each row
 when (pg_catalog.lower(new.email) is distinct from pg_catalog.lower(old.email)) execute function rev_email_private.clear_bounce_on_new_email();

-- Undo on the list: unchanged, and a bounce can be taken off too.
create or replace function public.remove_rev_do_not_contact(target_workspace_id uuid, target_contact_id uuid) returns jsonb
language plpgsql security definer set search_path='' as $$
declare actor uuid := auth.uid(); s public.contact_suppressions; em text; k uuid;
begin
 if actor is null or not rev_leads_private.can_work_leads(target_workspace_id, actor) then raise exception 'Owner or admin required'; end if;
 select * into s from public.contact_suppressions x where x.workspace_id = target_workspace_id and x.contact_id = target_contact_id for update;
 if not found then raise exception 'Contact not found'; end if;
 if s.source is null or s.source not in ('reply','button','bounce') then raise exception 'They opted out'; end if;
 select nullif(pg_catalog.lower(pg_catalog.btrim(c.email)), '') into em from public.contacts c where c.workspace_id = target_workspace_id and c.id = target_contact_id;
 for k in delete from public.contact_suppressions x using public.contacts c
   where x.workspace_id = target_workspace_id and c.workspace_id = x.workspace_id and c.id = x.contact_id and x.source in ('reply','button','bounce')
    and (c.id = target_contact_id or (em is not null and pg_catalog.lower(pg_catalog.btrim(c.email)) = em)) returning x.contact_id loop
  -- Reopen only the lead this entry closed (same moment), ready to call tomorrow. Emails stay off until someone starts them.
  update public.opportunities o set stage = 'contacted', lost_at = null, next_action_at = now() + interval '1 day', updated_at = now()
   where o.workspace_id = target_workspace_id and o.contact_id = k and o.stage = 'lost' and o.lost_at = s.recorded_at;
  insert into public.audit_log(workspace_id, actor_user_id, actor_type, action, resource_type, resource_id, metadata)
   values (target_workspace_id, actor, 'user', 'contact.opt_out_removed', 'contact', k, pg_catalog.jsonb_build_object('was', s.source, 'since', s.recorded_at));
 end loop;
 return pg_catalog.jsonb_build_object('contactId', target_contact_id);
end $$;

-- 3. Someone else at the same company replies. Finds the contact we emailed most recently at that company in the last
-- 60 days. Never for addresses shared by many organisations (Gmail, BT, nhs.net and so on) or the business's own domain.
create or replace function rev_email_private.contact_for_colleague(ws uuid, sender text, own text, at timestamptz) returns uuid
language plpgsql stable security definer set search_path='' as $$
declare dom text := pg_catalog.split_part(pg_catalog.lower(pg_catalog.btrim(sender)), '@', 2); found_id uuid;
begin
 if dom = '' or dom = pg_catalog.split_part(coalesce(own, ''), '@', 2)
  or dom ~ '^(gmail|googlemail|outlook|hotmail|live|msn|yahoo|ymail|rocketmail|icloud|me|mac|aol|gmx|mail|email|zoho|proton|protonmail|pm|fastmail|tutanota|yandex|btinternet|btopenworld|btconnect|sky|virginmedia|virgin|talktalk|talk21|ntlworld|blueyonder|tiscali|plus|plusnet|fsmail|freeserve|lineone|o2|orange|eircom|nhs)\.(com|co\.uk|net|org|me|ie|uk|fr|de|eu)$' then return null; end if;
 select q.contact_id into found_id from (
  select e.contact_id, d.claimed_at from public.email_sequence_sends d join public.email_sequence_enrolments e on e.workspace_id = d.workspace_id and e.id = d.enrolment_id
   where d.workspace_id = ws and pg_catalog.split_part(pg_catalog.lower(e.email), '@', 2) = dom
  union all
  select r.contact_id, r.claimed_at from public.email_campaign_recipients r
   where r.workspace_id = ws and not r.is_test and r.contact_id is not null and pg_catalog.split_part(r.email, '@', 2) = dom) q
  where q.claimed_at between at - interval '60 days' and at order by q.claimed_at desc limit 1;
 return found_id;
end $$;

-- Saving inbox messages: unchanged, plus the colleague match. A colleague's message counts only when it is a reply
-- or forward, or clearly says "stop", so a newsletter from the same company doesn't end the follow-ups.
create or replace function public.record_rev_lead_inbox(target_workspace_id uuid, target_messages jsonb, target_checked_at timestamptz, target_status text)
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
  if not found then
   if coalesce(m->>'subject', '') !~* '^\s*(re|fw|fwd)\s*:' and not rev_email_private.is_opt_out(m->>'subject', m->>'body') then continue; end if;
   select x.* into c from public.contacts x where x.workspace_id = target_workspace_id and x.id = rev_email_private.contact_for_colleague(target_workspace_id, m->>'email', own, at);
   if not found then continue; end if;
  end if;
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

-- Any reply saved to the Inbox ends that lead's follow-ups, whoever at the company sent it.
create or replace function rev_email_private.opt_out_on_reply() returns trigger
language plpgsql security definer set search_path='' as $$
begin
 if rev_email_private.is_opt_out(new.subject, new.body) then perform rev_email_private.opt_out(new.workspace_id, new.contact_id, 'reply', null); end if;
 update public.email_sequence_enrolments e set status = 'replied', ended_at = now(), next_send_at = null, version = e.version + 1
  where e.workspace_id = new.workspace_id and e.contact_id = new.contact_id and e.status = 'active' and new.received_at >= e.enrolled_at;
 return null;
end $$;

revoke all on function rev_email_private.is_bank_holiday(date) from public, anon, authenticated;
revoke all on function rev_email_private.is_quiet_day(text, timestamptz) from public, anon, authenticated;
revoke all on function rev_email_private.clear_bounce_on_new_email() from public, anon, authenticated;
revoke all on function rev_email_private.contact_for_colleague(uuid, text, text, timestamptz) from public, anon, authenticated;
revoke all on function public.record_rev_email_bounces(uuid, jsonb) from public, anon, authenticated;
grant execute on function public.record_rev_email_bounces(uuid, jsonb) to service_role;

commit;
notify pgrst, 'reload schema';
