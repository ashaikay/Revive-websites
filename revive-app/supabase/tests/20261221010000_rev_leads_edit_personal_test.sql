\set ON_ERROR_STOP on
-- Isolated local/CI regression only. All fixture writes are rolled back. Made-up data only.
-- Edit a kept lead (details, website, personal opening line) and the opening line reaches the email claim.
BEGIN;
CREATE TEMP TABLE ed_ids (key text PRIMARY KEY, id uuid NOT NULL) ON COMMIT DROP;
INSERT INTO ed_ids SELECT key, gen_random_uuid() FROM unnest(ARRAY['owner','ws']) key;
GRANT SELECT ON ed_ids TO authenticated;
INSERT INTO auth.users(id,instance_id,aud,role,email,encrypted_password,email_confirmed_at,created_at,updated_at)
SELECT id,'00000000-0000-0000-0000-000000000000'::uuid,'authenticated','authenticated','owner-ed@example.invalid','',now(),now(),now()
FROM ed_ids WHERE key = 'owner';
INSERT INTO public.workspaces(id,name,slug,created_by)
SELECT id,'Edit fixture','ed-'||left(gen_random_uuid()::text,8),(SELECT id FROM ed_ids WHERE key='owner') FROM ed_ids WHERE key='ws';
INSERT INTO public.workspace_members(workspace_id,user_id,role) VALUES ((SELECT id FROM ed_ids WHERE key='ws'),(SELECT id FROM ed_ids WHERE key='owner'),'owner');
SELECT set_config('request.jwt.claims', json_build_object('sub',(SELECT id FROM ed_ids WHERE key='owner'),'role','authenticated')::text, true);

DO $$
DECLARE w uuid := (SELECT id FROM ed_ids WHERE key='ws'); r jsonb; opp uuid; other uuid; x jsonb;
BEGIN
  r := public.add_rev_lead(w, 'business', null, 'Edit Test Ltd', null, '+44 113 496 0101', null);
  opp := (r->>'opportunityId')::uuid;
  other := (public.add_rev_lead(w, 'business', null, 'Other Co Ltd', 'taken@other.example', null, null)->>'opportunityId')::uuid;
  r := public.update_rev_lead(w, opp, 'Jo Smith', 'Edit Test Ltd', 'Info@EditTest.example ', '+44 113 496 0101', 'edittest.example', 'Ask for Jo', 'Loved your new website.');
  ASSERT r->>'status' = 'saved', 'saved';
  SELECT y INTO x FROM jsonb_array_elements(public.list_rev_leads(w)) y WHERE (y->>'opportunityId')::uuid = opp;
  ASSERT x->>'name' = 'Jo Smith' AND x->>'company' = 'Edit Test Ltd' AND x->>'email' = 'info@edittest.example', 'contact updated ' || x::text;
  ASSERT x->>'website' = 'https://edittest.example' AND x->>'opener' = 'Loved your new website.' AND x->>'note' = 'Ask for Jo', 'website, opener and note';
  -- Clearing the opening line removes it; other metadata stays.
  PERFORM public.set_rev_lead_company(w, opp, true);
  PERFORM public.update_rev_lead(w, opp, 'Jo Smith', 'Edit Test Ltd', 'info@edittest.example', '', '', '', '');
  SELECT y INTO x FROM jsonb_array_elements(public.list_rev_leads(w)) y WHERE (y->>'opportunityId')::uuid = opp;
  ASSERT x->>'opener' IS NULL AND x->>'website' IS NULL AND x->>'phone' IS NULL AND (x->>'isCompany')::boolean, 'cleared, company tick kept';
  BEGIN PERFORM public.update_rev_lead(w, opp, 'Jo', 'Edit Test Ltd', 'taken@other.example', null, null, null, null); RAISE EXCEPTION 'dupe';
  EXCEPTION WHEN raise_exception THEN ASSERT SQLERRM = 'Email already on another lead', 'no duplicate emails'; END;
  BEGIN PERFORM public.update_rev_lead(w, opp, 'Jo', 'Edit Test Ltd', null, null, null, null, null); RAISE EXCEPTION 'none';
  EXCEPTION WHEN raise_exception THEN ASSERT SQLERRM = 'Email or phone needed', 'needs a way to reach them'; END;
  BEGIN PERFORM public.update_rev_lead(w, opp, 'Jo', 'Edit Test Ltd', 'jo@x.example', null, 'javascript:alert(1)', null, null); RAISE EXCEPTION 'bad site';
  EXCEPTION WHEN raise_exception THEN ASSERT SQLERRM = 'Invalid lead', 'bad website refused'; END;
  BEGIN PERFORM public.update_rev_lead(gen_random_uuid(), opp, 'Jo', 'X', 'jo@x.example', null, null, null, null); RAISE EXCEPTION 'other ws';
  EXCEPTION WHEN raise_exception THEN ASSERT SQLERRM = 'Lead finder unavailable', 'other workspaces refused'; END;
  ASSERT (SELECT count(*) FROM public.audit_log WHERE workspace_id = w AND action = 'lead.updated') = 2, 'audited';
END $$;
SELECT 'edit ok' AS step;

-- The opening line reaches the email claim.
-- Any day of the week: the weekend and bank holiday pause has its own test.
CREATE OR REPLACE FUNCTION rev_email_private.is_quiet_day(tz text, at timestamptz DEFAULT now()) RETURNS boolean LANGUAGE sql STABLE SET search_path='' AS 'select false';
SELECT set_config('request.jwt.claims', '', true);
DO $$
DECLARE w uuid := (SELECT id FROM ed_ids WHERE key='ws'); o uuid := (SELECT id FROM ed_ids WHERE key='owner'); opp uuid; seq uuid; c uuid; out jsonb;
BEGIN
  SELECT id, contact_id INTO opp, c FROM public.opportunities WHERE workspace_id = w AND title LIKE 'Edit Test Ltd%';
  UPDATE public.opportunities SET metadata = metadata || '{"opener":"Loved your new website."}' WHERE id = opp;
  INSERT INTO public.email_sending_settings(workspace_id, enabled, daily_limit, send_from_hour, send_until_hour, sender_name, business_address)
  VALUES (w, true, 50, 0, 24, 'Test Sender', '1 Test St, Leeds')
  ON CONFLICT (workspace_id) DO UPDATE SET enabled = true, send_from_hour = 0, send_until_hour = 24, sender_name = 'Test Sender', business_address = '1 Test St, Leeds';
  INSERT INTO public.email_sequences(workspace_id, name, active, created_by_user_id) VALUES (w, 'Intro', true, o) RETURNING id INTO seq;
  INSERT INTO public.email_sequence_steps(workspace_id, sequence_id, position, delay_days, subject, body) VALUES (w, seq, 1, 0, 'hi', 'Hi {{first_name}}, {{opener}}');
  INSERT INTO public.email_sequence_enrolments(workspace_id, sequence_id, opportunity_id, contact_id, email, next_send_at, enrolled_by_user_id)
  VALUES (w, seq, opp, c, 'info@edittest.example', now() - interval '1 minute', o);
  out := public.claim_rev_email_sequence_sends(10, w);
  ASSERT jsonb_array_length(out) = 1 AND out->0->>'opener' = 'Loved your new website.', 'claim carries the opener ' || out::text;
END $$;
SELECT 'claim ok' AS step;
ROLLBACK;
