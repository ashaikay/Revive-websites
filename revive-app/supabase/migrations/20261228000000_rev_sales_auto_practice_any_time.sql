-- Autopilot practice mode: runs at any time and checks up to 20 leads a day, because it sends nothing.
-- Real sending is unchanged: working days only, up to the daily number.
begin;
create or replace function public.claim_rev_sales_auto(target_limit integer) returns jsonb
language plpgsql security definer set search_path='' as $$
declare cfg rev_leads_private.sales_auto_settings; s public.email_sending_settings; out jsonb := '[]'; oid uuid; room int; day_start timestamptz; bounced int; opted int; hr int; l rev_leads_private.lead_sales;
begin
 if target_limit is null or target_limit not between 1 and 10 then raise exception 'Valid limit required'; end if;
 for cfg in select * from rev_leads_private.sales_auto_settings a where a.mode <> 'off' order by a.workspace_id for update skip locked loop
  if cfg.closing is null or not rev_leads_private.auto_sending_ready(cfg.workspace_id) then continue; end if;
  select * into s from public.email_sending_settings x where x.workspace_id = cfg.workspace_id;
  -- The brake: too many dead addresses or "no thanks" since it was turned on, and it turns itself off.
  select count(*) filter (where x.source = 'bounce'), count(*) filter (where x.source in ('reply','link')) into bounced, opted
   from rev_leads_private.sales_auto_leads a join public.opportunities o on o.workspace_id = a.workspace_id and o.id = a.opportunity_id
   join public.contact_suppressions x on x.workspace_id = a.workspace_id and x.contact_id = o.contact_id
   where a.workspace_id = cfg.workspace_id and a.enrolment_id is not null and x.recorded_at > greatest(cfg.updated_at, now() - interval '7 days');
  if bounced >= 3 or opted >= 5 then
   update rev_leads_private.sales_auto_settings a set mode = 'off', paused_reason = case when bounced >= 3 then 'bounces' else 'opt_outs' end, version = a.version + 1, updated_at = now() where a.workspace_id = cfg.workspace_id;
   perform rev_leads_private.stop_all_auto(cfg.workspace_id);
   continue;
  end if;
  -- Real emails are written during a working day, so there is always an afternoon and evening to press Stop.
  -- Practice sends nothing, so it can run at any time.
  hr := extract(hour from now() at time zone s.timezone);
  if cfg.mode = 'on' and (hr < 8 or hr >= 17 or rev_email_private.is_quiet_day(s.timezone)) then continue; end if;
  update rev_leads_private.sales_auto_leads a set status = 'needs_you', reason = 'check_failed', decided_at = now()
   where a.workspace_id = cfg.workspace_id and a.status = 'checking' and a.claimed_at < now() - interval '20 minutes';
  day_start := pg_catalog.date_trunc('day', now() at time zone s.timezone) at time zone s.timezone;
  room := least(target_limit - pg_catalog.jsonb_array_length(out),
   case when cfg.mode = 'practice' then 20 else cfg.daily_new end - (select count(*) from rev_leads_private.sales_auto_leads a where a.workspace_id = cfg.workspace_id and (a.status = 'checking' or (a.status in ('practice','scheduled','stopped') and a.decided_at >= day_start))),
   60 - (select count(*) from rev_leads_private.sales_auto_leads a where a.workspace_id = cfg.workspace_id and a.claimed_at >= day_start));
  if room <= 0 then continue; end if;
  for oid in select c from rev_leads_private.auto_candidates(cfg.workspace_id) c limit 50 loop
   exit when room <= 0;
   select * into l from rev_leads_private.lead_sales x where x.workspace_id = cfg.workspace_id and x.opportunity_id = oid for update skip locked;
   if not found then continue; end if;
   -- An email a person wrote is never replaced, and a lead we've spoken to is never started again.
   if exists (select 1 from public.audit_log g where g.workspace_id = cfg.workspace_id and g.resource_type = 'opportunity' and g.resource_id = oid and g.action = 'lead.sales' and g.metadata->>'event' = 'details'
      and g.metadata->'fields' ?| array['emailSubject','emailBody']) and l.email_body is not null then
    insert into rev_leads_private.sales_auto_leads(workspace_id, opportunity_id, status, reason, decided_at) values (cfg.workspace_id, oid, 'needs_you', 'own_draft', now()); continue;
   end if;
   if rev_leads_private.in_touch(cfg.workspace_id, (select o.contact_id from public.opportunities o where o.workspace_id = cfg.workspace_id and o.id = oid)) then
    insert into rev_leads_private.sales_auto_leads(workspace_id, opportunity_id, status, reason, decided_at) values (cfg.workspace_id, oid, 'needs_you', 'in_touch', now()); continue;
   end if;
   insert into rev_leads_private.sales_auto_leads(workspace_id, opportunity_id, status, lead_version) values (cfg.workspace_id, oid, 'checking', l.version);
   out := out || (select pg_catalog.jsonb_build_object('workspaceId', cfg.workspace_id, 'opportunityId', oid, 'business', coalesce(c.company, c.name), 'email', nullif(pg_catalog.lower(pg_catalog.btrim(c.email)), ''),
     'website', o.metadata->>'website', 'companyNumber', o.metadata->>'company_number', 'companyConfirmed', rev_leads_private.corporate(l.corporate_status, o.metadata) = 'company',
     'notCompany', rev_leads_private.corporate(l.corporate_status, o.metadata) = 'not_company', 'closing', cfg.closing)
    from public.opportunities o join public.contacts c on c.workspace_id = o.workspace_id and c.id = o.contact_id where o.workspace_id = cfg.workspace_id and o.id = oid);
   room := room - 1;
  end loop;
 end loop;
 return out;
end $$;
revoke all on function public.claim_rev_sales_auto(integer) from public, anon, authenticated;
grant execute on function public.claim_rev_sales_auto(integer) to service_role;
commit;
