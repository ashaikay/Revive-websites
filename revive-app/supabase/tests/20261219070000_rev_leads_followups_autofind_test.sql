\set ON_ERROR_STOP on
-- Isolated local/CI regression only. All fixture writes are rolled back. Made-up data only.
-- Call outcomes set the next follow-up and stage; history is kept; Customers lists won leads;
-- weekly auto-find claims each business once a day.
BEGIN;
CREATE TEMP TABLE af_ids (key text PRIMARY KEY, id uuid NOT NULL) ON COMMIT DROP;
INSERT INTO af_ids SELECT key, gen_random_uuid() FROM unnest(ARRAY['owner','member','ws']) key;
GRANT SELECT ON af_ids TO authenticated;
INSERT INTO auth.users(id,instance_id,aud,role,email,encrypted_password,email_confirmed_at,created_at,updated_at)
SELECT id,'00000000-0000-0000-0000-000000000000'::uuid,'authenticated','authenticated',key||'-af@example.invalid','',now(),now(),now()
FROM af_ids WHERE key IN ('owner','member');
INSERT INTO public.workspaces(id,name,slug,created_by)
SELECT id,'Autofind fixture','af-'||left(gen_random_uuid()::text,8),(SELECT id FROM af_ids WHERE key='owner') FROM af_ids WHERE key='ws';
INSERT INTO public.workspace_members(workspace_id,user_id,role) VALUES
 ((SELECT id FROM af_ids WHERE key='ws'),(SELECT id FROM af_ids WHERE key='owner'),'owner'),
 ((SELECT id FROM af_ids WHERE key='ws'),(SELECT id FROM af_ids WHERE key='member'),'member');
SELECT set_config('request.jwt.claims', json_build_object('sub',(SELECT id FROM af_ids WHERE key='owner'),'role','authenticated')::text, true);

DO $$
DECLARE w uuid := (SELECT id FROM af_ids WHERE key='ws'); o uuid := (SELECT id FROM af_ids WHERE key='owner');
  r jsonb; opp uuid; today date := (now() at time zone 'Europe/London')::date; i int; jobs jsonb;
BEGIN
  r := public.add_rev_lead(w, 'business', 'Ann', 'Example Bakery', null, '+44 113 496 0100', null);
  opp := (r->>'opportunityId')::uuid;
  r := public.log_rev_lead_outcome(w, opp, 'no_answer');
  ASSERT r->>'stage' = 'contacted' AND (r->>'nextActionAt')::timestamptz = ((today + 2) + time '09:00') at time zone 'Europe/London', 'no answer: 2 days ' || r::text;
  FOR i IN 1..3 LOOP r := public.log_rev_lead_outcome(w, opp, 'no_answer'); END LOOP;
  ASSERT (r->>'attempts')::int = 4 AND (r->>'nextActionAt')::timestamptz = ((today + 7) + time '09:00') at time zone 'Europe/London', 'after 4 tries: a week';
  r := public.log_rev_lead_outcome(w, opp, 'call_back', today + 5, 'Ask for Ann');
  ASSERT (r->>'nextActionAt')::timestamptz = ((today + 5) + time '09:00') at time zone 'Europe/London' AND (r->>'attempts')::int = 0, 'call back on the day';
  BEGIN PERFORM public.log_rev_lead_outcome(w, opp, 'call_back', today - 1); RAISE EXCEPTION 'past date';
  EXCEPTION WHEN raise_exception THEN ASSERT SQLERRM = 'Invalid date', 'no past call-backs'; END;
  BEGIN PERFORM public.log_rev_lead_outcome(w, opp, 'shouted'); RAISE EXCEPTION 'bad outcome';
  EXCEPTION WHEN raise_exception THEN ASSERT SQLERRM = 'Invalid outcome', 'bad outcome refused'; END;
  ASSERT (SELECT jsonb_array_length(metadata->'outcomes') FROM public.opportunities WHERE id = opp) = 5, 'history kept';
  ASSERT (SELECT metadata->'outcomes'->0->>'note' FROM public.opportunities WHERE id = opp) = 'Ask for Ann', 'newest first with note';
  ASSERT (SELECT x->>'lastOutcome' FROM jsonb_array_elements(public.list_rev_leads(w)) x WHERE (x->>'opportunityId')::uuid = opp) = 'call_back', 'list shows last outcome';
  FOR i IN 1..20 LOOP PERFORM public.log_rev_lead_outcome(w, opp, 'interested'); END LOOP;
  ASSERT (SELECT jsonb_array_length(metadata->'outcomes') FROM public.opportunities WHERE id = opp) = 20, 'history capped at 20';
  -- Won = customer.
  PERFORM public.set_rev_lead_stage(w, opp, 'won', null);
  ASSERT jsonb_array_length(public.list_rev_leads(w)) = 0 AND jsonb_array_length(public.list_rev_leads(w, 'won')) = 1, 'won moves to customers';
  BEGIN PERFORM public.log_rev_lead_outcome(w, opp, 'no_answer'); RAISE EXCEPTION 'outcome on won';
  EXCEPTION WHEN raise_exception THEN ASSERT SQLERRM = 'Lead not found', 'won leads take no outcomes'; END;
  r := public.add_rev_lead(w, 'person', 'Bo', null, 'bo@example.invalid', null, null);
  r := public.log_rev_lead_outcome(w, (r->>'opportunityId')::uuid, 'not_for_us');
  ASSERT r->>'stage' = 'lost' AND r->>'nextActionAt' IS NULL, 'not for us closes it';
  -- Limited company tick (for email sequences).
  r := public.add_rev_lead(w, 'business', null, 'Tick Test Ltd', 'hello@tick.example', null, null);
  ASSERT (public.set_rev_lead_company(w, (r->>'opportunityId')::uuid, true)->>'isCompany')::boolean, 'ticked';
  ASSERT (SELECT (x->>'isCompany')::boolean FROM jsonb_array_elements(public.list_rev_leads(w)) x WHERE x->>'opportunityId' = r->>'opportunityId'), 'listed as company';
  ASSERT NOT (public.set_rev_lead_company(w, (r->>'opportunityId')::uuid, false)->>'isCompany')::boolean, 'unticked';

END $$;
SELECT 'followups ok' AS step;

-- Auto-find.
DO $$
DECLARE w uuid := (SELECT id FROM af_ids WHERE key='ws'); jobs jsonb; today date := (now() at time zone 'Europe/London')::date;
BEGIN
  BEGIN PERFORM public.set_rev_lead_autofind(w, true, extract(isodow from today)::int, 10); RAISE EXCEPTION 'no brief';
  EXCEPTION WHEN raise_exception THEN ASSERT SQLERRM = 'Brief needed', 'needs a brief'; END;
  PERFORM public.save_rev_lead_brief(w, '{"buyer":"business","sector":"roofing","keywords":"","country":"GB","area":"Leeds","radiusKm":10,"mustHave":[],"exclude":"","minScore":0}');
  PERFORM public.set_rev_lead_autofind(w, true, extract(isodow from today)::int, 10);
  BEGIN PERFORM public.set_rev_lead_autofind(w, true, 8, 10); RAISE EXCEPTION 'bad day';
  EXCEPTION WHEN raise_exception THEN ASSERT SQLERRM = 'Invalid setting', 'bad day refused'; END;
  jobs := public.claim_rev_lead_autofind(20);
  ASSERT EXISTS (SELECT 1 FROM jsonb_array_elements(jobs) j WHERE (j->>'workspaceId')::uuid = w AND (j->>'count')::int = 10 AND j->'brief'->>'area' = 'Leeds'), 'due today: ' || jobs::text;
  ASSERT NOT EXISTS (SELECT 1 FROM jsonb_array_elements(public.claim_rev_lead_autofind(20)) j WHERE (j->>'workspaceId')::uuid = w), 'claimed once a day';
  PERFORM public.finish_rev_lead_autofind(w, 'done', 8);
  ASSERT (SELECT last_status||'/'||last_added FROM public.lead_autofind WHERE workspace_id = w) = 'done/8', 'outcome recorded';
  UPDATE public.lead_autofind SET last_run_on = null, weekday = 1 + (extract(isodow from today)::int % 7) WHERE workspace_id = w;
  ASSERT NOT EXISTS (SELECT 1 FROM jsonb_array_elements(public.claim_rev_lead_autofind(20)) j WHERE (j->>'workspaceId')::uuid = w), 'other day not due';
  UPDATE public.lead_autofind SET weekday = extract(isodow from today)::int, enabled = false WHERE workspace_id = w;
  ASSERT NOT EXISTS (SELECT 1 FROM jsonb_array_elements(public.claim_rev_lead_autofind(20)) j WHERE (j->>'workspaceId')::uuid = w), 'off not due';
END $$;
SET LOCAL ROLE authenticated;
DO $$
BEGIN
  BEGIN PERFORM public.claim_rev_lead_autofind(20); RAISE EXCEPTION 'user claimed';
  EXCEPTION WHEN insufficient_privilege THEN NULL; END;
END $$;
SELECT set_config('request.jwt.claims', json_build_object('sub',(SELECT id FROM af_ids WHERE key='member'),'role','authenticated')::text, true);
DO $$
BEGIN
  BEGIN PERFORM public.set_rev_lead_autofind((SELECT id FROM af_ids WHERE key='ws'), false, 1, 10); RAISE EXCEPTION 'member set';
  EXCEPTION WHEN raise_exception THEN ASSERT SQLERRM = 'Lead finder unavailable', 'member cannot set auto-find'; END;
  ASSERT (SELECT count(*) FROM public.lead_autofind) = 0, 'member cannot read auto-find';
END $$;
RESET ROLE;
SELECT 'rev leads followups and autofind checks passed' AS result;
ROLLBACK;
