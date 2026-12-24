\set ON_ERROR_STOP on
-- Isolated local/CI regression only. All fixture writes are rolled back. Made-up data only.
-- Quiet days (weekends, bank holidays), bounced addresses, and replies from a colleague of the lead.
BEGIN;
CREATE TEMP TABLE qbc (key text PRIMARY KEY, id uuid NOT NULL) ON COMMIT DROP;
INSERT INTO qbc SELECT key, gen_random_uuid() FROM unnest(ARRAY['owner','member','outsider','ws','ws2']) key;
GRANT SELECT ON qbc TO authenticated;
INSERT INTO auth.users(id,instance_id,aud,role,email,encrypted_password,email_confirmed_at,created_at,updated_at)
SELECT id,'00000000-0000-0000-0000-000000000000'::uuid,'authenticated','authenticated',key||'-qbc@example.invalid','',now(),now(),now()
FROM qbc WHERE key IN ('owner','member','outsider');
INSERT INTO public.workspaces(id,name,slug,created_by)
SELECT id,'QBC fixture','qbc-'||left(gen_random_uuid()::text,8),(SELECT id FROM qbc WHERE key=CASE qbc.key WHEN 'ws' THEN 'owner' ELSE 'outsider' END) FROM qbc WHERE key IN ('ws','ws2');
INSERT INTO public.workspace_members(workspace_id,user_id,role) VALUES
 ((SELECT id FROM qbc WHERE key='ws'),(SELECT id FROM qbc WHERE key='owner'),'owner'),
 ((SELECT id FROM qbc WHERE key='ws'),(SELECT id FROM qbc WHERE key='member'),'member'),
 ((SELECT id FROM qbc WHERE key='ws2'),(SELECT id FROM qbc WHERE key='outsider'),'owner');
INSERT INTO public.workspace_module_access(workspace_id,user_id,modules)
 VALUES ((SELECT id FROM qbc WHERE key='ws'),(SELECT id FROM qbc WHERE key='member'),'{growth}') ON CONFLICT DO NOTHING;

-- Quiet days, against the gov.uk list for England and Wales, 2024 to 2029.
DO $$ DECLARE want date[] := ARRAY['2024-01-01','2024-03-29','2024-04-01','2024-05-06','2024-05-27','2024-08-26','2024-12-25','2024-12-26',
  '2025-01-01','2025-04-18','2025-04-21','2025-05-05','2025-05-26','2025-08-25','2025-12-25','2025-12-26','2026-01-01','2026-04-03','2026-04-06','2026-05-04','2026-05-25','2026-08-31','2026-12-25','2026-12-28',
  '2027-01-01','2027-03-26','2027-03-29','2027-05-03','2027-05-31','2027-08-30','2027-12-27','2027-12-28','2028-01-03','2028-04-14','2028-04-17','2028-05-01','2028-05-29','2028-08-28','2028-12-25','2028-12-26',
  '2029-01-01','2029-03-30','2029-04-02','2029-05-07','2029-05-28','2029-08-27','2029-12-25','2029-12-26']::date[]; got date[]; BEGIN
  SELECT array_agg(d::date ORDER BY d) INTO got FROM generate_series('2024-01-01'::timestamp, '2029-12-31', '1 day') d WHERE extract(isodow FROM d) < 6 AND rev_email_private.is_bank_holiday(d::date);
  ASSERT got = want, 'bank holidays ' || got::text;
  ASSERT rev_email_private.is_quiet_day('Europe/London', '2026-12-25 10:00+00') AND rev_email_private.is_quiet_day('Europe/London', '2026-12-26 10:00+00')
    AND NOT rev_email_private.is_quiet_day('Europe/London', '2026-12-29 10:00+00') AND NOT rev_email_private.is_quiet_day('America/New_York', '2026-12-28 15:00+00')
    AND rev_email_private.is_quiet_day('Europe/London', '2026-06-05 23:30+00'), 'quiet days use local time';
END $$;

SELECT set_config('request.jwt.claims', json_build_object('sub',(SELECT id FROM qbc WHERE key='owner'),'role','authenticated')::text, true);
CREATE FUNCTION pg_temp.g(k text) RETURNS uuid LANGUAGE sql AS $$ SELECT id FROM qbc WHERE key = k $$;
CREATE FUNCTION pg_temp.lead(k text) RETURNS void LANGUAGE plpgsql AS $$ DECLARE r jsonb; BEGIN
  r := public.add_rev_lead(pg_temp.g('ws'), 'business', null, k || ' Dnc Fixture Ltd', 'info@' || k || '.qbc.example', null, null);
  INSERT INTO qbc VALUES ('o' || k, (r->>'opportunityId')::uuid);
  INSERT INTO qbc SELECT 'c' || k, contact_id FROM public.opportunities WHERE id = (r->>'opportunityId')::uuid;
  PERFORM public.set_rev_lead_company(pg_temp.g('ws'), pg_temp.g('o' || k), true);
END $$;
CREATE FUNCTION pg_temp.enrol(k text) RETURNS jsonb LANGUAGE sql AS $$ SELECT public.enrol_rev_email_sequence(pg_temp.g('ws'), pg_temp.g('owner'), gen_random_uuid(), pg_temp.g('seq'), ARRAY[pg_temp.g('o' || k)]) $$;
CREATE FUNCTION pg_temp.seq(k text) RETURNS text LANGUAGE sql AS $$ SELECT status FROM public.email_sequence_enrolments WHERE contact_id = pg_temp.g('c' || k) ORDER BY enrolled_at DESC, ended_at DESC NULLS FIRST LIMIT 1 $$;
CREATE FUNCTION pg_temp.stage(k text) RETURNS text LANGUAGE sql AS $$ SELECT stage FROM public.opportunities WHERE id = pg_temp.g('o' || k) $$;
CREATE FUNCTION pg_temp.send(k text, ago interval) RETURNS void LANGUAGE sql AS $$ INSERT INTO public.email_sequence_sends(workspace_id, enrolment_id, position, subject, claimed_at)
  SELECT workspace_id, id, 1, 'a', now() - ago FROM public.email_sequence_enrolments WHERE contact_id = pg_temp.g('c' || k) $$;
CREATE FUNCTION pg_temp.mail(sender text, subj text, said text) RETURNS int LANGUAGE sql AS $$ SELECT (public.record_rev_lead_inbox(pg_temp.g('ws'),
  jsonb_build_array(jsonb_build_object('id', gen_random_uuid()::text, 'email', sender, 'name', 'Kim', 'subject', subj, 'body', said, 'received_at', now())), now(), 'on')->>'kept')::int $$;
CREATE FUNCTION pg_temp.bounce(em text, perm boolean) RETURNS jsonb LANGUAGE sql AS $$ SELECT public.record_rev_email_bounces(pg_temp.g('ws'), jsonb_build_array(jsonb_build_object('emails', jsonb_build_array('someone@else.example', em), 'permanent', perm, 'received_at', now()))) $$;
CREATE FUNCTION pg_temp.listed(k text) RETURNS text LANGUAGE sql AS $$ SELECT source FROM public.contact_suppressions WHERE contact_id = pg_temp.g('c' || k) $$;

DO $$ DECLARE w uuid := pg_temp.g('ws'); o uuid := pg_temp.g('owner'); k text; n int; tz text; cn uuid; BEGIN
  PERFORM public.save_rev_email_sending_settings(w, o, gen_random_uuid(), true, 200, 0::smallint, 24::smallint, 'Fixture', '1 High St', 0);
  INSERT INTO qbc VALUES ('seq', (public.save_rev_email_sequence(w, o, gen_random_uuid(), null, 'Seq', true,
    '[{"delay_days":0,"subject":"a","body":"b"},{"delay_days":3,"subject":"c","body":"d"}]', 0)->>'sequence_id')::uuid);
  FOREACH k IN ARRAY ARRAY['gone','full','never','col','news','no','quiet'] LOOP PERFORM pg_temp.lead(k); PERFORM pg_temp.enrol(k); END LOOP;

  -- 1. The sender waits on a quiet day, whatever today is: swap the rule, not the clock.
  CREATE OR REPLACE FUNCTION rev_email_private.is_quiet_day(tz text, at timestamptz DEFAULT now()) RETURNS boolean LANGUAGE sql STABLE SET search_path='' AS 'select true';
  ASSERT jsonb_array_length(public.claim_rev_email_sequence_sends(50, w)) = 0, 'nothing goes on a quiet day';
  CREATE OR REPLACE FUNCTION rev_email_private.is_quiet_day(tz text, at timestamptz DEFAULT now()) RETURNS boolean LANGUAGE sql STABLE SET search_path='' AS 'select false';
  ASSERT jsonb_array_length(public.claim_rev_email_sequence_sends(50, w)) > 0, 'and it goes on a working day';
  DELETE FROM public.email_sequence_sends WHERE workspace_id = w;
  FOREACH k IN ARRAY ARRAY['gone','full','col','news','no'] LOOP PERFORM pg_temp.send(k, interval '1 day'); END LOOP;

  -- 2. Bounces.
  PERFORM pg_temp.bounce('INFO@gone.qbc.example', true); PERFORM pg_temp.bounce('info@full.qbc.example', false); PERFORM pg_temp.bounce('info@never.qbc.example', true);
  ASSERT pg_temp.listed('gone') = 'bounce' AND pg_temp.seq('gone') = 'failed' AND pg_temp.stage('gone') <> 'lost', 'dead address listed, lead still open to call';
  ASSERT pg_temp.listed('full') IS NULL AND pg_temp.seq('full') = 'failed', 'full mailbox only ends the follow-ups';
  ASSERT pg_temp.listed('never') IS NULL AND pg_temp.seq('never') = 'active', 'an address never emailed is ignored';
  PERFORM public.update_rev_lead(w, pg_temp.g('ogone'), 'Jo', 'gone Qbc Fixture Ltd', 'right@gone.qbc.example', null, null, null, null);
  ASSERT pg_temp.listed('gone') IS NULL, 'a corrected address starts fresh';
  PERFORM public.add_rev_do_not_contact(w, pg_temp.g('ofull')); UPDATE public.contacts SET email = 'x@full.qbc.example' WHERE id = pg_temp.g('cfull');
  ASSERT pg_temp.listed('full') = 'button', 'an opt-out survives a new address';

  -- 3. Colleagues.
  ASSERT pg_temp.mail('kim@col.qbc.example', 'Re: a', 'Jo has left, talk to me') = 1 AND pg_temp.seq('col') = 'replied' AND pg_temp.stage('col') = 'conversation', 'colleague reply counts';
  ASSERT (SELECT from_email FROM public.lead_inbox_messages WHERE contact_id = pg_temp.g('ccol')) = 'kim@col.qbc.example', 'and says who wrote';
  ASSERT pg_temp.mail('news@news.qbc.example', 'Our December offers', 'Lots of news') = 0 AND pg_temp.seq('news') = 'active', 'a newsletter does not';
  ASSERT pg_temp.mail('kim@no.qbc.example', 'Please stop', 'No thanks') = 1 AND pg_temp.listed('no') = 'reply' AND pg_temp.stage('no') = 'lost', 'colleague opt-out honoured';
  ASSERT pg_temp.mail('kim@never.qbc.example', 'Re: a', 'Hello') = 0, 'a company never emailed is not matched';
  -- Shared email providers are never matched by domain.
  UPDATE public.email_sequence_enrolments SET email = 'info@nhs.net' WHERE contact_id = pg_temp.g('cnews');
  ASSERT pg_temp.mail('stranger@nhs.net', 'Re: a', 'No thanks') = 0 AND pg_temp.listed('news') IS NULL, 'shared domain';
END $$;
SET LOCAL ROLE authenticated;
DO $$ BEGIN PERFORM public.record_rev_email_bounces((SELECT id FROM qbc WHERE key='ws'), '[]'); RAISE EXCEPTION 'allowed'; EXCEPTION WHEN insufficient_privilege THEN NULL; END $$;
RESET ROLE;
SELECT 'quiet days, bounces and colleagues ok' AS step;
ROLLBACK;
