\set ON_ERROR_STOP on
-- Isolated local/CI regression only. All fixture writes are rolled back. Made-up data only.
-- Sales stages, owner approval, safe import, and a business without the pipeline left exactly as it was.
BEGIN;
CREATE TEMP TABLE sp (key text PRIMARY KEY, id uuid NOT NULL) ON COMMIT DROP;
INSERT INTO sp SELECT key, gen_random_uuid() FROM unnest(ARRAY['owner','admin','member','outsider','ws','ws2','ws3']) key;
GRANT SELECT ON sp TO authenticated;
INSERT INTO auth.users(id,instance_id,aud,role,email,encrypted_password,email_confirmed_at,created_at,updated_at)
SELECT id,'00000000-0000-0000-0000-000000000000'::uuid,'authenticated','authenticated',key||'-sp@example.invalid','',now(),now(),now() FROM sp WHERE key IN ('owner','admin','member','outsider');
INSERT INTO public.workspaces(id,name,slug,created_by)
SELECT id,'SP fixture','sp-'||left(gen_random_uuid()::text,8),(SELECT id FROM sp x WHERE x.key=CASE sp.key WHEN 'ws3' THEN 'outsider' ELSE 'owner' END) FROM sp WHERE key IN ('ws','ws2','ws3');
-- ws has the pipeline; ws2 is the same owner's other business; ws3 belongs to somebody else.
INSERT INTO public.workspace_members(workspace_id,user_id,role) VALUES
 ((SELECT id FROM sp WHERE key='ws'),(SELECT id FROM sp WHERE key='owner'),'owner'), ((SELECT id FROM sp WHERE key='ws'),(SELECT id FROM sp WHERE key='admin'),'admin'),
 ((SELECT id FROM sp WHERE key='ws'),(SELECT id FROM sp WHERE key='member'),'member'), ((SELECT id FROM sp WHERE key='ws2'),(SELECT id FROM sp WHERE key='owner'),'owner'),
 ((SELECT id FROM sp WHERE key='ws3'),(SELECT id FROM sp WHERE key='outsider'),'owner');
INSERT INTO public.workspace_module_access(workspace_id,user_id,modules) SELECT (SELECT id FROM sp WHERE key='ws'), id, '{growth}' FROM sp WHERE key IN ('member','admin') ON CONFLICT DO NOTHING;

CREATE FUNCTION pg_temp.g(k text) RETURNS uuid LANGUAGE sql AS $$ SELECT id FROM sp WHERE key = k $$;
CREATE FUNCTION pg_temp.who(k text) RETURNS void LANGUAGE sql AS $$ SELECT set_config('request.jwt.claims', json_build_object('sub',pg_temp.g(k),'role','authenticated')::text, true) $$;
CREATE FUNCTION pg_temp.add(k text, comp text, em text, ph text DEFAULT null, w text DEFAULT 'ws') RETURNS void LANGUAGE plpgsql AS $$ DECLARE c uuid; o uuid; BEGIN
  INSERT INTO public.contacts(workspace_id, lifecycle, name, company, email, phone) VALUES (pg_temp.g(w), 'lead', comp, comp, em, ph) RETURNING id INTO c;
  INSERT INTO public.opportunities(workspace_id, contact_id, title, opportunity_type, stage, source, attribution, created_by_type, metadata)
   VALUES (pg_temp.g(w), c, comp, 'commercial_lead', 'new', 'manual_lead', 'owner_generated', 'user', '{"is_company":true}') RETURNING id INTO o;
  INSERT INTO sp VALUES ('c' || k, c), ('o' || k, o);
END $$;
CREATE FUNCTION pg_temp.row(k text) RETURNS jsonb LANGUAGE sql AS $$ SELECT public.list_rev_sales(pg_temp.g('ws'), target_opportunity_id => pg_temp.g(k))->'leads'->0 $$;
CREATE FUNCTION pg_temp.save(k text, d jsonb) RETURNS jsonb LANGUAGE sql AS $$ SELECT public.save_rev_sales(pg_temp.g('ws'), pg_temp.g(k), (pg_temp.row(k)->>'version')::bigint, d) $$;
CREATE FUNCTION pg_temp.move(k text, s text) RETURNS jsonb LANGUAGE sql AS $$ SELECT public.set_rev_sales_stage(pg_temp.g('ws'), pg_temp.g(k), s) $$;
CREATE FUNCTION pg_temp.ok(k text, yes boolean DEFAULT true) RETURNS jsonb LANGUAGE sql AS $$ SELECT public.approve_rev_sales(pg_temp.g('ws'), pg_temp.g(k), (pg_temp.row(k)->>'version')::bigint, yes) $$;
CREATE FUNCTION pg_temp.enrol(k text, w text DEFAULT 'ws', s text DEFAULT 'seq') RETURNS text LANGUAGE sql AS $$ SELECT coalesce(r->'skipped'->0->>'reason', 'enrolled') FROM public.enrol_rev_email_sequence(pg_temp.g(w), pg_temp.g('owner'), gen_random_uuid(), pg_temp.g(s), ARRAY[pg_temp.g(k)]) r $$;
CREATE FUNCTION pg_temp.says(q text) RETURNS text LANGUAGE plpgsql AS $$ BEGIN EXECUTE q; RETURN 'no error'; EXCEPTION WHEN OTHERS THEN RETURN SQLERRM; END $$;
CREATE FUNCTION pg_temp.camp(em text, w text DEFAULT 'ws') RETURNS text LANGUAGE sql AS $$ SELECT coalesce(reason, 'send') FROM rev_email_private.campaign_people(pg_temp.g(w), '{"groups":["leads"],"stages":[],"skip_in_sequence":true}') WHERE email = em $$;

DO $$ DECLARE w uuid := pg_temp.g('ws'); r jsonb; x jsonb; k text; n int; BEGIN
  PERFORM pg_temp.who('owner');
  FOREACH k IN ARRAY ARRAY['ws','ws2'] LOOP
    PERFORM public.save_rev_email_sending_settings(pg_temp.g(k), pg_temp.g('owner'), gen_random_uuid(), true, 200, 0::smallint, 24::smallint, 'Fixture', '1 High St', 0);
    INSERT INTO sp VALUES (CASE k WHEN 'ws' THEN 'seq' ELSE 'seq2' END, (public.save_rev_email_sequence(pg_temp.g(k), pg_temp.g('owner'), gen_random_uuid(), null, 'Seq', true, '[{"delay_days":0,"subject":"a","body":"b"}]', 0)->>'sequence_id')::uuid);
  END LOOP;
  PERFORM pg_temp.add('old', 'Old Lead Ltd', 'hi@oldlead.example'); PERFORM pg_temp.add('gone', 'Gone Away Ltd', 'hi@goneaway.example', '0113 496 0777');
  PERFORM pg_temp.add('fl', 'Second Business Lead Ltd', 'hi@secondlead.example', null, 'ws2'); PERFORM pg_temp.add('fl2', 'Other Second Ltd', 'hi@othersecond.example', null, 'ws2');
  PERFORM pg_temp.add('theirs', 'Private To Them Ltd', 'hi@privatetothem.example', null, 'ws3');

  -- Off until switched on.
  ASSERT public.list_rev_sales(w) = '{"enabled":false}', 'off by default';
  ASSERT pg_temp.says(format('SELECT public.import_rev_leads(%L, ''b-1'', ''[{}]'', true)', w)) = 'Sales unavailable', 'no import when off';
  ASSERT pg_temp.says('SELECT public.import_rev_leads_api(''b-1'', ''[{}]'', true)') = 'Import is off', 'endpoint closed when off';
  PERFORM pg_temp.enrol('ofl', 'ws2', 'seq2'); -- the other business is already emailing
  INSERT INTO rev_leads_private.pipeline_settings(workspace_id, import_on, daily_limit) VALUES (w, true, 4);
  ASSERT pg_temp.says(format('INSERT INTO rev_leads_private.pipeline_settings(workspace_id, import_on) VALUES (%L, true)', pg_temp.g('ws2'))) LIKE '%pipeline_settings_one_import%', 'the key opens one business only';

  -- Existing leads carry on and show a sensible stage.
  ASSERT pg_temp.row('oold')->>'stage' = 'new_lead' AND NOT (pg_temp.row('oold')->>'needsApproval')::boolean, 'existing lead untouched';
  ASSERT pg_temp.enrol('oold') = 'enrolled', 'a lead you added yourself needs no extra approval';
  PERFORM public.log_rev_lead_outcome(w, pg_temp.g('oold'), 'no_answer');
  ASSERT pg_temp.row('oold')->>'stage' = 'contacted', 'a call moves the stage';
  PERFORM public.add_rev_do_not_contact(w, pg_temp.g('ogone'));
  ASSERT pg_temp.row('ogone')->>'stage' = 'do_not_contact' AND pg_temp.says('SELECT pg_temp.move(''ogone'',''qualified'')') = 'On do-not-contact list', 'an opt-out can''t be moved away';

  -- Import: preview writes nothing, then the real one.
  x := '[{"businessName":"Alpha Garage","website":"alphagarage.example","email":"Info@AlphaGarage.example","phone":"0113 496 0001","industry":"Garage","location":"Walsall","companyNumber":"01234567","observation":"no booking form","improvement":"an online booking form","recommendedPackage":"Starter website","potentialValue":"950.50","sourceUrl":"https://source.example/a","researchDate":"2026-12-01","verified":true,"approval":"approved"},
   {"businessName":"ALPHA GARAGE LTD","phone":"0113 496 0002"},
   {"businessName":"Oldlead Renamed","email":"sales@oldlead.example"},
   {"businessName":"New Name","phone":"+44 113 4960777"},
   {"businessName":"Second Business Lead Limited","phone":"0113 496 0003"},
   {"businessName":"Private To Them Ltd","email":"hi@privatetothem.example"},
   {"businessName":"","phone":"0113 496 0004"}, {"businessName":"Bad Email","email":"nope"}, "text", {"businessName":"No Details"}, {"businessName":"Bad Link","website":"javascript:alert(1)"},
   {"businessName":"Bad Date","website":"baddate.example","researchDate":"2999-01-01"}, {"businessName":"Obj","website":"obj.example","industry":{"a":1}},
   {"businessName":"Bravo Roofing","website":"https://bravo.example"}]';
  SELECT count(*) INTO n FROM public.contacts;
  r := public.import_rev_leads_api('day-1', x, true);
  ASSERT (r->>'wouldAdd')::int = 3 AND (r->>'added')::int = 0 AND (SELECT count(*) FROM public.contacts) = n, 'preview writes nothing: ' || r;
  r := public.import_rev_leads_api('day-1', x, false);
  ASSERT (SELECT string_agg(y->>'result', ',' ORDER BY (y->>'row')::int) FROM jsonb_array_elements(r->'rows') y) = 'added,duplicate,duplicate,do_not_contact,duplicate,added,invalid,invalid,invalid,invalid,invalid,invalid,invalid,added', 'each row judged: ' || r;
  ASSERT r->'rows'->1->>'reason' = 'same name as row 1' AND r->'rows'->4->>'reason' = 'same name as a lead in your other business', 'reasons: ' || r;
  ASSERT r->'rows'->0->'ignoredFields' = '["approval","verified"]', 'claims of being checked are ignored';
  ASSERT (r->>'emailsSent')::int = 0 AND (SELECT count(*) FROM public.contacts) = n + 3, 'three added';
  ASSERT (SELECT count(*) FROM public.contacts WHERE workspace_id = pg_temp.g('ws2')) = 2, 'nothing added to the other business';
  ASSERT (public.import_rev_leads_api('day-1', x, false)->>'repeat')::boolean AND (SELECT count(*) FROM public.contacts) = n + 3, 'the same batch twice adds nothing';
  ASSERT pg_temp.says('SELECT public.import_rev_leads_api(''day-1'', ''[{"businessName":"Z","website":"z.example"}]'', false)') = 'Batch already used', 'a batch id can''t carry a different list';
  r := public.import_rev_leads_api('day-2', '[{"businessName":"Charlie Co","website":"charlie.example"},{"businessName":"Delta Co","website":"delta.example"}]', false);
  ASSERT (r->>'added')::int = 1 AND (r->>'overLimit')::int = 1, 'the daily limit holds';
  ASSERT pg_temp.says('SELECT public.import_rev_leads_api(''x'', ''[{}]'', false)') = 'Invalid batch' AND pg_temp.says('SELECT public.import_rev_leads_api(''day-3'', ''[]'', false)') = 'Invalid leads', 'bad requests refused';
  r := public.import_rev_leads(w, 'by-hand', '[{"businessName":"Delta Co","website":"delta.example"}]', false); ASSERT (r->>'added')::int = 1, 'the owner can import by hand';
  ASSERT jsonb_array_length(public.list_rev_lead_imports(w)) = 3, 'import log';

  -- What an imported lead looks like.
  INSERT INTO sp SELECT 'oa', o.id FROM public.opportunities o JOIN public.contacts c ON c.id = o.contact_id WHERE c.company = 'Alpha Garage';
  r := pg_temp.row('oa');
  ASSERT r->>'stage' = 'verification_required' AND r->>'corporateStatus' = 'not_checked' AND r->>'emailRule' = 'not_checked' AND r->>'phoneStatus' = 'not_checked' AND (r->>'needsApproval')::boolean AND NOT (r->>'approved')::boolean
   AND r->>'contactPerson' IS NULL AND r->>'email' = 'info@alphagarage.example' AND (r->>'value')::numeric = 950.50 AND r->>'sourceUrl' = 'https://source.example/a', 'imported as unverified: ' || r;

  -- The road to approval. Each missing check is named, and emails stay blocked until the owner says yes.
  ASSERT pg_temp.enrol('oa') = 'not_approved' AND pg_temp.camp('info@alphagarage.example') = 'not_company', 'no emails before approval, even with a company number';
  ASSERT pg_temp.says('SELECT pg_temp.ok(''oa'')') = 'Company check needed'; PERFORM pg_temp.save('oa', '{"corporateStatus":"company"}');
  ASSERT pg_temp.says('SELECT pg_temp.ok(''oa'')') = 'Website check needed'; PERFORM pg_temp.save('oa', '{"websiteStatus":"needs_work"}');
  ASSERT pg_temp.says('SELECT pg_temp.move(''oa'',''proposal_drafted'')') = 'Draft needed';
  PERFORM pg_temp.save('oa', '{"emailSubject":"Hello","emailBody":"Hi, I noticed [observation]. Let me know."}');
  ASSERT pg_temp.says('SELECT pg_temp.ok(''oa'')') = 'Draft has gaps'; PERFORM pg_temp.save('oa', '{"emailBody":"Hi, buy now"}');
  ASSERT pg_temp.says('SELECT pg_temp.ok(''oa'')') = 'Opt-out line needed'; PERFORM pg_temp.save('oa', '{"emailBody":"Hi. If this isn''t relevant, please let me know."}');
  ASSERT pg_temp.says('SELECT pg_temp.move(''oa'',''approved_for_outreach'')') = 'Approval needed' AND pg_temp.says('SELECT pg_temp.move(''oa'',''contacted'')') = 'Approval needed', 'no way round approval';
  PERFORM pg_temp.move('oa', 'proposal_drafted'); PERFORM pg_temp.move('oa', 'awaiting_approval'); ASSERT pg_temp.row('oa')->>'stage' = 'awaiting_approval';
  PERFORM pg_temp.who('admin'); ASSERT pg_temp.says('SELECT pg_temp.ok(''oa'')') = 'Owner required', 'an admin can''t approve';
  PERFORM pg_temp.who('member'); ASSERT pg_temp.says('SELECT pg_temp.move(''oa'',''qualified'')') = 'Sales unavailable' AND pg_temp.says(format('SELECT public.list_rev_sales(%L)', w)) = 'Lead finder unavailable', 'members are kept out';
  PERFORM pg_temp.who('outsider'); ASSERT pg_temp.says(format('SELECT public.list_rev_sales(%L)', w)) = 'Lead finder unavailable', 'another business is kept out';
  PERFORM pg_temp.who('owner'); PERFORM pg_temp.ok('oa');
  ASSERT pg_temp.row('oa')->>'stage' = 'approved_for_outreach' AND (pg_temp.row('oa')->>'approved')::boolean, 'approved';
  ASSERT (SELECT count(*) FROM public.email_sequence_enrolments WHERE opportunity_id = pg_temp.g('oa')) = 0, 'approval sends nothing';
  ASSERT pg_temp.camp('info@alphagarage.example') = 'send' AND pg_temp.enrol('oa') = 'enrolled', 'may be emailed now';

  -- Approval falls away when what was approved changes, and lined-up emails stop.
  PERFORM pg_temp.save('oa', '{"package":"Lead Pro"}'); ASSERT (pg_temp.row('oa')->>'approved')::boolean, 'an unrelated detail keeps it';
  PERFORM pg_temp.save('oa', '{"emailBody":"New words. Please let me know."}');
  ASSERT NOT (pg_temp.row('oa')->>'approved')::boolean AND pg_temp.row('oa')->>'stage' = 'proposal_drafted' AND (SELECT status FROM public.email_sequence_enrolments WHERE opportunity_id = pg_temp.g('oa')) = 'stopped', 'new wording needs a new yes';
  PERFORM pg_temp.ok('oa'); PERFORM pg_temp.enrol('oa');
  PERFORM public.update_rev_lead(w, pg_temp.g('oa'), null, 'Alpha Garage', 'new@alphagarage.example', '0113 496 0001', 'alphagarage.example', 'n', null);
  ASSERT NOT (pg_temp.row('oa')->>'approved')::boolean AND NOT EXISTS (SELECT 1 FROM public.email_sequence_enrolments WHERE opportunity_id = pg_temp.g('oa') AND status = 'active'), 'a new address needs a new yes';
  PERFORM pg_temp.ok('oa'); PERFORM pg_temp.save('oa', '{"onHold":true}'); ASSERT pg_temp.enrol('oa') = 'not_approved' AND pg_temp.says('SELECT pg_temp.ok(''oa'')') = 'On hold', 'a hold blocks emails'; PERFORM pg_temp.save('oa', '{"onHold":false}');

  -- The rest of the pipeline, and its link to the stages REV already had.
  FOREACH k IN ARRAY ARRAY['contacted','response_received','consultation_booked','quotation_sent','deposit_received','customer_won'] LOOP PERFORM pg_temp.move('oa', k); ASSERT pg_temp.row('oa')->>'stage' = k, k; END LOOP;
  ASSERT (SELECT stage = 'won' AND won_at IS NOT NULL FROM public.opportunities WHERE id = pg_temp.g('oa')), 'won in Customers too';
  PERFORM pg_temp.move('oa', 'customer_lost'); PERFORM pg_temp.move('oa', 'do_not_contact');
  ASSERT pg_temp.row('oa')->>'stage' = 'do_not_contact' AND EXISTS (SELECT 1 FROM public.contact_suppressions s JOIN public.opportunities o ON o.contact_id = s.contact_id WHERE o.id = pg_temp.g('oa')), 'on the do-not-contact list';
  r := public.import_rev_leads(w, 'again', '[{"businessName":"Someone Else","website":"www.alphagarage.example"}]', true); ASSERT r->'rows'->0->>'result' = 'do_not_contact', 'can''t be imported again';

  -- Filters, details and bad input.
  ASSERT (public.list_rev_sales(w, stage_filter => 'do_not_contact')->>'total')::int = 2 AND (public.list_rev_sales(w, industry_filter => 'Garage')->>'total')::int = 1
   AND (public.list_rev_sales(w, search => '4960001')->>'total')::int = 1 AND (public.list_rev_sales(w, search => 'BRAVO')->>'total')::int = 1 AND (public.list_rev_sales(w, search => 'ws2')->>'total')::int = 0, 'filters';
  ASSERT pg_temp.says('SELECT pg_temp.save(''oold'', ''{"stage":"customer_won"}'')') = 'Invalid details' AND pg_temp.says('SELECT pg_temp.save(''oold'', ''{"sourceUrl":"javascript:x"}'')') = 'Invalid details', 'bad details refused';
  ASSERT pg_temp.says(format('SELECT public.save_rev_sales(%L, %L, 99, ''{}'')', w, pg_temp.g('oold'))) = 'Lead changed', 'no silent overwrite';
  ASSERT pg_temp.says(format('SELECT public.save_rev_sales(%L, %L, 0, ''{}'')', w, pg_temp.g('ofl'))) = 'Lead not found', 'can''t reach the other business''s lead';
  ASSERT (SELECT count(*) FROM jsonb_array_elements(public.get_rev_lead_timeline(w, pg_temp.g('oa'))) e WHERE e->>'kind' = 'sales') > 10, 'history kept';

  -- The other business: same list, same emails, no approval step.
  ASSERT (SELECT status FROM public.email_sequence_enrolments WHERE opportunity_id = pg_temp.g('ofl')) = 'active' AND pg_temp.enrol('ofl2', 'ws2', 'seq2') = 'enrolled', 'the other business keeps emailing';
  ASSERT public.list_rev_sales(pg_temp.g('ws2')) = '{"enabled":false}' AND jsonb_array_length(public.list_rev_leads(pg_temp.g('ws2'))) = 2 AND NOT EXISTS (SELECT 1 FROM jsonb_array_elements(public.list_rev_leads(pg_temp.g('ws2'))) l WHERE (l->>'needsApproval')::boolean), 'no change there';
END $$;

-- Signed-in people can't read the tables or use the endpoint's function.
SELECT pg_temp.who('owner');
SET LOCAL ROLE authenticated;
DO $$ DECLARE q text; BEGIN
  FOREACH q IN ARRAY ARRAY['SELECT 1 FROM rev_leads_private.lead_sales','SELECT 1 FROM rev_leads_private.lead_imports','SELECT public.import_rev_leads_api(''b-9'',''[{}]'',true)'] LOOP
    BEGIN EXECUTE q; RAISE EXCEPTION 'reachable: %', q; EXCEPTION WHEN insufficient_privilege THEN NULL; END;
  END LOOP;
END $$;
RESET ROLE;
SET LOCAL ROLE anon;
DO $$ DECLARE q text; BEGIN
  FOREACH q IN ARRAY ARRAY['SELECT public.list_rev_sales(gen_random_uuid())','SELECT public.import_rev_leads(gen_random_uuid(),''b-9'',''[{}]'',true)','SELECT public.import_rev_leads_api(''b-9'',''[{}]'',true)'] LOOP
    BEGIN EXECUTE q; RAISE EXCEPTION 'reachable: %', q; EXCEPTION WHEN insufficient_privilege THEN NULL; END;
  END LOOP;
END $$;
RESET ROLE;
ROLLBACK;
\echo SALES_STAGES_LEAD_IMPORT_PASS
