-- REV Leads: edit a lead after keeping it (name, business, email, phone, website, note and a
-- personal opening line for follow-up emails). The opening line goes into emails as {{opener}}.
-- Website and email here are typed by the business or read from the lead's own website, never
-- copied from Google, so they may be stored.
begin;
create function public.update_rev_lead(target_workspace_id uuid, target_opportunity_id uuid, person_name text, business_name text,
  lead_email text, lead_phone text, lead_website text, lead_note text, lead_opener text)
returns jsonb
language plpgsql security definer set search_path = '' as $$
declare
  actor uuid := auth.uid(); n text := nullif(pg_catalog.btrim(person_name), ''); b text := nullif(pg_catalog.btrim(business_name), '');
  e text := nullif(pg_catalog.lower(pg_catalog.btrim(lead_email)), ''); ph text := nullif(pg_catalog.btrim(lead_phone), '');
  w text := nullif(pg_catalog.btrim(lead_website), ''); note text := nullif(pg_catalog.btrim(lead_note), '');
  op text := nullif(pg_catalog.btrim(lead_opener), ''); o public.opportunities; c public.contacts;
begin
  if actor is null or not rev_leads_private.can_work_leads(target_workspace_id, actor) then raise exception 'Lead finder unavailable'; end if;
  select * into o from public.opportunities x where x.workspace_id = target_workspace_id and x.id = target_opportunity_id
     and x.opportunity_type = 'commercial_lead' for update;
  if not found then raise exception 'Lead not found'; end if;
  select * into c from public.contacts k where k.workspace_id = target_workspace_id and k.id = o.contact_id for update;
  if not found then raise exception 'Lead not found'; end if;
  if n is null and b is null then raise exception 'Name needed'; end if;
  if e is null and ph is null then raise exception 'Email or phone needed'; end if;
  if (n is not null and char_length(n) > 120) or (b is not null and char_length(b) > 160) or (note is not null and char_length(note) > 500)
     or (op is not null and char_length(op) > 300) or (w is not null and (char_length(w) > 300 or w !~* '^(https?://)?[a-z0-9-]+(\.[a-z0-9-]+)+(/[^\s]*)?$'))
     or (ph is not null and ph !~ '^\+?[0-9 ()-]{7,20}$')
     or (e is not null and (char_length(e) > 254 or e !~ '^[^\s@]+@[^\s@.]+(\.[^\s@.]+)+$')) then raise exception 'Invalid lead'; end if;
  if e is not null and exists (select 1 from public.contacts k where k.workspace_id = target_workspace_id and k.id <> c.id and pg_catalog.lower(k.email) = e) then
    raise exception 'Email already on another lead';
  end if;
  if w is not null and w !~* '^https?://' then w = 'https://' || w; end if;
  update public.contacts set name = coalesce(n, b), company = b, email = e, phone = ph, updated_at = now()
   where workspace_id = target_workspace_id and id = c.id;
  update public.opportunities set description = note, updated_at = now(),
    metadata = coalesce(metadata, '{}'::jsonb) - 'website' - 'opener'
      || case when w is null then '{}'::jsonb else pg_catalog.jsonb_build_object('website', w) end
      || case when op is null then '{}'::jsonb else pg_catalog.jsonb_build_object('opener', op) end
   where workspace_id = target_workspace_id and id = o.id;
  insert into public.audit_log(workspace_id, actor_user_id, actor_type, action, resource_type, resource_id, metadata)
  values (target_workspace_id, actor, 'user', 'lead.updated', 'opportunity', o.id, '{}'::jsonb);
  return pg_catalog.jsonb_build_object('status', 'saved', 'opportunityId', o.id);
end;
$$;
revoke all on function public.update_rev_lead(uuid, uuid, text, text, text, text, text, text, text) from public, anon;
grant execute on function public.update_rev_lead(uuid, uuid, text, text, text, text, text, text, text) to authenticated;

-- list_rev_leads also returns the personal opening line.
create or replace function public.list_rev_leads(target_workspace_id uuid, which text default 'open') returns jsonb
language plpgsql stable security definer set search_path = '' as $$
begin
  if not rev_leads_private.can_work_leads(target_workspace_id, auth.uid()) then raise exception 'Lead finder unavailable'; end if;
  if which not in ('open', 'won') then raise exception 'Invalid list'; end if;
  return coalesce((select pg_catalog.jsonb_agg(x order by coalesce(x->>'wonAt', '') desc, x->>'createdAt' desc) from (
    select pg_catalog.jsonb_build_object('opportunityId', o.id, 'title', o.title, 'stage', o.stage, 'source', o.source,
      'createdAt', o.created_at, 'nextActionAt', o.next_action_at, 'wonAt', o.won_at, 'name', c.name, 'company', c.company,
      'email', c.email, 'phone', c.phone, 'sourceUrl', o.metadata->>'source_url', 'website', o.metadata->>'website',
      'qualityScore', (o.metadata->>'quality_score')::int, 'note', o.description,
      'lastOutcome', o.metadata->>'last_outcome', 'lastOutcomeAt', o.metadata->>'last_outcome_at',
      'attempts', coalesce((o.metadata->>'no_answer_count')::int, 0),
      'isCompany', (o.metadata ? 'company_number' or coalesce(o.metadata->>'is_company', '') = 'true'),
      'companyNumber', o.metadata->>'company_number', 'opener', o.metadata->>'opener',
      'kind', coalesce(o.metadata->>'lead_kind', case when c.company is null then 'person' else 'business' end)) x
      from public.opportunities o join public.contacts c on c.workspace_id = o.workspace_id and c.id = o.contact_id
     where o.workspace_id = target_workspace_id and o.opportunity_type = 'commercial_lead'
       and case when which = 'won' then o.stage = 'won' else o.stage not in ('won', 'lost') end
     order by o.won_at desc nulls last, o.created_at desc limit 300) q), '[]'::jsonb);
end;
$$;

-- Email sending: the claim also returns the lead's personal opening line ({{opener}}).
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
   'business_address', e.business_address, 'signature', e.signature, 'unsubscribe_token', e.unsubscribe_token, 'attachments', files,
   'opener', (select o.metadata->>'opener' from public.opportunities o where o.workspace_id = e.workspace_id and o.id = e.opportunity_id));
 end loop;
 return out;
end $$;
commit;
