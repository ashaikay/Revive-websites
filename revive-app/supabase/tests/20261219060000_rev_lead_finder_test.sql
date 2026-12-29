\set ON_ERROR_STOP on
-- Isolated local/CI regression only. All fixture writes are rolled back. Made-up businesses only.
-- Lead finder: every search is reserved and logged; results are checked for duplicates (name,
-- phone, source record), opt-outs and closed businesses; the best are saved first up to the number
-- wanted; repeats add nothing; Keep creates one contact + one opportunity once; only owners/admins
-- of the same workspace with the growth module can read or act; fair-use limits and the provider
-- monthly cap hold; hand-added leads (people or businesses), the lead list and stages work.
BEGIN;
CREATE TEMP TABLE lf_ids (key text PRIMARY KEY, id uuid NOT NULL) ON COMMIT DROP;
INSERT INTO lf_ids SELECT key, gen_random_uuid() FROM unnest(ARRAY['owner','member','outsider','ws','other_ws','dup_contact','optout_contact','phone_contact']) key;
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
INSERT INTO public.contacts(id,workspace_id,lifecycle,name,company,phone) VALUES
 ((SELECT id FROM lf_ids WHERE key='dup_contact'),(SELECT id FROM lf_ids WHERE key='ws'),'lead','Jo Bloggs','Ridge Roofing Limited',null),
 ((SELECT id FROM lf_ids WHERE key='optout_contact'),(SELECT id FROM lf_ids WHERE key='ws'),'lead','The Slate People Ltd',null,null),
 ((SELECT id FROM lf_ids WHERE key='phone_contact'),(SELECT id FROM lf_ids WHERE key='ws'),'lead','Somebody Else','Different Name Ltd','0113 496 0999');
INSERT INTO public.contact_suppressions(workspace_id,contact_id,reason) VALUES
 ((SELECT id FROM lf_ids WHERE key='ws'),(SELECT id FROM lf_ids WHERE key='optout_contact'),'do_not_contact');

CREATE TEMP TABLE lf_batch ON COMMIT DROP AS SELECT '[
 {"sourceRef":"sample:A1","companyName":"Fresh Roofs Ltd","companyStatus":"active","country":"US","phone":"+1 512 555 0100","website":"https://fresh.example","rating":4.6,"reviewCount":80,"sourceUrl":"https://example.com/sample/a1","qualityScore":90,"qualityReasons":["Phone listed","Has a website"]},
 {"sourceRef":"sample:A2","companyName":"RIDGE ROOFING LTD","companyStatus":"active","country":"US","sourceUrl":"https://example.com/sample/a2","qualityScore":50,"qualityReasons":[]},
 {"sourceRef":"sample:A3","companyName":"Slate People Limited","companyStatus":"active","country":"US","sourceUrl":"https://example.com/sample/a3","qualityScore":50,"qualityReasons":[]},
 {"sourceRef":"sample:A4","companyName":"Gone Roofing Ltd","companyStatus":"temporarily_closed","country":"US","sourceUrl":"https://example.com/sample/a4","qualityScore":20,"qualityReasons":[]},
 {"sourceRef":"sample:A5","companyName":"Phone Twin Roofing","companyStatus":"active","country":"US","phone":"+44 113 496 0999","sourceUrl":"https://example.com/sample/a5","qualityScore":40,"qualityReasons":[]},
 {"sourceRef":"sample:A6","companyName":"Low Score Roofs","companyStatus":"active","country":"US","sourceUrl":"https://example.com/sample/a6","qualityScore":10,"qualityReasons":[]},
 {"sourceRef":"sample:A7","companyName":"Middle Roofs","companyStatus":"active","country":"US","sourceUrl":"https://example.com/sample/a7","qualityScore":60,"qualityReasons":[]}
]'::jsonb AS results;
CREATE TEMP TABLE lf_brief ON COMMIT DROP AS SELECT '{"buyer":"business","sector":"roofing","sectorLabel":"Roofers","keywords":"","country":"US","area":"Austin","radiusKm":10,"mustHave":[],"exclude":"","minScore":0}'::jsonb AS brief_json;

DO $$
DECLARE w uuid := (SELECT id FROM lf_ids WHERE key='ws'); o uuid := (SELECT id FROM lf_ids WHERE key='owner');
  r jsonb; sid bigint; b jsonb := (SELECT results FROM lf_batch); br jsonb := (SELECT brief_json FROM lf_brief);
BEGIN
  -- Want 2 new: best first. A1 (90) and A7 (60) are new, so it stops there.
  sid := public.begin_rev_lead_search(w, o, 'sample', br, 2, 0);
  r := public.save_rev_lead_finder_results(sid, o, b, 0);
  ASSERT (r->>'added')::int = 2 AND (r->>'held')::int = 0, 'want 2 ' || r::text;
  ASSERT (SELECT array_agg(source_ref ORDER BY source_ref) FROM public.lead_finder_results WHERE workspace_id=w)
       = ARRAY['sample:A1','sample:A7'], 'best first, stop at 2 new';
  ASSERT (SELECT country||'/'||phone||'/'||website||'/'||rating||'/'||quality_score FROM public.lead_finder_results WHERE source_ref='sample:A1')
       = 'US/+1 512 555 0100/https://fresh.example/4.6/90', 'details and score stored';
  ASSERT (SELECT search_location FROM public.lead_finder_results WHERE source_ref='sample:A1') = 'Austin, US', 'area stored';
  -- Same search again, want 5: the 2 seen are skipped; A2 (name), A3 (opted out), A5 (phone), A4 (closed) held; A6 new.
  sid := public.begin_rev_lead_search(w, o, 'sample', br, 5, 0);
  r := public.save_rev_lead_finder_results(sid, o, b, 0);
  ASSERT (r->>'added')::int = 1 AND (r->>'held')::int = 4, 'repeat adds only unseen ' || r::text;
  ASSERT (SELECT hold_reason FROM public.lead_finder_results WHERE source_ref='sample:A2') = 'already_in_leads', 'name match is a duplicate';
  ASSERT (SELECT hold_reason FROM public.lead_finder_results WHERE source_ref='sample:A3') = 'opted_out', 'opted-out contact is held';
  ASSERT (SELECT hold_reason FROM public.lead_finder_results WHERE source_ref='sample:A5') = 'already_in_leads', 'phone match is a duplicate';
  ASSERT (SELECT hold_reason FROM public.lead_finder_results WHERE source_ref='sample:A4') = 'not_active', 'closed is held';
  ASSERT (SELECT count(*) FROM public.lead_finder_results WHERE workspace_id=w) = 7, '7 rows';
  ASSERT (SELECT x.status||'/'||x.found||'/'||x.added FROM rev_leads_private.searches x WHERE x.id=sid) = 'done/7/1', 'search logged';
  BEGIN PERFORM public.save_rev_lead_finder_results(sid, o, b, 0); RAISE EXCEPTION 'finished search reused';
  EXCEPTION WHEN raise_exception THEN ASSERT SQLERRM = 'Search not found', 'a search is saved once'; END;
  BEGIN PERFORM public.begin_rev_lead_search(w, (SELECT id FROM lf_ids WHERE key='member'), 'sample', br, 5, 0); RAISE EXCEPTION 'member begin';
  EXCEPTION WHEN raise_exception THEN ASSERT SQLERRM = 'Lead finder unavailable', 'member cannot search'; END;
  -- Failed searches are logged too.
  sid := public.begin_rev_lead_search(w, o, 'sample', br, 5, 0);
  PERFORM public.fail_rev_lead_search(sid, o, 'provider_busy', 0);
  ASSERT (SELECT status||'/'||error_code FROM rev_leads_private.searches WHERE id=sid) = 'failed/provider_busy', 'failure logged';
END $$;

-- Provider monthly cap: Google calls reserved this month may not pass the cap.
DO $$
DECLARE w uuid := (SELECT id FROM lf_ids WHERE key='ws'); o uuid := (SELECT id FROM lf_ids WHERE key='owner'); sid bigint; br jsonb := (SELECT brief_json FROM lf_brief);
BEGIN
  UPDATE rev_leads_private.searches SET searched_at = searched_at - interval '2 minutes' WHERE workspace_id = w;
  UPDATE rev_leads_private.provider_caps SET monthly_calls = 5 WHERE source = 'google_places';
  sid := public.begin_rev_lead_search(w, o, 'google_places', br, 5, 2);
  PERFORM public.fail_rev_lead_search(sid, o, 'provider_busy', 1);
  sid := public.begin_rev_lead_search(w, o, 'google_places', br, 10, 3);
  PERFORM public.save_rev_lead_finder_results(sid, o, '[]', 3);
  -- 1 + 3 = 4 used of 5; another 2-call search would pass the cap.
  BEGIN PERFORM public.begin_rev_lead_search(w, o, 'google_places', br, 5, 2); RAISE EXCEPTION 'cap should hold';
  EXCEPTION WHEN raise_exception THEN ASSERT SQLERRM = 'Provider cap reached', 'cap refused: ' || SQLERRM; END;
  UPDATE rev_leads_private.provider_caps SET monthly_calls = 0 WHERE source = 'google_places';
  BEGIN PERFORM public.begin_rev_lead_search(w, o, 'google_places', br, 5, 0); RAISE EXCEPTION 'cap 0 = off';
  EXCEPTION WHEN raise_exception THEN ASSERT SQLERRM = 'Provider cap reached', 'cap 0 switches the provider off'; END;
  UPDATE rev_leads_private.provider_caps SET monthly_calls = 1000 WHERE source = 'google_places';
END $$;

-- Browser side as the owner.
SET LOCAL ROLE authenticated;
SELECT set_config('request.jwt.claims', json_build_object('sub',(SELECT id FROM lf_ids WHERE key='owner'),'role','authenticated')::text, true);
DO $$
DECLARE w uuid := (SELECT id FROM lf_ids WHERE key='ws'); fresh uuid; held uuid; r jsonb; r2 jsonb; a jsonb;
BEGIN
  ASSERT (SELECT count(*) FROM public.lead_finder_results) = 7, 'owner sees own 7';
  fresh := (SELECT id FROM public.lead_finder_results WHERE source_ref='sample:A1');
  held := (SELECT id FROM public.lead_finder_results WHERE source_ref='sample:A3');
  r := public.decide_rev_lead_finder_result(w, fresh, 'keep');
  r2 := public.decide_rev_lead_finder_result(w, fresh, 'keep');
  ASSERT r2->>'opportunityId' = r->>'opportunityId', 'repeat keep is the same lead';
  ASSERT (SELECT phone FROM public.contacts WHERE id=(r->>'contactId')::uuid) = '+1 512 555 0100', 'phone carried to the contact';
  ASSERT (SELECT metadata->>'website'||'/'||(metadata->>'quality_score')||'/'||(metadata->>'country') FROM public.opportunities WHERE id=(r->>'opportunityId')::uuid)
       = 'https://fresh.example/90/US', 'website, score and country on the lead';
  ASSERT (public.get_rev_lead_finder_allowance(w)->>'left')::int = 99, '99 left';
  BEGIN PERFORM public.decide_rev_lead_finder_result(w, held, 'keep'); RAISE EXCEPTION 'opted-out keep should fail';
  EXCEPTION WHEN raise_exception THEN ASSERT SQLERRM = 'Opted out', 'opted out refused: ' || SQLERRM; END;
  BEGIN PERFORM public.decide_rev_lead_finder_result(w, (SELECT id FROM public.lead_finder_results WHERE source_ref='sample:A4'), 'keep'); RAISE EXCEPTION 'closed keep';
  EXCEPTION WHEN raise_exception THEN ASSERT SQLERRM = 'Company not active', 'closed refused'; END;
  r := public.decide_rev_lead_finder_result(w, held, 'skip');
  r := public.decide_rev_lead_finder_result(w, held, 'restore');
  ASSERT r->>'status' = 'held' AND r->>'holdReason' = 'opted_out', 'restore re-checks and stays held';
  -- The brief and the activity log.
  PERFORM public.save_rev_lead_brief(w, '{"buyer":"both","sector":"roofing","country":"US","area":"Austin"}');
  ASSERT (SELECT brief->>'area' FROM public.lead_briefs WHERE workspace_id=w) = 'Austin', 'brief saved and readable';
  a := public.list_rev_lead_activity(w);
  ASSERT jsonb_array_length(a) = 5, 'five searches logged: ' || jsonb_array_length(a);
  ASSERT a->0->>'by' = 'owner-lf@example.invalid' AND a->0->>'what' = 'Roofers · Austin · US', 'who and what: ' || (a->0)::text;
  ASSERT EXISTS (SELECT 1 FROM jsonb_array_elements(a) x WHERE x->>'status' = 'failed' AND x->>'error' = 'provider_busy'), 'failures shown';
  BEGIN PERFORM public.begin_rev_lead_search(w, auth.uid(), 'sample', '{}', 5, 0); RAISE EXCEPTION 'browser begin should fail';
  EXCEPTION WHEN insufficient_privilege THEN NULL; END;
  BEGIN INSERT INTO public.lead_briefs(workspace_id,brief,updated_by_user_id) VALUES (w,'{}',auth.uid()) ON CONFLICT DO NOTHING; RAISE EXCEPTION 'direct brief write';
  EXCEPTION WHEN insufficient_privilege THEN NULL; END;
END $$;

-- A plain member and another workspace's owner see nothing and can do nothing.
SELECT set_config('request.jwt.claims', json_build_object('sub',(SELECT id FROM lf_ids WHERE key='member'),'role','authenticated')::text, true);
DO $$ BEGIN
  ASSERT (SELECT count(*) FROM public.lead_finder_results) = 0, 'member reads nothing';
  ASSERT (SELECT count(*) FROM public.lead_briefs) = 0, 'member reads no brief';
  BEGIN PERFORM public.list_rev_lead_activity((SELECT id FROM lf_ids WHERE key='ws')); RAISE EXCEPTION 'member activity';
  EXCEPTION WHEN raise_exception THEN ASSERT SQLERRM = 'Lead finder unavailable', 'member refused'; END;
  BEGIN PERFORM public.save_rev_lead_brief((SELECT id FROM lf_ids WHERE key='ws'), '{}'); RAISE EXCEPTION 'member brief';
  EXCEPTION WHEN raise_exception THEN ASSERT SQLERRM = 'Lead finder unavailable', 'member cannot save a brief'; END;
END $$;
SELECT set_config('request.jwt.claims', json_build_object('sub',(SELECT id FROM lf_ids WHERE key='outsider'),'role','authenticated')::text, true);
DO $$ DECLARE any_id uuid; BEGIN
  ASSERT (SELECT count(*) FROM public.lead_finder_results) = 0, 'outsider reads nothing';
  RESET ROLE; any_id := (SELECT id FROM public.lead_finder_results WHERE source_ref='sample:A7' LIMIT 1); SET LOCAL ROLE authenticated;
  BEGIN PERFORM public.decide_rev_lead_finder_result((SELECT id FROM lf_ids WHERE key='ws'), any_id, 'keep'); RAISE EXCEPTION 'outsider keep';
  EXCEPTION WHEN raise_exception THEN ASSERT SQLERRM = 'Lead finder unavailable', 'outsider refused'; END;
  BEGIN PERFORM public.decide_rev_lead_finder_result((SELECT id FROM lf_ids WHERE key='other_ws'), any_id, 'keep'); RAISE EXCEPTION 'cross-tenant id';
  EXCEPTION WHEN raise_exception THEN ASSERT SQLERRM = 'Lead not found', 'other workspace id not found'; END;
END $$;
RESET ROLE;

-- Fair use: 5 searches a minute, 30 a day; 100 kept a month (raisable per business).
DO $$
DECLARE w uuid := (SELECT id FROM lf_ids WHERE key='ws'); o uuid := (SELECT id FROM lf_ids WHERE key='owner'); i int; batch jsonb; rid uuid; sid bigint;
  br jsonb := (SELECT brief_json FROM lf_brief);
BEGIN
  UPDATE rev_leads_private.searches SET searched_at = searched_at - interval '2 minutes' WHERE workspace_id = w;
  FOR i IN 1..5 LOOP sid := public.begin_rev_lead_search(w, o, 'sample', br, 5, 0); PERFORM public.save_rev_lead_finder_results(sid, o, '[]', 0); END LOOP;
  BEGIN PERFORM public.begin_rev_lead_search(w, o, 'sample', br, 5, 0); RAISE EXCEPTION '6th in a minute';
  EXCEPTION WHEN raise_exception THEN ASSERT SQLERRM = 'Too many searches', '6th search in a minute refused: ' || SQLERRM; END;
  -- 5 earlier + 5 = 10 today. 20 more (backdated past the minute) reach 30; the 31st is refused.
  FOR i IN 1..20 LOOP
    UPDATE rev_leads_private.searches SET searched_at = searched_at - interval '2 minutes' WHERE workspace_id = w;
    batch := (SELECT jsonb_agg(jsonb_build_object('sourceRef','sample:L'||(i*10+j),'companyName','Limit Test '||(i*10+j)||' Ltd','companyStatus','active',
      'country','US','sourceUrl','https://example.com/l','qualityScore',50)) FROM generate_series(0,5) j);
    sid := public.begin_rev_lead_search(w, o, 'sample', br, 20, 0);
    PERFORM public.save_rev_lead_finder_results(sid, o, batch, 0);
  END LOOP;
  UPDATE rev_leads_private.searches SET searched_at = searched_at - interval '2 minutes' WHERE workspace_id = w;
  BEGIN PERFORM public.begin_rev_lead_search(w, o, 'sample', br, 5, 0); RAISE EXCEPTION '31st search';
  EXCEPTION WHEN raise_exception THEN ASSERT SQLERRM = 'Search limit reached', '31st refused: ' || SQLERRM; END;
  PERFORM set_config('request.jwt.claims', json_build_object('sub',o,'role','authenticated')::text, true);
  FOR rid IN SELECT id FROM public.lead_finder_results WHERE workspace_id=w AND status='new' ORDER BY source_ref LIMIT 99 LOOP
    PERFORM public.decide_rev_lead_finder_result(w, rid, 'keep');
  END LOOP;
  ASSERT (public.get_rev_lead_finder_allowance(w)->>'left')::int = 0, 'all 100 used';
  rid := (SELECT id FROM public.lead_finder_results WHERE workspace_id=w AND status='new' LIMIT 1);
  BEGIN PERFORM public.decide_rev_lead_finder_result(w, rid, 'keep'); RAISE EXCEPTION '101st keep';
  EXCEPTION WHEN raise_exception THEN ASSERT SQLERRM = 'Monthly limit reached', '101st refused: ' || SQLERRM; END;
  INSERT INTO rev_leads_private.workspace_limits(workspace_id, monthly_leads) VALUES (w, 150);
  PERFORM public.decide_rev_lead_finder_result(w, rid, 'keep');
  ASSERT (public.get_rev_lead_finder_allowance(w)->>'left')::int = 49, 'raised limit applies';
  ASSERT (SELECT count(*) FROM public.opportunities WHERE workspace_id=w AND metadata->>'found_via'='lead_finder') = 101, '101 opportunities';
END $$;

-- Add a lead by hand (a person or a business), list leads, move stages.
SELECT set_config('request.jwt.claims', json_build_object('sub',(SELECT id FROM lf_ids WHERE key='owner'),'role','authenticated')::text, true);
SET LOCAL ROLE authenticated;
DO $$
DECLARE w uuid := (SELECT id FROM lf_ids WHERE key='ws'); r jsonb; l jsonb;
BEGIN
  r := public.add_rev_lead(w, 'person', 'Sam Example', null, 'Sam@Example.invalid', null, 'Wants a quote');
  BEGIN PERFORM public.add_rev_lead(w, 'person', 'Sam Again', null, 'sam@example.invalid', null, null); RAISE EXCEPTION 'dup email';
  EXCEPTION WHEN raise_exception THEN ASSERT SQLERRM = 'Already in leads', 'same email refused: ' || SQLERRM; END;
  BEGIN PERFORM public.add_rev_lead(w, 'business', null, 'Slate People', null, '0113 496 0000', null); RAISE EXCEPTION 'opted-out business';
  EXCEPTION WHEN raise_exception THEN ASSERT SQLERRM = 'Opted out', 'opted-out business refused: ' || SQLERRM; END;
  BEGIN PERFORM public.add_rev_lead(w, 'business', null, 'New Biz', null, null, null); RAISE EXCEPTION 'no contact detail';
  EXCEPTION WHEN raise_exception THEN ASSERT SQLERRM = 'Email or phone needed', 'needs email or phone'; END;
  r := public.add_rev_lead(w, 'business', 'Ali', 'Example Plumbing', null, '+44 113 496 0001', null);
  l := public.list_rev_leads(w);
  ASSERT jsonb_array_length(l) = 103, 'leads listed: ' || jsonb_array_length(l);
  ASSERT EXISTS (SELECT 1 FROM jsonb_array_elements(l) x WHERE x->>'company' = 'Example Plumbing' AND x->>'kind' = 'business' AND x->>'source' = 'manual_lead'), 'business lead';
  ASSERT EXISTS (SELECT 1 FROM jsonb_array_elements(l) x WHERE x->>'kind' = 'person' AND x->>'email' = 'sam@example.invalid'), 'person lead';
  ASSERT EXISTS (SELECT 1 FROM jsonb_array_elements(l) x WHERE x->>'website' = 'https://fresh.example' AND (x->>'qualityScore')::int = 90), 'found lead keeps website and score';
  r := public.set_rev_lead_stage(w, (r->>'opportunityId')::uuid, 'contacted', null);
  ASSERT r->>'stage' = 'contacted' AND (r->>'nextActionAt')::timestamptz > now(), 'contacted with next step';
  r := public.set_rev_lead_stage(w, (r->>'opportunityId')::uuid, 'won', null);
  ASSERT r->>'nextActionAt' IS NULL, 'won clears next step';
  ASSERT jsonb_array_length(public.list_rev_leads(w)) = 102, 'won leaves the open list';
  BEGIN PERFORM public.set_rev_lead_stage(w, (r->>'opportunityId')::uuid, 'deleted', null); RAISE EXCEPTION 'bad stage';
  EXCEPTION WHEN raise_exception THEN ASSERT SQLERRM = 'Invalid stage', 'bad stage refused'; END;
END $$;
RESET ROLE;

-- Google Places: only the place ID (plus score) is stored; duplicates are still caught with the
-- live name/phone; Keep needs the business to type the name; per-business call allowance; fresh
-- details are logged and counted; results not kept vanish after 30 days.
DO $$
DECLARE w uuid := (SELECT id FROM lf_ids WHERE key='ws'); o uuid := (SELECT id FROM lf_ids WHERE key='owner');
  sid bigint; r jsonb; rid uuid; br jsonb := (SELECT brief_json FROM lf_brief); before_used int; today int;
BEGIN
  UPDATE rev_leads_private.searches SET searched_at = searched_at - interval '2 minutes' WHERE workspace_id = w;
  UPDATE rev_leads_private.workspace_limits SET daily_searches = 500 WHERE workspace_id = w;
  UPDATE rev_leads_private.provider_caps SET monthly_calls = 1000 WHERE source = 'google_places';
  before_used := (public.get_rev_lead_finder_allowance(w)->>'callsUsed')::int;
  ASSERT (public.get_rev_lead_finder_allowance(w)->>'callsLimit')::int = 180, '150 leads a month gives 180 Google calls';
  sid := public.begin_rev_lead_search(w, o, 'google_places', br, 5, 3);
  r := public.save_rev_lead_finder_results(sid, o, '[
    {"sourceRef":"gp:ChIJgoogleA1","companyName":"Google Roofs","companyStatus":"active","country":"US","phone":"+1 512 555 0300","website":"https://g.example","rating":4.8,"reviewCount":99,"address":"1 Main St","sourceUrl":"https://maps.google.com/?cid=1","qualityScore":85,"qualityReasons":["Phone listed"]},
    {"sourceRef":"gp:ChIJgoogleA2","companyName":"Phone Copy Roofs","companyStatus":"active","country":"US","phone":"0113 496 0999","sourceUrl":"https://maps.google.com/?cid=2","qualityScore":70,"qualityReasons":[]}
  ]'::jsonb, 3);
  ASSERT (r->>'added')::int = 1 AND (r->>'held')::int = 1, 'google save ' || r::text;
  ASSERT (SELECT company_name IS NULL AND phone IS NULL AND website IS NULL AND rating IS NULL AND review_count IS NULL AND address IS NULL
                 AND quality_score = 85 AND source_url = 'https://www.google.com/maps/place/?q=place_id:ChIJgoogleA1'
            FROM public.lead_finder_results WHERE source_ref = 'gp:ChIJgoogleA1'), 'google: only place id and score stored';
  ASSERT (SELECT hold_reason FROM public.lead_finder_results WHERE source_ref = 'gp:ChIJgoogleA2') = 'already_in_leads', 'live phone still catches duplicates';
  ASSERT (public.get_rev_lead_finder_allowance(w)->>'callsUsed')::int = before_used + 3, 'calls counted';
  BEGIN
    INSERT INTO public.lead_finder_results (workspace_id, source, source_ref, company_name, company_status, country, source_url, sector,
      search_location, quality_score, found_by_user_id) VALUES (w, 'google_places', 'gp:ChIJstored', 'Stored Name', 'active', 'US',
      'https://example.com', 'roofing', 'Austin, US', 10, o);
    RAISE EXCEPTION 'google name stored';
  EXCEPTION WHEN check_violation THEN NULL; END;
  rid := (SELECT id FROM public.lead_finder_results WHERE source_ref = 'gp:ChIJgoogleA1');
  BEGIN PERFORM public.decide_rev_lead_finder_result(w, rid, 'keep'); RAISE EXCEPTION 'google keep without name';
  EXCEPTION WHEN raise_exception THEN ASSERT SQLERRM = 'Business name needed', 'google keep needs typed name: ' || SQLERRM; END;
  BEGIN PERFORM public.decide_rev_lead_finder_result(w, rid, 'keep', '{"name":"Typed Roofs","email":"sam@example.invalid"}'); RAISE EXCEPTION 'dup email keep';
  EXCEPTION WHEN raise_exception THEN ASSERT SQLERRM = 'Already in leads', 'typed email checked for duplicates: ' || SQLERRM; END;
  UPDATE public.lead_finder_results SET status = 'new', hold_reason = null, matched_contact_id = null WHERE id = rid;
  r := public.decide_rev_lead_finder_result(w, rid, 'keep', '{"name":"Typed Roofs","phone":"+1 512 555 0400","email":"Boss@Typed.example","note":"Call Tue"}');
  ASSERT (SELECT name||'/'||phone||'/'||email FROM public.contacts WHERE id = (r->>'contactId')::uuid) = 'Typed Roofs/+1 512 555 0400/boss@typed.example', 'typed details saved';
  ASSERT (SELECT description FROM public.opportunities WHERE id = (r->>'opportunityId')::uuid) = 'Call Tue', 'note saved';
  ASSERT (SELECT metadata->>'source_ref' FROM public.opportunities WHERE id = (r->>'opportunityId')::uuid) = 'gp:ChIJgoogleA1', 'place id kept';
  -- Fresh details: one call per lead, logged, not counted as a search.
  today := (public.get_rev_lead_finder_allowance(w)->>'searchesToday')::int;
  r := public.begin_rev_lead_details(w, o, ARRAY[rid]);
  ASSERT r->'places'->0->>'placeId' = 'ChIJgoogleA1', 'details place id: ' || r::text;
  PERFORM public.finish_rev_lead_details((r->>'searchId')::bigint, o, 1);
  ASSERT (SELECT kind||'/'||status||'/'||provider_calls FROM rev_leads_private.searches WHERE id = (r->>'searchId')::bigint) = 'details/done/1', 'details logged';
  ASSERT (public.get_rev_lead_finder_allowance(w)->>'searchesToday')::int = today, 'details are not searches';
  ASSERT (public.get_rev_lead_finder_allowance(w)->>'callsUsed')::int = before_used + 4, 'details counted';
  BEGIN PERFORM public.begin_rev_lead_details(w, o, ARRAY[(SELECT id FROM public.lead_finder_results WHERE source_ref = 'sample:A1')]); RAISE EXCEPTION 'details non-google';
  EXCEPTION WHEN raise_exception THEN ASSERT SQLERRM = 'Lead not found', 'details only for google'; END;
  BEGIN PERFORM public.begin_rev_lead_details((SELECT id FROM lf_ids WHERE key='other_ws'), (SELECT id FROM lf_ids WHERE key='outsider'), ARRAY[rid]); RAISE EXCEPTION 'details other ws';
  EXCEPTION WHEN raise_exception THEN ASSERT SQLERRM IN ('Lead finder unavailable', 'Lead not found'), 'details isolated'; END;
  -- Monthly allowance per business.
  UPDATE rev_leads_private.workspace_limits SET monthly_calls = before_used + 5 WHERE workspace_id = w;
  BEGIN PERFORM public.begin_rev_lead_search(w, o, 'google_places', br, 10, 2); RAISE EXCEPTION 'allowance passed';
  EXCEPTION WHEN raise_exception THEN ASSERT SQLERRM = 'Monthly allowance reached', 'allowance holds: ' || SQLERRM; END;
  BEGIN PERFORM public.begin_rev_lead_details(w, o, ARRAY[rid, (SELECT id FROM public.lead_finder_results WHERE source_ref = 'gp:ChIJgoogleA2')]); RAISE EXCEPTION 'allowance details';
  EXCEPTION WHEN raise_exception THEN ASSERT SQLERRM = 'Monthly allowance reached', 'allowance holds for details'; END;
  sid := public.begin_rev_lead_search(w, o, 'sample', br, 5, 0);
  PERFORM public.fail_rev_lead_search(sid, o, 'test', 0);
  -- 30 days: results not kept disappear; kept ones (place id only) stay.
  UPDATE public.lead_finder_results SET found_at = now() - interval '31 days' WHERE workspace_id = w AND source = 'google_places';
END $$;
SET LOCAL ROLE authenticated;
DO $$
BEGIN
  ASSERT (SELECT count(*) FROM public.lead_finder_results WHERE source = 'google_places') = 1, 'expired hidden before purge';
END $$;
RESET ROLE;
DO $$
DECLARE w uuid := (SELECT id FROM lf_ids WHERE key='ws');
BEGIN
  ASSERT public.purge_rev_lead_finder_results() >= 1, 'purge deletes';
  ASSERT (SELECT array_agg(status) FROM public.lead_finder_results WHERE workspace_id = w AND source = 'google_places') = ARRAY['kept'], 'kept survives purge';
END $$;

SELECT 'rev lead finder checks passed' AS result;
ROLLBACK;
