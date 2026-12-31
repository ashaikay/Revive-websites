\set ON_ERROR_STOP on
-- Isolated local/CI regression only. All fixture writes are rolled back. Made-up data only.
-- One first email per business, at most two a week, and nothing goes before the exact email is approved.
BEGIN;
CREATE TEMP TABLE sp (key text PRIMARY KEY, id uuid NOT NULL) ON COMMIT DROP;
INSERT INTO sp SELECT key, gen_random_uuid() FROM unnest(ARRAY['owner','admin','ws','ws2']) key;
INSERT INTO auth.users(id,instance_id,aud,role,email,encrypted_password,email_confirmed_at,created_at,updated_at)
SELECT id,'00000000-0000-0000-0000-000000000000'::uuid,'authenticated','authenticated',key||'-fo@example.invalid','',now(),now(),now() FROM sp WHERE key IN ('owner','admin');
INSERT INTO public.workspaces(id,name,slug,created_by) SELECT id,'SA fixture','fo-'||left(gen_random_uuid()::text,8),(SELECT id FROM sp WHERE key='owner') FROM sp WHERE key IN ('ws','ws2');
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

CREATE FUNCTION pg_temp.contact(em text) RETURNS uuid LANGUAGE sql AS $$ SELECT id FROM public.contacts WHERE workspace_id = pg_temp.g('ws') AND email = em $$;
CREATE FUNCTION pg_temp.opp(em text) RETURNS uuid LANGUAGE sql AS $$ SELECT o.id FROM public.opportunities o WHERE o.contact_id = pg_temp.contact(em) $$;

DO $$ DECLARE w uuid := pg_temp.g('ws'); r jsonb; tz text; h int; s uuid; s2 uuid; u uuid; k text; e public.email_sequence_enrolments; BEGIN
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
  UPDATE public.opportunities SET metadata = metadata || '{"is_company":true}' WHERE workspace_id = w;

  -- The Blackstone case: written to, stopped, then added again days later.
  r := public.enrol_rev_email_sequence(w, pg_temp.g('owner'), gen_random_uuid(), s, ARRAY[pg_temp.opp('hi@enquiry.example')]); ASSERT (r->>'enrolled')::int = 1, 'first time is fine: ' || r;
  r := pg_temp.go(); ASSERT jsonb_array_length(r) = 1, 'sent: ' || r; PERFORM public.record_rev_email_sequence_send((r->0->>'send_id')::uuid, 'unknown', null);
  UPDATE public.email_sequence_enrolments SET status = 'stopped', next_send_at = null, ended_at = now() WHERE workspace_id = w;
  UPDATE public.email_sequence_sends SET claimed_at = claimed_at - interval '10 days' WHERE workspace_id = w;
  s2 := (public.save_rev_email_sequence(w, pg_temp.g('owner'), gen_random_uuid(), null, 'Another', true, '[{"delay_days":0,"subject":"x","body":"x"}]', 0)->>'sequence_id')::uuid;
  FOREACH u IN ARRAY ARRAY[s, s2] LOOP
    r := public.enrol_rev_email_sequence(w, pg_temp.g('owner'), gen_random_uuid(), u, ARRAY[pg_temp.opp('hi@enquiry.example')]);
    ASSERT (r->>'enrolled')::int = 0 AND r->'skipped'->0->>'reason' = 'already_emailed', 'never a second first email, even when the first is uncertain: ' || r;
  END LOOP;

  -- The same firm again under another address on its own domain, or another address with the same company number.
  INSERT INTO public.contacts(workspace_id, lifecycle, name, company, email) VALUES (w,'lead','Second','Second record','SALES@Enquiry.example'), (w,'lead','Third','Third record','other@elsewhere.example'), (w,'lead','Fresh','Fresh Ltd','hi@fresh.example');
  INSERT INTO public.opportunities(workspace_id, contact_id, title, opportunity_type, stage, source, attribution, created_by_type, metadata) SELECT w, id, 'x', 'commercial_lead', 'new', 'manual_lead', 'owner_generated', 'user',
   CASE WHEN name = 'Third' THEN '{"is_company":true,"company_number":"07654321"}' ELSE '{"is_company":true}' END::jsonb FROM public.contacts WHERE workspace_id = w AND name IN ('Second','Third','Fresh');
  UPDATE public.opportunities SET metadata = metadata || '{"company_number":"07654321"}' WHERE id = pg_temp.opp('hi@enquiry.example');
  r := public.enrol_rev_email_sequence(w, pg_temp.g('owner'), gen_random_uuid(), s2, ARRAY[pg_temp.opp('SALES@Enquiry.example'), pg_temp.opp('other@elsewhere.example'), pg_temp.opp('hi@fresh.example')]);
  ASSERT (r->>'enrolled')::int = 1 AND jsonb_array_length(r->'skipped') = 2, 'same firm refused, a new firm allowed: ' || r;

  -- Already in the queue when the rule arrives: caught at the moment of sending.
  INSERT INTO public.email_sequence_enrolments(workspace_id, sequence_id, opportunity_id, contact_id, email, next_send_at, enrolled_by_user_id) SELECT w, s2, o.id, o.contact_id, 'sales@enquiry.example', now(), pg_temp.g('owner') FROM public.opportunities o WHERE o.id = pg_temp.opp('SALES@Enquiry.example');
  r := pg_temp.go(); ASSERT jsonb_array_length(r) = 1 AND r->0->>'to' = 'hi@fresh.example', 'only the new firm goes: ' || r;
  ASSERT (SELECT status FROM public.email_sequence_enrolments WHERE email = 'sales@enquiry.example') = 'stopped';

  -- Two in seven days is the limit, and another workspace knows nothing about any of it.
  SELECT * INTO e FROM public.email_sequence_enrolments WHERE email = 'hi@fresh.example';
  PERFORM public.save_rev_email_sequence(w, pg_temp.g('owner'), gen_random_uuid(), s2, 'Another', true, '[{"delay_days":0,"subject":"x","body":"x"},{"delay_days":1,"subject":"y","body":"y"},{"delay_days":2,"subject":"z","body":"z"}]', (SELECT version FROM public.email_sequences WHERE id = s2));
  FOR i IN 2..3 LOOP
    UPDATE public.email_sequence_enrolments SET status = 'active', ended_at = null, next_position = i, next_send_at = now() WHERE id = e.id; UPDATE public.email_sequence_sends SET claimed_at = claimed_at - interval '1 hour' WHERE workspace_id = w;
    r := pg_temp.go(); ASSERT jsonb_array_length(r) = CASE WHEN i = 2 THEN 1 ELSE 0 END, 'email ' || i || ': ' || r;
  END LOOP;
  ASSERT NOT rev_email_private.already_emailed(pg_temp.g('ws2'), pg_temp.contact('hi@enquiry.example')), 'workspaces stay apart';

  -- Autopilot "on": written, waiting, and nothing scheduled or sent until that exact version is approved.
  PERFORM pg_temp.who('owner'); UPDATE public.email_sequence_enrolments SET status = 'stopped', next_send_at = null, ended_at = now() WHERE workspace_id = w AND status = 'active';
  ALTER TABLE public.email_sending_settings DISABLE TRIGGER USER; UPDATE public.email_sending_settings SET sender_email = 'mo@fixture.example' WHERE workspace_id = w; ALTER TABLE public.email_sending_settings ENABLE TRIGGER USER;
  PERFORM pg_temp.mode('on', 20); PERFORM public.claim_rev_sales_auto(10);
  ASSERT pg_temp.good('a') = 'awaiting' AND pg_temp.st('a') = 'awaiting' AND pg_temp.good('c') = 'awaiting' AND pg_temp.good('d') = 'awaiting';
  ASSERT NOT EXISTS (SELECT 1 FROM public.email_sequence_enrolments WHERE workspace_id = w AND status = 'active') AND pg_temp.go() = '[]', 'nothing before approval';
  ASSERT (SELECT x->>'version' = (pg_temp.lead('a')).version::text AND x->'later'->0->>'subject' = 'two' FROM jsonb_array_elements(pg_temp.auto()->'leads') x WHERE x->>'opportunityId' = pg_temp.g('a')::text), 'the follow-up is shown too';
  ASSERT pg_temp.says(format('SELECT public.send_rev_sales_email(%L, %L, %s)', w, pg_temp.g('a'), (pg_temp.lead('a')).version - 1)) = 'Lead changed', 'an old version can''t be approved';
  PERFORM pg_temp.who('admin'); ASSERT pg_temp.says(format('SELECT public.send_rev_sales_email(%L, %L, %s)', w, pg_temp.g('a'), (pg_temp.lead('a')).version)) = 'Owner required'; PERFORM pg_temp.who('owner');
  PERFORM public.send_rev_sales_email(w, pg_temp.g('a'), (pg_temp.lead('a')).version); ASSERT pg_temp.st('a') = 'scheduled' AND pg_temp.go() = '[]', 'approved, then the next working morning';
  PERFORM public.stop_rev_sales_auto(w, pg_temp.g('c')); ASSERT pg_temp.st('c') = 'stopped' AND (pg_temp.lead('c')).approval = 'not_approved', 'don''t send';
  INSERT INTO public.contact_suppressions(workspace_id, contact_id, reason, source) SELECT w, contact_id, 'do_not_contact', 'button' FROM public.opportunities WHERE id = pg_temp.g('d');
  ASSERT pg_temp.says(format('SELECT public.send_rev_sales_email(%L, %L, %s)', w, pg_temp.g('d'), (pg_temp.lead('d')).version)) <> 'no error', 'opted out before approval';
END $$;
ROLLBACK;
\echo FIRST_EMAIL_ONCE_PASS
