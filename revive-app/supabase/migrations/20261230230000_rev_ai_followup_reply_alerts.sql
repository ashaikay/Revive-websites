-- 1. Autopilot's follow-up can be written for the lead. 2. A Telegram message when a lead replies, with a suggested answer.
begin;
CREATE OR REPLACE FUNCTION public.claim_rev_email_sequence_sends(target_limit integer, target_workspace_id uuid DEFAULT NULL::uuid)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO ''
AS $function$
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
  -- Autopilot's second email can be the one written for this lead. Otherwise the sequence's own wording goes.
  if e.next_position = 2 and e.first_body is not null then
   st.body = coalesce((select a.evidence->>'followUp' from rev_leads_private.sales_auto_leads a where a.workspace_id = e.workspace_id and a.enrolment_id = e.id
    and char_length(a.evidence->>'followUp') between 80 and 2000 limit 1), st.body);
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
end $function$;

create table rev_leads_private.reply_alerts (
 message_id uuid primary key references public.lead_inbox_messages(id) on delete cascade,
 claimed_at timestamptz not null default now()
);
alter table rev_leads_private.reply_alerts enable row level security;
revoke all on rev_leads_private.reply_alerts from public, anon, authenticated;

-- Goes to REV's own Telegram chat, so only businesses switched on by hand in approval_alerts are ever read.
create function public.claim_rev_reply_alerts() returns jsonb
language plpgsql security definer set search_path='' as $$
declare m record; out jsonb := '[]'::jsonb;
begin
 if extract(hour from now() at time zone 'Europe/London') not between 7 and 20 then return out; end if;
 for m in select i.id, i.workspace_id, i.body, coalesce(c.company, c.name, i.from_name, i.from_email) business, i.contact_id
   from public.lead_inbox_messages i join rev_leads_private.approval_alerts x on x.workspace_id = i.workspace_id and x.enabled
   left join public.contacts c on c.workspace_id = i.workspace_id and c.id = i.contact_id
   where i.direction = 'in' and i.created_at > now() - interval '3 days'
    and not exists (select 1 from rev_leads_private.reply_alerts r where r.message_id = i.id)
    and not exists (select 1 from public.contact_suppressions s where s.workspace_id = i.workspace_id and s.contact_id = i.contact_id)
   order by i.created_at limit 5 loop
  insert into rev_leads_private.reply_alerts(message_id) values (m.id) on conflict do nothing;
  if not found then continue; end if;
  out := out || pg_catalog.jsonb_build_object('messageId', m.id, 'business', m.business, 'body', m.body,
   'ourEmail', (select e.first_body from public.email_sequence_enrolments e where e.workspace_id = m.workspace_id and e.contact_id = m.contact_id and e.first_body is not null order by e.next_send_at desc nulls last limit 1),
   'seller', (select pg_catalog.jsonb_build_object('name', p.business_name, 'description', p.description,
     'services', (select pg_catalog.jsonb_agg(pg_catalog.jsonb_build_object('name', s.name, 'price', s.price_information) order by s.name) from public.business_services s where s.workspace_id = m.workspace_id and s.active))
     from public.business_profiles p where p.workspace_id = m.workspace_id));
 end loop;
 return out;
end $$;
create function public.release_rev_reply_alert(target_message_id uuid) returns void
language sql security definer set search_path='' as $$ delete from rev_leads_private.reply_alerts where message_id = target_message_id $$;
revoke all on function public.claim_rev_reply_alerts() from public, anon, authenticated;
revoke all on function public.release_rev_reply_alert(uuid) from public, anon, authenticated;
grant execute on function public.claim_rev_reply_alerts() to service_role;
grant execute on function public.release_rev_reply_alert(uuid) to service_role;
commit;
notify pgrst, 'reload schema';
