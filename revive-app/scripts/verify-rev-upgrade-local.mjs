// End-to-end check of upgrades and add-ons against a LOCAL Postgres holding the real migrations.
// Real SQL, webhook and checkout code; Stripe, sign-in and email are simulated. Nothing leaves this machine.
// Run: PGHOST=<socket folder or localhost> PGPORT=… PGUSER=postgres PGDATABASE=<scratch database> node scripts/verify-rev-upgrade-local.mjs
import { spawnSync } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import assert from 'node:assert/strict';
import { handleCheckoutHttp, handleWebhookHttp, stripeSignature } from '../supabase/functions/_shared/revPurchase.mjs';
import { makePurchaseDb } from '../supabase/functions/_shared/revPurchaseDb.mjs';
import { handleUpgradeHttp } from '../supabase/functions/_shared/revWorkspaceUpgrade.mjs';

const host = process.env.PGHOST ?? '';
if (!host.startsWith('/') && !['localhost', '127.0.0.1'].includes(host)) throw new Error('Local database only');
const sql = (q) => {
  const r = spawnSync('psql', ['-v', 'ON_ERROR_STOP=1', '-v', 'VERBOSITY=verbose', '-tAqX'], { input: q, encoding: 'utf8' });
  if (r.status !== 0) { const e = new Error(r.stderr); e.code = /ERROR:\s+([0-9A-Z]{5}):/.exec(r.stderr)?.[1]; throw e; }
  return r.stdout.trim();
};
const lit = (v) => v === null || v === undefined ? 'null' : typeof v === 'boolean' || typeof v === 'number' ? String(v)
  : Array.isArray(v) ? `array[${v.map(lit).join()}]::text[]` : `'${String(v).replace(/'/g, "''")}'`;
const client = { rpc: async (name, args) => {
  try { return { data: JSON.parse(sql(`select public.${name}(${Object.entries(args).map(([k, v]) => `${k} => ${lit(v)}`).join()})`) || 'null'), error: null }; }
  catch (error) { return { data: null, error }; }
} };
const db = makePurchaseDb(client);
// Live prices on 30 Dec 2026.
sql(`update rev_billing_private.catalogue c set setup_pence = v.s, monthly_pence = v.m, lead_allowance = v.l from (values
  ('lead_taster',0,2900,30),('lead_generation',19900,7900,100),('lead_pro',29900,14900,300),('suite',49900,19900,300),
  ('scheduling',9900,2200,null),('annual_leave',4900,1000,null),('team',12900,2900,null),('crm',9900,1900,null)) v(p,s,m,l) where c.product = v.p`);

const APP = 'https://rev11.test', SITE = 'https://revivementors.test', SECRET = 'whsec_localtest';
const short = () => randomUUID().replace(/-/g, '').slice(0, 16);
const sessions = new Map(), subs = new Map(), log = [], alerts = [], mails = [];
const items = (form, purchase) => [...form.entries()].filter(([k]) => /^items\[\d+\]\[price_data\]\[product\]$/.test(k))
  .map(([, product]) => ({ id: 'si_' + short(), price: { product } }));
const stripe = {
  fail: null,
  async createSession(form) {
    const amount = [...form.entries()].filter(([k]) => k.endsWith('[price_data][unit_amount]')).reduce((s, [, v]) => s + Number(v), 0);
    const s = { id: 'cs_test_' + short(), livemode: false, amount_total: amount, currency: 'gbp', client_reference_id: form.get('client_reference_id'),
      metadata: { purchase: form.get('metadata[purchase]') }, status: 'open', url: 'https://checkout.stripe.com/c/pay/test', form, pi: 'pi_' + short(), customer: 'cus_' + short() };
    if (form.get('mode') === 'subscription') { s.subscription = 'sub_' + short(); }
    sessions.set(s.id, s); return s;
  },
  async getSession(id) { return sessions.get(id); },
  async getPaymentIntent(id) { const s = [...sessions.values()].find((x) => x.pi === id);
    return { id, status: 'succeeded', customer: s.customer, payment_method: 'pm_1', metadata: s.metadata }; },
  async ensureProduct() {},
  async createSubscription(form) { const s = { id: 'sub_' + short(), status: 'active', metadata: { purchase: form.get('metadata[purchase]') }, items: { data: items(form) } }; subs.set(s.id, s); return s; },
  async getSubscription(id) { if (this.fail) { const e = new Error('stripe_error'); e.code = this.fail; throw e; } return subs.get(id); },
  async cancelSubscription(id) { subs.get(id).status = 'canceled'; log.push(['cancel', id]); },
  async removeSubscriptionItem(id) { for (const s of subs.values()) s.items.data = s.items.data.filter((i) => i.id !== id); log.push(['remove', id]); },
};
const auth = {
  async createUser(email) { return sql(`insert into auth.users(id,email,aud,role) values (gen_random_uuid(),${lit(email)},'authenticated','authenticated') returning id`); },
  async sendWelcome(d) { mails.push(d); }, async sendSetPasswordEmail() { mails.push('plain'); },
};
const hook = { webhookSecret: SECRET, db, auth, stripe, alert: async (t) => { alerts.push(t); }, invites: { enabled: true } };
async function event(type, object, id = 'evt_' + short()) {
  const raw = JSON.stringify({ id, livemode: false, type, data: { object } }); const t = Math.floor(Date.now() / 1000);
  const r = await handleWebhookHttp(new Request('https://fn.test', { method: 'POST', body: raw, headers: { 'stripe-signature': `t=${t},v1=${await stripeSignature(raw, SECRET, t)}` } }), hook);
  return { status: r.status, id };
}
const last = () => [...sessions.values()].at(-1);
async function pay(s = last(), id) {
  if (s.subscription && !subs.has(s.subscription)) subs.set(s.subscription, { id: s.subscription, status: 'active', metadata: s.metadata, items: { data: [{ id: 'si_' + short(), price: { product: 'prod_made_by_checkout' } }] } });
  return event('checkout.session.completed', { ...s, form: undefined, payment_status: 'paid', payment_intent: s.subscription ? null : s.pi, subscription: s.subscription ?? null }, id);
}
async function site(products, email, businessName, extra = {}) {
  const r = await handleCheckoutHttp(new Request('https://fn.test', { method: 'POST', headers: { origin: SITE }, body: JSON.stringify({ requestKey: randomUUID(), email, contactName: 'Sam Test', businessName, products, ...extra }) }),
    { enabled: true, allowedOrigins: new Set([SITE]), origin: SITE, db, stripe });
  assert.equal(r.status, 200, await r.clone().text());
}
const app = async (userId, body, over = {}) => {
  const r = await handleUpgradeHttp(new Request('https://fn.test', { method: 'POST', headers: { origin: APP, authorization: 'Bearer x' }, body: JSON.stringify(body) }),
    { enabled: true, live: false, isAllowedOrigin: (o) => o === APP, getUserId: async () => userId, db, stripe, ...over });
  return { status: r.status, body: await r.json() };
};
const unlock = (c, products, requestKey = randomUUID(), over) => app(c.user, { action: 'checkout', workspaceId: c.ws, products, requestKey }, over);
const order = (s = last()) => JSON.parse(sql(`select row_to_json(p) from rev_billing_private.purchases p where stripe_session = '${s.id}'`));
const state = (ws) => JSON.parse(sql(`select json_build_object('modules', e.modules, 'status', e.status, 'leads', l.monthly_leads, 'calls', l.monthly_calls, 'countries', l.max_countries, 'town', l.town_only, 'weekly', l.autofind_allowed)
  from public.workspace_entitlements e left join rev_leads_private.workspace_limits l using (workspace_id) where e.workspace_id = '${ws}'`));
const workspaces = (user) => Number(sql(`select count(*) from public.workspace_members where user_id = '${user}'`));
async function customer(products, extra) {
  const email = `c-${short()}@example.test`, name = 'Fictional Garage ' + short();
  await site(products, email, name, extra); assert.equal((await pay()).status, 200);
  const p = order(); assert.equal(p.status, 'provisioned');
  sql(`insert into public.contacts (workspace_id, lifecycle, name, source) values ('${p.workspace_id}', 'lead', 'Kept lead', 'manual')`);
  return { email, name, user: p.owner_user_id, ws: p.workspace_id, first: p };
}
const leads = (c) => Number(sql(`select count(*) from public.contacts where workspace_id = '${c.ws}' and name = 'Kept lead'`));

let failed = 0;
const check = async (name, fn) => { try { await fn(); console.log('PASS', name); } catch (e) { failed++; console.log('FAIL', name, '\n    ', e.message); } };

await check('Taster owner sees Starter, Pro, Suite and other tools at the right prices, never the Taster', async () => {
  const c = await customer(['lead_taster']);
  const o = (await app(c.user, { action: 'options', workspaceId: c.ws })).body;
  assert.equal(o.canBuy, true); assert.deepEqual(o.current.map((x) => x.product), ['lead_taster']);
  const by = Object.fromEntries(o.options.map((x) => [x.product, x]));
  assert.equal(by.lead_taster, undefined); assert.equal(by.lead_trial, undefined);
  assert.deepEqual([by.lead_generation.today, by.lead_generation.monthly, by.lead_generation.replaces[0].product], [19900, 7900, 'lead_taster']);
  assert.deepEqual([by.scheduling.today, by.scheduling.modules, by.scheduling.replaces], [9900, ['scheduling'], []]);
  assert.equal(by.crm, undefined); // a lead plan already opens the Customers page
});
await check('Taster to Starter: same account, leads kept, 100 leads, old plan stopped once, new plan next month', async () => {
  const c = await customer(['lead_taster']); assert.equal(state(c.ws).leads, 30); assert.equal(state(c.ws).town, true);
  const old = c.first.stripe_subscription, before = log.length; mails.length = 0; alerts.length = 0;
  assert.equal((await unlock(c, ['lead_generation'])).status, 200);
  const s = last(); assert.equal(s.amount_total, 19900); assert.equal(s.form.get('success_url'), APP + '/?rev_upgrade=done');
  assert.match(s.form.get('custom_text[submit][message]'), /replaces REV Lead Gen Taster.*never pay for both/);
  const e = await pay(); assert.equal(e.status, 200);
  assert.deepEqual(state(c.ws), { modules: ['growth'], status: 'active', leads: 100, calls: 120, countries: 1, town: false, weekly: false });
  assert.equal(workspaces(c.user), 1); assert.equal(leads(c), 1); assert.equal(order().workspace_id, c.ws);
  assert.deepEqual(log.slice(before), [['cancel', old]]);
  assert.equal(subs.get(order().stripe_subscription).status, 'active');
  assert.deepEqual(mails[0].upgrade, { stopped: ['REV Lead Gen Taster (30 leads a month)'] }); assert.equal(mails.length, 1); assert.equal(alerts.length, 0);
  // Stripe repeats the payment event, then reports the old plan ended: nothing changes.
  await pay(s, e.id); await pay(s); await event('customer.subscription.deleted', { id: old, customer: c.first.stripe_customer });
  assert.equal(log.length, before + 1); assert.equal(mails.length, 1); assert.equal(state(c.ws).status, 'active'); assert.equal(state(c.ws).leads, 100);
  // The refund of the old Taster month does not touch the new plan either.
  await event('charge.refunded', { amount: 2900, amount_refunded: 2900, customer: c.first.stripe_customer }); assert.equal(state(c.ws).status, 'active');
});
await check('Starter to Pro takes off the £199 already paid; then Suite takes off £299 and opens every tool', async () => {
  const c = await customer(['lead_generation']);
  await unlock(c, ['lead_pro']); assert.equal(last().amount_total, 10000); assert.match(last().form.get('custom_text[submit][message]'), /£199 of setup/);
  await pay(); assert.deepEqual([state(c.ws).leads, state(c.ws).countries, state(c.ws).weekly, state(c.ws).calls], [300, 5, true, 360]);
  await unlock(c, ['suite']); assert.equal(last().amount_total, 20000); await pay();
  assert.deepEqual(state(c.ws).modules, ['customers', 'growth', 'rev', 'scheduling']); assert.equal(leads(c), 1);
  const active = [...subs.values()].filter((x) => x.status === 'active' && sql(`select count(*) from rev_billing_private.purchases where id='${x.metadata.purchase}' and workspace_id='${c.ws}'`) === '1');
  assert.equal(active.length, 1);
  assert.deepEqual((await app(c.user, { action: 'options', workspaceId: c.ws })).body.options, []);
});
await check('Add Scheduling to the Taster: both work, lead plan untouched, nothing stopped; cancelling one leaves the other', async () => {
  const c = await customer(['lead_taster']); const before = log.length;
  await unlock(c, ['scheduling']); await pay();
  assert.deepEqual([state(c.ws).modules, state(c.ws).leads, state(c.ws).town], [['growth', 'scheduling'], 30, true]); assert.equal(log.length, before);
  const add = order();
  await event('customer.subscription.deleted', { id: add.stripe_subscription, customer: add.stripe_customer });
  assert.deepEqual([state(c.ws).modules, state(c.ws).status], [['growth'], 'active']);
  await event('customer.subscription.deleted', { id: c.first.stripe_subscription, customer: c.first.stripe_customer });
  assert.equal(state(c.ws).status, 'paused'); assert.equal(leads(c), 1);
  // Coming back later opens the same account.
  await unlock(c, ['lead_generation']); assert.equal(last().amount_total, 19900); await pay();
  assert.deepEqual([state(c.ws).status, state(c.ws).leads, leads(c)], ['active', 100, 1]);
});
await check('Order with Starter + Scheduling + website care: upgrading removes only the Starter line', async () => {
  const c = await customer(['lead_generation', 'scheduling', 'web_starter'], { carePlan: 'care_starter' });
  const sub = subs.get(c.first.stripe_subscription); assert.equal(sub.items.data.length, 3);
  await unlock(c, ['lead_pro']); await pay();
  assert.equal(sub.status, 'active'); assert.deepEqual(sub.items.data.map((i) => i.price.product).sort(), ['rev_care_starter', 'rev_scheduling']);
  assert.deepEqual(state(c.ws).modules, ['growth', 'scheduling']);
});
await check('Old plan cannot be stopped at first: customer still gets access, one alert, Stripe retries, then it stops', async () => {
  const c = await customer(['lead_taster']); alerts.length = 0; stripe.fail = 'api_error';
  await unlock(c, ['lead_generation']); const s = last(); const e = await pay(); assert.equal(e.status, 500);
  assert.equal(state(c.ws).leads, 100); assert.equal((await pay(s, e.id)).status, 500); assert.equal(alerts.length, 1); assert.match(alerts[0], /could not be stopped/);
  stripe.fail = null; assert.equal((await pay(s, e.id)).status, 200); assert.equal(subs.get(c.first.stripe_subscription).status, 'canceled');
});
await check('Two checkout tabs both paid: one account, and Mike is told about the double payment', async () => {
  const c = await customer(['lead_taster']); alerts.length = 0;
  await unlock(c, ['lead_generation']); const a = last(); await unlock(c, ['lead_generation']); const b = last(); assert.notEqual(a.id, b.id);
  await pay(a); await pay(b); assert.equal(workspaces(c.user), 1); assert.equal(alerts.length, 1); assert.match(alerts[0], /paying twice/);
});
await check('Refused: staff, strangers, lower plans, things already owned, prices from the browser, wrong Stripe mode, no sign-in', async () => {
  const c = await customer(['lead_pro']); const other = await customer(['lead_taster']);
  sql(`insert into public.workspace_members (workspace_id,user_id,role,status) values ('${c.ws}','${other.user}','member','active')`);
  const n = sessions.size;
  assert.equal((await unlock({ ...c, user: other.user }, ['scheduling'])).status, 403);
  assert.equal((await app(other.user, { action: 'options', workspaceId: c.ws })).body.reason, 'not_owner');
  for (const p of [['lead_generation'], ['lead_pro'], ['lead_trial'], ['web_starter'], ['suite', 'scheduling'], []]) assert.equal((await unlock(c, p)).status, 400, p.join());
  assert.equal((await unlock(c, ['scheduling'], randomUUID(), { live: true })).status, 403);
  assert.equal((await unlock(c, ['scheduling'], randomUUID(), { getUserId: async () => null })).status, 401);
  assert.equal((await unlock(c, ['scheduling'], randomUUID(), { isAllowedOrigin: () => false })).status, 403);
  assert.equal(sessions.size, n);
  const own = sql(`insert into public.workspaces (name, slug, status, created_by) values ('Own','own-${short()}','active','${c.user}') returning id`);
  sql(`insert into public.workspace_members (workspace_id,user_id,role,status) values ('${own}','${c.user}','owner','active')`);
  assert.equal((await app(c.user, { action: 'options', workspaceId: own })).body.reason, 'not_a_bought_account');
});
await check('Double tap reuses one checkout; the same key cannot be reused by someone else', async () => {
  const c = await customer(['lead_taster']), d = await customer(['lead_taster']), key = randomUUID(); const n = sessions.size;
  await unlock(c, ['scheduling'], key); assert.equal((await unlock(c, ['scheduling'], key)).status, 200); assert.equal(sessions.size, n + 1);
  assert.equal((await unlock(d, ['scheduling'], key)).status, 400);
});
await check('Website: same email and business name joins the account and stops the old plan; another business name stays separate', async () => {
  const c = await customer(['lead_taster']); alerts.length = 0;
  await site(['lead_generation'], c.email, '  ' + c.name.toUpperCase() + '. '); assert.equal(last().amount_total, 19900); await pay();
  assert.equal(workspaces(c.user), 1); assert.equal(state(c.ws).leads, 100); assert.equal(subs.get(c.first.stripe_subscription).status, 'canceled');
  assert.equal(alerts.length, 1); assert.match(alerts[0], /bought again on the website/);
  await site(['lead_taster'], c.email, 'A different business'); await pay(); assert.equal(workspaces(c.user), 2); assert.equal(state(c.ws).leads, 100);
});
await check('Scheduling owner adding the Taster pays the first month today', async () => {
  const c = await customer(['scheduling']); await unlock(c, ['lead_taster']);
  assert.equal(last().form.get('mode'), 'subscription'); assert.equal(last().amount_total, 2900); await pay();
  assert.deepEqual([state(c.ws).modules, state(c.ws).leads, state(c.ws).town], [['growth', 'scheduling'], 30, true]);
});
await check('Everything already paid for covers the setup: the first month is paid today and no second plan starts', async () => {
  const c = await customer(['lead_pro', 'team', 'crm']); // 299 + 129 + 99 is more than the Suite's 499
  await unlock(c, ['suite']); assert.equal(last().form.get('mode'), 'subscription'); assert.equal(last().amount_total, 19900);
  const n = subs.size; await pay(); assert.equal(subs.size, n + 1); assert.equal(subs.get(c.first.stripe_subscription).status, 'canceled');
  assert.equal(state(c.ws).modules.length, 4);
});
await check('Back after a refund: same account opens again and the refunded plan can no longer charge', async () => {
  const c = await customer(['lead_taster']); await event('charge.refunded', { amount: 2900, amount_refunded: 2900, customer: c.first.stripe_customer });
  assert.equal(state(c.ws).status, 'paused'); assert.equal(subs.get(c.first.stripe_subscription).status, 'active');
  const o = (await app(c.user, { action: 'options', workspaceId: c.ws })).body; assert.equal(o.canBuy, true); assert.deepEqual(o.current, []);
  assert.ok(o.options.some((x) => x.product === 'lead_taster')); await unlock(c, ['lead_taster']); await pay();
  assert.equal(state(c.ws).status, 'active'); assert.equal(leads(c), 1); assert.equal(subs.get(c.first.stripe_subscription).status, 'canceled'); assert.equal(subs.get(order().stripe_subscription).status, 'active');
});
await check('Before the new payment code is live, the current code still makes one account per order', async () => {
  const c = await customer(['lead_taster']); const now = db.provision;
  db.provision = async (p, u) => { const r = await client.rpc('rev_purchase_provision', { p_purchase: p, p_owner: u }); if (r.error) throw r.error; return r.data; };
  try { await site(['lead_generation'], c.email, c.name); await pay(); } finally { db.provision = now; }
  assert.equal(workspaces(c.user), 2); assert.deepEqual([state(c.ws).status, state(c.ws).leads], ['active', 30]); assert.equal(subs.get(c.first.stripe_subscription).status, 'active');
});
console.log(failed ? `${failed} FAILED` : 'ALL PASSED'); process.exitCode = failed ? 1 : 0;
