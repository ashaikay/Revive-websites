-- AI lead help and the approval alert. Runs inside a transaction and leaves nothing behind.
begin;
do $$
declare boss uuid := gen_random_uuid(); staff uuid := gen_random_uuid(); ws uuid := gen_random_uuid(); c uuid := gen_random_uuid(); o uuid := gen_random_uuid(); got jsonb; i int;
begin
 insert into auth.users(id, email) values (boss, boss || '@example.com'), (staff, staff || '@example.com');
 insert into public.workspaces(id, name, slug, created_by) values (ws, 'Alert test', 'alert-' || left(ws::text, 8), boss);
 insert into public.workspace_members(workspace_id, user_id, role, status) values (ws, boss, 'owner', 'active'), (ws, staff, 'member', 'active');
 insert into rev_leads_private.pipeline_settings(workspace_id) values (ws);
 insert into public.contacts(id, workspace_id, lifecycle, name, company, source) values (c, ws, 'lead', 'Sam', 'Alpha Roofing', 'manual');
 insert into public.opportunities(id, workspace_id, contact_id, title, opportunity_type, stage, source, attribution, created_by_type, metadata) values (o, ws, c, 'Alpha', 'commercial_lead', 'qualified', 'manual_lead', 'unattributed', 'user', '{"website":"https://alpha.co.uk"}');
 insert into rev_leads_private.lead_sales(workspace_id, opportunity_id, stage, email_subject, email_body) values (ws, o, 'awaiting_approval', 'Hi', 'Hello, let me know');

 got := public.claim_rev_lead_ai_write(ws, boss, o);
 assert got->'lead'->>'business' = 'Alpha Roofing' and got->'lead'->>'website' = 'https://alpha.co.uk' and got->'seller'->>'name' = 'Alert test', got::text;
 begin perform public.claim_rev_lead_ai_write(ws, staff, o); raise exception 'staff got in'; exception when others then assert sqlerrm = 'Sales unavailable', sqlerrm; end;
 for i in 1..29 loop perform public.claim_rev_lead_ai_write(ws, boss, o); end loop;
 begin perform public.claim_rev_lead_ai_write(ws, boss, o); raise exception 'no limit'; exception when others then assert sqlerrm = 'Daily limit reached', sqlerrm; end;

 -- A business that hasn't been added is never reported, whatever the time.
 assert public.claim_rev_approval_alerts() = '[]'::jsonb;
 insert into rev_leads_private.approval_alerts(workspace_id, enabled) values (ws, true);
 got := public.claim_rev_approval_alerts();
 if extract(hour from now() at time zone 'Europe/London') between 8 and 16 and not rev_email_private.is_quiet_day('Europe/London') then
  assert jsonb_array_length(got) = 1 and (got->0->>'total')::int = 1 and got->0->'names' = '["Alpha Roofing"]', got::text;
  assert public.claim_rev_approval_alerts() = '[]'::jsonb;
  perform public.release_rev_approval_alert(ws); assert jsonb_array_length(public.claim_rev_approval_alerts()) = 1;
 else assert got = '[]'::jsonb; end if;
 assert not has_function_privilege('authenticated', 'public.claim_rev_approval_alerts()', 'execute');
 assert not has_function_privilege('authenticated', 'public.claim_rev_lead_ai_write(uuid,uuid,uuid)', 'execute');
 assert pg_get_functiondef('public.claim_rev_scheduling_job_document_analysis(uuid,uuid,uuid,uuid,uuid,bigint,bigint)'::regprocedure) like '%gpt-6-luna%';
end $$;
rollback;
