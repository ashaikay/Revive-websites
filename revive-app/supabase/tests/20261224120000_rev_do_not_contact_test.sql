\set ON_ERROR_STOP on
-- Isolated local/CI regression only. All fixture writes are rolled back. Made-up data only.
-- Do-not-contact list: "no thanks" replies, the button, closing a lead, campaigns, and other workspaces refused.
BEGIN;
CREATE TEMP TABLE dnc (key text PRIMARY KEY, id uuid NOT NULL) ON COMMIT DROP;
INSERT INTO dnc SELECT key, gen_random_uuid() FROM unnest(ARRAY['owner','member','outsider','ws','ws2']) key;
GRANT SELECT ON dnc TO authenticated;
INSERT INTO auth.users(id,instance_id,aud,role,email,encrypted_password,email_confirmed_at,created_at,updated_at)
SELECT id,'00000000-0000-0000-0000-000000000000'::uuid,'authenticated','authenticated',key||'-dnc@example.invalid','',now(),now(),now()
FROM dnc WHERE key IN ('owner','member','outsider');
INSERT INTO public.workspaces(id,name,slug,created_by)
SELECT id,'DNC fixture','dnc-'||left(gen_random_uuid()::text,8),(SELECT id FROM dnc WHERE key=CASE dnc.key WHEN 'ws' THEN 'owner' ELSE 'outsider' END) FROM dnc WHERE key IN ('ws','ws2');
INSERT INTO public.workspace_members(workspace_id,user_id,role) VALUES
 ((SELECT id FROM dnc WHERE key='ws'),(SELECT id FROM dnc WHERE key='owner'),'owner'),
 ((SELECT id FROM dnc WHERE key='ws'),(SELECT id FROM dnc WHERE key='member'),'member'),
 ((SELECT id FROM dnc WHERE key='ws2'),(SELECT id FROM dnc WHERE key='outsider'),'owner');
INSERT INTO public.workspace_module_access(workspace_id,user_id,modules)
 VALUES ((SELECT id FROM dnc WHERE key='ws'),(SELECT id FROM dnc WHERE key='member'),'{growth}') ON CONFLICT DO NOTHING;

-- What counts as "no thanks".
DO $$ DECLARE t text; BEGIN
  FOREACH t IN ARRAY ARRAY['No thanks','no thank you.','No, thanks.','Hi Mike, no thanks. Regards, Jo','Thanks but not interested','We are not interested at this time.',
   'Unsubscribe','Please unsubscribe me from this','STOP','Stop emailing me!','Please remove us from your list','Remove me','take us off your mailing list please',
   'Don’t contact us again','Please do not email me','I would like to opt out','No more emails please','Not for us thanks','No thanks, but good luck with it',
   E'No thanks\n\nJo Smith\nAcme Ltd\n\nFrom: Mike <info@x.test>\nCan we call you?'] LOOP
    ASSERT rev_email_private.is_opt_out('Re: Quick idea', t), 'should opt out: ' || t;
  END LOOP;
  FOREACH t IN ARRAY ARRAY['Yes please, call me Tuesday','','Who are you?','No thanks needed, happy to help','No thanks, but can you send your prices?','Not interested in SEO, but would like a website',
   'Can we do Thursday instead? No thank you for Friday though, can you ring at 2?','Please stop by the office on Monday','How much is it to remove the old site?',
   E'Yes please send details\n\nOn Mon, 21 Dec 2026 at 10:00, Mike <info@x.test> wrote:\n> Don''t want these emails? Reply "no thanks" or unsubscribe',
   'Sounds good. From: Mike Sent: Monday To: Jo Don''t want these emails? Reply "no thanks" or Unsubscribe',
   E'Yes, call me.\n\nDon''t want these emails? Reply "no thanks" or unsubscribe: https://x.test',
   E'Interested, send me more.\n-- \nAcme Ltd. To unsubscribe from our newsletter click here',
   E'Yes please.\nThis email is confidential. If it is not for you do not contact us again'] LOOP
    ASSERT NOT rev_email_private.is_opt_out('Re: Quick idea', t), 'should not opt out: ' || t;
  END LOOP;
  ASSERT rev_email_private.is_opt_out('Unsubscribe', ''), 'subject alone';
  ASSERT NOT rev_email_private.is_opt_out('Re: Unsubscribe', 'Yes please'), 'our subject is not their answer';
END $$;

SELECT set_config('request.jwt.claims', json_build_object('sub',(SELECT id FROM dnc WHERE key='owner'),'role','authenticated')::text, true);
CREATE FUNCTION pg_temp.g(k text) RETURNS uuid LANGUAGE sql AS $$ SELECT id FROM dnc WHERE key = k $$;
CREATE FUNCTION pg_temp.lead(k text) RETURNS void LANGUAGE plpgsql AS $$ DECLARE r jsonb; BEGIN
  r := public.add_rev_lead(pg_temp.g('ws'), 'business', null, k || ' Dnc Fixture Ltd', 'info@' || k || '.dnc.example', null, null);
  INSERT INTO dnc VALUES ('o' || k, (r->>'opportunityId')::uuid);
  INSERT INTO dnc SELECT 'c' || k, contact_id FROM public.opportunities WHERE id = (r->>'opportunityId')::uuid;
  PERFORM public.set_rev_lead_company(pg_temp.g('ws'), pg_temp.g('o' || k), true);
END $$;
CREATE FUNCTION pg_temp.enrol(k text) RETURNS jsonb LANGUAGE sql AS $$ SELECT public.enrol_rev_email_sequence(pg_temp.g('ws'), pg_temp.g('owner'), gen_random_uuid(), pg_temp.g('seq'), ARRAY[pg_temp.g('o' || k)]) $$;
CREATE FUNCTION pg_temp.seq(k text) RETURNS text LANGUAGE sql AS $$ SELECT status FROM public.email_sequence_enrolments WHERE contact_id = pg_temp.g('c' || k) ORDER BY enrolled_at DESC, ended_at DESC NULLS FIRST LIMIT 1 $$;
CREATE FUNCTION pg_temp.stage(k text) RETURNS text LANGUAGE sql AS $$ SELECT stage FROM public.opportunities WHERE id = pg_temp.g('o' || k) $$;
CREATE FUNCTION pg_temp.campaign(k text) RETURNS text LANGUAGE sql AS $$ SELECT coalesce(max(coalesce(reason, 'will send')), 'not listed')
  FROM rev_email_private.campaign_people(pg_temp.g('ws'), '{"groups":["leads","customers"],"stages":[],"skip_in_sequence":true}') WHERE email = 'info@' || k || '.dnc.example' $$;
CREATE FUNCTION pg_temp.reply(k text, said text) RETURNS jsonb LANGUAGE sql AS $$ SELECT public.record_rev_lead_inbox(pg_temp.g('ws'),
  jsonb_build_array(jsonb_build_object('id', gen_random_uuid()::text, 'email', 'info@' || k || '.dnc.example', 'name', 'Jo', 'subject', 'Re: Hello', 'body', said, 'received_at', now())), now(), 'on') $$;

DO $$ DECLARE w uuid := pg_temp.g('ws'); o uuid := pg_temp.g('owner'); k text; cn uuid; cmp uuid; r jsonb; BEGIN
  PERFORM public.save_rev_email_sending_settings(w, o, gen_random_uuid(), true, 200, 0::smallint, 24::smallint, 'Fixture', '1 High St', 0);
  INSERT INTO dnc VALUES ('seq', (public.save_rev_email_sequence(w, o, gen_random_uuid(), null, 'Seq', true,
    '[{"delay_days":0,"subject":"a","body":"b"},{"delay_days":3,"subject":"c","body":"d"}]', 0)->>'sequence_id')::uuid);
  FOREACH k IN ARRAY ARRAY['reply','yes','button','lost','nfu','won','link','queued'] LOOP PERFORM pg_temp.lead(k); END LOOP;
  FOREACH k IN ARRAY ARRAY['reply','yes','button','lost','nfu','won','link'] LOOP PERFORM pg_temp.enrol(k); ASSERT pg_temp.seq(k) = 'active', k; END LOOP;

  -- 1. "No thanks" by reply. A second contact with the same address is covered too.
  INSERT INTO public.contacts(workspace_id, lifecycle, name, email) VALUES (w, 'lead', 'Second Jo', 'INFO@reply.dnc.example') RETURNING id INTO cn;
  PERFORM pg_temp.reply('reply', 'No thanks');
  ASSERT (SELECT count(*) FROM public.contact_suppressions WHERE contact_id IN (pg_temp.g('creply'), cn) AND source = 'reply' AND reason = 'do_not_contact') = 2, 'reply listed';
  ASSERT pg_temp.seq('reply') = 'unsubscribed' AND pg_temp.stage('reply') = 'lost' AND pg_temp.campaign('reply') = 'suppressed', 'reply stops everything';
  PERFORM pg_temp.enrol('reply'); ASSERT pg_temp.seq('reply') = 'unsubscribed', 'cannot be put back on emails';
  PERFORM pg_temp.reply('yes', 'Yes please, call me');
  ASSERT NOT EXISTS (SELECT 1 FROM public.contact_suppressions WHERE contact_id = pg_temp.g('cyes')) AND pg_temp.stage('yes') = 'conversation', 'a yes is not an opt-out';

  -- 2. The button and the list.
  PERFORM public.add_rev_do_not_contact(w, pg_temp.g('obutton'));
  ASSERT pg_temp.seq('button') = 'unsubscribed' AND pg_temp.stage('button') = 'lost' AND pg_temp.campaign('button') = 'suppressed', 'button';
  r := public.list_rev_do_not_contact(w);
  ASSERT jsonb_array_length(r) = 3 AND EXISTS (SELECT 1 FROM jsonb_array_elements(r) x WHERE x->>'source' = 'reply' AND x->>'said' = 'No thanks'), 'list ' || r::text;
  BEGIN PERFORM public.add_rev_lead(w, 'business', null, 'Another name', 'info@button.dnc.example', null, null); RAISE EXCEPTION 'allowed';
  EXCEPTION WHEN raise_exception THEN ASSERT SQLERRM = 'Opted out', SQLERRM; END;
  -- Undo a slip: back in the leads, emails still off.
  PERFORM public.remove_rev_do_not_contact(w, pg_temp.g('cbutton'));
  ASSERT pg_temp.stage('button') = 'contacted' AND pg_temp.seq('button') = 'unsubscribed' AND NOT EXISTS (SELECT 1 FROM public.contact_suppressions WHERE contact_id = pg_temp.g('cbutton')), 'undone';
  -- Unsubscribe link: emails stop, the lead stays open to call, and nobody can undo it, even if the button was pressed too.
  PERFORM public.add_rev_do_not_contact(w, null, pg_temp.g('clink'));
  PERFORM public.unsubscribe_rev_email((SELECT unsubscribe_token FROM public.email_sequence_enrolments WHERE contact_id = pg_temp.g('clink')));
  BEGIN PERFORM public.remove_rev_do_not_contact(w, pg_temp.g('clink')); RAISE EXCEPTION 'allowed';
  EXCEPTION WHEN raise_exception THEN ASSERT SQLERRM = 'They opted out', SQLERRM; END;
  ASSERT (SELECT count(*) FROM public.audit_log WHERE workspace_id = w AND action = 'contact.opted_out') >= 4
    AND EXISTS (SELECT 1 FROM public.audit_log WHERE workspace_id = w AND action = 'contact.opt_out_removed'), 'audited';

  -- 3. Closing or winning a lead.
  PERFORM public.set_rev_lead_stage(w, pg_temp.g('olost'), 'lost'); PERFORM public.log_rev_lead_outcome(w, pg_temp.g('onfu'), 'not_for_us'); PERFORM public.set_rev_lead_stage(w, pg_temp.g('owon'), 'won');
  ASSERT pg_temp.seq('lost') = 'stopped' AND pg_temp.seq('nfu') = 'stopped' AND pg_temp.seq('won') = 'stopped', 'follow-ups end';
  ASSERT pg_temp.campaign('lost') = 'closed' AND pg_temp.campaign('nfu') = 'closed' AND pg_temp.campaign('won') = 'will send', 'closed leads left out, customers kept';
  PERFORM pg_temp.enrol('lost'); PERFORM rev_email_private.end_finished_enrolments();
  ASSERT pg_temp.seq('lost') = 'stopped', 'a closed lead is never emailed';
  r := public.preview_rev_email_campaign_audience(w, o, '{"groups":["leads"],"stages":[]}');
  ASSERT (r->'skipped'->>'closed')::int = 2, 'preview counts them ' || r::text;
  -- Closed while a campaign is waiting to send.
  INSERT INTO public.email_campaigns(workspace_id, name, subject, body, status, started_at, send_after, created_by_user_id) VALUES (w, 'C', 's', 'b', 'sending', now(), now(), o) RETURNING id INTO cmp;
  INSERT INTO public.email_campaign_recipients(workspace_id, campaign_id, contact_id, opportunity_id, email) VALUES (w, cmp, pg_temp.g('cqueued'), pg_temp.g('oqueued'), 'info@queued.dnc.example');
  PERFORM public.set_rev_lead_stage(w, pg_temp.g('oqueued'), 'lost');
  ASSERT (SELECT status || '/' || skip_reason FROM public.email_campaign_recipients WHERE campaign_id = cmp) = 'skipped/closed', 'leaves a running campaign';
END $$;

-- Members can add but not remove, and can't touch the table; other businesses see and change nothing.
SELECT set_config('request.jwt.claims', json_build_object('sub',(SELECT id FROM dnc WHERE key='member'),'role','authenticated')::text, true);
SET LOCAL ROLE authenticated;
DO $$ DECLARE w uuid := (SELECT id FROM dnc WHERE key='ws'); BEGIN
  PERFORM public.add_rev_do_not_contact(w, null, (SELECT id FROM dnc WHERE key='cyes'));
  ASSERT (SELECT count(*) FROM public.contact_suppressions WHERE workspace_id = w) > 0, 'member can read';
  BEGIN PERFORM public.remove_rev_do_not_contact(w, (SELECT id FROM dnc WHERE key='cyes')); RAISE EXCEPTION 'allowed';
  EXCEPTION WHEN raise_exception THEN ASSERT SQLERRM = 'Owner or admin required', SQLERRM; END;
  BEGIN DELETE FROM public.contact_suppressions WHERE workspace_id = w; RAISE EXCEPTION 'allowed';
  EXCEPTION WHEN insufficient_privilege THEN NULL; END;
END $$;
SELECT set_config('request.jwt.claims', json_build_object('sub',(SELECT id FROM dnc WHERE key='outsider'),'role','authenticated')::text, true);
DO $$ DECLARE w uuid := (SELECT id FROM dnc WHERE key='ws'); BEGIN
  ASSERT (SELECT count(*) FROM public.contact_suppressions WHERE workspace_id = w) = 0, 'outsider reads nothing';
  BEGIN PERFORM public.list_rev_do_not_contact(w); RAISE EXCEPTION 'allowed'; EXCEPTION WHEN raise_exception THEN ASSERT SQLERRM = 'Leads access required', SQLERRM; END;
  BEGIN PERFORM public.add_rev_do_not_contact((SELECT id FROM dnc WHERE key='ws2'), null, (SELECT id FROM dnc WHERE key='cwon')); RAISE EXCEPTION 'allowed';
  EXCEPTION WHEN raise_exception THEN ASSERT SQLERRM = 'Contact not found', SQLERRM; END;
END $$;
RESET ROLE;
SELECT 'do not contact ok' AS step;
ROLLBACK;
