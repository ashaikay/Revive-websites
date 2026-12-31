\set ON_ERROR_STOP on
-- Isolated local/CI regression only. All fixture writes are rolled back. Made-up data only.
-- Autopilot: off by default, only imported leads, next working morning, Stop, brake, and the usual sending rules.
BEGIN;
CREATE TEMP TABLE sp (key text PRIMARY KEY, id uuid NOT NULL) ON COMMIT DROP;
INSERT INTO sp SELECT key, gen_random_uuid() FROM unnest(ARRAY['owner','admin','ws','ws2']) key;
INSERT INTO auth.users(id,instance_id,aud,role,email,encrypted_password,email_confirmed_at,created_at,updated_at)
SELECT id,'00000000-0000-0000-0000-000000000000'::uuid,'authenticated','authenticated',key||'-sa@example.invalid','',now(),now(),now() FROM sp WHERE key IN ('owner','admin');
INSERT INTO public.workspaces(id,name,slug,created_by) SELECT id,'SA fixture','sa-'||left(gen_random_uuid()::text,8),(SELECT id FROM sp WHERE key='owner') FROM sp WHERE key IN ('ws','ws2');
INSERT INTO public.workspace_members(workspace_id,user_id,role) SELECT w.id, u.id, u.key FROM sp w, sp u WHERE w.key IN ('ws','ws2') AND u.key IN ('owner','admin');
INSERT INTO public.workspace_module_access(workspace_id,user_id,modules) SELECT w.id, u.id, '{growth}' FROM sp w, sp u WHERE w.key IN ('ws','ws2') AND u.key = 'admin' ON CONFLICT DO NOTHING;
CREATE FUNCTION pg_temp.g(k text) RETURNS uuid LANGUAGE sql AS $$ SELECT id FROM sp WHERE key = k $$;
CREATE FUNCTION pg_temp.who(k text) RETURNS void LANGUAGE sql AS $$ SELECT set_config('request.jwt.claims', json_build_object('sub',pg_temp.g(k),'role','authenticated')::text, true) $$;
CREATE FUNCTION pg_temp.says(q text) RETURNS text LANGUAGE plpgsql AS $$ BEGIN EXECUTE q; RETURN 'no error'; EXCEPTION WHEN OTHERS THEN RETURN SQLERRM; END $$;
CREATE FUNCTION pg_temp.auto() RETURNS jsonb LANGUAGE sql AS $$ SELECT public.get_rev_sales_auto(pg_temp.g('ws')) $$;
CREATE FUNCTION pg_temp.st(k text) RETURNS text LANGUAGE sql AS $$ SELECT coalesce((SELECT x->>'status' FROM jsonb_array_elements(pg_temp.auto()->'leads') x WHERE x->>'opportunityId' = pg_temp.g(k)::text), 'none') $$;
CREATE FUNCTION pg_temp.why(k text) RETURNS text LANGUAGE sql AS $$ SELECT x->>'reason' FROM jsonb_array_elements(pg_temp.auto()->'leads') x WHERE x->>'opportunityId' = pg_temp.g(k)::text $$;
CREATE FUNCTION pg_temp.mode(m text, n int DEFAULT 5) RETURNS jsonb LANGUAGE sql AS $$ SELECT public.set_rev_sales_auto(pg_temp.g('ws'), (pg_temp.auto()->>'version')::bigint, m, n, 'I''m Mo, from Fixture. Not interested? Reply "no thanks".') $$;
CREATE FUNCTION pg_temp.good(k text) RETURNS text LANGUAGE sql AS $$ SELECT public.finish_rev_sales_auto(pg_temp.g('ws'), pg_temp.g(k), jsonb_build_object('companyOk','true','companyNumber','01234567','websiteStatus','needs_work','subject','Your phone link','body','Hello. Reply "no thanks".','observation','x','finding','phone_link','email','found@'||k||'.example')) $$;
-- Checked and written by autopilot, then approved by the owner.
CREATE FUNCTION pg_temp.ok(k text) RETURNS text LANGUAGE plpgsql AS $$ BEGIN IF pg_temp.good(k) <> 'awaiting' THEN RETURN 'not awaiting'; END IF; PERFORM public.send_rev_sales_email(pg_temp.g('ws'), pg_temp.g(k), (SELECT version FROM rev_leads_private.lead_sales WHERE opportunity_id = pg_temp.g(k))); RETURN pg_temp.st(k); END $$;
CREATE FUNCTION pg_temp.lead(k text) RETURNS rev_leads_private.lead_sales LANGUAGE sql AS $$ SELECT l FROM rev_leads_private.lead_sales l WHERE opportunity_id = pg_temp.g(k) $$;
CREATE FUNCTION pg_temp.go() RETURNS jsonb LANGUAGE sql AS $$ SELECT public.claim_rev_email_sequence_sends(50, pg_temp.g('ws')) $$;
-- The test runs at any hour on any day: a time zone where it is now the working day, and no quiet days until asked.
CREATE TEMP TABLE quiet (d date) ON COMMIT DROP;
CREATE OR REPLACE FUNCTION rev_email_private.is_quiet_day(tz text, at timestamptz default now()) RETURNS boolean LANGUAGE sql STABLE AS $$ SELECT EXISTS (SELECT 1 FROM pg_temp.quiet q WHERE q.d = (at AT TIME ZONE tz)::date) $$;

DO $$ DECLARE w uuid := pg_temp.g('ws'); r jsonb; tz text; h int; s uuid; k text; e public.email_sequence_enrolments; BEGIN
  PERFORM pg_temp.who('owner');
  h := extract(hour FROM now() AT TIME ZONE 'UTC'); h := 12 - h; IF h < -12 THEN h := h + 24; END IF;
  tz := 'Etc/GMT' || CASE WHEN h = 0 THEN '' WHEN h > 0 THEN '-' || h ELSE '+' || (-h) END;
  FOREACH k IN ARRAY ARRAY['ws','ws2'] LOOP
    PERFORM public.save_rev_email_sending_settings(pg_temp.g(k), pg_temp.g('owner'), gen_random_uuid(), true, 200, 9::smallint, 17::smallint, 'Fixture', '1 High St', 0);
  END LOOP;
  UPDATE public.email_sending_settings SET timezone = tz WHERE workspace_id = w;
  s := (public.save_rev_email_sequence(w, pg_temp.g('owner'), gen_random_uuid(), null, 'Auto', true, '[{"delay_days":0,"subject":"fallback","body":"fallback"},{"delay_days":4,"subject":"two","body":"follow up"}]', 0)->>'sequence_id')::uuid;
  ASSERT pg_temp.says(format('SELECT public.get_rev_sales_auto(%L)', w)) = 'Sales unavailable', 'needs the Sales page';
  INSERT INTO rev_leads_private.pipeline_settings(workspace_id, import_on, daily_limit) VALUES (w, false, 100);
  ASSERT pg_temp.auto() = '{"enabled":false}', 'not there until set up';
  INSERT INTO rev_leads_private.sales_auto_settings(workspace_id, sequence_id) VALUES (w, s);
  ASSERT pg_temp.auto()->>'mode' = 'off' AND public.claim_rev_sales_auto(5) = '[]', 'off by default';

  -- A mailbox has to be connected before it can be turned on.
  ASSERT pg_temp.says('SELECT pg_temp.mode(''on'')') = 'Sending is off', 'no mailbox, no autopilot';
  ALTER TABLE public.email_sending_settings DISABLE TRIGGER USER; SET LOCAL session_replication_role = replica;
  UPDATE public.email_sending_settings SET sender_connection_id = gen_random_uuid(), sender_email = 'mo@fixture.example' WHERE workspace_id = w;
  SET LOCAL session_replication_role = origin; ALTER TABLE public.email_sending_settings ENABLE TRIGGER USER;

  -- Leads: imports a to j, plus one added by hand that must never be touched.
  PERFORM public.import_rev_leads(w, 'b-1', (SELECT jsonb_agg(jsonb_build_object('businessName', upper(x)||x||x||x||x||' Trading', 'website', x||'.example', 'email', CASE WHEN x = 'b' THEN NULL ELSE 'info@'||x||'.example' END, 'emailSubject','From research','emailBody','Unchecked claims')) FROM unnest(string_to_array('a,b,c,d,e,f,g,h,i,j', ',')) x), false);
  INSERT INTO sp SELECT substr(c.company, 2, 1), o.id FROM public.opportunities o JOIN public.contacts c ON c.id = o.contact_id WHERE o.workspace_id = w;
  INSERT INTO public.contacts(workspace_id, lifecycle, name, company, email) VALUES (w, 'lead', 'Website Enquiry', 'Website Enquiry Ltd', 'hi@enquiry.example');
  INSERT INTO public.opportunities(workspace_id, contact_id, title, opportunity_type, stage, source, attribution, created_by_type, metadata) SELECT w, id, 'x', 'commercial_lead', 'new', 'manual_lead', 'owner_generated', 'user', '{"is_company":true}' FROM public.contacts WHERE email = 'hi@enquiry.example';
  ASSERT (pg_temp.auto()->>'waiting')::int = 10, 'only imported leads wait: ' || pg_temp.auto();

  UPDATE rev_leads_private.sales_auto_settings SET skip_words = '{bakery}' WHERE workspace_id = w; UPDATE rev_leads_private.lead_sales SET industry = 'Craft Bakery' WHERE opportunity_id = pg_temp.g('a');
  ASSERT (pg_temp.auto()->>'waiting')::int = 9, 'another campaign''s leads are left alone'; UPDATE rev_leads_private.lead_sales SET industry = NULL WHERE opportunity_id = pg_temp.g('a');

  -- Who may switch it on, and with what words.
  PERFORM pg_temp.who('admin'); ASSERT pg_temp.says('SELECT pg_temp.mode(''on'')') = 'Owner required'; PERFORM pg_temp.who('owner');
  ASSERT pg_temp.says(format('SELECT public.set_rev_sales_auto(%L, 1, ''on'', 5, ''We are Fixture and we would like to help.'')', w)) = 'Opt-out line needed';
  ASSERT pg_temp.says(format('SELECT public.set_rev_sales_auto(%L, 9, ''on'', 5, null)', w)) = 'Settings changed';

  -- Practice: writes, schedules nothing.
  INSERT INTO quiet VALUES ((now() AT TIME ZONE tz)::date);
  PERFORM pg_temp.mode('on', 2); ASSERT public.claim_rev_sales_auto(5) = '[]', 'real emails wait for a working day';
  DELETE FROM quiet; r := public.claim_rev_sales_auto(5);
  ASSERT jsonb_array_length(r) = 2 AND public.claim_rev_sales_auto(5) = '[]', 'the daily number holds: ' || r;
  PERFORM pg_temp.mode('off'); INSERT INTO quiet VALUES ((now() AT TIME ZONE tz)::date);
  PERFORM pg_temp.mode('practice', 2); r := public.claim_rev_sales_auto(5); DELETE FROM quiet;
  ASSERT jsonb_array_length(r) = 5, 'practice runs on a quiet day, past the daily number: ' || r;
  -- Leads come back in random order. Never pick f: a pass here confirms its company, and f is the failed check below.
  ASSERT pg_temp.good((SELECT key FROM sp JOIN jsonb_array_elements(r) x ON sp.id = (x->>'opportunityId')::uuid WHERE key <> 'f' LIMIT 1)) = 'practice' AND NOT EXISTS (SELECT 1 FROM public.email_sequence_enrolments WHERE workspace_id = w), 'practice schedules nothing';
  PERFORM pg_temp.mode('off'); PERFORM pg_temp.mode('on', 20); ASSERT (pg_temp.auto()->>'waiting')::int = 10, 'practice leads and unfinished checks start again';

  -- On: checked, written, scheduled for the next working morning, not today.
  INSERT INTO quiet VALUES (((now() AT TIME ZONE tz)::date + 1));
  UPDATE rev_leads_private.lead_sales SET on_hold = true, version = version + 1 WHERE opportunity_id = pg_temp.g('j');
  PERFORM public.save_rev_sales(w, pg_temp.g('i'), (pg_temp.lead('i')).version, '{"emailSubject":"Mine","emailBody":"My own words. Reply no thanks."}');
  r := public.claim_rev_sales_auto(10);
  ASSERT jsonb_array_length(r) = 8 AND pg_temp.why('i') = 'own_draft' AND pg_temp.st('j') = 'none', 'a hold is skipped and a person''s own email is left alone: ' || r;
  ASSERT pg_temp.ok('a') = 'scheduled' AND pg_temp.ok('b') = 'scheduled' AND pg_temp.ok('c') = 'scheduled' AND pg_temp.ok('d') = 'scheduled' AND pg_temp.ok('e') = 'scheduled' AND pg_temp.good('a') = 'gone', 'scheduled once';
  SELECT * INTO e FROM public.email_sequence_enrolments WHERE opportunity_id = pg_temp.g('a');
  ASSERT e.next_send_at = (((now() AT TIME ZONE tz)::date + 2) + time '09:00') AT TIME ZONE tz, 'skips the quiet day: ' || e.next_send_at;
  ASSERT (SELECT email FROM public.email_sequence_enrolments WHERE opportunity_id = pg_temp.g('b')) = 'found@b.example' AND e.email = 'info@a.example', 'a found address fills a gap, never replaces one';
  ASSERT pg_temp.st('a') = 'scheduled' AND (pg_temp.lead('a')).email_body = 'Hello. Reply "no thanks".' AND (pg_temp.lead('a')).approval = 'approved' AND (pg_temp.lead('a')).approved_by_user_id = pg_temp.g('owner'), 'unchecked research wording replaced, and the owner approved it';
  ASSERT public.finish_rev_sales_auto(w, pg_temp.g('f'), '{"reason":"no_company"}') = 'needs_you' AND pg_temp.why('f') = 'no_company' AND (pg_temp.lead('f')).approval = 'not_approved', 'a failed check waits for a person';
  ASSERT public.finish_rev_sales_auto(w, pg_temp.g('g'), '{"subject":"x","body":"no way out","observation":"x","websiteStatus":"works","companyOk":"true","companyNumber":"01234567"}') = 'needs_you' AND pg_temp.why('g') = 'Opt-out line needed', 'the database checks again';
  UPDATE rev_leads_private.lead_sales SET version = version + 1 WHERE opportunity_id = pg_temp.g('h');
  ASSERT pg_temp.good('h') = 'changed' AND pg_temp.st('h') = 'none', 'a lead someone just changed is left alone';
  ASSERT pg_temp.go() = '[]', 'nothing goes early';

  -- Stop, edit, a call, and an opt-out all stop it before it goes.
  PERFORM public.stop_rev_sales_auto(w, pg_temp.g('b')); ASSERT pg_temp.st('b') = 'stopped' AND (pg_temp.lead('b')).approval = 'not_approved';
  PERFORM public.save_rev_sales(w, pg_temp.g('c'), (pg_temp.lead('c')).version, '{"emailBody":"New words. Reply no thanks."}'); ASSERT pg_temp.st('c') = 'stopped', 'changing the words stops the old ones';
  PERFORM public.log_rev_lead_outcome(w, pg_temp.g('d'), 'interested'); ASSERT pg_temp.st('d') = 'stopped', 'we spoke to them, so no cold email';
  PERFORM public.send_rev_sales_email(w, pg_temp.g('c'), (pg_temp.lead('c')).version); ASSERT pg_temp.st('c') = 'scheduled' AND (SELECT first_body FROM public.email_sequence_enrolments WHERE opportunity_id = pg_temp.g('c') AND status = 'active') = 'New words. Reply no thanks.', 'the owner can send their own words';
  PERFORM public.set_rev_sales_stage(w, pg_temp.g('d'), 'contacted');
  ASSERT pg_temp.says(format('SELECT public.send_rev_sales_email(%L, %L, %s)', w, pg_temp.g('d'), (pg_temp.lead('d')).version)) = 'Already in touch';
  ASSERT pg_temp.says(format('SELECT public.send_rev_sales_email(%L, %L, %s)', w, pg_temp.g('f'), (pg_temp.lead('f')).version)) = 'Company check needed', 'the owner can''t skip the company check';
  PERFORM public.recheck_rev_sales_auto(w, pg_temp.g('f')); ASSERT pg_temp.st('f') = 'none';

  -- The day comes. The written email goes, then the ordinary follow-up; the lead moves on by itself.
  UPDATE public.email_sequence_enrolments SET next_send_at = now() WHERE opportunity_id = pg_temp.g('a');
  r := pg_temp.go(); ASSERT jsonb_array_length(r) = 1 AND r->0->>'subject' = 'Your phone link' AND r->0->>'body' LIKE 'Hello.%' AND r->0->>'to' = 'info@a.example', 'the written email goes: ' || r;
  PERFORM public.record_rev_email_sequence_send((r->0->>'send_id')::uuid, 'sent', 'm1');
  ASSERT pg_temp.st('a') = 'sent' AND (pg_temp.lead('a')).stage = 'contacted' AND (SELECT stage FROM public.opportunities WHERE id = pg_temp.g('a')) = 'contacted' AND (SELECT status FROM public.email_sequence_enrolments WHERE opportunity_id = pg_temp.g('a')) = 'active', 'contacted, follow-ups still on';
  ASSERT (public.stop_rev_sales_auto(w, pg_temp.g('a'))->>'alreadySent')::boolean, 'stopping later ends the follow-ups';
  ASSERT pg_temp.says(format('SELECT public.recheck_rev_sales_auto(%L, %L)', w, pg_temp.g('a'))) = 'Lead changed', 'never started twice';

  -- A follow-up uses the sequence's own words.
  UPDATE public.email_sequence_enrolments SET next_send_at = now(), next_position = 2 WHERE opportunity_id = pg_temp.g('e');
  UPDATE public.email_sequence_sends SET claimed_at = claimed_at - interval '1 hour' WHERE workspace_id = w;
  r := pg_temp.go(); ASSERT r->0->>'subject' = 'two' AND r->0->>'body' = 'follow up', 'follow-up: ' || r;

  -- Unless one was written for this lead.
  DELETE FROM public.email_sequence_sends WHERE enrolment_id = (SELECT id FROM public.email_sequence_enrolments WHERE opportunity_id = pg_temp.g('e')) AND position = 2;
  UPDATE public.email_sequence_enrolments SET next_send_at = now(), next_position = 2, status = 'active', ended_at = null WHERE opportunity_id = pg_temp.g('e');
  UPDATE rev_leads_private.sales_auto_leads SET evidence = jsonb_build_object('followUp', 'Hello, ' || repeat('written for you. ', 6)) WHERE opportunity_id = pg_temp.g('e');
  UPDATE public.email_sequence_sends SET claimed_at = claimed_at - interval '1 hour' WHERE workspace_id = w;
  r := pg_temp.go(); ASSERT r->0->>'subject' = 'two' AND r->0->>'body' LIKE 'Hello, written for you.%', 'own follow-up: ' || r;

  -- The brake, and Off.
  FOREACH k IN ARRAY ARRAY['a','b','c'] LOOP INSERT INTO public.contact_suppressions(workspace_id, contact_id, reason, source, recorded_at) SELECT w, contact_id, 'bounced', 'bounce', now() + interval '1 second' FROM public.opportunities WHERE id = pg_temp.g(k) ON CONFLICT DO NOTHING; END LOOP;
  PERFORM public.claim_rev_sales_auto(5);
  ASSERT pg_temp.auto()->>'mode' = 'off' AND pg_temp.auto()->>'pausedReason' = 'bounces' AND NOT EXISTS (SELECT 1 FROM public.email_sequence_enrolments WHERE workspace_id = w AND status = 'active' AND first_subject IS NOT NULL), 'three dead addresses turn it off';

  -- A quiet day, or a business without it: nothing happens.
  PERFORM pg_temp.mode('on', 20); INSERT INTO quiet VALUES ((now() AT TIME ZONE tz)::date); ASSERT public.claim_rev_sales_auto(5) = '[]', 'rests on a quiet day';
  ASSERT pg_temp.says(format('SELECT public.set_rev_sales_auto(%L, 1, ''on'', 5, null)', pg_temp.g('ws2'))) = 'Sales unavailable', 'the other business is unaffected';
END $$;
GRANT SELECT ON sp TO authenticated, anon;
SELECT pg_temp.who('owner');
SET LOCAL ROLE authenticated;
DO $$ DECLARE q text; BEGIN
  FOREACH q IN ARRAY ARRAY['SELECT 1 FROM rev_leads_private.sales_auto_settings','SELECT 1 FROM rev_leads_private.sales_auto_leads','SELECT public.claim_rev_sales_auto(1)','SELECT public.finish_rev_sales_auto(gen_random_uuid(),gen_random_uuid(),''{}'')'] LOOP
    BEGIN EXECUTE q; RAISE EXCEPTION 'reachable: %', q; EXCEPTION WHEN insufficient_privilege THEN NULL; END;
  END LOOP;
END $$;
RESET ROLE;
SET LOCAL ROLE anon;
DO $$ DECLARE q text; BEGIN
  FOREACH q IN ARRAY ARRAY['SELECT public.get_rev_sales_auto(gen_random_uuid())','SELECT public.set_rev_sales_auto(gen_random_uuid(),1,''on'',5,null)','SELECT public.send_rev_sales_email(gen_random_uuid(),gen_random_uuid(),1)','SELECT public.stop_rev_sales_auto(gen_random_uuid(),gen_random_uuid())'] LOOP
    BEGIN EXECUTE q; RAISE EXCEPTION 'reachable: %', q; EXCEPTION WHEN insufficient_privilege THEN NULL; END;
  END LOOP;
END $$;
RESET ROLE;
ROLLBACK;
\echo SALES_AUTO_PASS
