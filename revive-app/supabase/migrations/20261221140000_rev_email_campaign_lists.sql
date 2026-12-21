-- REV Email Campaigns: ready-made lists and pick-by-hand.
-- The audience can now say which list to start from:
--   list: 'all' (default) | 'top' (lead score 70+) | 'new' (added in the last 14 days) | 'in_sequence' (getting follow-ups) | 'picked'
--   kind: 'any' (default) | 'business' | 'person'
--   contact_ids: the people ticked by hand (list 'picked', up to 2,000)
-- The UK rules don't change: a lead who is an individual (not a company) is still left out, and shown as such.
begin;

drop function if exists rev_email_private.campaign_audience(uuid, jsonb);
create function rev_email_private.campaign_audience(ws uuid, audience jsonb)
returns table(contact_id uuid, opportunity_id uuid, email text, contact_name text, company text, opener text, reason text, is_customer boolean, score int, is_business boolean)
language plpgsql stable security definer set search_path='' as $$
declare grps text[]; stages text[]; skip_seq boolean; lst text; knd text; picked uuid[];
begin
 if pg_catalog.jsonb_typeof(audience) <> 'object' or pg_catalog.jsonb_typeof(audience->'groups') <> 'array'
  or pg_catalog.jsonb_typeof(coalesce(audience->'stages', '[]'::jsonb)) <> 'array'
  or pg_catalog.jsonb_typeof(coalesce(audience->'contact_ids', '[]'::jsonb)) <> 'array' then raise exception 'Valid campaign required'; end if;
 select coalesce(pg_catalog.array_agg(g), '{}') into grps from pg_catalog.jsonb_array_elements_text(audience->'groups') g;
 select coalesce(pg_catalog.array_agg(s), '{}') into stages from pg_catalog.jsonb_array_elements_text(coalesce(audience->'stages', '[]'::jsonb)) s;
 select coalesce(pg_catalog.array_agg(i::uuid), '{}') into picked from pg_catalog.jsonb_array_elements_text(coalesce(audience->'contact_ids', '[]'::jsonb)) i;
 lst = coalesce(audience->>'list', 'all'); knd = coalesce(audience->>'kind', 'any');
 -- "In follow-up" means people getting follow-ups, so they can't also be skipped for it.
 skip_seq = lst <> 'in_sequence' and coalesce((audience->>'skip_in_sequence')::boolean, true);
 if pg_catalog.cardinality(grps) = 0 or not grps <@ array['leads','customers'] or pg_catalog.cardinality(stages) > 10
  or lst not in ('all','top','new','in_sequence','picked') or knd not in ('any','business','person')
  or pg_catalog.cardinality(picked) > 2000 or (lst = 'picked' and pg_catalog.cardinality(picked) = 0) then raise exception 'Valid campaign required'; end if;
 return query
 with people as (
  select c.id, pg_catalog.lower(pg_catalog.btrim(c.email)) as em, c.name, c.company, c.created_at as added_at, c.updated_at, o.id as opp_id, o.stage, o.metadata, o.created_at as opp_at,
   (c.lifecycle in ('customer','former_customer') or exists (select 1 from public.opportunities w where w.workspace_id = ws and w.contact_id = c.id and w.stage = 'won')) as cust,
   case when coalesce(o.metadata->>'quality_score', '') ~ '^\d{1,3}$' then (o.metadata->>'quality_score')::int end as sc,
   (coalesce(o.metadata->>'company_number', '') <> '' or coalesce(o.metadata->>'is_company', '') = 'true'
    or (coalesce(o.metadata->>'lead_kind', '') <> 'person' and nullif(pg_catalog.btrim(c.company), '') is not null)) as biz,
   (coalesce(o.metadata->>'company_number', '') <> '' or coalesce(o.metadata->>'is_company', '') = 'true') as company_flag
  from public.contacts c
  left join lateral (select x.id, x.stage, x.metadata, x.created_at from public.opportunities x where x.workspace_id = ws and x.contact_id = c.id
   order by (x.opportunity_type = 'commercial_lead') desc, x.created_at desc limit 1) o on true
  where c.workspace_id = ws and c.email is not null and pg_catalog.btrim(c.email) ~* '^[^@\s]+@[^@\s.]+(\.[^@\s.]+)+$'
 ), picked_people as (
  -- One email per address: if two contacts share an address, the most recently updated one is used.
  select distinct on (p.em) p.* from people p
  where ((p.cust and 'customers' = any(grps)) or (not p.cust and 'leads' = any(grps)))
   and (pg_catalog.cardinality(stages) = 0 or p.cust or p.stage = any(stages))
   and (knd = 'any' or (knd = 'business') = p.biz)
   and case lst
    when 'top' then coalesce(p.sc, 0) >= 70
    when 'new' then greatest(p.added_at, coalesce(p.opp_at, p.added_at)) >= now() - interval '14 days'
    when 'in_sequence' then exists (select 1 from public.email_sequence_enrolments e where e.workspace_id = ws and e.status = 'active' and e.email = p.em)
    when 'picked' then p.id = any(picked)
    else true end
  order by p.em, p.updated_at desc
 )
 select p.id, p.opp_id, p.em, p.name, p.company, nullif(pg_catalog.btrim(p.metadata->>'opener'), ''),
  case
   when exists (select 1 from public.contact_suppressions x join public.contacts k on k.workspace_id = x.workspace_id and k.id = x.contact_id
     where x.workspace_id = ws and pg_catalog.lower(pg_catalog.btrim(k.email)) = p.em) then 'suppressed'
   when not p.cust and not p.company_flag then 'not_company'
   when skip_seq and exists (select 1 from public.email_sequence_enrolments e where e.workspace_id = ws and e.status = 'active' and e.email = p.em) then 'in_sequence'
   else null end,
  p.cust, p.sc, p.biz
 from picked_people p;
end $$;
revoke all on function rev_email_private.campaign_audience(uuid, jsonb) from public, anon, authenticated;

-- Everyone on the chosen list, for the "See who" list in the Who step (tick or untick people).
create function public.list_rev_email_campaign_people(target_workspace_id uuid, initiating_user_id uuid, target_audience jsonb)
returns jsonb language plpgsql security definer set search_path='' as $$
begin
 if target_workspace_id is null or initiating_user_id is null or target_audience is null then raise exception 'Valid campaign required'; end if;
 perform rev_email_private.require_manager(target_workspace_id, initiating_user_id);
 return pg_catalog.jsonb_build_object('people', coalesce((select pg_catalog.jsonb_agg(pg_catalog.jsonb_build_object('contact_id', a.contact_id, 'email', a.email, 'contact_name', a.contact_name,
   'company', a.company, 'reason', a.reason, 'customer', a.is_customer, 'score', a.score, 'business', a.is_business) order by a.reason nulls first, a.score desc nulls last, a.company nulls last, a.email)
  from (select * from rev_email_private.campaign_audience(target_workspace_id, target_audience) limit 2000) a), '[]'::jsonb));
end $$;
revoke all on function public.list_rev_email_campaign_people(uuid, uuid, jsonb) from public, anon, authenticated;
grant execute on function public.list_rev_email_campaign_people(uuid, uuid, jsonb) to service_role;

commit;
