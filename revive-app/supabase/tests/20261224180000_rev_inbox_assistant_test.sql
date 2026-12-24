\set ON_ERROR_STOP on
-- Isolated local/CI regression only. All fixture writes are rolled back. Made-up data only.
-- Inbox assistant: off by default, owner-only switch, monthly limit, one at a time, other workspaces refused.
BEGIN;
CREATE TEMP TABLE t (key text PRIMARY KEY, id uuid NOT NULL) ON COMMIT DROP;
INSERT INTO t SELECT key, gen_random_uuid() FROM unnest(ARRAY['owner','member','outsider','ws','ws2','contact','msg']) key;
GRANT SELECT ON t TO authenticated;
CREATE FUNCTION pg_temp.k(x text) RETURNS uuid LANGUAGE sql AS 'SELECT id FROM t WHERE key = x';
CREATE FUNCTION pg_temp.refused(q text, want text) RETURNS void LANGUAGE plpgsql AS $$
BEGIN EXECUTE q; RAISE EXCEPTION 'not refused: %', q; EXCEPTION WHEN OTHERS THEN IF SQLERRM NOT LIKE want THEN RAISE EXCEPTION 'wanted %, got %', want, SQLERRM; END IF; END $$;
INSERT INTO auth.users(id,instance_id,aud,role,email,encrypted_password,email_confirmed_at,created_at,updated_at)
SELECT id,'00000000-0000-0000-0000-000000000000'::uuid,'authenticated','authenticated',key||'-assist@example.invalid','',now(),now(),now() FROM t WHERE key IN ('owner','member','outsider');
INSERT INTO public.workspaces(id,name,slug,created_by) SELECT pg_temp.k('ws'),'Assist','assist-'||left(gen_random_uuid()::text,8),pg_temp.k('owner');
INSERT INTO public.workspaces(id,name,slug,created_by) SELECT pg_temp.k('ws2'),'Assist 2','assist-'||left(gen_random_uuid()::text,8),pg_temp.k('outsider');
INSERT INTO public.workspace_members(workspace_id,user_id,role) VALUES (pg_temp.k('ws'),pg_temp.k('owner'),'owner'),(pg_temp.k('ws'),pg_temp.k('member'),'member'),(pg_temp.k('ws2'),pg_temp.k('outsider'),'owner');
INSERT INTO public.workspace_module_access(workspace_id,user_id,modules) VALUES (pg_temp.k('ws'),pg_temp.k('member'),'{growth}') ON CONFLICT DO NOTHING;
INSERT INTO public.contacts(id,workspace_id,lifecycle,name,company,email) VALUES (pg_temp.k('contact'),pg_temp.k('ws'),'customer','Jo Smith','Acme Ltd','jo@acme.invalid');
INSERT INTO public.lead_inbox_messages(id,workspace_id,contact_id,direction,provider_message_id,from_email,subject,body,received_at,status)
 VALUES (pg_temp.k('msg'),pg_temp.k('ws'),pg_temp.k('contact'),'in','assist-1','jo@acme.invalid','Booking','Can I move my booking?',now(),'new');
CREATE FUNCTION pg_temp.go(who text, w text DEFAULT 'ws') RETURNS text LANGUAGE sql AS $$ SELECT format('SELECT public.begin_rev_inbox_assist(%L,%L,%L)', pg_temp.k(w), pg_temp.k(who), pg_temp.k('msg')) $$;

SELECT pg_temp.refused(pg_temp.go('owner'), 'Assistant off');
SELECT set_config('request.jwt.claims', json_build_object('sub', pg_temp.k('member'), 'role', 'authenticated')::text, true);
SELECT pg_temp.refused(format('SELECT public.set_rev_inbox_assistant(%L,true)', pg_temp.k('ws')), 'Owner or admin required');
SELECT set_config('request.jwt.claims', json_build_object('sub', pg_temp.k('owner'), 'role', 'authenticated')::text, true);
SELECT pg_temp.refused(format('SELECT public.set_rev_inbox_assistant(%L,true)', pg_temp.k('ws2')), 'Owner or admin required');
SELECT public.set_rev_inbox_assistant(pg_temp.k('ws'), true);
SELECT pg_temp.refused(pg_temp.go('member'), 'Business details required');
INSERT INTO public.business_profiles(workspace_id,business_name,description,target_customers,brand_voice) VALUES (pg_temp.k('ws'),'Sparkle Ltd','Cleaning','Offices','');
INSERT INTO public.business_services(workspace_id,name,description,price_information,active) VALUES (pg_temp.k('ws'),'Deep clean','','£100',true),(pg_temp.k('ws'),'Old','','£1',false);
SELECT pg_temp.refused(pg_temp.go('outsider'), 'Growth access required');
INSERT INTO public.inbox_assistant_settings(workspace_id,enabled) VALUES (pg_temp.k('ws2'),true);
SELECT pg_temp.refused(pg_temp.go('outsider','ws2'), 'Message not found');

DO $$ DECLARE c jsonb; BEGIN
 EXECUTE pg_temp.go('member') INTO c;
 ASSERT c->'business'->>'name' = 'Sparkle Ltd' AND jsonb_array_length(c->'business'->'services') = 1, 'only live services';
 ASSERT (c->'person'->>'isCustomer')::boolean AND NOT (c->'person'->>'doNotContact')::boolean, 'person';
 ASSERT c->'messages'->0->>'body' = 'Can I move my booking?' AND NOT c::text LIKE '%acme.invalid%', 'message, without the email address';
 PERFORM pg_temp.refused(pg_temp.go('owner'), 'Already preparing');
 PERFORM pg_temp.refused(format('SELECT public.finish_rev_inbox_assist(%L,%L,null)', pg_temp.k('ws2'), c->>'draftId'), 'Draft unavailable');
 PERFORM public.finish_rev_inbox_assist(pg_temp.k('ws'), (c->>'draftId')::uuid, '{"kind":"service","urgent":true,"reason":"Move a booking","nextStep":"Check diary","reply":"Hi Jo","model":"m","inputTokens":10,"outputTokens":5}');
 ASSERT (SELECT status||kind||urgent FROM public.inbox_assistant_drafts WHERE id = (c->>'draftId')::uuid) = 'readyservicetrue', 'saved';
 PERFORM pg_temp.refused(format('SELECT public.finish_rev_inbox_assist(%L,%L,null)', pg_temp.k('ws'), c->>'draftId'), 'Draft unavailable');
 ASSERT (SELECT count(*) FROM public.lead_inbox_messages WHERE workspace_id = pg_temp.k('ws') AND direction = 'out') = 0, 'nothing is sent';
END $$;
UPDATE public.inbox_assistant_settings SET monthly_limit = 1 WHERE workspace_id = pg_temp.k('ws');
SELECT pg_temp.refused(pg_temp.go('owner'), 'Monthly limit reached');

SET LOCAL ROLE authenticated;
SELECT pg_temp.refused(pg_temp.go('owner'), '%permission denied%');
SELECT pg_temp.refused('UPDATE public.inbox_assistant_settings SET monthly_limit = 5000', '%permission denied%');
DO $$ BEGIN ASSERT (SELECT count(*) FROM public.inbox_assistant_drafts) = 1, 'owner reads'; END $$;
SELECT set_config('request.jwt.claims', json_build_object('sub', pg_temp.k('outsider'), 'role', 'authenticated')::text, true);
DO $$ BEGIN ASSERT (SELECT count(*) FROM public.inbox_assistant_drafts) = 0, 'outsider reads nothing'; END $$;
ROLLBACK;
\echo 'inbox assistant: PASS'
