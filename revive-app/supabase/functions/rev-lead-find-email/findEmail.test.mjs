import test from 'node:test';
import assert from 'node:assert/strict';
import { emailsFromHtml, findEmailsOnWebsite, handleFindEmail, safeWebsite } from './findEmail.mjs';

const W = '11111111-1111-4111-8111-111111111111';
const U = '22222222-2222-4222-8222-222222222222';
const ORIGIN = 'https://rev11.netlify.app';
const req = (body) => new Request('https://x/functions/v1/rev-lead-find-email', { method: 'POST', headers: { origin: ORIGIN, authorization: 'Bearer t', 'content-type': 'application/json' }, body: JSON.stringify(body) });

test('find email: only public web addresses are fetched', () => {
  assert.equal(safeWebsite('acme.co.uk').href, 'https://acme.co.uk/');
  for (const bad of ['http://localhost', 'http://127.0.0.1', 'https://10.0.0.1/x', 'ftp://acme.co.uk', 'https://a:b@acme.co.uk', 'https://acme.co.uk:8080', 'http://printer.local', 'nope']) {
    assert.equal(safeWebsite(bad), null, bad);
  }
});

test('find email: own-domain info@ first; obfuscated and junk handled', () => {
  const html = '<a href="mailto:sam@gmail.com">x</a> info&#64;acme.co.uk <img src="logo@2x.png"> <span data-cfemail="' +
    [0x42, ...[...'hello@acme.co.uk'].map(c => c.charCodeAt(0) ^ 0x42)].map(n => n.toString(16).padStart(2, '0')).join('') + '"></span> x@sentry.io';
  assert.deepEqual(emailsFromHtml(html, 'www.acme.co.uk'), ['info@acme.co.uk', 'hello@acme.co.uk', 'sam@gmail.com']);
});

test('find email: reads the homepage then the contact page, follows safe redirects only', async () => {
  const pages = {
    'https://acme.co.uk/': { status: 301, location: 'https://www.acme.co.uk/' },
    'https://www.acme.co.uk/': { html: '<p>Call us</p>' },
    'https://www.acme.co.uk/contact': { html: '<a href="mailto:Office@Acme.co.uk">Email</a>' },
  };
  const seen = [];
  const fetcher = async (url) => {
    seen.push(url);
    const p = pages[url];
    if (!p) return new Response('no', { status: 404, headers: { 'content-type': 'text/html' } });
    if (p.status) return new Response(null, { status: p.status, headers: { location: p.location } });
    return new Response(p.html, { status: 200, headers: { 'content-type': 'text/html' } });
  };
  assert.deepEqual(await findEmailsOnWebsite('acme.co.uk', fetcher), ['office@acme.co.uk']);
  assert.ok(!seen.includes('https://www.acme.co.uk/about'), 'stops once an own-domain email is found');
  const evil = async () => new Response(null, { status: 302, headers: { location: 'http://127.0.0.1/admin' } });
  assert.deepEqual(await findEmailsOnWebsite('acme.co.uk', evil), []);
});

test('find email: needs a manager and a real website', async () => {
  const deps = { allowedOrigins: [ORIGIN], getUserId: async () => U, canManage: async () => false, fetcher: async () => new Response('') };
  let res = await handleFindEmail(req({ workspaceId: W, website: 'acme.co.uk' }), deps);
  assert.equal(res.status, 403);
  res = await handleFindEmail(req({ workspaceId: W, website: 'http://localhost' }), { ...deps, canManage: async () => true });
  assert.equal(res.status, 400);
});

test('find email: an owner gets the emails back', async () => {
  const deps = { allowedOrigins: [ORIGIN], getUserId: async () => U, canManage: async () => true,
    fetcher: async () => new Response('<a href="mailto:info@acme.co.uk">x</a>', { status: 200, headers: { 'content-type': 'text/html' } }) };
  const res = await handleFindEmail(req({ workspaceId: W, website: 'acme.co.uk' }), deps);
  assert.equal(res.status, 200);
  assert.deepEqual((await res.json()).emails, ['info@acme.co.uk']);
});
