\set ON_ERROR_STOP on
-- Isolated local/CI regression only. Everything is rolled back. Made-up data only.
-- Taster = one town, Starter = one country, Pro and Suite = 5 countries + weekly search, no plan = everything.
BEGIN;
CREATE TEMP TABLE pl (key text PRIMARY KEY, id uuid NOT NULL DEFAULT gen_random_uuid()) ON COMMIT DROP;
INSERT INTO pl(key) SELECT unnest(ARRAY['owner','taster','starter','pro','suite','none']);
INSERT INTO auth.users(id,instance_id,aud,role,email,encrypted_password,email_confirmed_at,created_at,updated_at)
SELECT id,'00000000-0000-0000-0000-000000000000'::uuid,'authenticated','authenticated','owner-pl@example.invalid','',now(),now(),now() FROM pl WHERE key='owner';
INSERT INTO public.workspaces(id,name,slug,created_by) SELECT id,'Plan '||key,'pl-'||left(id::text,8),(SELECT id FROM pl WHERE key='owner') FROM pl WHERE key<>'owner';
INSERT INTO public.workspace_members(workspace_id,user_id,role) SELECT id,(SELECT id FROM pl WHERE key='owner'),'owner' FROM pl WHERE key<>'owner';
SELECT set_config('request.jwt.claims', json_build_object('sub',(SELECT id FROM pl WHERE key='owner'),'role','authenticated')::text, true);

-- One search that finds something (or not). Returns 'ok' or the refusal.
CREATE FUNCTION pg_temp.go(plan text, country text, area text, radius int, hits int DEFAULT 5) RETURNS text LANGUAGE plpgsql AS $$
DECLARE s bigint;
BEGIN
  s := public.begin_rev_lead_search((SELECT id FROM pl WHERE key=plan),(SELECT id FROM pl WHERE key='owner'),'sample',
    jsonb_build_object('country',country,'area',area,'radiusKm',radius,'sector','roofing'),5,0);
  -- Moved back an hour, so the test does not trip the 5-a-minute limit.
  UPDATE rev_leads_private.searches SET status='done', found=hits, added=hits, finished_at=now(), searched_at=greatest(now()-interval '1 hour', rev_leads_private.month_start()) WHERE id=s;
  RETURN 'ok';
EXCEPTION WHEN raise_exception THEN RETURN sqlerrm;
END $$;

DO $$
DECLARE o uuid := (SELECT id FROM pl WHERE key='owner'); w uuid; r jsonb; k text; jobs jsonb; today int := extract(isodow from (now() at time zone 'Europe/London'))::int;
BEGIN
  PERFORM rev_leads_private.apply_plan((SELECT id FROM pl WHERE key='taster'), ARRAY['lead_taster','web_starter']);
  PERFORM rev_leads_private.apply_plan((SELECT id FROM pl WHERE key='starter'), ARRAY['lead_generation','team']);
  PERFORM rev_leads_private.apply_plan((SELECT id FROM pl WHERE key='pro'), ARRAY['lead_pro']);
  PERFORM rev_leads_private.apply_plan((SELECT id FROM pl WHERE key='suite'), ARRAY['suite']);
  PERFORM rev_leads_private.apply_plan((SELECT id FROM pl WHERE key='none'), ARRAY['scheduling']);
  ASSERT NOT EXISTS (SELECT 1 FROM rev_leads_private.workspace_limits WHERE workspace_id=(SELECT id FROM pl WHERE key='none')), 'no lead plan: no row';

  -- Taster
  ASSERT pg_temp.go('taster','GB','',0) = 'Plan covers one town', 'taster: no whole country';
  ASSERT pg_temp.go('taster','GB','Walsall',50) = 'Plan covers one town', 'taster: 25 km at most';
  ASSERT pg_temp.go('taster','GB','Wallsal',10,0) = 'ok', 'taster: a town that finds nothing';
  ASSERT pg_temp.go('taster','GB','Walsall',10) = 'ok', 'taster: does not use up the plan';
  ASSERT pg_temp.go('taster','GB','  walsall, UK ',25) = 'ok', 'taster: same town, other spelling';
  ASSERT pg_temp.go('taster','GB','Dudley',10) = 'Plan town used', 'taster: second town refused';
  ASSERT pg_temp.go('taster','US','Walsall',10) = 'Plan town used', 'taster: same name abroad refused';
  -- Next month is a fresh start.
  UPDATE rev_leads_private.searches SET searched_at = rev_leads_private.month_start() - interval '1 day' WHERE workspace_id=(SELECT id FROM pl WHERE key='taster');
  ASSERT pg_temp.go('taster','GB','Dudley',10) = 'ok', 'taster: new month, new town';

  -- Starter
  ASSERT pg_temp.go('starter','GB','',0) = 'ok' AND pg_temp.go('starter','GB','Leeds',10) = 'ok' AND pg_temp.go('starter','GB','York',100) = 'ok', 'starter: anywhere in one country';
  ASSERT pg_temp.go('starter','IE','',0) = 'Plan countries used', 'starter: second country refused';

  -- Pro and Suite: 5 countries, not 6. No plan: the app limit of 5 a month is also the default.
  FOREACH k IN ARRAY ARRAY['pro','suite'] LOOP
    ASSERT (SELECT bool_and(pg_temp.go(k,c,'',0) = 'ok') FROM unnest(ARRAY['GB','IE','US','CA','AU']) c), k||': five countries';
    ASSERT pg_temp.go(k,'NZ','',0) = 'Plan countries used', k||': sixth refused';
    ASSERT pg_temp.go(k,'US','Austin',10) = 'ok', k||': back to one already used';
  END LOOP;

  -- Weekly search
  FOREACH k IN ARRAY ARRAY['taster','starter','pro','suite','none'] LOOP
    w := (SELECT id FROM pl WHERE key=k);
    PERFORM public.save_rev_lead_brief(w, '{"sector":"roofing"}');
    BEGIN
      r := public.set_rev_lead_autofind(w, true, today, 10);
      ASSERT k IN ('pro','suite','none'), k||' must not have weekly search';
    EXCEPTION WHEN raise_exception THEN
      ASSERT k IN ('taster','starter') AND sqlerrm = 'Plan has no weekly search', k||': '||sqlerrm;
    END;
    r := public.set_rev_lead_autofind(w, false, today, 10); -- turning off always works
  END LOOP;
  PERFORM public.set_rev_lead_autofind((SELECT id FROM pl WHERE key='pro'), true, today, 10, ARRAY['IE','US']);
  BEGIN PERFORM public.set_rev_lead_autofind((SELECT id FROM pl WHERE key='pro'), true, today, 10, ARRAY['x']); ASSERT false, 'bad country';
  EXCEPTION WHEN raise_exception THEN ASSERT sqlerrm = 'Invalid setting'; END;
  -- Someone who moved down a plan with it still on is not run.
  UPDATE public.lead_autofind SET enabled = true WHERE workspace_id=(SELECT id FROM pl WHERE key='starter');
  jobs := public.claim_rev_lead_autofind(50);
  ASSERT (SELECT array_agg(j->>'workspaceId') FROM jsonb_array_elements(jobs) j WHERE (j->>'workspaceId')::uuid IN (SELECT id FROM pl)) = ARRAY[(SELECT id::text FROM pl WHERE key='pro')], 'only pro runs';
  ASSERT (SELECT j->'extraCountries' FROM jsonb_array_elements(jobs) j WHERE (j->>'workspaceId')::uuid = (SELECT id FROM pl WHERE key='pro')) = '["IE","US"]', 'extra countries';

  -- What the screen shows
  r := public.get_rev_lead_finder_allowance((SELECT id FROM pl WHERE key='taster'))->'plan';
  ASSERT r = '{"maxCountries":1,"townOnly":true,"autoFind":false,"countriesUsed":["GB"],"townUsed":"Dudley"}', r::text;
  r := public.get_rev_lead_finder_allowance((SELECT id FROM pl WHERE key='none'))->'plan';
  ASSERT r = '{"maxCountries":5,"townOnly":false,"autoFind":true,"countriesUsed":[],"townUsed":null}', r::text;
  ASSERT NOT has_function_privilege('authenticated','rev_leads_private.apply_plan(uuid,text[])','execute'), 'customers cannot change their plan';
  ASSERT NOT has_function_privilege('anon','public.set_rev_lead_autofind(uuid,boolean,integer,integer,text[])','execute'), 'signed-out blocked';
END $$;
ROLLBACK;
