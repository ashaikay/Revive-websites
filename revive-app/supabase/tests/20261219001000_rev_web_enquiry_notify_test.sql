\set ON_ERROR_STOP on
-- Isolated local/CI regression only. All fixture writes are rolled back.
-- Alert outbox: one claim per alert, no double send, bounded retry on refusal,
-- unknown outcomes parked for reconciliation, server-only access.
BEGIN;
CREATE TEMP TABLE wn_ids (key text PRIMARY KEY, id uuid NOT NULL) ON COMMIT DROP;
INSERT INTO wn_ids SELECT key, gen_random_uuid() FROM unnest(ARRAY['owner','pilot']) key;
INSERT INTO auth.users(id,instance_id,aud,role,email,encrypted_password,created_at,updated_at)
SELECT id,'00000000-0000-0000-0000-000000000000'::uuid,'authenticated','authenticated','owner-web-notify@example.invalid','',now(),now() FROM wn_ids WHERE key='owner';
INSERT INTO public.workspaces(id,name,slug,created_by)
SELECT id,'Web notify fixture','web-notify-'||left(gen_random_uuid()::text,8),(SELECT id FROM wn_ids WHERE key='owner') FROM wn_ids WHERE key='pilot';
DELETE FROM rev_web_private.intake_settings;
INSERT INTO rev_web_private.intake_settings(workspace_id,notify_to,enabled) VALUES ((SELECT id FROM wn_ids WHERE key='pilot'),'pilot-inbox@example.invalid',true);
SELECT public.submit_rev_web_enquiry(gen_random_uuid(), jsonb_build_object('name','N'||i,'email','n'||i||'@example.invalid','sector','garage'))
FROM generate_series(1,3) i;

-- Browser roles cannot drive delivery.
DO $$ DECLARE r text; BEGIN
  FOREACH r IN ARRAY ARRAY['anon','authenticated'] LOOP
    IF has_function_privilege(r,'public.rev_web_claim_enquiry_notifications(integer)','execute')
       OR has_function_privilege(r,'public.rev_web_finish_enquiry_notification(uuid,text)','execute') THEN
      RAISE EXCEPTION 'N1 % can drive delivery', r; END IF;
  END LOOP;
END $$;

SET LOCAL ROLE service_role;
CREATE TEMP TABLE wn_c1 ON COMMIT DROP AS SELECT * FROM public.rev_web_claim_enquiry_notifications(10);
DO $$ BEGIN
  IF (SELECT count(*) FROM wn_c1) <> 3 THEN RAISE EXCEPTION 'N2 claim count'; END IF;
  IF EXISTS (SELECT 1 FROM wn_c1 WHERE enquiry->>'reference' IS NULL OR enquiry->>'email' IS NULL) THEN RAISE EXCEPTION 'N2 payload'; END IF;
  IF (SELECT count(*) FROM public.rev_web_claim_enquiry_notifications(10)) <> 0 THEN RAISE EXCEPTION 'N3 double claim'; END IF;
END $$;
CREATE TEMP TABLE wn_pick ON COMMIT DROP AS SELECT id, row_number() OVER (ORDER BY id) n FROM wn_c1;
DO $$ DECLARE a uuid := (SELECT id FROM wn_pick WHERE n=1); b uuid := (SELECT id FROM wn_pick WHERE n=2); c uuid := (SELECT id FROM wn_pick WHERE n=3); BEGIN
  -- Sent once; finishing again is refused.
  IF public.rev_web_finish_enquiry_notification(a,'sent') <> 'sent' THEN RAISE EXCEPTION 'N4'; END IF;
  BEGIN PERFORM public.rev_web_finish_enquiry_notification(a,'sent'); RAISE EXCEPTION 'N4 refinish';
  EXCEPTION WHEN object_not_in_prerequisite_state THEN NULL; END;
  -- Unknown is parked, not reclaimed.
  IF public.rev_web_finish_enquiry_notification(b,'unknown') <> 'unknown' THEN RAISE EXCEPTION 'N5'; END IF;
  -- Refused: retried until attempt 3, then failed.
  IF public.rev_web_finish_enquiry_notification(c,'rejected') <> 'pending' THEN RAISE EXCEPTION 'N6 a1'; END IF;
  IF (SELECT array_agg(id) FROM public.rev_web_claim_enquiry_notifications(10)) <> ARRAY[c] THEN RAISE EXCEPTION 'N6 reclaim only the refused one'; END IF;
  IF public.rev_web_finish_enquiry_notification(c,'rejected') <> 'pending' THEN RAISE EXCEPTION 'N6 a2'; END IF;
  PERFORM public.rev_web_claim_enquiry_notifications(10);
  IF public.rev_web_finish_enquiry_notification(c,'rejected') <> 'failed' THEN RAISE EXCEPTION 'N6 a3'; END IF;
  IF (SELECT count(*) FROM public.rev_web_claim_enquiry_notifications(10)) <> 0 THEN RAISE EXCEPTION 'N6 failed reclaimed'; END IF;
  BEGIN PERFORM public.rev_web_finish_enquiry_notification(c,'maybe'); RAISE EXCEPTION 'N7';
  EXCEPTION WHEN invalid_parameter_value THEN NULL; END;
END $$;
RESET ROLE;

-- A claim stuck in 'sending' for over 10 minutes becomes unknown, never re-sent.
SELECT public.submit_rev_web_enquiry(gen_random_uuid(), '{"name":"Stale","email":"stale@example.invalid"}'::jsonb);
SET LOCAL ROLE service_role;
CREATE TEMP TABLE wn_c2 ON COMMIT DROP AS SELECT * FROM public.rev_web_claim_enquiry_notifications(10);
RESET ROLE;
UPDATE rev_web_private.notification_outbox SET updated_at = now() - interval '11 minutes' WHERE id = (SELECT id FROM wn_c2);
SET LOCAL ROLE service_role;
DO $$ BEGIN
  IF (SELECT count(*) FROM public.rev_web_claim_enquiry_notifications(10)) <> 0 THEN RAISE EXCEPTION 'N8 stale resent'; END IF;
END $$;
RESET ROLE;
DO $$ BEGIN
  IF (SELECT status FROM rev_web_private.notification_outbox WHERE id=(SELECT id FROM wn_c2)) <> 'unknown' THEN RAISE EXCEPTION 'N8 status'; END IF;
END $$;
SELECT 'rev_web_enquiry_notify: 8 checks passed' AS result;
ROLLBACK;
