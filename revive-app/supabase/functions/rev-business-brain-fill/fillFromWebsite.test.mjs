import test from 'node:test';
import assert from 'node:assert/strict';
import { handleFill, hoursFrom, safeWebsite, servicesFromHeadings, suggestFromPages, suggestFromWebsite } from './fillFromWebsite.mjs';

const W = '11111111-1111-4111-8111-111111111111';
const U = '22222222-2222-4222-8222-222222222222';
const ORIGIN = 'https://rev11.netlify.app';
const req = (body, origin = ORIGIN) => new Request('https://x/functions/v1/rev-business-brain-fill', { method: 'POST', headers: { origin, authorization: 'Bearer t', 'content-type': 'application/json' }, body: JSON.stringify(body) });
const page = (html, status = 200, extra = {}) => new Response(html, { status, headers: { 'content-type': 'text/html; charset=utf-8', ...extra } });

const HOME = `<html><head><title>Acme Garage | MOTs in Leeds</title>
<meta name="description" content="Family-run garage in Leeds doing MOTs, servicing &amp; repairs since 1998.">
<script type="application/ld+json">{"@context":"https://schema.org","@graph":[{"@type":"WebSite","name":"x"},
{"@type":"AutoRepair","name":"Acme Garage","telephone":"0113 496 0000","email":"info@acmegarage.co.uk",
"address":{"@type":"PostalAddress","streetAddress":"1 Mill Lane","addressLocality":"Leeds","postalCode":"LS1 1AA"},
"areaServed":["Leeds","Bradford"],"openingHours":["Mo-Fr 08:00-17:30","Sa 09:00-12:00"],
"hasOfferCatalog":{"@type":"OfferCatalog","itemListElement":[{"@type":"Offer","itemOffered":{"@type":"Service","name":"MOT testing"}}]}}]}</script>
</head><body><nav><h2>Contact us</h2></nav><h2>Car servicing</h2><h3>Brake repairs</h3><h2>Why choose us?</h2><h2>Call 0113 496 0000</h2></body></html>`;

test('brain fill: only public web addresses are fetched', () => {
  assert.equal(safeWebsite('acme.co.uk').href, 'https://acme.co.uk/');
  for (const bad of ['http://localhost', 'http://127.0.0.1', 'https://10.0.0.1/x', 'ftp://acme.co.uk', 'https://a:b@acme.co.uk', 'https://acme.co.uk:8080', 'http://printer.local', 'nope', 'https://[::1]/']) {
    assert.equal(safeWebsite(bad), null, bad);
  }
});

test('brain fill: business details come from schema.org first, then meta tags', () => {
  const s = suggestFromPages([HOME], 'www.acmegarage.co.uk');
  assert.equal(s.businessName, 'Acme Garage');
  assert.equal(s.description, 'Family-run garage in Leeds doing MOTs, servicing & repairs since 1998.');
  assert.equal(s.phone, '0113 496 0000');
  assert.equal(s.contactEmail, 'info@acmegarage.co.uk');
  assert.equal(s.address, '1 Mill Lane, Leeds, LS1 1AA');
  assert.deepEqual(s.serviceAreas, ['Leeds', 'Bradford']);
  assert.deepEqual(s.openingHours, { mon: '08:00-17:30', tue: '08:00-17:30', wed: '08:00-17:30', thu: '08:00-17:30', fri: '08:00-17:30', sat: '09:00-12:00' });
  assert.deepEqual(s.services.map(x => x.name), ['MOT testing', 'Car servicing', 'Brake repairs']);
});

test('brain fill: plain sites without schema.org still give a name, phone and email', () => {
  const html = '<title>Bright Smiles Dental – Walsall</title><meta property="og:description" content="Friendly NHS and private dentist."><a href="tel:+441922000000">Call</a><a href="mailto:hello@brightsmiles.co.uk">Email</a>';
  const s = suggestFromPages([html], 'brightsmiles.co.uk');
  assert.equal(s.businessName, 'Bright Smiles Dental');
  assert.equal(s.description, 'Friendly NHS and private dentist.');
  assert.equal(s.phone, '+441922000000');
  assert.equal(s.contactEmail, 'hello@brightsmiles.co.uk');
  assert.equal(s.address, undefined, 'fields not found are left out, never invented');
});

test('brain fill: navigation headings are not services', () => {
  assert.deepEqual(servicesFromHeadings('<h2>Home</h2><h2>Our services</h2><h3>Boiler installs</h3><h2>Is it safe?</h2><h4>Opening hours</h4>'), ['Boiler installs']);
});

test('brain fill: openingHoursSpecification is read', () => {
  assert.deepEqual(hoursFrom({ openingHoursSpecification: [{ dayOfWeek: ['https://schema.org/Monday', 'Tuesday'], opens: '09:00:00', closes: '17:00:00' }] }), { mon: '09:00-17:00', tue: '09:00-17:00' });
});

test('brain fill: follows a safe redirect, refuses a redirect to a private address', async () => {
  const calls = [];
  const ok = await suggestFromWebsite('acme.co.uk', async (u) => {
    calls.push(u);
    if (u === 'https://acme.co.uk/') return page('', 301, { location: 'https://www.acme.co.uk/' });
    if (u === 'https://www.acme.co.uk/') return page('<title>Acme</title>');
    return page('', 404);
  });
  assert.equal(ok.businessName, 'Acme');
  assert.equal(ok.website, 'https://www.acme.co.uk');
  const blocked = await suggestFromWebsite('acme.co.uk', async () => page('', 302, { location: 'http://127.0.0.1/admin' }));
  assert.deepEqual(blocked, {});
});

test('brain fill: handler checks origin, sign-in and owner/admin', async () => {
  const deps = (canEdit = true) => ({ allowedOrigins: [ORIGIN], fetcher: async () => page('<title>Acme</title>'), getUserId: async () => U, canEdit: async () => canEdit });
  assert.equal((await handleFill(req({ workspaceId: W, website: 'acme.co.uk' }, 'https://evil.example.com'), deps())).status, 403);
  assert.equal((await handleFill(req({ workspaceId: W, website: 'acme.co.uk', extra: 1 }), deps())).status, 400);
  assert.equal((await handleFill(req({ workspaceId: W, website: 'http://localhost' }), deps())).status, 400);
  assert.equal((await handleFill(req({ workspaceId: W, website: 'acme.co.uk' }), deps(false))).status, 403);
  const res = await handleFill(req({ workspaceId: W, website: 'acme.co.uk' }), deps());
  assert.equal(res.status, 200);
  assert.equal((await res.json()).suggestions.businessName, 'Acme');
});
