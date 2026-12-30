\set ON_ERROR_STOP on
-- Isolated local/CI regression only. All fixture writes are rolled back. Made-up data only.
-- Titan mailbox: who may connect it, where the password lives, and when it is deleted.
BEGIN;
CREATE TEMP TABLE ttn (key text PRIMARY KEY, id uuid NOT NULL) ON COMMIT DROP;
INSERT INTO ttn SELECT key, gen_random_uuid() FROM unnest(ARRAY['owner','member','outsider','ws','ws2']) key;
GRANT SELECT ON ttn TO authenticated;
INSERT INTO auth.users(id,instance_id,aud,role,email,encrypted_password,email_confirmed_at,created_at,updated_at)
SELECT id,'00000000-0000-0000-0000-000000000000'::uuid,'authenticated','authenticated',key||'-ttn@example.invalid','',now(),now(),now()
FROM ttn WHERE key IN ('owner','member','outsider');
INSERT INTO public.workspaces(id,name,slug,created_by)
SELECT id,'TTN fixture','ttn-'||left(gen_random_uuid()::text,8),(SELECT id FROM ttn WHERE key=CASE ttn.key WHEN 'ws' THEN 'owner' ELSE 'outsider' END) FROM ttn WHERE key IN ('ws','ws2');
INSERT INTO public.workspace_members(workspace_id,user_id,role) VALUES
 ((SELECT id FROM ttn WHERE key='ws'),(SELECT id FROM ttn WHERE key='owner'),'owner'),
 ((SELECT id FROM ttn WHERE key='ws'),(SELECT id FROM ttn WHERE key='member'),'member'),
 ((SELECT id FROM ttn WHERE key='ws2'),(SELECT id FROM ttn WHERE key='outsider'),'owner');
INSERT INTO public.workspace_module_access(workspace_id,user_id,modules)
 VALUES ((SELECT id FROM ttn WHERE key='ws'),(SELECT id FROM ttn WHERE key='member'),'{growth}') ON CONFLICT DO NOTHING;
CREATE FUNCTION pg_temp.g(k text) RETURNS uuid LANGUAGE sql AS $$ SELECT id FROM ttn WHERE key = k $$;
CREATE FUNCTION pg_temp.refused(q text, want text) RETURNS void LANGUAGE plpgsql AS $$ BEGIN
  BEGIN EXECUTE q; EXCEPTION WHEN OTHERS THEN ASSERT SQLERRM LIKE want, q || ' gave ' || SQLERRM; RETURN; END;
  RAISE EXCEPTION 'allowed: %', q; END $$;

-- Only an owner or admin of that business, and ten tries an hour.
SELECT pg_temp.refused($q$SELECT public.begin_rev_titan_connect(pg_temp.g('ws'), pg_temp.g('member'))$q$, 'Owner or admin required');
SELECT pg_temp.refused($q$SELECT public.begin_rev_titan_connect(pg_temp.g('ws'), pg_temp.g('outsider'))$q$, 'Owner or admin required');
SELECT pg_temp.refused($q$SELECT public.save_rev_titan_mailbox(pg_temp.g('ws'), pg_temp.g('member'), 'a@b.example', 'eu', 'pw')$q$, 'Owner or admin required');
SELECT pg_temp.refused($q$SELECT public.disconnect_rev_titan_mailbox(pg_temp.g('ws'), pg_temp.g('member'))$q$, 'Owner or admin required');
SELECT public.begin_rev_titan_connect(pg_temp.g('ws'), pg_temp.g('owner')) FROM generate_series(1, 10);
SELECT pg_temp.refused($q$SELECT public.begin_rev_titan_connect(pg_temp.g('ws'), pg_temp.g('owner'))$q$, 'Too many attempts');
SELECT pg_temp.refused($q$SELECT public.save_rev_titan_mailbox(pg_temp.g('ws'), pg_temp.g('owner'), 'not an address', 'eu', 'pw')$q$, 'Valid settings required');
SELECT pg_temp.refused($q$SELECT public.save_rev_titan_mailbox(pg_temp.g('ws'), pg_temp.g('owner'), 'a@b.example', 'evil', 'pw')$q$, 'Valid settings required');

SELECT public.save_rev_titan_mailbox(pg_temp.g('ws'), pg_temp.g('owner'), ' Hello@Family.TTN.example ', 'global', 'first-secret');
DO $$ DECLARE s public.email_sending_settings; l jsonb; BEGIN
  SELECT * INTO s FROM public.email_sending_settings WHERE workspace_id = pg_temp.g('ws');
  ASSERT s.sender_email = 'hello@family.ttn.example' AND s.sender_status = 'ok' AND NOT s.enabled AND s.campaign_daily_limit = 50 AND s.daily_limit = 30 AND s.inbox_checked_at = now(), 'saved as the sender, sending still off';
  ASSERT public.load_rev_titan_sender(pg_temp.g('ws')) IS NULL, 'nothing is handed out while sending is off';
  UPDATE public.email_sending_settings SET enabled = true, sender_name = 'Family', business_address = '1 Test St', daily_limit = 200, campaign_daily_limit = 500 WHERE workspace_id = pg_temp.g('ws') RETURNING * INTO s;
  ASSERT s.daily_limit = 50 AND s.campaign_daily_limit = 50, 'limits held at 50';
  l = public.load_rev_titan_sender(pg_temp.g('ws'));
  ASSERT l->>'password' = 'first-secret' AND l->>'server' = 'global' AND (l->>'allowed')::boolean, 'runner can sign in';
  ASSERT public.list_rev_email_sender_workspaces() ? pg_temp.g('ws')::text, 'visited by the runner';
  ASSERT (SELECT count(*) FROM public.audit_log a WHERE a.workspace_id = pg_temp.g('ws') AND a.metadata::text LIKE '%secret%') = 0, 'no password in the log';
END $$;

-- A new password replaces the old one; the place it has read to is kept for the same address and reset for another.
UPDATE public.email_sending_settings SET inbox_checked_at = now() - interval '1 day' WHERE workspace_id = pg_temp.g('ws');
SELECT public.save_rev_titan_mailbox(pg_temp.g('ws'), pg_temp.g('owner'), 'hello@family.ttn.example', 'eu', 'second-secret');
DO $$ BEGIN
  ASSERT public.load_rev_titan_sender(pg_temp.g('ws'))->>'password' = 'second-secret' AND (SELECT inbox_checked_at < now() FROM public.email_sending_settings WHERE workspace_id = pg_temp.g('ws')), 'same mailbox carries on';
  ASSERT (SELECT count(*) FROM vault.decrypted_secrets WHERE decrypted_secret IN ('first-secret','second-secret')) = 1, 'one password kept';
END $$;
SELECT public.save_rev_titan_mailbox(pg_temp.g('ws'), pg_temp.g('owner'), 'other@family.ttn.example', 'godaddy', 'second-secret');
DO $$ BEGIN ASSERT (SELECT inbox_checked_at = now() FROM public.email_sending_settings WHERE workspace_id = pg_temp.g('ws')), 'another mailbox is read from now on'; END $$;

-- What members can see: the address, never the password or where it is kept. Other businesses see nothing.
SELECT set_config('request.jwt.claims', json_build_object('sub',pg_temp.g('member'),'role','authenticated')::text, true);
SET LOCAL ROLE authenticated;
DO $$ BEGIN
  ASSERT (SELECT email FROM public.email_titan_mailboxes) = 'other@family.ttn.example', 'member sees the address';
  BEGIN PERFORM secret_id FROM public.email_titan_mailboxes; RAISE EXCEPTION 'secret visible'; EXCEPTION WHEN insufficient_privilege THEN NULL; END;
  BEGIN PERFORM public.load_rev_titan_sender((SELECT id FROM ttn WHERE key='ws')); RAISE EXCEPTION 'loader open'; EXCEPTION WHEN insufficient_privilege THEN NULL; END;
  BEGIN PERFORM public.save_rev_titan_mailbox((SELECT id FROM ttn WHERE key='ws'), (SELECT id FROM ttn WHERE key='owner'), 'a@b.example', 'eu', 'x'); RAISE EXCEPTION 'save open'; EXCEPTION WHEN insufficient_privilege THEN NULL; END;
  BEGIN PERFORM public.match_rev_lead_senders((SELECT id FROM ttn WHERE key='ws'), '[]'); RAISE EXCEPTION 'match open'; EXCEPTION WHEN insufficient_privilege THEN NULL; END;
  BEGIN DELETE FROM public.email_titan_mailboxes; RAISE EXCEPTION 'delete open'; EXCEPTION WHEN insufficient_privilege THEN NULL; END;
END $$;
RESET ROLE;
SELECT set_config('request.jwt.claims', json_build_object('sub',pg_temp.g('outsider'),'role','authenticated')::text, true);
SET LOCAL ROLE authenticated;
DO $$ BEGIN ASSERT (SELECT count(*) FROM public.email_titan_mailboxes) = 0, 'another business sees nothing'; END $$;
RESET ROLE;

-- Whose messages may be opened: our leads, and colleagues at a company we emailed. Not strangers, not ourselves.
SELECT set_config('request.jwt.claims', json_build_object('sub',pg_temp.g('owner'),'role','authenticated')::text, true);
DO $$ DECLARE r jsonb; c uuid; q uuid; BEGIN
  r := public.add_rev_lead(pg_temp.g('ws'), 'business', null, 'Oak Ttn Ltd', 'info@oak.ttn.example', null, null);
  SELECT contact_id INTO c FROM public.opportunities WHERE id = (r->>'opportunityId')::uuid;
  ASSERT public.match_rev_lead_senders(pg_temp.g('ws'), '["Info@Oak.ttn.example","jo@oak.ttn.example","private@mail.example","other@family.ttn.example"]') = '["info@oak.ttn.example"]', 'only the lead before any email goes';
  INSERT INTO public.email_sequences(workspace_id, name, created_by_user_id) VALUES (pg_temp.g('ws'), 'T', pg_temp.g('owner')) RETURNING id INTO q;
  INSERT INTO public.email_sequence_steps(workspace_id, sequence_id, position, delay_days, subject, body) VALUES (pg_temp.g('ws'), q, 1, 0, 's', 'b');
  PERFORM public.set_rev_lead_company(pg_temp.g('ws'), (r->>'opportunityId')::uuid, true);
  PERFORM public.enrol_rev_email_sequence(pg_temp.g('ws'), pg_temp.g('owner'), gen_random_uuid(), q, ARRAY[(r->>'opportunityId')::uuid]);
  INSERT INTO public.email_sequence_sends(workspace_id, enrolment_id, position, subject, claimed_at) SELECT workspace_id, id, 1, 's', now() - interval '1 day' FROM public.email_sequence_enrolments WHERE contact_id = c;
  SELECT jsonb_agg(x ORDER BY x) INTO r FROM jsonb_array_elements_text(public.match_rev_lead_senders(pg_temp.g('ws'), '["info@oak.ttn.example","jo@oak.ttn.example","private@mail.example","someone@family.ttn.example"]')) x;
  ASSERT r = '["info@oak.ttn.example","jo@oak.ttn.example"]', 'and their colleagues after: ' || r::text;
  ASSERT public.match_rev_lead_senders(pg_temp.g('ws2'), '["info@oak.ttn.example"]') = '[]', 'other businesses do not match';
END $$;

-- The person who connected it is no longer an owner or admin: it stops, like Outlook.
UPDATE public.workspace_members SET role = 'admin' WHERE user_id = pg_temp.g('member');
SELECT public.save_rev_titan_mailbox(pg_temp.g('ws'), pg_temp.g('member'), 'other@family.ttn.example', 'eu', 'third-secret');
UPDATE public.workspace_members SET role = 'member' WHERE user_id = pg_temp.g('member');
DO $$ BEGIN ASSERT NOT (public.load_rev_titan_sender(pg_temp.g('ws'))->>'allowed')::boolean, 'no longer allowed'; END $$;

-- The password is deleted on disconnect, when another mailbox is chosen, and when the business is deleted.
SELECT public.disconnect_rev_titan_mailbox(pg_temp.g('ws'), pg_temp.g('owner'));
DO $$ DECLARE s public.email_sending_settings; BEGIN
  SELECT * INTO s FROM public.email_sending_settings WHERE workspace_id = pg_temp.g('ws');
  ASSERT NOT s.enabled AND s.sender_connection_id IS NULL AND s.sender_email IS NULL AND NOT EXISTS (SELECT 1 FROM vault.decrypted_secrets WHERE decrypted_secret = 'third-secret'), 'disconnected and deleted';
END $$;
SELECT public.save_rev_titan_mailbox(pg_temp.g('ws'), pg_temp.g('owner'), 'hello@family.ttn.example', 'eu', 'fourth-secret');
UPDATE public.email_sending_settings SET sender_connection_id = gen_random_uuid() WHERE workspace_id = pg_temp.g('ws');
DO $$ BEGIN ASSERT NOT EXISTS (SELECT 1 FROM public.email_titan_mailboxes) AND NOT EXISTS (SELECT 1 FROM vault.decrypted_secrets WHERE decrypted_secret = 'fourth-secret'), 'choosing Outlook deletes it'; END $$;
SELECT public.save_rev_titan_mailbox(pg_temp.g('ws2'), pg_temp.g('outsider'), 'hello@two.ttn.example', 'eu', 'fifth-secret');
DELETE FROM public.email_titan_mailboxes WHERE workspace_id = pg_temp.g('ws2');
DO $$ BEGIN ASSERT NOT EXISTS (SELECT 1 FROM vault.decrypted_secrets WHERE decrypted_secret = 'fifth-secret'), 'no password left behind'; END $$;

-- Yahoo is saved the same way. Free addresses stay at 20 a day, business ones keep their own limits.
SELECT public.save_rev_titan_mailbox(pg_temp.g('ws'), pg_temp.g('owner'), 'oak.garage@yahoo.co.uk', 'yahoo', 'sixth-secret');
UPDATE public.email_sending_settings SET enabled = true, daily_limit = 200, campaign_daily_limit = 500 WHERE workspace_id = pg_temp.g('ws');
DO $$ DECLARE s public.email_sending_settings; BEGIN
  SELECT * INTO s FROM public.email_sending_settings WHERE workspace_id = pg_temp.g('ws');
  ASSERT s.daily_limit = 20 AND s.campaign_daily_limit = 20 AND public.load_rev_titan_sender(pg_temp.g('ws'))->>'server' = 'yahoo', 'Yahoo works, held at 20';
  UPDATE public.email_sending_settings SET sender_connection_id = gen_random_uuid(), sender_email = 'oak@hotmail.co.uk', daily_limit = 200, campaign_daily_limit = 500 WHERE workspace_id = pg_temp.g('ws') RETURNING * INTO s;
  ASSERT s.daily_limit = 20 AND s.campaign_daily_limit = 20, 'Hotmail held at 20';
  UPDATE public.email_sending_settings SET sender_connection_id = gen_random_uuid(), sender_email = 'info@oak.ttn.example', daily_limit = 200, campaign_daily_limit = 500 WHERE workspace_id = pg_temp.g('ws') RETURNING * INTO s;
  ASSERT s.daily_limit = 200 AND s.campaign_daily_limit = 500, 'business Outlook unchanged';
  ASSERT NOT rev_email_private.is_free_address('a@notyahoo.com') AND NOT rev_email_private.is_free_address('a@live.example') AND NOT rev_email_private.is_free_address(null) AND rev_email_private.is_free_address('A@MSN.com'), 'only the free ones';
END $$;
ROLLBACK;
\echo 'Titan mailbox: PASS'
