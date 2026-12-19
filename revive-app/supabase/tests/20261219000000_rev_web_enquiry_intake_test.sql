\set ON_ERROR_STOP on
-- Isolated local/CI regression only. All fixture writes are rolled back.
-- Website enquiry -> exactly one contact + opportunity + notification; repeats do not duplicate;
-- capture failure is recorded for manual recovery; tenants stay isolated; anon reads nothing.
BEGIN;
CREATE TEMP TABLE wi_ids (key text PRIMARY KEY, id uuid NOT NULL) ON COMMIT DROP;
INSERT INTO wi_ids SELECT key, gen_random_uuid() FROM unnest(ARRAY['owner','other_user','pilot','other','k1','k2','k3','k4']) key;
INSERT INTO auth.users(id,instance_id,aud,role,email,encrypted_password,email_confirmed_at,created_at,updated_at)
SELECT id,'00000000-0000-0000-0000-000000000000'::uuid,'authenticated','authenticated',key||'-web-intake@example.invalid','',now(),now(),now()
FROM wi_ids WHERE key IN ('owner','other_user');
INSERT INTO public.workspaces(id,name,slug,created_by)
SELECT id, 'Web intake fixture '||key, key||'-web-intake-'||left(gen_random_uuid()::text,8), (SELECT id FROM wi_ids WHERE key='owner')
FROM wi_ids WHERE key IN ('pilot','other');
INSERT INTO public.workspace_members(workspace_id,user_id,role)
VALUES ((SELECT id FROM wi_ids WHERE key='pilot'),(SELECT id FROM wi_ids WHERE key='owner'),'owner'),
       ((SELECT id FROM wi_ids WHERE key='other'),(SELECT id FROM wi_ids WHERE key='other_user'),'owner');
GRANT SELECT ON wi_ids TO anon, authenticated;
DELETE FROM rev_web_private.intake_settings;

CREATE TEMP TABLE wi_enquiry ON COMMIT DROP AS SELECT jsonb_build_object(
  'name','Sam Fictional','email','Sam@Example.invalid','phone','+44 7700 900123','business','Fictional Garage Ltd',
  'sector','garage','message','MOT and servicing bookings online, synthetic test only','package','business') AS body;
GRANT SELECT ON wi_enquiry TO anon;

-- 1. Closed until configured: anon gets intake_unavailable, nothing written.
SET LOCAL ROLE anon;
DO $$ BEGIN
  PERFORM public.submit_rev_web_enquiry((SELECT id FROM wi_ids WHERE key='k1'), (SELECT body FROM wi_enquiry));
  RAISE EXCEPTION 'T1 expected intake_unavailable';
EXCEPTION WHEN object_not_in_prerequisite_state THEN
  IF SQLERRM <> 'intake_unavailable' THEN RAISE; END IF;
END $$;
RESET ROLE;
INSERT INTO rev_web_private.intake_settings(workspace_id, notify_to, enabled)
VALUES ((SELECT id FROM wi_ids WHERE key='pilot'), 'pilot-inbox@example.invalid', true);

-- 2. First mobile submission: one contact, one opportunity, one notification.
SET LOCAL ROLE anon;
CREATE TEMP TABLE wi_r1 ON COMMIT DROP AS
SELECT public.submit_rev_web_enquiry((SELECT id FROM wi_ids WHERE key='k1'), (SELECT body FROM wi_enquiry)) AS r;
RESET ROLE;
DO $$ DECLARE r jsonb := (SELECT r FROM wi_r1); w uuid := (SELECT id FROM wi_ids WHERE key='pilot'); BEGIN
  IF r->>'status' <> 'captured' OR (r->>'duplicate')::boolean THEN RAISE EXCEPTION 'T2 result %', r; END IF;
  IF (SELECT count(*) FROM public.contacts WHERE workspace_id=w) <> 1 THEN RAISE EXCEPTION 'T2 contacts'; END IF;
  IF (SELECT count(*) FROM public.opportunities WHERE workspace_id=w AND source='website_enquiry' AND stage='new'
      AND opportunity_type='commercial_lead' AND created_by_type='system' AND next_action_at IS NOT NULL) <> 1 THEN RAISE EXCEPTION 'T2 opportunities'; END IF;
  IF (SELECT email FROM public.contacts WHERE workspace_id=w) <> 'sam@example.invalid' THEN RAISE EXCEPTION 'T2 email not normalised'; END IF;
  IF (SELECT count(*) FROM rev_web_private.notification_outbox o JOIN rev_web_private.enquiries e ON e.id=o.enquiry_id
      WHERE e.workspace_id=w AND o.recipient='pilot-inbox@example.invalid' AND o.status='pending') <> 1 THEN RAISE EXCEPTION 'T2 outbox'; END IF;
  IF (SELECT count(*) FROM public.audit_log WHERE workspace_id=w AND action='website_enquiry.captured') <> 1 THEN RAISE EXCEPTION 'T2 audit'; END IF;
END $$;

-- 3. Same submission again (retry / double tap): same reference, nothing new.
-- 4. Same content with a fresh key (page reload): still nothing new.
SET LOCAL ROLE anon;
CREATE TEMP TABLE wi_r2 ON COMMIT DROP AS SELECT
  public.submit_rev_web_enquiry((SELECT id FROM wi_ids WHERE key='k1'), (SELECT body FROM wi_enquiry)) AS same_key,
  public.submit_rev_web_enquiry((SELECT id FROM wi_ids WHERE key='k2'), (SELECT body FROM wi_enquiry)) AS new_key;
RESET ROLE;
DO $$ DECLARE w uuid := (SELECT id FROM wi_ids WHERE key='pilot'); ref text := (SELECT r->>'reference' FROM wi_r1); BEGIN
  IF NOT ((SELECT (same_key->>'duplicate')::boolean AND same_key->>'reference'=ref FROM wi_r2)) THEN RAISE EXCEPTION 'T3'; END IF;
  IF NOT ((SELECT (new_key->>'duplicate')::boolean AND new_key->>'reference'=ref FROM wi_r2)) THEN RAISE EXCEPTION 'T4'; END IF;
  IF (SELECT count(*) FROM public.contacts WHERE workspace_id=w) <> 1
     OR (SELECT count(*) FROM public.opportunities WHERE workspace_id=w) <> 1
     OR (SELECT count(*) FROM rev_web_private.enquiries WHERE workspace_id=w) <> 1
     OR (SELECT count(*) FROM rev_web_private.notification_outbox) <> 1 THEN RAISE EXCEPTION 'T3/T4 duplicated'; END IF;
END $$;

-- 4b. Same email (different case) re-typed with a different message the same day: a repeat.
SET LOCAL ROLE anon;
CREATE TEMP TABLE wi_r4 ON COMMIT DROP AS SELECT public.submit_rev_web_enquiry(gen_random_uuid(),
  (SELECT body FROM wi_enquiry) || '{"email":"SAM@example.invalid","message":"Also need a logo, synthetic"}') AS r;
RESET ROLE;
DO $$ DECLARE w uuid := (SELECT id FROM wi_ids WHERE key='pilot'); rr jsonb := (SELECT r FROM wi_r4); first_ref text := (SELECT r->>'reference' FROM wi_r1); BEGIN
  IF NOT (rr->>'duplicate')::boolean OR rr->>'reference' <> first_ref THEN RAISE EXCEPTION 'T4b result %', rr; END IF;
  IF (SELECT count(*) FROM public.opportunities WHERE workspace_id=w) <> 1
     OR (SELECT count(*) FROM rev_web_private.notification_outbox) <> 1 THEN RAISE EXCEPTION 'T4b duplicated'; END IF;
  IF (SELECT count(*) FROM rev_web_private.enquiries WHERE workspace_id=w AND status='repeat' AND repeat_of=first_ref::uuid) <> 1 THEN RAISE EXCEPTION 'T4b repeat not kept'; END IF;
  IF (SELECT description FROM public.opportunities WHERE workspace_id=w) NOT LIKE '%Repeat enquiry%Also need a logo%' THEN RAISE EXCEPTION 'T4b details not appended'; END IF;
END $$;

-- 5. Reusing a key for different content is refused. 6. Invalid input and honeypot are refused.
SET LOCAL ROLE anon;
DO $$ DECLARE bad jsonb; BEGIN
  BEGIN
    PERFORM public.submit_rev_web_enquiry((SELECT id FROM wi_ids WHERE key='k1'), (SELECT body FROM wi_enquiry) || '{"message":"changed"}');
    RAISE EXCEPTION 'T5 expected idempotency_key_reused';
  EXCEPTION WHEN invalid_parameter_value THEN IF SQLERRM <> 'idempotency_key_reused' THEN RAISE; END IF; END;
  FOREACH bad IN ARRAY ARRAY[
    (SELECT body FROM wi_enquiry) || '{"email":"not-an-email"}',
    (SELECT body FROM wi_enquiry) || '{"website":"http://spam.example"}',
    (SELECT body FROM wi_enquiry) || '{"workspace_id":"00000000-0000-0000-0000-000000000000"}',
    (SELECT body FROM wi_enquiry) || '{"package":"free"}',
    (SELECT body FROM wi_enquiry) || jsonb_build_object('message', repeat('x', 2001)),
    '[]'::jsonb]
  LOOP
    BEGIN
      PERFORM public.submit_rev_web_enquiry(gen_random_uuid(), bad);
      RAISE EXCEPTION 'T6 accepted %', left(bad::text, 80);
    EXCEPTION WHEN invalid_parameter_value THEN IF SQLERRM <> 'invalid_enquiry' THEN RAISE; END IF; END;
  END LOOP;
END $$;

-- 7. Anon can read nothing: not the private intake tables, not the CRM.
DO $$ BEGIN
  BEGIN PERFORM 1 FROM rev_web_private.enquiries; RAISE EXCEPTION 'T7 private schema readable';
  EXCEPTION WHEN insufficient_privilege THEN NULL; END;
  BEGIN PERFORM count(*) FROM public.contacts; RAISE EXCEPTION 'T7 contacts readable by anon';
  EXCEPTION WHEN insufficient_privilege THEN NULL; END;
END $$;
RESET ROLE;

-- 8. Tenant isolation: the other workspace's owner sees none of the pilot lead; pilot owner sees it.
SELECT set_config('request.jwt.claims', jsonb_build_object('sub',(SELECT id FROM wi_ids WHERE key='other_user'),'role','authenticated')::text, true);
SET LOCAL ROLE authenticated;
DO $$ BEGIN
  IF (SELECT count(*) FROM public.contacts WHERE workspace_id=(SELECT id FROM wi_ids WHERE key='pilot')) <> 0
     OR (SELECT count(*) FROM public.opportunities WHERE workspace_id=(SELECT id FROM wi_ids WHERE key='pilot')) <> 0 THEN
    RAISE EXCEPTION 'T8 cross-tenant read'; END IF;
END $$;
RESET ROLE;
DO $$ BEGIN
  IF (SELECT count(*) FROM public.contacts WHERE workspace_id=(SELECT id FROM wi_ids WHERE key='other')) <> 0 THEN
    RAISE EXCEPTION 'T8 lead routed to wrong workspace'; END IF;
END $$;

-- 9. Capture failure: CRM write breaks, enquiry is kept, alert says ACTION NEEDED, no partial lead.
CREATE FUNCTION pg_temp.wi_fail() RETURNS trigger LANGUAGE plpgsql AS $$ BEGIN RAISE EXCEPTION 'simulated CRM outage'; END $$;
CREATE TRIGGER wi_fail BEFORE INSERT ON public.opportunities FOR EACH ROW EXECUTE FUNCTION pg_temp.wi_fail();
SET LOCAL ROLE anon;
CREATE TEMP TABLE wi_r3 ON COMMIT DROP AS SELECT public.submit_rev_web_enquiry((SELECT id FROM wi_ids WHERE key='k3'),
  (SELECT body FROM wi_enquiry) || '{"email":"second@example.invalid","business":"Second Fictional Garage"}') AS r;
RESET ROLE;
DROP TRIGGER wi_fail ON public.opportunities;
DO $$ DECLARE r jsonb := (SELECT r FROM wi_r3); w uuid := (SELECT id FROM wi_ids WHERE key='pilot'); BEGIN
  IF r->>'status' <> 'capture_failed' THEN RAISE EXCEPTION 'T9 result %', r; END IF;
  IF (SELECT count(*) FROM public.contacts WHERE workspace_id=w) <> 1 THEN RAISE EXCEPTION 'T9 partial contact kept'; END IF;
  IF (SELECT status||':'||coalesce(failure_code,'') FROM rev_web_private.enquiries WHERE id=(r->>'reference')::uuid) <> 'capture_failed:P0001' THEN
    RAISE EXCEPTION 'T9 failure not recorded'; END IF;
  IF (SELECT subject FROM rev_web_private.notification_outbox WHERE enquiry_id=(r->>'reference')::uuid) NOT LIKE 'ACTION NEEDED%' THEN
    RAISE EXCEPTION 'T9 alert'; END IF;
END $$;

-- 10. Disabling intake closes it again.
UPDATE rev_web_private.intake_settings SET enabled=false;
SET LOCAL ROLE anon;
DO $$ BEGIN
  PERFORM public.submit_rev_web_enquiry((SELECT id FROM wi_ids WHERE key='k4'), (SELECT body FROM wi_enquiry) || '{"email":"third@example.invalid"}');
  RAISE EXCEPTION 'T10 expected intake_unavailable';
EXCEPTION WHEN object_not_in_prerequisite_state THEN NULL; END $$;
RESET ROLE;

SELECT 'rev_web_enquiry_intake: 11 checks passed' AS result;
ROLLBACK;
