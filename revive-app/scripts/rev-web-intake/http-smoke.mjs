// Synthetic smoke test of the website enquiry RPC through the API gateway.
// Usage: API_URL=http://127.0.0.1:54321 ANON_KEY=<local anon key> node scripts/rev-web-intake/http-smoke.mjs
// Staging or local only. Never point at production.
const url = process.env.API_URL + '/rest/v1/rpc/submit_rev_web_enquiry';
const headers = { apikey: process.env.ANON_KEY, Authorization: 'Bearer ' + process.env.ANON_KEY, 'Content-Type': 'application/json',
  'User-Agent': 'Mozilla/5.0 (iPhone; CPU iPhone OS 18_0 like Mac OS X) AppleWebKit/605.1.15 Mobile/15E148 Safari/604.1' };
const key = crypto.randomUUID();
const enquiry = { name: 'Alex Synthetic', email: 'alex.garage@example.invalid', phone: '07700 900456', business: 'Synthetic Motors', sector: 'garage', message: 'Fictional mobile test', package: 'business' };
const post = async (k, e) => { const r = await fetch(url, { method: 'POST', headers, body: JSON.stringify({ p_idempotency_key: k, p_enquiry: e }) }); return [r.status, await r.json()]; };
console.log('first   ', JSON.stringify(await post(key, enquiry)));
console.log('repeat  ', JSON.stringify(await post(key, enquiry)));
console.log('invalid ', JSON.stringify((await post(crypto.randomUUID(), { ...enquiry, email: 'nope' }))[0]));
const r = await fetch(process.env.API_URL + '/rest/v1/contacts?select=id', { headers });
console.log('anon read contacts', r.status);
