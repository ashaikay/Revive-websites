\set ON_ERROR_STOP on
-- Isolated local/CI regression only. All fixture writes are rolled back. Made-up companies only.
-- Find leads: saved results are checked for duplicates, opt-outs and closed companies; repeat
-- searches add nothing twice; Keep creates one contact + one opportunity once; only owners/admins
-- of the same workspace with the growth module can read or decide; 100 kept a month; 30 searches a day.
BEGIN;
CREATE TEMP TABLE lf_ids (key text PRIMARY KEY, id uuid NOT NULL) ON COMMIT DROP;
INSERT INTO lf_ids SELECT key, gen_random_uuid() FROM unnest(ARRAY['owner','member','outsider','ws','other_ws','dup_contact','optout_contact']) key;
GRANT SELECT ON lf_ids TO authenticated;
INSERT INTO auth.users(id,instance_id,aud,role,email,encrypted_password,email_confirmed_at,created_at,updated_at)
SELECT id,'00000000-0000-0000-0000-000000000000'::uuid,'authenticated','authenticated',key||'-lf@example.invalid','',now(),now(),now()
FROM lf_ids WHERE key IN ('owner','member','outsider');
INSERT INTO public.workspaces(id,name,slug,created_by)
SELECT id,'Lead finder fixture '||key,'lf-'||key||'-'||left(gen_random_uuid()::text,8),(SELECT id FROM lf_ids WHERE key='owner')
FROM lf_ids WHERE key IN ('ws','other_ws');
INSERT INTO public.workspace_members(workspace_id,user_id,role) VALUES
 ((SELECT id FROM lf_ids WHERE key='ws'),(SELECT id FROM lf_ids WHERE key='owner'),'owner'),
 ((SELECT id FROM lf_ids WHERE key='ws'),(SELECT id FROM lf_ids WHERE key='member'),'member'),
 ((SELECT id FROM lf_ids WHERE key='other_ws'),(SELECT id FROM lf_ids WHERE key='outsider'),'owner');
-- Existing contacts: one plain duplicate, one that opted out.
INSERT INTO public.contacts(id,workspace_id,lifecycle,name,company) VALUES
 ((SELECT id FROM lf_ids WHERE key='dup_contact'),(SELECT id FROM lf_ids WHERE key='ws'),'lead','Jo Bloggs','Ridge Roofing Limited'),
 ((SELECT id FROM lf_ids WHERE key='optout_contact'),(SELECT id FROM lf_ids WHERE key='ws'),'lead','The Slate People Ltd',null);
INSERT INTO public.contact_suppressions(workspace_id,contact_id,reason) VALUES
 ((SELECT id FROM lf_ids WHERE key='ws'),(SELECT id FROM lf_ids WHERE key='optout_contact'),'do_not_contact');

CREATE TEMP TABLE lf_batch ON COMMIT DROP AS SELECT '[
 {"companyNumber":"ZZ00010","companyName":"Fresh Roofs Ltd","companyStatus":"active","address":"1 High St, York","sicCodes":["43910"],"incorporatedOn":"2015-01-15"},
 {"companyNumber":"ZZ00011","companyName":"RIDGE ROOFING LTD","companyStatus":"active","address":"2 High St, York","sicCodes":["43910"]},
 {"companyNumber":"ZZ00012","companyName":"Slate People Limited","companyStatus":"active","address":"3 High St, York","sicCodes":["43910"]},
 {"companyNumber":"ZZ00013","companyName":"Gone Roofing Ltd","companyStatus":"dissolved","address":"4 High St, York","sicCodes":["43910"]}
]'::jsonb AS results;
GRANT SELECT ON lf_batch TO authenticated;

DO $$
DECLARE w uuid := (SELECT id FROM lf_ids WHERE key='ws'); o uuid := (SELECT id FROM lf_ids WHERE key='owner');
  r jsonb; b jsonb := (SELECT results FROM lf_batch);
BEGIN
  r := public.save_rev_lead_finder_results(w, o, 'sample', 'roofing', 'York', b);
  ASSERT (r->>'added')::int = 4 AND (r->>'held')::int = 3, 'first save: 4 added, 3 held ' || r::text;
  ASSERT (SELECT status FROM public.lead_finder_results WHERE workspace_id=w AND company_number='ZZ00010') = 'new', 'fresh company is new';
  ASSERT (SELECT hold_reason FROM public.lead_finder_results WHERE workspace_id=w AND company_number='ZZ00011') = 'already_in_leads', 'name match is a duplicate';
  ASSERT (SELECT hold_reason FROM public.lead_finder_results WHERE workspace_id=w AND company_number='ZZ00012') = 'opted_out', 'opted-out contact is held';
  ASSERT (SELECT hold_reason FROM public.lead_finder_results WHERE workspace_id=w AND company_number='ZZ00013') = 'not_active', 'closed company is held';
  r := public.save_rev_lead_finder_results(w, o, 'sample', 'roofing', 'York', b);
  ASSERT (r->>'added')::int = 0 AND (r->>'alreadyInQueue')::int = 4, 'repeat search adds nothing';
  ASSERT (SELECT count(*) FROM public.lead_finder_results WHERE workspace_id=w) = 4, 'still 4 rows';
  BEGIN
    PERFORM public.save_rev_lead_finder_results(w, (SELECT id FROM lf_ids WHERE key='member'), 'sample', 'roofing', 'York', b);
    RAISE EXCEPTION 'member save should fail';
  EXCEPTION WHEN raise_exception THEN ASSERT SQLERRM = 'Lead finder unavailable', 'member cannot save: ' || SQLERRM; END;
END $$;

-- Browser side as the owner.
SET LOCAL ROLE authenticated;
SELECT set_config('request.jwt.claims', json_build_object('sub',(SELECT id FROM lf_ids WHERE key='owner'),'role','authenticated')::text, true);
DO $$
DECLARE w uuid := (SELECT id FROM lf_ids WHERE key='ws'); fresh uuid; held uuid; r jsonb; r2 jsonb;
BEGIN
  ASSERT (SELECT count(*) FROM public.lead_finder_results) = 4, 'owner sees own 4';
  fresh := (SELECT id FROM public.lead_finder_results WHERE company_number='ZZ00010');
  held := (SELECT id FROM public.lead_finder_results WHERE company_number='ZZ00012');
  r := public.decide_rev_lead_finder_result(w, fresh, 'keep');
  ASSERT r->>'status' = 'kept', 'kept';
  r2 := public.decide_rev_lead_finder_result(w, fresh, 'keep');
  ASSERT r2->>'contactId' = r->>'contactId' AND r2->>'opportunityId' = r->>'opportunityId', 'repeat keep is the same lead';
  ASSERT (SELECT count(*) FROM public.contacts WHERE workspace_id=w AND company='Fresh Roofs Ltd') = 1, 'one contact';
  ASSERT (SELECT count(*) FROM public.opportunities WHERE workspace_id=w AND metadata->>'company_number'='ZZ00010') = 1, 'one opportunity';
  ASSERT (SELECT stage||'/'||source||'/'||opportunity_type FROM public.opportunities WHERE id=(r->>'opportunityId')::uuid) = 'new/rev_prospect_discovery/commercial_lead', 'opportunity shape';
  ASSERT (public.get_rev_lead_finder_allowance(w)->>'left')::int = 99, '99 left';
  BEGIN PERFORM public.decide_rev_lead_finder_result(w, held, 'keep'); RAISE EXCEPTION 'opted-out keep should fail';
  EXCEPTION WHEN raise_exception THEN ASSERT SQLERRM = 'Opted out', 'opted out refused: ' || SQLERRM; END;
  BEGIN PERFORM public.decide_rev_lead_finder_result(w, (SELECT id FROM public.lead_finder_results WHERE company_number='ZZ00013'), 'keep'); RAISE EXCEPTION 'closed keep should fail';
  EXCEPTION WHEN raise_exception THEN ASSERT SQLERRM = 'Company not active', 'closed refused: ' || SQLERRM; END;
  r := public.decide_rev_lead_finder_result(w, held, 'skip');
  ASSERT r->>'status' = 'skipped', 'held can be skipped';
  r := public.decide_rev_lead_finder_result(w, held, 'restore');
  ASSERT r->>'status' = 'held' AND r->>'holdReason' = 'opted_out', 'restore re-checks and stays held';
  BEGIN PERFORM public.decide_rev_lead_finder_result(w, fresh, 'skip'); RAISE EXCEPTION 'skip kept should fail';
  EXCEPTION WHEN raise_exception THEN ASSERT SQLERRM = 'Lead already kept', 'kept stays kept'; END;
  BEGIN PERFORM public.save_rev_lead_finder_results(w, auth.uid(), 'sample', 'roofing', 'York', '[]'); RAISE EXCEPTION 'browser save should fail';
  EXCEPTION WHEN insufficient_privilege THEN NULL; END;
  BEGIN INSERT INTO public.lead_finder_results(workspace_id,source,company_number,company_name,company_status,source_url,sector,search_location,found_by_user_id)
    VALUES (w,'sample','ZZ99999','X','active','https://find-and-update.company-information.service.gov.uk/company/ZZ99999','roofing','York',auth.uid());
    RAISE EXCEPTION 'direct insert should fail';
  EXCEPTION WHEN insufficient_privilege THEN NULL; END;
END $$;

-- A plain member and another workspace's owner see nothing and can decide nothing.
SELECT set_config('request.jwt.claims', json_build_object('sub',(SELECT id FROM lf_ids WHERE key='member'),'role','authenticated')::text, true);
DO $$ BEGIN
  ASSERT (SELECT count(*) FROM public.lead_finder_results) = 0, 'member reads nothing';
  BEGIN PERFORM public.get_rev_lead_finder_allowance((SELECT id FROM lf_ids WHERE key='ws')); RAISE EXCEPTION 'member allowance should fail';
  EXCEPTION WHEN raise_exception THEN ASSERT SQLERRM = 'Lead finder unavailable', 'member refused'; END;
END $$;
SELECT set_config('request.jwt.claims', json_build_object('sub',(SELECT id FROM lf_ids WHERE key='outsider'),'role','authenticated')::text, true);
DO $$ DECLARE any_id uuid; BEGIN
  ASSERT (SELECT count(*) FROM public.lead_finder_results) = 0, 'outsider reads nothing';
  RESET ROLE; any_id := (SELECT id FROM public.lead_finder_results WHERE company_number='ZZ00011' LIMIT 1); SET LOCAL ROLE authenticated;
  BEGIN PERFORM public.decide_rev_lead_finder_result((SELECT id FROM lf_ids WHERE key='ws'), any_id, 'keep'); RAISE EXCEPTION 'outsider keep should fail';
  EXCEPTION WHEN raise_exception THEN ASSERT SQLERRM = 'Lead finder unavailable', 'outsider refused'; END;
  BEGIN PERFORM public.decide_rev_lead_finder_result((SELECT id FROM lf_ids WHERE key='other_ws'), any_id, 'keep'); RAISE EXCEPTION 'cross-tenant id should fail';
  EXCEPTION WHEN raise_exception THEN ASSERT SQLERRM = 'Lead not found', 'other workspace id not found'; END;
END $$;
RESET ROLE;

-- Monthly limit (100 kept) and daily search limit (30).
DO $$
DECLARE w uuid := (SELECT id FROM lf_ids WHERE key='ws'); o uuid := (SELECT id FROM lf_ids WHERE key='owner'); i int; batch jsonb; rid uuid;
BEGIN
  -- Minute limit: 2 searches done; 3 more fine, the 6th in a minute is refused.
  FOR i IN 1..3 LOOP PERFORM public.save_rev_lead_finder_results(w, o, 'sample', 'roofing', 'York', '[]'); END LOOP;
  BEGIN PERFORM public.save_rev_lead_finder_results(w, o, 'sample', 'roofing', 'York', '[]'); RAISE EXCEPTION 'search 6 in a minute should fail';
  EXCEPTION WHEN raise_exception THEN ASSERT SQLERRM = 'Too many searches', '6th search in a minute refused: ' || SQLERRM; END;
  UPDATE rev_leads_private.searches SET searched_at = searched_at - interval '2 minutes' WHERE workspace_id = w;
  FOR i IN 1..22 LOOP
    UPDATE rev_leads_private.searches SET searched_at = searched_at - interval '2 minutes' WHERE workspace_id = w;
    batch := (SELECT jsonb_agg(jsonb_build_object('companyNumber','ZY'||lpad((i*10+j)::text,5,'0'),'companyName','Limit Test '||(i*10+j)||' Ltd','companyStatus','active'))
              FROM generate_series(0,4) j);
    PERFORM public.save_rev_lead_finder_results(w, o, 'sample', 'roofing', 'York', batch);
  END LOOP;
  -- 5 earlier searches + 22 = 27 (all backdated past the minute). 28-30 work, the 31st is refused.
  UPDATE rev_leads_private.searches SET searched_at = searched_at - interval '2 minutes' WHERE workspace_id = w;
  PERFORM public.save_rev_lead_finder_results(w, o, 'sample', 'roofing', 'York', '[]');
  PERFORM public.save_rev_lead_finder_results(w, o, 'sample', 'roofing', 'York', '[]');
  PERFORM public.save_rev_lead_finder_results(w, o, 'sample', 'roofing', 'York', '[]');
  BEGIN PERFORM public.save_rev_lead_finder_results(w, o, 'sample', 'roofing', 'York', '[]'); RAISE EXCEPTION 'search 31 should fail';
  EXCEPTION WHEN raise_exception THEN ASSERT SQLERRM = 'Search limit reached', '31st search refused: ' || SQLERRM; END;
  PERFORM set_config('request.jwt.claims', json_build_object('sub',o,'role','authenticated')::text, true);
  FOR rid IN SELECT id FROM public.lead_finder_results WHERE workspace_id=w AND status='new' ORDER BY company_number LIMIT 99 LOOP
    PERFORM public.decide_rev_lead_finder_result(w, rid, 'keep');
  END LOOP;
  ASSERT (public.get_rev_lead_finder_allowance(w)->>'left')::int = 0, 'all 100 used';
  rid := (SELECT id FROM public.lead_finder_results WHERE workspace_id=w AND status='new' LIMIT 1);
  ASSERT rid IS NOT NULL, 'one left to try';
  BEGIN PERFORM public.decide_rev_lead_finder_result(w, rid, 'keep'); RAISE EXCEPTION '101st keep should fail';
  EXCEPTION WHEN raise_exception THEN ASSERT SQLERRM = 'Monthly limit reached', '101st refused: ' || SQLERRM; END;
  ASSERT (SELECT count(*) FROM public.opportunities WHERE workspace_id=w AND metadata->>'found_via'='lead_finder') = 100, 'exactly 100 opportunities';
  -- A bigger plan: raise this business's limit and the same lead can be kept.
  INSERT INTO rev_leads_private.workspace_limits(workspace_id, monthly_leads) VALUES (w, 150);
  PERFORM public.decide_rev_lead_finder_result(w, rid, 'keep');
  ASSERT (public.get_rev_lead_finder_allowance(w)->>'left')::int = 49, 'raised limit applies';
  DELETE FROM rev_leads_private.workspace_limits WHERE workspace_id = w;
END $$;

-- Add a lead by hand (a person or a business) and list all leads.
SELECT set_config('request.jwt.claims', json_build_object('sub',(SELECT id FROM lf_ids WHERE key='owner'),'role','authenticated')::text, true);
SET LOCAL ROLE authenticated;
DO $$
DECLARE w uuid := (SELECT id FROM lf_ids WHERE key='ws'); r jsonb; l jsonb;
BEGIN
  r := public.add_rev_lead(w, 'person', 'Sam Example', null, 'Sam@Example.invalid', null, 'Wants a quote');
  ASSERT r->>'status' = 'added', 'person added';
  BEGIN PERFORM public.add_rev_lead(w, 'person', 'Sam Again', null, 'sam@example.invalid', null, null); RAISE EXCEPTION 'dup email should fail';
  EXCEPTION WHEN raise_exception THEN ASSERT SQLERRM = 'Already in leads', 'same email refused: ' || SQLERRM; END;
  BEGIN PERFORM public.add_rev_lead(w, 'business', null, 'Slate People', null, '0113 496 0000', null); RAISE EXCEPTION 'opted-out business should fail';
  EXCEPTION WHEN raise_exception THEN ASSERT SQLERRM = 'Opted out', 'opted-out business refused: ' || SQLERRM; END;
  BEGIN PERFORM public.add_rev_lead(w, 'business', null, 'New Biz', null, null, null); RAISE EXCEPTION 'no contact detail should fail';
  EXCEPTION WHEN raise_exception THEN ASSERT SQLERRM = 'Email or phone needed', 'needs email or phone'; END;
  r := public.add_rev_lead(w, 'business', 'Ali', 'Example Plumbing', null, '+44 113 496 0001', null);
  l := public.list_rev_leads(w);
  ASSERT jsonb_array_length(l) = 103, 'leads listed: ' || jsonb_array_length(l);
  ASSERT EXISTS (SELECT 1 FROM jsonb_array_elements(l) x WHERE x->>'company' = 'Example Plumbing' AND x->>'kind' = 'business' AND x->>'source' = 'manual_lead'), 'business lead listed';
  ASSERT EXISTS (SELECT 1 FROM jsonb_array_elements(l) x WHERE x->>'kind' = 'person' AND x->>'email' = 'sam@example.invalid' AND x->>'company' IS NULL), 'person lead, email lower case';
  ASSERT (public.get_rev_lead_finder_allowance(w)->>'used')::int = 101, 'hand-added leads do not use the allowance';
  r := public.set_rev_lead_stage(w, (r->>'opportunityId')::uuid, 'contacted', null);
  ASSERT r->>'stage' = 'contacted' AND (r->>'nextActionAt')::timestamptz > now(), 'contacted with next step';
  r := public.set_rev_lead_stage(w, (r->>'opportunityId')::uuid, 'won', null);
  ASSERT r->>'nextActionAt' IS NULL, 'won clears next step';
  ASSERT jsonb_array_length(public.list_rev_leads(w)) = 102, 'won leaves the open list';
  BEGIN PERFORM public.set_rev_lead_stage(w, (r->>'opportunityId')::uuid, 'deleted', null); RAISE EXCEPTION 'bad stage should fail';
  EXCEPTION WHEN raise_exception THEN ASSERT SQLERRM = 'Invalid stage', 'bad stage refused'; END;
END $$;
SELECT set_config('request.jwt.claims', json_build_object('sub',(SELECT id FROM lf_ids WHERE key='member'),'role','authenticated')::text, true);
DO $$ BEGIN
  BEGIN PERFORM public.list_rev_leads((SELECT id FROM lf_ids WHERE key='ws')); RAISE EXCEPTION 'member list should fail';
  EXCEPTION WHEN raise_exception THEN ASSERT SQLERRM = 'Lead finder unavailable', 'member cannot list'; END;
  BEGIN PERFORM public.add_rev_lead((SELECT id FROM lf_ids WHERE key='ws'), 'person', 'X', null, 'x@example.invalid', null, null); RAISE EXCEPTION 'member add should fail';
  EXCEPTION WHEN raise_exception THEN ASSERT SQLERRM = 'Lead finder unavailable', 'member cannot add'; END;
END $$;
RESET ROLE;

SELECT 'rev lead finder checks passed' AS result;
ROLLBACK;
