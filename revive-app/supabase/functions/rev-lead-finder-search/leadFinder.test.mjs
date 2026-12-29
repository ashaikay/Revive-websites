import test from 'node:test';
import assert from 'node:assert/strict';
import {
  applyBrief, cleanBrief, DB_PASS_THROUGH, googleCallsFor, googleQuery, handleLeadFinderSearch, LEAD_SECTORS, pickSource, runSearch, sampleLeads, scoreLead,
  searchCompaniesHouse, searchGooglePlaces, tidyCompanies,
} from './leadFinder.mjs';

const W = '11111111-1111-4111-8111-111111111111';
const U = '22222222-2222-4222-8222-222222222222';
const ORIGIN = 'https://rev11.netlify.app';
const BRIEF = { buyer: 'business', sector: 'garages', keywords: '', country: 'GB', area: 'Leeds', radiusKm: 10, mustHave: [], exclude: '', minScore: 0 };
const NOW = Date.parse('2026-12-19T06:00:00Z');

function req(body, { origin = ORIGIN, auth = 'Bearer t', type = 'application/json' } = {}) {
  const headers = { origin, 'content-type': type };
  if (auth) headers.authorization = auth;
  return new Request('https://x/functions/v1/rev-lead-finder-search', { method: 'POST', headers, body: JSON.stringify(body) });
}
function deps(over = {}) {
  const calls = { begin: [], save: [], fail: [], fetch: [] };
  return {
    calls, now: NOW,
    allowedOrigins: [ORIGIN], providers: ['sample'], keys: {},
    fetcher: async (url, init) => { calls.fetch.push({ url, init }); return new Response(JSON.stringify({ items: [] }), { status: 200 }); },
    getUserId: async () => U,
    canManage: async () => true,
    begin: async (input) => { calls.begin.push(input); return 41; },
    save: async (input) => { calls.save.push(input); return { workspaceId: W, searchId: 41, found: input.results.length, added: Math.min(5, input.results.length), held: 0 }; },
    fail: async (input) => { calls.fail.push(input); },
    ...over,
  };
}
const good = { workspaceId: W, brief: BRIEF, count: 5 };

test('brief is checked strictly; unknown fields, countries and sectors are refused', () => {
  assert.equal(cleanBrief(BRIEF).sectorLabel, 'Garages and car repairs');
  for (const bad of [{ ...BRIEF, country: 'XX' }, { ...BRIEF, sector: 'employer_ips' }, { ...BRIEF, area: '' }, { ...BRIEF, area: '<b>' },
    { ...BRIEF, radiusKm: 7 }, { ...BRIEF, mustHave: ['email'] }, { ...BRIEF, minScore: 55 }, { ...BRIEF, extra: 1 },
    { ...BRIEF, sector: 'custom', keywords: '' }, { ...BRIEF, buyer: 'robots' }]) {
    assert.equal(cleanBrief(bad), null, JSON.stringify(bad));
  }
  assert.ok(cleanBrief({ ...BRIEF, country: 'AE', area: 'Dubai', sector: 'custom', keywords: 'interior design' }));
  assert.ok(cleanBrief({ ...BRIEF, area: 'Düsseldorf', country: 'DE' }), 'non-English town names work');
});

test('score: reasons a person understands, capped at 100', () => {
  const brief = cleanBrief({ ...BRIEF, keywords: 'mot' });
  const strong = scoreLead({ companyName: 'Leeds MOT Centre', companyStatus: 'active', phone: '+44 113 496 0000', website: 'https://x.example', rating: 4.7, reviewCount: 130, distanceKm: 2.4 }, brief, NOW);
  assert.equal(strong.qualityScore, 90);
  assert.deepEqual(strong.qualityReasons, ['Phone listed', 'Has a website', '4.7★ from 130 reviews', 'Matches “mot”', '2 km away']);
  const weak = scoreLead({ companyName: 'X Ltd', companyStatus: 'active', phone: '', website: '', incorporatedOn: '2026-05-01' }, brief, NOW);
  assert.equal(weak.qualityScore, 30);
  assert.deepEqual(weak.qualityReasons, ['No phone listed', 'No website', 'New this year']);
});

test('brief filters: must-haves, exclusions, radius and minimum score', () => {
  const brief = cleanBrief({ ...BRIEF, mustHave: ['phone'], exclude: 'kwik, halfords', minScore: 60 });
  const leads = [
    { companyName: 'Good Garage', companyStatus: 'active', phone: '1', website: 'https://a', rating: 4.6, reviewCount: 50 },
    { companyName: 'No Phone Garage', companyStatus: 'active', phone: '', website: 'https://a' },
    { companyName: 'Kwik Fit Leeds', companyStatus: 'active', phone: '1', website: 'https://a', rating: 4.6, reviewCount: 50 },
    { companyName: 'Far Garage', companyStatus: 'active', phone: '1', website: 'https://a', rating: 4.6, reviewCount: 50, distanceKm: 40 },
    { companyName: 'Weak Garage', companyStatus: 'active', phone: '1', website: '' },
  ];
  assert.deepEqual(applyBrief(leads, brief, NOW).map(l => l.companyName), ['Good Garage']);
});

test('sample search: logged first, saved with scores, never calls a provider', async () => {
  const d = deps();
  const res = await handleLeadFinderSearch(req({ ...good, brief: { ...BRIEF, country: 'US', area: 'Austin' }, count: 10 }), d);
  assert.equal(res.status, 200);
  const body = await res.json();
  assert.equal(body.source, 'sample');
  assert.equal(d.calls.begin[0].initiating_user_id, U);
  assert.equal(d.calls.begin[0].wanted, 10);
  assert.equal(d.calls.begin[0].max_calls, 0);
  assert.equal(d.calls.begin[0].target_brief.country, 'US');
  assert.equal(d.calls.save[0].target_search_id, 41);
  assert.ok(d.calls.save[0].results.every(r => Number.isInteger(r.qualityScore) && Array.isArray(r.qualityReasons) && r.country === 'US'));
  assert.equal(d.calls.fetch.length, 0);
});

test('off by default, and a country with no source switched on says so', async () => {
  const off = deps({ providers: [] });
  assert.equal((await (await handleLeadFinderSearch(req(good), off)).json()).code, 'off');
  assert.equal(off.calls.begin.length, 0);
  const ukOnly = deps({ providers: ['companies_house'], keys: { companiesHouse: 'k' } });
  assert.equal((await (await handleLeadFinderSearch(req({ ...good, brief: { ...BRIEF, country: 'FR', area: 'Paris' } }), ukOnly)).json()).code, 'country_off');
  assert.equal(pickSource('GB', ['companies_house', 'google_places'], { companiesHouse: 'k', google: 'g' }), 'google_places');
  assert.equal(pickSource('GB', ['companies_house', 'google_places'], { companiesHouse: 'k' }), 'companies_house');
  assert.equal(pickSource('US', ['google_places'], {}), 'country_off', 'no key means not switched on');
});

test('refuses wrong origin, no login, non-managers and bad input', async () => {
  assert.equal((await handleLeadFinderSearch(req(good, { origin: 'https://evil.example' }), deps())).status, 403);
  assert.equal((await handleLeadFinderSearch(req(good, { auth: '' }), deps())).status, 401);
  const notManager = deps({ canManage: async () => false });
  assert.equal((await handleLeadFinderSearch(req(good), notManager)).status, 403);
  assert.equal(notManager.calls.begin.length, 0);
  for (const bad of [{ ...good, count: 50 }, { ...good, workspaceId: 'x' }, { ...good, extra: 1 }, { ...good, brief: { ...BRIEF, country: 'ZZ' } }]) {
    assert.equal((await handleLeadFinderSearch(req(bad), deps())).status, 400, JSON.stringify(bad));
  }
  assert.equal((await handleLeadFinderSearch(req(good, { type: 'text/plain' }), deps())).status, 415);
});

test('limits from the database lock the search before any provider call', async () => {
  for (const [message, code] of [['Search limit reached', 'limit'], ['Too many searches', 'too_fast'], ['Provider cap reached', 'provider_cap'], ['Monthly allowance reached', 'allowance']]) {
    const d = deps({ providers: ['google_places'], keys: { google: 'g' }, begin: async () => { throw new Error(message); } });
    const res = await handleLeadFinderSearch(req(good), d);
    assert.equal(res.status, 429);
    assert.equal((await res.json()).code, code);
    assert.equal(d.calls.fetch.length, 0, 'no paid call once a limit is hit');
  }
});

function googleFetcher(pages, log) {
  return async (url, init) => {
    log.push(JSON.parse(init.body));
    if (init.headers['X-Goog-FieldMask'] === 'places.location') return new Response(JSON.stringify({ places: [{ location: { latitude: 53.8, longitude: -1.55 } }] }), { status: 200 });
    return new Response(JSON.stringify(pages.shift() ?? { places: [] }), { status: 200 });
  };
}
const place = (id, extra = {}) => ({ id, displayName: { text: `Garage ${id}` }, formattedAddress: '1 Road, Leeds', location: { latitude: 53.81, longitude: -1.55 },
  internationalPhoneNumber: '+44 113 496 0000', websiteUri: 'https://garage.example', rating: 4.5, userRatingCount: 40,
  businessStatus: 'OPERATIONAL', googleMapsUri: `https://maps.google.com/?cid=${id}`, types: ['car_repair'], ...extra });

test('Google: niche trades name the place; whole country searches without a town and keeps far-away results', async () => {
  const log = [];
  const brief = cleanBrief({ ...BRIEF, sector: 'custom', keywords: 'fire risk assessment', area: '', radiusKm: 0 });
  assert.ok(brief, 'whole country needs no town');
  assert.equal(cleanBrief({ ...BRIEF, area: '', radiusKm: 10 }), null, 'a radius still needs a town');
  const out = await searchGooglePlaces(brief, 5, 'g', googleFetcher([{ places: [place('BBBB1', { location: { latitude: 51.5, longitude: -0.1 } })] }], log));
  assert.equal(out.calls, 1);
  assert.equal(log[0].textQuery, 'fire risk assessment in United Kingdom');
  assert.equal(log[0].locationBias, undefined);
  assert.equal(log[0].includedType, undefined, 'typed-in trades are not limited to a Google type');
  assert.equal(googleQuery(cleanBrief({ ...BRIEF, sector: 'electricians', keywords: 'sole traders', area: 'Wrexham', radiusKm: 100 })),
    'sole traders electricians in Wrexham', 'extra words narrow the trade, never replace it');
  assert.equal(out.leads[0].distanceKm, undefined);
  assert.equal(applyBrief(out.leads, brief, NOW).length, 1);
});

test('Google: finds the town, then pages by the number wanted; calls are counted', async () => {
  assert.deepEqual([1, 5, 10, 20].map(c => googleCallsFor(c)), [2, 2, 3, 4]);
  assert.deepEqual([5, 20].map(c => googleCallsFor(c, 0)), [1, 3], 'whole country needs no town look-up');
  const log = [];
  const out = await searchGooglePlaces(cleanBrief(BRIEF), 10, 'g', googleFetcher([{ places: [place('AAAA1'), place('AAAA2', { businessStatus: 'CLOSED_PERMANENTLY' })], nextPageToken: 'n1' }, { places: [place('AAAA3')] }], log));
  assert.equal(out.calls, 3);
  assert.equal(log[0].textQuery, 'Leeds, United Kingdom');
  assert.equal(log[1].textQuery, 'car repair garage in Leeds');
  assert.equal(log[1].locationBias.circle.radius, 10000);
  assert.equal(log[1].includedType, 'car_repair');
  assert.equal(log[1].strictTypeFiltering, true);
  assert.equal(log[2].pageToken, 'n1');
  assert.equal(out.leads[0].sourceRef, 'gp:AAAA1');
  assert.equal(out.leads[0].distanceKm, 1.1);
  assert.equal(out.leads[1].companyStatus, 'closed');
  assert.equal(applyBrief(out.leads, cleanBrief(BRIEF), NOW).length, 2, 'permanently closed places are dropped');
});

test('Legionella sites: each page asks for a different kind of site with water systems, in the town', async () => {
  const log = [];
  const brief = cleanBrief({ ...BRIEF, sector: 'legionella_sites', keywords: '', area: 'Walsall', radiusKm: 10 });
  assert.equal(googleCallsFor(5, 10, 'legionella_sites'), 4);
  const out = await searchGooglePlaces(brief, 5, 'g', googleFetcher([{ places: [place('CCCC1')], nextPageToken: 'x' }, { places: [place('CCCC2')] }, { places: [place('CCCC3')] }], log));
  assert.equal(out.calls, 4);
  const asked = log.slice(1).map(b => b.textQuery);
  assert.equal(new Set(asked).size, 3, 'three different kinds of site');
  for (const q of asked) { assert.match(q, / in Walsall$/); assert.ok(LEAD_SECTORS.legionella_sites.queries.some(k => q === `${k} in Walsall`)); }
  assert.ok(log.slice(1).every(b => !b.pageToken && !b.includedType));
  assert.equal(out.leads.length, 3);
});

test('new trades: bakeries, universities and airports only return that type', async () => {
  for (const [sector, type] of [['bakeries', 'bakery'], ['universities', 'university'], ['airports', 'airport']]) {
    const log = [];
    await searchGooglePlaces(cleanBrief({ ...BRIEF, sector }), 5, 'g', googleFetcher([{ places: [place('DDDD1')] }], log));
    assert.equal(log[1].includedType, type);
  }
  assert.equal(googleQuery(cleanBrief({ ...BRIEF, sector: 'manufacturing', keywords: 'food' })), 'food manufacturer factory in Leeds');
});

test('Google failure mid-search is logged with the calls really used', async () => {
  let n = 0;
  const d = deps({ providers: ['google_places'], keys: { google: 'g' }, fetcher: async () => {
    n += 1;
    return n === 1 ? new Response(JSON.stringify({ places: [{ location: { latitude: 1, longitude: 1 } }] }), { status: 200 }) : new Response('{}', { status: 429 });
  } });
  const res = await handleLeadFinderSearch(req(good), d);
  assert.equal((await res.json()).code, 'provider_busy');
  assert.deepEqual(d.calls.fail[0], { target_search_id: 41, initiating_user_id: U, code: 'provider_busy', calls_used: 2 });
});

test('Companies House: UK sector codes, active only; errors become plain messages', async () => {
  let seen;
  const items = [{ company_number: '01000000', company_name: 'Garage 0 Ltd', company_status: 'active', date_of_creation: '2015-02-01',
    registered_office_address: { address_line_1: '1 Road', locality: 'Leeds', postal_code: 'LS1 1AA' }, sic_codes: ['45200'] }];
  const out = await searchCompaniesHouse(cleanBrief(BRIEF), 'key', async (url) => { seen = new URL(url); return new Response(JSON.stringify({ items }), { status: 200 }); });
  assert.equal(seen.searchParams.get('sic_codes'), '45200');
  assert.equal(seen.searchParams.get('company_status'), 'active');
  assert.equal(out.leads[0].sourceRef, '01000000');
  assert.equal(out.leads[0].country, 'GB');
  const call = (status) => handleLeadFinderSearch(req(good), deps({ providers: ['companies_house'], keys: { companiesHouse: 'k' }, fetcher: async () => new Response('{}', { status }) }));
  assert.equal((await (await call(429)).json()).code, 'provider_busy');
  assert.equal((await (await call(401)).json()).code, 'provider_authentication');
  assert.equal((await call(404)).status, 200);
});

test('tidy rows drop junk and repeated company numbers', () => {
  const rows = tidyCompanies([null, { company_number: 'bad!' }, { company_number: '12345678', company_name: ' A  Ltd ', company_status: 'Active' },
    { company_number: '12345678', company_name: 'Again', company_status: 'active' }]);
  assert.equal(rows.length, 1);
  assert.equal(rows[0].companyName, 'A Ltd');
});

test('sample leads are clearly made up and stable', () => {
  const a = sampleLeads(cleanBrief(BRIEF));
  assert.deepEqual(a, sampleLeads(cleanBrief(BRIEF)));
  assert.ok(a.every(r => r.sourceRef.startsWith('sample:') && r.sourceUrl.startsWith('https://example.com/')));
});

test('commercial sectors are separate from programme/IPS sectors', () => {
  assert.ok(!Object.keys(LEAD_SECTORS).some(k => /ips|employer|royal_mail|rail|traffic/.test(k)));
});

test('Google search: details go back to the screen as "live", keyed by place ID', async () => {
  const log = [];
  const d = deps({ providers: ['google_places'], keys: { google: 'g' }, fetcher: googleFetcher([{ places: [place('BBBB1')] }], log) });
  const res = await handleLeadFinderSearch(req(good), d);
  const body = await res.json();
  assert.equal(res.status, 200);
  assert.equal(body.live['gp:BBBB1'].name, 'Garage BBBB1');
  assert.equal(body.live['gp:BBBB1'].phone, '+44 113 496 0000');
  assert.equal(body.live['gp:BBBB1'].mapsUrl, 'https://maps.google.com/?cid=BBBB1');
  const sample = await (await handleLeadFinderSearch(req(good), deps())).json();
  assert.equal(sample.live, undefined, 'only Google results are live-only');
});

const R1 = '33333333-3333-4333-8333-333333333333';
const R2 = '44444444-4444-4444-8444-444444444444';
const detailsReq = (ids = [R1]) => req({ workspaceId: W, action: 'details', resultIds: ids });
function detailsDeps(over = {}) {
  const log = { begin: [], finish: [], fail: [], urls: [] };
  return { log, d: deps({
    providers: ['google_places'], keys: { google: 'g' },
    fetcher: async (url, init) => { log.urls.push({ url, mask: init.headers['X-Goog-FieldMask'] }); return new Response(JSON.stringify(place(url.split('/').pop())), { status: 200 }); },
    beginDetails: async (input) => { log.begin.push(input); return { searchId: 77, places: [{ resultId: R1, placeId: 'CCCC1' }, { resultId: R2, placeId: 'CCCC2' }] }; },
    finishDetails: async (input) => { log.finish.push(input); },
    fail: async (input) => { log.fail.push(input); },
    ...over,
  }) };
}

test('fresh details: one call per place, logged, returned by lead, never saved', async () => {
  const { log, d } = detailsDeps();
  const res = await handleLeadFinderSearch(detailsReq([R1, R2]), d);
  const body = await res.json();
  assert.equal(res.status, 200);
  assert.deepEqual(log.begin[0], { target_workspace_id: W, initiating_user_id: U, result_ids: [R1, R2] });
  assert.deepEqual(log.urls.map(u => u.url), ['https://places.googleapis.com/v1/places/CCCC1', 'https://places.googleapis.com/v1/places/CCCC2']);
  assert.ok(!log.urls[0].mask.includes('places.'), 'details field mask is per place');
  assert.deepEqual(log.finish[0], { target_search_id: 77, initiating_user_id: U, calls_used: 2 });
  assert.equal(body.details[R1].name, 'Garage CCCC1');
  assert.equal(body.details[R2].website, 'https://garage.example');
  assert.equal(d.calls.save.length, 0, 'nothing saved');
});

test('fresh details: off without Google, refused over the allowance, bad input refused', async () => {
  assert.equal((await (await handleLeadFinderSearch(detailsReq(), detailsDeps({ providers: ['sample'] }).d)).json()).code, 'off');
  const { log, d } = detailsDeps({ beginDetails: async () => { throw new Error('Monthly allowance reached'); } });
  const res = await handleLeadFinderSearch(detailsReq(), d);
  assert.equal(res.status, 429);
  assert.equal((await res.json()).code, 'allowance');
  assert.equal(log.urls.length, 0, 'no paid call over the allowance');
  for (const ids of [[], ['nope'], Array.from({ length: 11 }, () => R1)]) {
    assert.equal((await handleLeadFinderSearch(detailsReq(ids), detailsDeps().d)).status, 400);
  }
  const busy = detailsDeps({ fetcher: async () => new Response('{}', { status: 429 }) });
  assert.equal((await (await handleLeadFinderSearch(detailsReq(), busy.d)).json()).code, 'provider_busy');
  assert.deepEqual(busy.log.fail[0], { target_search_id: 77, initiating_user_id: U, code: 'provider_busy', calls_used: 1 });
});

const SECRET = 'x'.repeat(40);
const cronReq = (secret = SECRET) => new Request('https://x/functions/v1/rev-lead-finder-search', { method: 'POST', headers: { 'x-rev-autofind-secret': secret, 'content-type': 'application/json' }, body: '{"action":"autofind"}' });

test('auto-find: needs the secret; runs each due brief once through the same limits; records the outcome', async () => {
  const finished = [];
  const d = deps({
    autofindSecret: SECRET,
    claimAutofind: async () => [
      { workspaceId: W, userId: U, count: 10, brief: BRIEF },
      { workspaceId: W, userId: U, count: 7, brief: BRIEF },
    ],
    finishAutofind: async (input) => { finished.push(input); },
  });
  assert.equal((await handleLeadFinderSearch(cronReq('wrong'), d)).status, 401);
  assert.equal((await handleLeadFinderSearch(cronReq(SECRET), deps({ autofindSecret: 'short', claimAutofind: async () => [] }))).status, 401, 'short secret refused');
  const res = await handleLeadFinderSearch(cronReq(), d);
  assert.equal(res.status, 200);
  assert.deepEqual(await res.json(), { ran: 2, added: 5 });
  assert.equal(d.calls.begin.length, 1, 'bad job never searches');
  assert.equal(d.calls.begin[0].wanted, 10);
  assert.deepEqual(finished, [{ target_workspace_id: W, run_status: 'done', added: 5 }, { target_workspace_id: W, run_status: 'invalid_brief', added: 0 }]);
});

test('auto-find: the secret can live in the database vault instead of function settings', async () => {
  const asked = [];
  const d = deps({ autofindSecret: '', checkAutofindSecret: async g => { asked.push(g); return g === SECRET; }, claimAutofind: async () => [], finishAutofind: async () => {} });
  assert.equal((await handleLeadFinderSearch(cronReq(), d)).status, 200);
  assert.equal((await handleLeadFinderSearch(cronReq('y'.repeat(40)), d)).status, 401);
  assert.equal((await handleLeadFinderSearch(cronReq('short'), d)).status, 401);
  assert.equal(asked.length, 2, 'too-short secrets are refused before the vault is asked');
  const broken = deps({ autofindSecret: '', checkAutofindSecret: async () => { throw new Error('db'); }, claimAutofind: async () => [] });
  assert.equal((await handleLeadFinderSearch(cronReq(), broken)).status, 401);
});

test('auto-find: a business over its limit is recorded, others still run', async () => {
  const finished = [];
  let n = 0;
  const d = deps({
    autofindSecret: SECRET,
    begin: async () => { n += 1; if (n === 1) throw new Error('Monthly allowance reached'); return 41; },
    claimAutofind: async () => [{ workspaceId: W, userId: U, count: 5, brief: BRIEF }, { workspaceId: W, userId: U, count: 5, brief: BRIEF }],
    finishAutofind: async (input) => { finished.push(input); },
  });
  await handleLeadFinderSearch(cronReq(), d);
  assert.deepEqual(finished.map(f => f.run_status), ['allowance', 'done']);
});


test('plan limits: outside the plan is refused in plain words and nothing paid is called', async () => {
  for (const [message, code] of [['Plan covers one town', 'plan_town'], ['Plan town used', 'plan_town_used'], ['Plan countries used', 'plan_countries']]) {
    let fetched = 0;
    const out = await runSearch(W, U, BRIEF, 5, deps({ begin: async () => { throw new Error(message); }, fetcher: async () => { fetched += 1; return new Response('{}'); } }));
    assert.equal(out.status, 403);
    assert.equal(out.code, code);
    assert.match(out.body.error, /plan covers/);
    assert.equal(fetched, 0);
    assert.ok(DB_PASS_THROUGH.includes(message));
  }
});

test('auto-find: several countries share the count; one country failing does not lose the others', async () => {
  const finished = [], begun = [];
  const d = deps({
    autofindSecret: SECRET,
    begin: async input => { begun.push(input); if (input.target_brief.country === 'FR') throw new Error('Plan countries used'); return 41; },
    claimAutofind: async () => [
      { workspaceId: W, userId: U, count: 10, brief: { ...BRIEF, area: '', radiusKm: 0 }, extraCountries: ['FR', 'IE', 'XX', BRIEF.country] },
      { workspaceId: W, userId: U, count: 5, brief: BRIEF, extraCountries: ['IE'] },
    ],
    finishAutofind: async input => { finished.push(input); },
  });
  await handleLeadFinderSearch(cronReq(), d);
  assert.deepEqual(begun.map(b => [b.target_brief.country, b.wanted]), [[BRIEF.country, 4], ['FR', 3], ['IE', 3], [BRIEF.country, 5]]);
  assert.deepEqual(finished.map(f => f.run_status), ['done', 'done']);
});
