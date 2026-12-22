begin;
insert into public.workspaces (id, name, slug, status, created_by) values ('aaaaaaaa-0000-4000-8000-000000000001','T1','t1-x','active','bbbbbbbb-0000-4000-8000-000000000001'),('aaaaaaaa-0000-4000-8000-000000000002','T2','t2-x','active','bbbbbbbb-0000-4000-8000-000000000001');
insert into rev_leads_private.workspace_limits (workspace_id, monthly_leads) values ('aaaaaaaa-0000-4000-8000-000000000001', 300);
select 'pro calls', monthly_calls = 360 from rev_leads_private.workspace_limits where workspace_id='aaaaaaaa-0000-4000-8000-000000000001';
insert into rev_leads_private.workspace_limits (workspace_id, monthly_leads, monthly_calls) values ('aaaaaaaa-0000-4000-8000-000000000002', 30, 500);
select 'explicit kept', monthly_calls = 500 from rev_leads_private.workspace_limits where workspace_id='aaaaaaaa-0000-4000-8000-000000000002';
update rev_leads_private.workspace_limits set monthly_leads = 30 where workspace_id='aaaaaaaa-0000-4000-8000-000000000001';
select 'taster floor', monthly_calls = 60 from rev_leads_private.workspace_limits where workspace_id='aaaaaaaa-0000-4000-8000-000000000001';
update rev_leads_private.workspace_limits set monthly_calls = 999 where workspace_id='aaaaaaaa-0000-4000-8000-000000000001';
update rev_leads_private.workspace_limits set daily_searches = 10 where workspace_id='aaaaaaaa-0000-4000-8000-000000000001';
select 'hand set kept', monthly_calls = 999 from rev_leads_private.workspace_limits where workspace_id='aaaaaaaa-0000-4000-8000-000000000001';
select vault.create_secret(repeat('s', 40), 'rev_lead_autofind_secret');
select 'secret ok', public.verify_rev_lead_autofind_secret(repeat('s', 40)), 'wrong', public.verify_rev_lead_autofind_secret(repeat('t', 40)), 'short', public.verify_rev_lead_autofind_secret('s');
set local role authenticated;
select 'anon blocked', has_function_privilege('authenticated', 'public.verify_rev_lead_autofind_secret(text)', 'execute');
rollback; -- test only
