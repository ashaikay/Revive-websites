-- REV Leads: one timeline per lead, and a simple results view. Read-only: nothing is changed or sent.
-- Timeline: added, calls and outcomes, edits, email sequence started/ended, each email sent, won/lost.
-- Results: this month and last month (UK time): searches, businesses found, leads added, calls,
-- interested, emails sent, replies, won and lost.
-- Who: owner/admin with Lead Generation or Customers (same rule as working the lead list).
begin;

create function public.get_rev_lead_timeline(target_workspace_id uuid, target_opportunity_id uuid) returns jsonb
language plpgsql stable security definer set search_path = '' as $$
declare o public.opportunities;
begin
  if auth.uid() is null or not rev_leads_private.can_work_leads(target_workspace_id, auth.uid()) then raise exception 'Lead finder unavailable'; end if;
  select * into o from public.opportunities
   where workspace_id = target_workspace_id and id = target_opportunity_id and opportunity_type = 'commercial_lead';
  if not found then raise exception 'Lead not found'; end if;
  return coalesce((select pg_catalog.jsonb_agg(ev order by (ev->>'at')::timestamptz desc) from (
    select ev from (
      select pg_catalog.jsonb_build_object('at', o.created_at, 'kind', 'added') ev
      union all
      select pg_catalog.jsonb_strip_nulls(pg_catalog.jsonb_build_object('at', x->>'at', 'kind', 'call', 'outcome', x->>'outcome', 'note', x->>'note',
        'by', (select u.email from auth.users u where u.id::text = x->>'by')))
        from pg_catalog.jsonb_array_elements(case when pg_catalog.jsonb_typeof(o.metadata->'outcomes') = 'array' then o.metadata->'outcomes' else '[]'::jsonb end) x
       where x->>'at' is not null and x->>'outcome' in ('no_answer', 'call_back', 'interested', 'not_for_us')
      union all
      select pg_catalog.jsonb_build_object('at', a.timestamp, 'kind', 'edited')
        from public.audit_log a
       where a.workspace_id = target_workspace_id and a.resource_type = 'opportunity' and a.resource_id = o.id and a.action = 'lead.updated'
      union all
      select pg_catalog.jsonb_build_object('at', e.enrolled_at, 'kind', 'emails_started', 'sequence', s.name)
        from public.email_sequence_enrolments e join public.email_sequences s on s.workspace_id = e.workspace_id and s.id = e.sequence_id
       where e.workspace_id = target_workspace_id and e.opportunity_id = o.id
      union all
      select pg_catalog.jsonb_build_object('at', e.ended_at, 'kind', 'emails_ended', 'status', e.status, 'sequence', s.name)
        from public.email_sequence_enrolments e join public.email_sequences s on s.workspace_id = e.workspace_id and s.id = e.sequence_id
       where e.workspace_id = target_workspace_id and e.opportunity_id = o.id and e.ended_at is not null
      union all
      select pg_catalog.jsonb_build_object('at', d.finished_at, 'kind', 'email_sent', 'subject', d.subject, 'step', d.position)
        from public.email_sequence_sends d join public.email_sequence_enrolments e on e.workspace_id = d.workspace_id and e.id = d.enrolment_id
       where d.workspace_id = target_workspace_id and e.opportunity_id = o.id and d.status = 'sent' and d.finished_at is not null
      union all
      select pg_catalog.jsonb_build_object('at', o.won_at, 'kind', 'won') where o.won_at is not null
      union all
      select pg_catalog.jsonb_build_object('at', o.lost_at, 'kind', 'lost') where o.lost_at is not null
    ) all_events order by (ev->>'at')::timestamptz desc limit 60) q), '[]'::jsonb);
end;
$$;
revoke all on function public.get_rev_lead_timeline(uuid, uuid) from public, anon;
grant execute on function public.get_rev_lead_timeline(uuid, uuid) to authenticated;

create function rev_leads_private.lead_results(target_workspace_id uuid, from_at timestamptz, to_at timestamptz) returns jsonb
language sql stable security definer set search_path = '' as $$
  select pg_catalog.jsonb_build_object(
    'searches', (select count(*) from rev_leads_private.searches s
      where s.workspace_id = target_workspace_id and s.kind = 'search' and s.status = 'done' and s.searched_at >= from_at and s.searched_at < to_at),
    'found', (select coalesce(sum(s.found), 0) from rev_leads_private.searches s
      where s.workspace_id = target_workspace_id and s.kind = 'search' and s.status = 'done' and s.searched_at >= from_at and s.searched_at < to_at),
    'added', (select count(*) from public.opportunities o
      where o.workspace_id = target_workspace_id and o.opportunity_type = 'commercial_lead' and o.created_at >= from_at and o.created_at < to_at),
    'calls', (select count(*) from public.opportunities o,
        pg_catalog.jsonb_array_elements(case when pg_catalog.jsonb_typeof(o.metadata->'outcomes') = 'array' then o.metadata->'outcomes' else '[]'::jsonb end) x
      where o.workspace_id = target_workspace_id and o.opportunity_type = 'commercial_lead'
        and (x->>'at')::timestamptz >= from_at and (x->>'at')::timestamptz < to_at),
    'interested', (select count(distinct o.id) from public.opportunities o,
        pg_catalog.jsonb_array_elements(case when pg_catalog.jsonb_typeof(o.metadata->'outcomes') = 'array' then o.metadata->'outcomes' else '[]'::jsonb end) x
      where o.workspace_id = target_workspace_id and o.opportunity_type = 'commercial_lead' and x->>'outcome' = 'interested'
        and (x->>'at')::timestamptz >= from_at and (x->>'at')::timestamptz < to_at),
    'emailsSent', (select count(*) from public.email_sequence_sends d
      where d.workspace_id = target_workspace_id and d.status = 'sent' and d.finished_at >= from_at and d.finished_at < to_at),
    'replies', (select count(*) from public.email_sequence_enrolments e
      where e.workspace_id = target_workspace_id and e.status = 'replied' and e.ended_at >= from_at and e.ended_at < to_at),
    'won', (select count(*) from public.opportunities o
      where o.workspace_id = target_workspace_id and o.opportunity_type = 'commercial_lead' and o.won_at >= from_at and o.won_at < to_at),
    'lost', (select count(*) from public.opportunities o
      where o.workspace_id = target_workspace_id and o.opportunity_type = 'commercial_lead' and o.lost_at >= from_at and o.lost_at < to_at));
$$;
revoke all on function rev_leads_private.lead_results(uuid, timestamptz, timestamptz) from public, anon, authenticated;

create function public.get_rev_lead_results(target_workspace_id uuid) returns jsonb
language plpgsql stable security definer set search_path = '' as $$
declare
  this_month date := pg_catalog.date_trunc('month', now() at time zone 'Europe/London')::date;
  last_month date := (this_month - interval '1 month')::date;
  next_month date := (this_month + interval '1 month')::date;
begin
  if auth.uid() is null or not rev_leads_private.can_work_leads(target_workspace_id, auth.uid()) then raise exception 'Lead finder unavailable'; end if;
  return pg_catalog.jsonb_build_object(
    'thisMonth', this_month, 'lastMonth', last_month,
    'current', rev_leads_private.lead_results(target_workspace_id, this_month::timestamp at time zone 'Europe/London', next_month::timestamp at time zone 'Europe/London'),
    'previous', rev_leads_private.lead_results(target_workspace_id, last_month::timestamp at time zone 'Europe/London', this_month::timestamp at time zone 'Europe/London'));
end;
$$;
revoke all on function public.get_rev_lead_results(uuid) from public, anon;
grant execute on function public.get_rev_lead_results(uuid) to authenticated;

commit;
