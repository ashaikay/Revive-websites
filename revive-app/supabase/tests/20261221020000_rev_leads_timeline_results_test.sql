\set ON_ERROR_STOP on
-- Isolated local/CI regression only. All fixture writes are rolled back. Made-up data only.
-- Lead timeline and monthly results: right events, right counts, other workspaces refused.
BEGIN;
CREATE TEMP TABLE tl_ids (key text PRIMARY KEY, id uuid NOT NULL) ON COMMIT DROP;
INSERT INTO tl_ids SELECT key, gen_random_uuid() FROM unnest(ARRAY['owner','ws','member']) key;
GRANT SELECT ON tl_ids TO authenticated;
INSERT INTO auth.users(id,instance_id,aud,role,email,encrypted_password,email_confirmed_at,created_at,updated_at)
SELECT id,'00000000-0000-0000-0000-000000000000'::uuid,'authenticated','authenticated',key||'-tl@example.invalid','',now(),now(),now()
FROM tl_ids WHERE key IN ('owner','member');
INSERT INTO public.workspaces(id,name,slug,created_by)
SELECT id,'Timeline fixture','tl-'||left(gen_random_uuid()::text,8),(SELECT id FROM tl_ids WHERE key='owner') FROM tl_ids WHERE key='ws';
INSERT INTO public.workspace_members(workspace_id,user_id,role) VALUES
 ((SELECT id FROM tl_ids WHERE key='ws'),(SELECT id FROM tl_ids WHERE key='owner'),'owner'),
 ((SELECT id FROM tl_ids WHERE key='ws'),(SELECT id FROM tl_ids WHERE key='member'),'member');
SELECT set_config('request.jwt.claims', json_build_object('sub',(SELECT id FROM tl_ids WHERE key='owner'),'role','authenticated')::text, true);

DO $$
DECLARE w uuid := (SELECT id FROM tl_ids WHERE key='ws'); o uuid := (SELECT id FROM tl_ids WHERE key='owner');
  opp uuid; opp2 uuid; c uuid; seq uuid; en uuid; t jsonb; r jsonb; kinds text[];
BEGIN
  opp := (public.add_rev_lead(w, 'business', 'Jo Smith', 'Timeline Ltd', 'jo@timeline.example', '+44 113 496 0102', null)->>'opportunityId')::uuid;
  opp2 := (public.add_rev_lead(w, 'business', null, 'Second Ltd', null, '+44 113 496 0103', null)->>'opportunityId')::uuid;
  PERFORM public.log_rev_lead_outcome(w, opp, 'no_answer');
  PERFORM public.log_rev_lead_outcome(w, opp, 'interested', null, 'Wants a demo');
  PERFORM public.log_rev_lead_outcome(w, opp2, 'not_for_us');
  PERFORM public.update_rev_lead(w, opp, 'Jo Smith', 'Timeline Ltd', 'jo@timeline.example', '+44 113 496 0102', null, 'Call after 2', null);
  SELECT contact_id INTO c FROM public.opportunities WHERE id = opp;
  INSERT INTO public.email_sequences(workspace_id, name, active, created_by_user_id) VALUES (w, 'Intro', true, o) RETURNING id INTO seq;
  INSERT INTO public.email_sequence_enrolments(workspace_id, sequence_id, opportunity_id, contact_id, email, next_send_at, enrolled_by_user_id)
  VALUES (w, seq, opp, c, 'jo@timeline.example', now(), o) RETURNING id INTO en;
  INSERT INTO public.email_sequence_sends(workspace_id, enrolment_id, position, status, subject, finished_at) VALUES (w, en, 1, 'sent', 'Quick question', now());
  UPDATE public.email_sequence_enrolments SET status = 'replied', ended_at = now(), next_send_at = null WHERE id = en;

  t := public.get_rev_lead_timeline(w, opp);
  SELECT array_agg(DISTINCT e->>'kind') INTO kinds FROM jsonb_array_elements(t) e;
  ASSERT kinds @> ARRAY['added','call','edited','emails_started','email_sent','emails_ended'], 'all kinds ' || t::text;
  ASSERT (SELECT count(*) FROM jsonb_array_elements(t) e WHERE e->>'kind' = 'call') = 2, 'two calls';
  ASSERT EXISTS (SELECT 1 FROM jsonb_array_elements(t) e WHERE e->>'kind' = 'call' AND e->>'note' = 'Wants a demo' AND e->>'by' = 'owner-tl@example.invalid'), 'note and who';
  ASSERT EXISTS (SELECT 1 FROM jsonb_array_elements(t) e WHERE e->>'kind' = 'emails_ended' AND e->>'status' = 'replied' AND e->>'sequence' = 'Intro'), 'reply shown';
  ASSERT NOT EXISTS (SELECT 1 FROM jsonb_array_elements(t) WITH ORDINALITY a(e, n) JOIN jsonb_array_elements(t) WITH ORDINALITY b(e, n) ON b.n = a.n + 1
    WHERE (b.e->>'at')::timestamptz > (a.e->>'at')::timestamptz), 'newest first';
  ASSERT EXISTS (SELECT 1 FROM jsonb_array_elements(public.get_rev_lead_timeline(w, opp2)) e WHERE e->>'kind' = 'lost'), 'lost shown';

  r := public.get_rev_lead_results(w);
  ASSERT (r->'current'->>'added')::int = 2 AND (r->'current'->>'calls')::int = 3 AND (r->'current'->>'interested')::int = 1, 'calls ' || r::text;
  ASSERT (r->'current'->>'emailsSent')::int = 1 AND (r->'current'->>'replies')::int = 1 AND (r->'current'->>'lost')::int = 1 AND (r->'current'->>'won')::int = 0, 'emails ' || r::text;
  ASSERT (r->'previous'->>'added')::int = 0, 'last month empty';

  BEGIN PERFORM public.get_rev_lead_timeline(gen_random_uuid(), opp); RAISE EXCEPTION 'other ws';
  EXCEPTION WHEN raise_exception THEN ASSERT SQLERRM = 'Lead finder unavailable', 'other workspace refused'; END;
  BEGIN PERFORM public.get_rev_lead_timeline(w, gen_random_uuid()); RAISE EXCEPTION 'missing';
  EXCEPTION WHEN raise_exception THEN ASSERT SQLERRM = 'Lead not found', 'unknown lead'; END;
END $$;

-- A plain member (not owner/admin) can't read either.
SELECT set_config('request.jwt.claims', json_build_object('sub',(SELECT id FROM tl_ids WHERE key='member'),'role','authenticated')::text, true);
DO $$
BEGIN
  BEGIN PERFORM public.get_rev_lead_results((SELECT id FROM tl_ids WHERE key='ws')); RAISE EXCEPTION 'member';
  EXCEPTION WHEN raise_exception THEN ASSERT SQLERRM = 'Lead finder unavailable', 'member refused'; END;
END $$;
SELECT 'timeline and results ok' AS step;
ROLLBACK;
