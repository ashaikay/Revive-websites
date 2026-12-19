-- REV Leads: mark a lead as a limited company (or not). Email sequences only email companies
-- (UK PECR): a lead counts as one when metadata has company_number or is_company = 'true'.
-- Companies House leads already have company_number; for others the business ticks it.
begin;
create function public.set_rev_lead_company(target_workspace_id uuid, target_opportunity_id uuid, is_company boolean)
returns jsonb
language plpgsql security definer set search_path = '' as $$
declare actor uuid := auth.uid(); o public.opportunities;
begin
  if actor is null or not rev_leads_private.can_work_leads(target_workspace_id, actor) then raise exception 'Lead finder unavailable'; end if;
  if is_company is null then raise exception 'Invalid setting'; end if;
  update public.opportunities
     set metadata = case when is_company then coalesce(metadata, '{}'::jsonb) || '{"is_company": "true"}'::jsonb
                         else coalesce(metadata, '{}'::jsonb) - 'is_company' end,
         updated_at = now()
   where workspace_id = target_workspace_id and id = target_opportunity_id and opportunity_type = 'commercial_lead'
  returning * into o;
  if not found then raise exception 'Lead not found'; end if;
  return pg_catalog.jsonb_build_object('opportunityId', o.id,
    'isCompany', (o.metadata ? 'company_number' or coalesce(o.metadata->>'is_company', '') = 'true'));
end;
$$;
revoke all on function public.set_rev_lead_company(uuid, uuid, boolean) from public, anon;
grant execute on function public.set_rev_lead_company(uuid, uuid, boolean) to authenticated;

-- list_rev_leads also says whether each lead is a company.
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
      'companyNumber', o.metadata->>'company_number',
      'kind', coalesce(o.metadata->>'lead_kind', case when c.company is null then 'person' else 'business' end)) x
      from public.opportunities o join public.contacts c on c.workspace_id = o.workspace_id and c.id = o.contact_id
     where o.workspace_id = target_workspace_id and o.opportunity_type = 'commercial_lead'
       and case when which = 'won' then o.stage = 'won' else o.stage not in ('won', 'lost') end
     order by o.won_at desc nulls last, o.created_at desc limit 300) q), '[]'::jsonb);
end;
$$;
commit;
