\set ON_ERROR_STOP on
-- Isolated local/CI regression only (needs pg_net + vault). All fixture writes are rolled back.
BEGIN;
CREATE TEMP TABLE wt_ids (key text PRIMARY KEY, id uuid NOT NULL) ON COMMIT DROP;
INSERT INTO wt_ids SELECT key, gen_random_uuid() FROM unnest(ARRAY['owner','pilot']) key;
INSERT INTO auth.users(id,instance_id,aud,role,email,encrypted_password,created_at,updated_at)
SELECT id,'00000000-0000-0000-0000-000000000000'::uuid,'authenticated','authenticated','owner-web-trigger@example.invalid','',now(),now() FROM wt_ids WHERE key='owner';
INSERT INTO public.workspaces(id,name,slug,created_by)
SELECT id,'Web trigger fixture','web-trigger-'||left(gen_random_uuid()::text,8),(SELECT id FROM wt_ids WHERE key='owner') FROM wt_ids WHERE key='pilot';
DELETE FROM rev_web_private.intake_settings;
INSERT INTO rev_web_private.intake_settings(workspace_id,notify_to,enabled) VALUES ((SELECT id FROM wt_ids WHERE key='pilot'),'pilot-inbox@example.invalid',true);
CREATE TEMP TABLE wt_q0 ON COMMIT DROP AS SELECT count(*) n FROM net.http_request_queue;

-- 1. Wrong or missing secret gets nothing; browser roles cannot ask.
DO $$ BEGIN
  IF public.rev_web_notify_config('nope') IS NOT NULL OR public.rev_web_notify_config(NULL) IS NOT NULL THEN RAISE EXCEPTION 'C1'; END IF;
  IF has_function_privilege('anon','public.rev_web_notify_config(text)','execute')
     OR has_function_privilege('authenticated','public.rev_web_notify_config(text)','execute') THEN RAISE EXCEPTION 'C1 grant'; END IF;
END $$;
-- 2. Right secret: sending is off until notify_enabled and a sender are set.
DO $$ DECLARE c jsonb := public.rev_web_notify_config((SELECT decrypted_secret FROM vault.decrypted_secrets WHERE name='rev_web_notify_trigger')); BEGIN
  IF (c->>'enabled')::boolean OR c->'allowed' <> '["pilot-inbox@example.invalid"]'::jsonb THEN RAISE EXCEPTION 'C2 %', c; END IF;
END $$;
-- 3. While off, a new enquiry queues no HTTP call.
SELECT public.submit_rev_web_enquiry(gen_random_uuid(), '{"name":"T","email":"t1@example.invalid"}'::jsonb);
DO $$ BEGIN IF (SELECT count(*) FROM net.http_request_queue) <> (SELECT n FROM wt_q0) THEN RAISE EXCEPTION 'C3 called while off'; END IF; END $$;
-- 4. When on, one enquiry queues exactly one call to the configured URL with the secret header.
UPDATE rev_web_private.intake_settings SET notify_enabled=true, notify_from='pilot-inbox@example.invalid',
  notify_function_url='https://abcdefghijklmnop.supabase.co/functions/v1/rev-web-enquiry-notify';
SELECT public.submit_rev_web_enquiry(gen_random_uuid(), '{"name":"T","email":"t2@example.invalid"}'::jsonb);
DO $$ DECLARE c jsonb := public.rev_web_notify_config((SELECT decrypted_secret FROM vault.decrypted_secrets WHERE name='rev_web_notify_trigger')); BEGIN
  IF (SELECT count(*) FROM net.http_request_queue) <> (SELECT n FROM wt_q0) + 1 THEN RAISE EXCEPTION 'C4 call count'; END IF;
  IF NOT EXISTS (SELECT 1 FROM net.http_request_queue WHERE url LIKE 'https://abcdefghijklmnop.supabase.co/%'
     AND headers->>'x-rev-trigger-secret' = (SELECT decrypted_secret FROM vault.decrypted_secrets WHERE name='rev_web_notify_trigger')) THEN RAISE EXCEPTION 'C4 request'; END IF;
  IF NOT (c->>'enabled')::boolean OR c->>'from' <> 'pilot-inbox@example.invalid' THEN RAISE EXCEPTION 'C4 config %', c; END IF;
END $$;
-- 5. A same-day repeat queues no alert and no call.
SELECT public.submit_rev_web_enquiry(gen_random_uuid(), '{"name":"T","email":"t2@example.invalid","message":"again"}'::jsonb);
DO $$ BEGIN IF (SELECT count(*) FROM net.http_request_queue) <> (SELECT n FROM wt_q0) + 1 THEN RAISE EXCEPTION 'C5'; END IF; END $$;
SELECT 'rev_web_enquiry_notify_trigger: 5 checks passed' AS result;
ROLLBACK;
