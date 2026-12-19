import test from 'node:test';
import assert from 'node:assert/strict';
import { handleLeadFinderSearch, searchCompaniesHouse, sampleCompanies, tidyCompanies, LEAD_SECTORS } from './leadFinder.mjs';

const W = '11111111-1111-4111-8111-111111111111';
const U = '22222222-2222-4222-8222-222222222222';
const ORIGIN = 'https://rev11.netlify.app';

function req(body, { origin = ORIGIN, auth = 'Bearer t', method = 'POST', type = 'application/json' } = {}) {
  const headers = { origin, 'content-type': type };
  if (auth) headers.authorization = auth;
  return new Request('https://x/functions/v1/rev-lead-finder-search', { method, headers, body: method === 'POST' ? JSON.stringify(body) : undefined });
}
function deps(over = {}) {
  const calls = { save: [], fetch: [] };
  return {
    calls,
    allowedOrigins: [ORIGIN], provider: 'sample', apiKey: '',
    fetcher: async (url) => { calls.fetch.push(url); return new Response(JSON.stringify({ items: [] }), { status: 200 }); },
    getUserId: async () => U,
    canManage: async () => true,
    save: async (input) => { calls.save.push(input); return { workspaceId: W, found: input.results.length, added: input.results.length, held: 1, alreadyInQueue: 0 }; },
    ...over,
  };
}
const good = { workspaceId: W, sector: 'garages', location: 'Leeds' };

test('sample search saves made-up companies for the caller, server-bound user', async () => {
  const d = deps();
  const res = await handleLeadFinderSearch(req(good), d);
  assert.equal(res.status, 200);
  const body = await res.json();
  assert.equal(body.source, 'sample');
  assert.equal(d.calls.save.length, 1);
  assert.equal(d.calls.save[0].initiating_user_id, U);
  assert.equal(d.calls.save[0].target_source, 'sample');
  assert.equal(d.calls.fetch.length, 0, 'sample mode never calls Companies House');
});

test('off by default: no provider means no search and nothing saved', async () => {
  const d = deps({ provider: '' });
  const res = await handleLeadFinderSearch(req(good), d);
  assert.equal(res.status, 409);
  assert.equal((await res.json()).code, 'off');
  assert.equal(d.calls.save.length, 0);
  const noKey = deps({ provider: 'companies_house', apiKey: '' });
  assert.equal((await handleLeadFinderSearch(req(good), noKey)).status, 409);
});

test('refuses wrong origin, no login, non-managers and bad input', async () => {
  assert.equal((await handleLeadFinderSearch(req(good, { origin: 'https://evil.example' }), deps())).status, 403);
  assert.equal((await handleLeadFinderSearch(req(good, { auth: '' }), deps())).status, 401);
  assert.equal((await handleLeadFinderSearch(req(good), deps({ getUserId: async () => null }))).status, 401);
  const notManager = deps({ canManage: async () => false });
  assert.equal((await handleLeadFinderSearch(req(good), notManager)).status, 403);
  assert.equal(notManager.calls.save.length, 0);
  for (const bad of [{ ...good, sector: 'employer_ips' }, { ...good, location: '' }, { ...good, location: '<script>' },
    { ...good, workspaceId: 'x' }, { ...good, extra: 1 }]) {
    assert.equal((await handleLeadFinderSearch(req(bad), deps())).status, 400, JSON.stringify(bad));
  }
  assert.equal((await handleLeadFinderSearch(req(good, { type: 'text/plain' }), deps())).status, 415);
});

test('Companies House search uses the commercial SIC codes, active only, capped at 20', async () => {
  let seen;
  const items = Array.from({ length: 30 }, (_, i) => ({ company_number: `0${1000000 + i}`, company_name: `Garage ${i} Ltd`, company_status: 'active',
    registered_office_address: { address_line_1: '1 Road', locality: 'Leeds', postal_code: 'LS1 1AA' }, sic_codes: ['45200'], date_of_creation: '2015-02-01' }));
  const rows = await searchCompaniesHouse({ sector: 'garages', location: 'Leeds' }, 'key', async (url, init) => {
    seen = { url, init }; return new Response(JSON.stringify({ items }), { status: 200 });
  });
  const u = new URL(seen.url);
  assert.equal(u.searchParams.get('sic_codes'), '45200');
  assert.equal(u.searchParams.get('company_status'), 'active');
  assert.equal(u.searchParams.get('location'), 'Leeds');
  assert.match(seen.init.headers.Authorization, /^Basic /);
  assert.equal(rows.length, 20);
  assert.deepEqual(rows[0], { companyNumber: '01000000', companyName: 'Garage 0 Ltd', companyStatus: 'active', address: '1 Road, Leeds', postcode: 'LS1 1AA', sicCodes: ['45200'], incorporatedOn: '2015-02-01' });
});

test('Companies House errors become plain messages, and no match is an empty list', async () => {
  const call = (status) => handleLeadFinderSearch(req(good), deps({ provider: 'companies_house', apiKey: 'k', fetcher: async () => new Response('{}', { status }) }));
  assert.equal((await (await call(429)).json()).code, 'provider_busy');
  assert.equal((await (await call(401)).json()).code, 'provider_authentication');
  assert.equal((await (await call(500)).json()).code, 'provider_unavailable');
  const empty = await call(404);
  assert.equal(empty.status, 200);
});

test('daily search limit from the database is shown as a plain message', async () => {
  const res = await handleLeadFinderSearch(req(good), deps({ save: async () => { throw new Error('Search limit reached'); } }));
  assert.equal(res.status, 429);
  assert.equal((await res.json()).code, 'limit');
  const fast = await handleLeadFinderSearch(req(good), deps({ save: async () => { throw new Error('Too many searches'); } }));
  assert.equal(fast.status, 429);
  assert.equal((await fast.json()).code, 'too_fast');
});

test('tidy rows drop junk and repeated company numbers', () => {
  const rows = tidyCompanies([null, { company_number: 'bad!' }, { company_number: '12345678', company_name: ' A  Ltd ', company_status: 'Active' },
    { company_number: '12345678', company_name: 'Again', company_status: 'active' }]);
  assert.equal(rows.length, 1);
  assert.equal(rows[0].companyName, 'A Ltd');
  assert.equal(rows[0].companyStatus, 'active');
});

test('sample companies are clearly made up, stable, and include one closed company', () => {
  const a = sampleCompanies({ sector: 'roofing', location: 'York' });
  const b = sampleCompanies({ sector: 'roofing', location: 'York' });
  assert.deepEqual(a, b);
  assert.ok(a.every(r => /^ZZ\d{5}$/.test(r.companyNumber)));
  assert.equal(a.filter(r => r.companyStatus !== 'active').length, 1);
});

test('commercial sectors are separate from programme/IPS sectors', () => {
  assert.ok(!Object.keys(LEAD_SECTORS).some(k => /ips|employer|royal_mail|rail|traffic/.test(k)));
});
