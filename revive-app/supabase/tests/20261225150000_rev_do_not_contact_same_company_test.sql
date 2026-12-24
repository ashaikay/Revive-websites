\set ON_ERROR_STOP on
-- Isolated local/CI regression only. All fixture writes are rolled back. Made-up data only.
-- A company that opted out and is added again under another name or email; and companies that only look alike.
BEGIN;
CREATE TEMP TABLE sco (key text PRIMARY KEY, id uuid NOT NULL) ON COMMIT DROP;
INSERT INTO sco SELECT key, gen_random_uuid() FROM unnest(ARRAY['owner','member','outsider','ws','ws2']) key;
GRANT SELECT ON sco TO authenticated;
INSERT INTO auth.users(id,instance_id,aud,role,email,encrypted_password,email_confirmed_at,created_at,updated_at)
SELECT id,'00000000-0000-0000-0000-000000000000'::uuid,'authenticated','authenticated',key||'-sco@example.invalid','',now(),now(),now() FROM sco WHERE key IN ('owner','member','outsider');
INSERT INTO public.workspaces(id,name,slug,created_by)
SELECT id,'SCO fixture','sco-'||left(gen_random_uuid()::text,8),(SELECT id FROM sco WHERE key=CASE sco.key WHEN 'ws' THEN 'owner' ELSE 'outsider' END) FROM sco WHERE key IN ('ws','ws2');
INSERT INTO public.workspace_members(workspace_id,user_id,role) VALUES
 ((SELECT id FROM sco WHERE key='ws'),(SELECT id FROM sco WHERE key='owner'),'owner'),
 ((SELECT id FROM sco WHERE key='ws'),(SELECT id FROM sco WHERE key='member'),'member'),
 ((SELECT id FROM sco WHERE key='ws2'),(SELECT id FROM sco WHERE key='outsider'),'owner');
INSERT INTO public.workspace_module_access(workspace_id,user_id,modules)
 VALUES ((SELECT id FROM sco WHERE key='ws'),(SELECT id FROM sco WHERE key='member'),'{growth}') ON CONFLICT DO NOTHING;

CREATE FUNCTION pg_temp.g(k text) RETURNS uuid LANGUAGE sql AS $$ SELECT id FROM sco WHERE key = k $$;
CREATE FUNCTION pg_temp.who(k text) RETURNS void LANGUAGE sql AS $$ SELECT set_config('request.jwt.claims', json_build_object('sub',pg_temp.g(k),'role','authenticated')::text, true) $$;
-- A contact with a lead, as an import or any other part of REV would add it.
CREATE FUNCTION pg_temp.add(k text, nm text, comp text, em text, ph text DEFAULT null, meta jsonb DEFAULT '{}', ws text DEFAULT 'ws') RETURNS void LANGUAGE plpgsql AS $$ DECLARE c uuid; o uuid; BEGIN
  INSERT INTO public.contacts(workspace_id, lifecycle, name, company, email, phone) VALUES (pg_temp.g(ws), 'lead', nm, comp, em, ph) RETURNING id INTO c;
  INSERT INTO public.opportunities(workspace_id, contact_id, title, opportunity_type, stage, source, attribution, created_by_type, metadata)
   VALUES (pg_temp.g(ws), c, nm, 'commercial_lead', 'new', 'manual_lead', 'owner_generated', 'user', meta || '{"is_company":true}') RETURNING id INTO o;
  INSERT INTO sco VALUES ('c' || k, c), ('o' || k, o);
END $$;
CREATE FUNCTION pg_temp.why(k text) RETURNS text LANGUAGE sql AS $$ SELECT coalesce((SELECT concat_ws(':', source, matched_on) FROM public.contact_suppressions WHERE contact_id = pg_temp.g('c' || k)), 'clear') $$;
CREATE FUNCTION pg_temp.enrol(k text) RETURNS jsonb LANGUAGE sql AS $$ SELECT public.enrol_rev_email_sequence(pg_temp.g('ws'), pg_temp.g('owner'), gen_random_uuid(), pg_temp.g('seq'), ARRAY[pg_temp.g('o' || k)]) $$;
CREATE FUNCTION pg_temp.seq(k text) RETURNS text LANGUAGE sql AS $$ SELECT status FROM public.email_sequence_enrolments WHERE contact_id = pg_temp.g('c' || k) ORDER BY enrolled_at DESC LIMIT 1 $$;
CREATE FUNCTION pg_temp.off(k text) RETURNS jsonb LANGUAGE sql AS $$ SELECT public.remove_rev_do_not_contact(pg_temp.g('ws'), pg_temp.g('c' || k)) $$;

DO $$ DECLARE w uuid := pg_temp.g('ws'); r jsonb; d text; BEGIN
  PERFORM pg_temp.who('owner');
  PERFORM public.save_rev_email_sending_settings(w, pg_temp.g('owner'), gen_random_uuid(), true, 200, 0::smallint, 24::smallint, 'Fixture', '1 High St', 0);
  UPDATE public.email_sending_settings SET sender_email = 'info@ours.example' WHERE workspace_id = w;
  INSERT INTO sco VALUES ('seq', (public.save_rev_email_sequence(w, pg_temp.g('owner'), gen_random_uuid(), null, 'Seq', true, '[{"delay_days":0,"subject":"a","body":"b"}]', 0)->>'sequence_id')::uuid);

  -- The company, and leads already in REV when it opts out.
  PERFORM pg_temp.add('src', 'Jo Hill', 'Hill & Sons Bakery Ltd', 'jo@hillbakery.example', '0113 496 0101', '{"company_number":"01234567","website":"https://www.hill-shop.example/about"}');
  PERFORM pg_temp.add('early', 'Kim', 'Kim Trading', 'kim@hillbakery.example'); PERFORM pg_temp.enrol('early');
  PERFORM pg_temp.add('other', 'Lee', 'Lee Foods Ltd', 'lee@leefoods.example'); PERFORM pg_temp.enrol('other');
  ASSERT pg_temp.why('early') = 'clear' AND pg_temp.seq('early') = 'active', 'nobody is blocked before an opt-out';
  PERFORM public.add_rev_do_not_contact(w, pg_temp.g('osrc'));
  ASSERT pg_temp.why('src') = 'button' AND pg_temp.why('early') = 'match:domain' AND pg_temp.seq('early') = 'unsubscribed', 'a colleague already on emails is stopped';
  ASSERT (SELECT stage FROM public.opportunities WHERE id = pg_temp.g('oearly')) = 'new', 'their lead is not closed for them';
  ASSERT pg_temp.why('other') = 'clear' AND pg_temp.seq('other') = 'active', 'an unrelated company carries on';

  -- Added again in every way we know.
  PERFORM pg_temp.add('email', 'Someone', 'Brand New Name', 'JO@hillbakery.example');            ASSERT pg_temp.why('email') = 'button', 'same address = same opt-out';
  PERFORM pg_temp.add('name', 'Pat', 'HILL AND SONS BAKERY LIMITED', 'pat@gmail.com');           ASSERT pg_temp.why('name') = 'match:name', 'same name, new email';
  PERFORM pg_temp.add('person', 'Hill & Sons Bakery', null, 'hill@outlook.com');                 ASSERT pg_temp.why('person') = 'match:name', 'added as a person';
  PERFORM pg_temp.add('phone', 'Pat', 'HSB Group', 'hsb@gmail.com', '+44 113 4960101');          ASSERT pg_temp.why('phone') = 'match:phone', 'same phone';
  PERFORM pg_temp.add('site', 'Pat', 'Hill Online', 'hello@gmail.com', null, '{"website":"http://hill-shop.example"}'); ASSERT pg_temp.why('site') = 'match:domain', 'same website';
  PERFORM pg_temp.add('num', 'Pat', 'Renamed Foods Ltd', 'x@renamed.example', null, '{"company_number":"01234567"}');   ASSERT pg_temp.why('num') = 'match:number', 'same company number';
  r := public.add_rev_lead(w, 'person', 'Hill and Sons Bakery', null, 'hs@icloud.com', null, null);
  ASSERT EXISTS (SELECT 1 FROM public.contact_suppressions WHERE contact_id = (r->>'contactId')::uuid AND matched_on = 'name'), 'the + Add form is covered';
  PERFORM pg_temp.enrol('name'); ASSERT pg_temp.seq('name') IS NULL, 'cannot be put on emails';
  ASSERT (SELECT reason FROM rev_email_private.campaign_people(w, '{"groups":["leads"],"stages":[],"skip_in_sequence":true}') WHERE email = 'pat@gmail.com') = 'suppressed', 'left out of campaigns';

  -- Only look alike.
  PERFORM pg_temp.add('l1', 'Pat', 'Hill Bakery', 'pat@hillbakery2.example');                    ASSERT pg_temp.why('l1') = 'clear', 'a similar name is not the same';
  PERFORM pg_temp.add('l2', 'Pat', 'Hill & Sons Bakery Ltd', 'pat@hs-leeds.example', null, '{"company_number":"07654321"}');
  ASSERT pg_temp.why('l2') = 'clear', 'same name, different company number';
  PERFORM pg_temp.add('g1', 'Ann', 'Ann Cakes Ltd', 'anncakes@gmail.com', '0113 496 0999', '{"website":"https://facebook.com/anncakes"}'); PERFORM public.add_rev_do_not_contact(w, pg_temp.g('og1'));
  PERFORM pg_temp.add('g2', 'Bob', 'Bob Pies Ltd', 'bobpies@gmail.com', '0113 496 0998', '{"website":"https://facebook.com/bobpies"}'); ASSERT pg_temp.why('g2') = 'clear', 'Gmail and Facebook are shared';
  PERFORM pg_temp.add('n1', 'Ward', 'Ward One', 'ward1@nhs.net'); PERFORM public.add_rev_do_not_contact(w, pg_temp.g('on1'));
  PERFORM pg_temp.add('n2', 'Ward', 'Clinic Two', 'clinic@nhs.net');                             ASSERT pg_temp.why('n2') = 'clear', 'nhs.net is shared; a first name is not a company';
  PERFORM pg_temp.add('b1', 'Shop', 'Bakery', 'one@one.example'); PERFORM public.add_rev_do_not_contact(w, pg_temp.g('ob1'));
  PERFORM pg_temp.add('b2', 'Shop', 'The Bakery Ltd', 'two@two.example');                        ASSERT pg_temp.why('b2') = 'clear', 'an everyday name is not enough';
  PERFORM pg_temp.add('w2', 'Pat', 'Hill & Sons Bakery Ltd', 'jo@hillbakery.example', null, '{}', 'ws2'); ASSERT pg_temp.why('w2') = 'clear', 'other businesses are never touched';
  FOREACH d IN ARRAY ARRAY['gmail.com','nhs.net','btinternet.com','sites.google.com','m.facebook.com','acme.wixsite.com','gov.uk','localhost',''] LOOP ASSERT rev_email_private.is_shared_domain(d), d; END LOOP;
  FOREACH d IN ARRAY ARRAY['leeds.gov.uk','leedsth.nhs.uk','netflix.com','acme.co.uk','skybakery.com','mygmail.com'] LOOP ASSERT NOT rev_email_private.is_shared_domain(d), d; END LOOP;

  -- No chains: a match does not block its own colleagues.
  PERFORM pg_temp.add('chain', 'Zed', 'Zed Ltd', 'zed@renamed.example'); ASSERT pg_temp.why('chain') = 'clear', 'no chain';

  -- Editing. New details join in; the old ones still count.
  UPDATE public.contacts SET email = 'new@hill-new.example', company = 'Hill New Ltd' WHERE id = pg_temp.g('csrc');
  PERFORM pg_temp.add('old', 'Q', 'Q Co', 'q@hillbakery.example'); ASSERT pg_temp.why('old') = 'match:domain', 'old address remembered';
  PERFORM pg_temp.add('new', 'R', 'R Co', 'r@hill-new.example');   ASSERT pg_temp.why('new') = 'match:domain', 'new address remembered';
  UPDATE public.contacts SET phone = '0113 496 0101' WHERE id = pg_temp.g('cother');
  ASSERT pg_temp.why('other') = 'match:phone' AND pg_temp.seq('other') = 'unsubscribed', 'an edit is checked';
  UPDATE public.contacts SET phone = '0113 496 0555' WHERE id = pg_temp.g('cother'); ASSERT pg_temp.why('other') = 'clear', 'a typing slip put right';
  UPDATE public.opportunities SET metadata = metadata || '{"website":"hill-shop.example"}' WHERE id = pg_temp.g('oother'); ASSERT pg_temp.why('other') = 'match:domain', 'a website added later';
  UPDATE public.opportunities SET metadata = metadata - 'website' WHERE id = pg_temp.g('oother');

  -- The reason, on the list and on the lead.
  SELECT x INTO r FROM jsonb_array_elements(public.list_rev_do_not_contact(w)) x WHERE x->>'contactId' = pg_temp.g('cphone')::text;
  ASSERT r->>'source' = 'match' AND r->'match' = '{"on":"phone","name":"Hill New Ltd","email":"new@hill-new.example"}', 'list says why ' || r::text;
  SELECT x INTO r FROM jsonb_array_elements(public.list_rev_leads(w)) x WHERE x->>'opportunityId' = pg_temp.g('ophone')::text;
  ASSERT r->'blocked'->'match'->>'on' = 'phone', 'the lead says why';
  ASSERT (SELECT x->'blocked' FROM jsonb_array_elements(public.list_rev_leads(w)) x WHERE x->>'opportunityId' = pg_temp.g('ol1')::text) = 'null', 'a clear lead says nothing';

  -- "Different company" is remembered, only for that pair.
  PERFORM pg_temp.off('phone'); ASSERT pg_temp.why('phone') = 'clear', 'taken off';
  UPDATE public.contacts SET name = 'Pat P', phone = '0113 4960101' WHERE id = pg_temp.g('cphone'); ASSERT pg_temp.why('phone') = 'clear', 'and stays off after an edit';
  UPDATE public.contacts SET email = 'x@one.example' WHERE id = pg_temp.g('cphone'); ASSERT pg_temp.why('phone') = 'match:domain', 'but another opted-out company still counts';
  UPDATE public.contacts SET email = 'new@hill-new.example' WHERE id = pg_temp.g('cphone'); ASSERT pg_temp.why('phone') = 'button', 'and the opted-out address itself always counts';

  -- Their own "no thanks" replaces a match and is theirs from then on.
  PERFORM rev_email_private.opt_out(w, pg_temp.g('cnum'), 'link', null); ASSERT pg_temp.why('num') = 'link' AND pg_temp.why('chain') = 'match:domain', 'own opt-out';
  BEGIN PERFORM pg_temp.off('num'); RAISE EXCEPTION 'allowed'; EXCEPTION WHEN raise_exception THEN ASSERT sqlerrm = 'They opted out', sqlerrm; END;

  -- Taking off the original frees what it caused, except where another opted-out company still covers it.
  UPDATE public.contacts SET email = 'x@renamed.example' WHERE id = pg_temp.g('csite');
  r := pg_temp.off('src');
  ASSERT pg_temp.why('early') = 'clear' AND pg_temp.why('name') = 'clear' AND pg_temp.why('old') = 'clear', 'matches freed';
  ASSERT pg_temp.why('site') = 'link', 'still covered by the other opt-out';
  ASSERT pg_temp.why('src') = 'match:number' AND (r->>'stillBlocked')::boolean, 'same company number as one that unsubscribed, and it says so';
  ASSERT (SELECT stage FROM public.opportunities WHERE id = pg_temp.g('osrc')) = 'contacted', 'lead reopened';

  -- A dead address blocks only itself, and clearing it checks the rest.
  PERFORM pg_temp.add('dead', 'D', 'Dead Post Ltd', 'info@deadpost.example');
  INSERT INTO public.contact_suppressions(workspace_id, contact_id, reason, source) VALUES (w, pg_temp.g('cdead'), 'bounced', 'bounce');
  PERFORM pg_temp.add('dead2', 'D', 'Dead Post Ltd', 'real@deadpost.example'); ASSERT pg_temp.why('dead2') = 'clear', 'a bounce is not an opt-out';
  UPDATE public.contacts SET email = 'd@one.example' WHERE id = pg_temp.g('cdead'); ASSERT pg_temp.why('dead') = 'match:domain', 'corrected to an opted-out company';

  -- Only an owner or admin decides.
  PERFORM pg_temp.who('member');
  BEGIN PERFORM pg_temp.off('dead'); RAISE EXCEPTION 'allowed'; EXCEPTION WHEN raise_exception THEN ASSERT sqlerrm = 'Owner or admin required', sqlerrm; END;
END $$;
SET LOCAL ROLE authenticated;
DO $$ BEGIN PERFORM 1 FROM rev_email_private.opt_out_keys; RAISE EXCEPTION 'allowed'; EXCEPTION WHEN insufficient_privilege THEN NULL; END $$;
-- A signed-in member adding a contact directly still gets the check.
INSERT INTO public.contacts(workspace_id, lifecycle, name, company, email) VALUES (pg_temp.g('ws'), 'lead', 'Direct', 'Direct Ltd', 'zz@one.example');
RESET ROLE;
DO $$ BEGIN ASSERT (SELECT matched_on FROM public.contact_suppressions s JOIN public.contacts c ON c.id = s.contact_id WHERE c.email = 'zz@one.example') = 'domain', 'direct insert'; END $$;
SELECT 'same company ok' AS step;
ROLLBACK;
