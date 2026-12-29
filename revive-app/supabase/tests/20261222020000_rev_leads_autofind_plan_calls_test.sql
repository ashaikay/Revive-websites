\set ON_ERROR_STOP on
-- Isolated local/CI regression only. Everything is rolled back. Made-up data only.
-- Google calls follow the plan's lead allowance; hand-set values are kept; the scheduler secret is checked in the vault.
BEGIN;
INSERT INTO auth.users(id,email,aud,role) VALUES ('bbbbbbbb-0000-4000-8000-000000000001','calls@example.invalid','authenticated','authenticated');
INSERT INTO public.workspaces (id, name, slug, status, created_by) VALUES
 ('aaaaaaaa-0000-4000-8000-000000000001','T1','t1-x','active','bbbbbbbb-0000-4000-8000-000000000001'),
 ('aaaaaaaa-0000-4000-8000-000000000002','T2','t2-x','active','bbbbbbbb-0000-4000-8000-000000000001');
DO $$
DECLARE a uuid := 'aaaaaaaa-0000-4000-8000-000000000001'; b uuid := 'aaaaaaaa-0000-4000-8000-000000000002';
BEGIN
  INSERT INTO rev_leads_private.workspace_limits (workspace_id, monthly_leads) VALUES (a, 300);
  ASSERT (SELECT monthly_calls = 360 FROM rev_leads_private.workspace_limits WHERE workspace_id = a), 'pro';
  INSERT INTO rev_leads_private.workspace_limits (workspace_id, monthly_leads, monthly_calls) VALUES (b, 30, 500);
  ASSERT (SELECT monthly_calls = 500 FROM rev_leads_private.workspace_limits WHERE workspace_id = b), 'hand-set on creation kept';
  UPDATE rev_leads_private.workspace_limits SET monthly_leads = 30 WHERE workspace_id = a;
  ASSERT (SELECT monthly_calls = 60 FROM rev_leads_private.workspace_limits WHERE workspace_id = a), 'taster floor';
  UPDATE rev_leads_private.workspace_limits SET monthly_calls = 999 WHERE workspace_id = a;
  UPDATE rev_leads_private.workspace_limits SET daily_searches = 10 WHERE workspace_id = a;
  ASSERT (SELECT monthly_calls = 999 FROM rev_leads_private.workspace_limits WHERE workspace_id = a), 'hand-set kept';
  DELETE FROM vault.secrets WHERE name = 'rev_lead_autofind_secret';
  PERFORM vault.create_secret(repeat('s', 40), 'rev_lead_autofind_secret');
  ASSERT public.verify_rev_lead_autofind_secret(repeat('s', 40)), 'right secret';
  ASSERT NOT public.verify_rev_lead_autofind_secret(repeat('t', 40)) AND NOT public.verify_rev_lead_autofind_secret('s'), 'wrong secret';
  ASSERT NOT has_function_privilege('authenticated', 'public.verify_rev_lead_autofind_secret(text)', 'execute'), 'customers blocked';
END $$;
ROLLBACK;
