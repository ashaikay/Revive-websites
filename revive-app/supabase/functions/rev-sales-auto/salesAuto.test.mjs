import test from 'node:test';
import assert from 'node:assert/strict';
import { findingsOnPage, checkSite } from './siteCheck.mjs';
import { checkCompany, nameKey, numbersOnSite, CompaniesHouseDown } from './companyCheck.mjs';
import { checkLead, pickEmail, runSalesAuto, writeEmail } from './salesAuto.mjs';

const site = 'https://alpharoofing.co.uk/';
const page = (body, head = '<meta name="viewport" content="width=device-width">') => `<html><head>${head}</head><body><h1>Alpha Roofing</h1><p>${'We mend roofs in Walsall and nearby towns. '.repeat(8)}</p>${body}</body></html>`;
const kinds = body => findingsOnPage(page(body), site).map(f => f.kind);
const web = routes => async (url, opts) => {
  assert.equal(opts.redirect ?? 'manual', 'manual');
  const hit = routes[url] ?? routes[url.split('?')[0]];
  if (hit === undefined) return new Response('no', { status: 404, headers: { 'content-type': 'text/html' } });
  if (hit instanceof Error) throw hit;
  return typeof hit === 'string' ? new Response(hit, { headers: { 'content-type': 'text/html' } }) : hit.location ? new Response(null, { status: 301, headers: { location: hit.location } }) : new Response(JSON.stringify(hit), { status: hit.status ?? 200, headers: { 'content-type': 'application/json' } });
};
const CH = 'https://api.company-information.service.gov.uk';
const active = { company_name: 'ALPHA ROOFING LTD', company_status: 'active', type: 'ltd' };
const closing = 'I\'m Mike, from REV WEB.\n\nNot interested? Reply "no thanks" and I won\'t email you again.';

test('phone links: only a real mismatch counts', () => {
  assert.deepEqual(kinds('<a href="tel:01632960058">01632 960 005</a>'), ['phone_link']);
  for (const same of ['<a href="tel:+441632960005">01632 960 005</a>', '<a href="tel:00441632960005">Call 01632 960005</a>', '<a href="tel:+44(0)1632960005">(01632) 960 005</a>', '<a href="tel:01632%20960%20005">01632 960 005</a>',
    '<a href="tel:01632960005">Call us</a>', '<a href="tel:07700900123">01632 960 005 or 07700 900 123</a>', '<a href="tel:01632960005,,2">01632 960 005</a>', '<!-- <a href="tel:0111">01632 960 005</a> -->', '<a style="display:none" href="tel:01632960058">01632 960 005</a>'])
    assert.deepEqual(kinds(same), [], same);
});
test('email, WhatsApp, social, filler and year', () => {
  assert.deepEqual(kinds('<a href="tel:07528123456">info@alpharoofing.co.uk</a>'), ['email_rings']);
  assert.deepEqual(kinds('<a href="mailto:web@designer.co.uk">info@alpharoofing.co.uk</a>'), ['email_link']);
  assert.deepEqual(kinds('<a href="mailto:Info@AlphaRoofing.co.uk?subject=Hi">info@alpharoofing.co.uk</a>'), []);
  assert.deepEqual(kinds('<a href="https://wa.me/07528123456">Chat</a>'), ['whatsapp']);
  assert.deepEqual(kinds('<a href="https://wa.me/447528123456">Chat</a>'), []);
  assert.deepEqual(kinds('<a href="https://www.facebook.com/">f</a>'), ['social']);
  assert.deepEqual(kinds('<a href="https://www.facebook.com/alpharoofing">f</a><a href="https://facebook.com/?id=3">g</a>'), []);
  assert.deepEqual(kinds('<p>Lorem ipsum dolor</p>'), ['placeholder']);
  assert.deepEqual(kinds('<footer>&copy; 2015 - 2026 Alpha</footer>'), []);
  assert.deepEqual(kinds('<footer>&copy; Alpha Roofing 2021</footer>'), []);
  assert.deepEqual(kinds('<footer>© 2025 Alpha</footer>'), []);
  assert.deepEqual(kinds('<footer>Copyright Alpha Roofing &amp; Maintenance Services Limited 2024. All rights reserved.</footer>'), []);
  assert.deepEqual(kinds('<footer>© Alpha Roofing. Established 1998</footer>'), []);
  assert.deepEqual(kinds('<p>email@email.com</p>'), ['placeholder']); assert.deepEqual(kinds('<p>Your email, e.g. email@email.com</p>'), []);
  assert.deepEqual(kinds('<p>Click on the Edit Content button to edit/add the content.</p>'), ['placeholder']);
  assert.deepEqual(findingsOnPage(page('', ''), site).map(f => f.kind), ['phones']);
});
test('booking: a dead button counts, and "no online booking" is only said when nothing on the site hints at it', async () => {
  assert.deepEqual(kinds('<a class="b" href=""><span>BOOK YOUR APPOINTMENT</span></a>'), ['book_dead']);
  assert.deepEqual(kinds('<a href="#">Book now</a><a href="/contact/">Book Appointment</a><a href="">Learn more</a>'), []);
  const contact = `${site}contact/`, home = extra => page(`<p>A friendly local garage for MOT testing.</p><a href="/contact/">Contact</a><a href="https://facebook.com/alpha">f</a>${extra}`);
  const kind = async (extra, other = '') => (await checkSite(site, web({ [site]: home(extra), [contact]: page(other) }))).finding?.kind ?? null;
  assert.equal(await kind(''), 'no_booking');
  for (const x of ['<a href="/x.pdf">Book online</a>', '<script src="https://widget.example/schedule.js"></script>', '<p>By appointment</p>']) assert.equal(await kind(x), null, x);
  assert.equal(await kind('', '<p>Book your MOT</p>'), null); assert.equal(await kind('<a href="tel:01632960058">01632 960 005</a>'), 'phone_link');
  assert.equal((await checkSite(site, web({ [site]: page('<p>We are a garage.</p>') }))).finding, null, 'one page is not enough to be sure');
  assert.match(writeEmail({ kind: 'no_booking', subject: 's', lines: ['Fact.'] }, closing).body, /Fact\. We can set up online booking/);
});
test('a broken link is asked for twice, and padlock only counts when https fails', async () => {
  let calls = 0; const base = web({ [site]: page('<a href="/gone">Our work</a><a href="/ok">Prices</a>'), [`${site}ok`]: page('') });
  const flaky = async (u, o) => u === `${site}gone` && ++calls === 2 ? new Response('ok', { headers: { 'content-type': 'text/html' } }) : base(u, o);
  assert.equal((await checkSite(site, flaky)).finding, null);
  assert.equal((await checkSite(site, base)).finding.kind, 'broken_link');
  const http = 'http://alpharoofing.co.uk/';
  assert.equal((await checkSite(http, web({ [http]: page(''), [site]: page('') }))).finding, null);
  assert.equal((await checkSite(http, web({ [http]: page(''), [site]: new Error('tls') }))).finding.kind, 'padlock');
});
test('a site that is down, blocked or empty is never written about, and private addresses are never fetched', async () => {
  assert.equal(await checkSite(site, web({ [site]: new Error('x') })), null);
  assert.equal(await checkSite(site, web({ [site]: '<html></html>' })), null);
  const asked = []; await checkSite(site, async (u) => { asked.push(u); return new Response(null, { status: 302, headers: { location: 'http://169.254.169.254/' } }); });
  assert.deepEqual([...new Set(asked)], [site]); assert.equal(await checkSite('http://localhost/', () => assert.fail()), null);
});
test('company numbers and names', () => {
  assert.equal(nameKey('Smith & Sons Ltd.'), nameKey('SMITH AND SONS LIMITED'));
  assert.deepEqual(numbersOnSite('Registered in England. Company No: 1234567. VAT registration 123456789. Company registration number SC123456'), ['01234567', 'SC123456']);
  assert.deepEqual(numbersOnSite('VAT Registered No 12345678'), []);
});
test('company check: any doubt goes to a person', async () => {
  const ask = (lead, routes) => checkCompany({ business: 'Alpha Roofing', siteText: '', ...lead }, 'k', web(routes));
  const said = 'Alpha Roofing Ltd. Company number 01234567';
  assert.equal((await ask({ siteText: said }, { [`${CH}/company/01234567`]: active })).ok, true);
  assert.equal((await ask({ siteText: said }, { [`${CH}/company/01234567`]: { ...active, company_status: 'liquidation' } })).reason, 'company_closed');
  assert.equal((await ask({ siteText: 'Site by Webby. Company number 01234567' }, { [`${CH}/company/01234567`]: { ...active, company_name: 'BRIGHT DESIGN LTD' }, [`${CH}/search/companies`]: { items: [] } })).reason, 'no_company', 'the web designer\'s number');
  const item = { title: 'ALPHA ROOFING LTD', company_number: '01234567', company_status: 'active', company_type: 'ltd', address: { postal_code: 'WS1 1AA' } }, search = items => ({ [`${CH}/search/companies`]: { items } });
  assert.equal((await ask({}, search([item]))).reason, 'no_company', 'same name alone is not enough');
  assert.equal((await ask({ siteText: 'Visit us at WS1 1AA' }, search([item]))).ok, true);
  assert.equal((await ask({ siteText: 'Alpha Roofing Limited' }, search([item, { ...item, company_number: '07654321' }]))).reason, 'no_company', 'two with the same name');
  assert.equal((await ask({ siteText: 'WS1 1AA' }, search([{ ...item, company_status: 'dissolved' }]))).reason, 'company_closed');
  await assert.rejects(ask({}, { [`${CH}/search/companies`]: { status: 429 } }), CompaniesHouseDown);
});
test('the address must be theirs', () => {
  const s = { host: 'alpharoofing.co.uk', emails: ['alpha@btconnect.com', 'info@alpharoofing.co.uk'] };
  assert.equal(pickEmail('alpha@btconnect.com', s), 'alpha@btconnect.com'); assert.equal(pickEmail('office@alpharoofing.co.uk', s), 'office@alpharoofing.co.uk');
  assert.equal(pickEmail('jane@alpharoofing.co.uk', s), null, 'a named person the site doesn\'t show'); assert.equal(pickEmail('alpha@gmail.com', s), null);
  assert.equal(pickEmail(null, s), 'info@alpharoofing.co.uk'); assert.equal(pickEmail(null, { host: 'a.co.uk', emails: ['bob@gmail.com'] }), null);
});
test('emails are normal sentences in short paragraphs, with no forced line breaks', () => {
  const found = html => findingsOnPage(html, site)[0];
  const e = writeEmail(found(page('<a href="tel:01632960058">01632 960 005</a>')), closing);
  assert.equal(e.body, `Hello,\n\nI was looking at your website and noticed something.\n\nYour website shows 01632 960 005, but pressing it rings 01632 960 058. Callers on a phone could be going astray.\n\n${closing}`);
  for (const html of [page('<a href="mailto:web@designer.co.uk">info@alpharoofing.co.uk</a>'), page('<a href="tel:07528123456">info@alpharoofing.co.uk</a>'), page('<a href="https://wa.me/07528123456">Chat</a>'), page('<p>Lorem ipsum</p>'), page('<a href="https://www.facebook.com/">f</a>'), page('', '')]) {
    const text = found(html).lines.join(' ');
    assert.ok(/[.]$/.test(text) && !/\n| {2}|\.\./.test(text) && text.length < 220, text);
  }
});
test('a page full of pictures pasted in as code is read quickly', async () => {
  for (const junk of [`<img src="data:image/png;base64,${'aB3'.repeat(300000)}">`, ' '.repeat(400000), `${'a'.repeat(1400)}, `.repeat(700)]) {
    const start = Date.now();
    assert.equal((await checkSite(site, web({ [site]: page(`${junk}<a href="tel:01632960058">01632 960 005</a>`) }))).finding.kind, 'phone_link');
    assert.ok(Date.now() - start < 700, `${Date.now() - start} ms`);
  }
});
test('a lead marked as a company in an imported list is still checked, and an unread site says why', async () => {
  const lead = { business: 'Alpha Roofing', website: site, email: 'info@alpharoofing.co.uk', closing, companyConfirmed: true };
  const deps = { companiesHouseKey: 'k', fetcher: web({ [site]: page('<a href="tel:01632960058">01632 960 005</a>'), [`${CH}/search/companies`]: { items: [] } }) };
  assert.equal((await checkLead(lead, deps)).reason, 'no_company');
  const run = await runSalesAuto({ ...deps, fetcher: async () => new Response('no', { status: 403 }), claim: async () => [lead], finish: async () => 'needs_you' });
  assert.deepEqual(run.unread, [403]);
});
test('a whole run: one waiting for approval, one held, and a Companies House outage never guesses', async () => {
  const lead = { workspaceId: 'w', opportunityId: 'o1', business: 'Alpha Roofing', website: site, email: 'info@alpharoofing.co.uk', closing };
  const routes = { [site]: page('<a href="tel:01632960058">01632 960 005</a><p>Alpha Roofing Ltd. Company number 01234567</p>'), [`${CH}/company/01234567`]: active };
  const done = {}; const deps = { companiesHouseKey: 'k', fetcher: web(routes), claim: async () => [lead, { ...lead, opportunityId: 'o2', website: null }, { ...lead, opportunityId: 'o3', notCompany: true }], finish: async (_w, o, r) => { done[o] = r; return r.reason ? 'needs_you' : 'awaiting'; } };
  assert.deepEqual(await runSalesAuto(deps), { checked: 3, awaiting: 1, practice: 0, needsYou: 2, failed: 0 });
  assert.equal(done.o1.companyNumber, '01234567'); assert.equal(done.o1.finding, 'phone_link'); assert.deepEqual(done.o2, { reason: 'no_website' }); assert.deepEqual(done.o3, { reason: 'no_company' });
  await runSalesAuto({ ...deps, claim: async () => [lead], fetcher: web({ ...routes, [`${CH}/company/01234567`]: { status: 500 } }) }); assert.deepEqual(done.o1, { reason: 'companies_house_down' });
  assert.equal((await checkLead(lead, { ...deps, fetcher: web({ ...routes, [site]: page('<p>Alpha Roofing Ltd. Company number 01234567</p>') }) })).reason, 'no_finding');
});
