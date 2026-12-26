// End-to-end check of the REV self-serve purchase against the LOCAL Supabase stack.
// Uses the real migration, RPCs, Supabase Auth and webhook code; only Stripe is simulated
// (sessions are built from the same form the real server sends, events are properly signed).
// Run: npx supabase start, then node scripts/verify-rev-purchase-local.mjs
import { spawnSync } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import assert from 'node:assert/strict';
import { createClient } from '@supabase/supabase-js';
import { handleCheckoutHttp, handleWebhookHttp, stripeSignature } from '../supabase/functions/_shared/revPurchase.mjs';
import { makePurchaseAuth, makePurchaseDb } from '../supabase/functions/_shared/revPurchaseDb.mjs';

const status = spawnSync('npx', ['--yes', 'supabase@2.117.0', 'status', '-o', 'env'], { encoding: 'utf8' });
const env = Object.fromEntries(status.stdout.split('\n').filter(l => l.includes('=')).map(l => {
  const i = l.indexOf('='); return [l.slice(0, i), l.slice(i + 1).replace(/^"|"$/g, '')];
}));
if (!env.API_URL?.includes('127.0.0.1') && !env.API_URL?.includes('localhost')) throw new Error('Local stack only');
const sql = (q) => {
  const r = spawnSync('docker', ['exec', '-i', 'supabase_db_revive-app', 'psql', '-U', 'postgres', '-v', 'ON_ERROR_STOP=1', '-tAq'], { input: q, encoding: 'utf8' });
  if (r.status !== 0) throw new Error(r.stderr);
  return r.stdout.trim();
};
const client = createClient(env.API_URL, env.SERVICE_ROLE_KEY, { auth: { persistSession: false, autoRefreshToken: false } });
const db = makePurchaseDb(client);
const invitesSent = [];
const auth = { ...makePurchaseAuth(client, 'https://rev11.test'), sendSetPasswordEmail: async (e) => { invitesSent.push(e); } };

// Simulated Stripe: the session amount is the sum of the line items the server sent.
const sessions = new Map(); let creates = 0;
const stripe = {
  async createSession(form, idem) {
    creates++;
    // Like Stripe: with a trial, monthly items are not charged today.
    const trial = form.has('subscription_data[trial_period_days]');
    const amount = [...form.entries()].filter(([k]) => k.endsWith('[price_data][unit_amount]'))
      .filter(([k]) => !(trial && form.has(k.replace('[unit_amount]', '[recurring][interval]'))))
      .reduce((s, [, v]) => s + Number(v), 0);
    const s = { id: 'cs_test_' + randomUUID().replace(/-/g, ''), livemode: false, amount_total: amount, currency: 'gbp',
      client_reference_id: form.get('client_reference_id'), metadata: { purchase: form.get('metadata[purchase]') },
      status: 'open', url: 'https://checkout.stripe.com/c/pay/test', idem, form };
    s.pi = 'pi_' + s.id.slice(-12);
    sessions.set(s.id, s); return s;
  },
  async getSession(id) { return sessions.get(id); },
  async getPaymentIntent(id) {
    const s = [...sessions.values()].find((x) => x.pi === id);
    return { id, status: 'succeeded', customer: 'cus_' + s.id.slice(-8), payment_method: 'pm_' + s.id.slice(-8), metadata: { purchase: s.metadata.purchase } };
  },
  products: new Set(),
  async ensureProduct(id) { this.products.add(id); },
  subs: new Map(), failPlans: false,
  async createSubscription(form, idem) {
    if (this.failPlans) { const e = new Error('stripe_error'); e.code = 'card_declined'; throw e; }
    if (!this.subs.has(idem)) this.subs.set(idem, { id: 'sub_' + randomUUID().replace(/-/g, '').slice(0, 14), metadata: { purchase: form.get('metadata[purchase]') }, form });
    return this.subs.get(idem);
  },
};
const alerts = [];
const ORIGIN = 'https://revivementors.com';
const checkoutDeps = { enabled: true, allowedOrigins: new Set([ORIGIN]), origin: ORIGIN, db, stripe };
const SECRET = 'whsec_localtest';
const hookDeps = { webhookSecret: SECRET, db, auth, stripe, alert: async (t) => { alerts.push(t); }, invites: { enabled: true } };

async function buy(products, email = `owner-${randomUUID().slice(0, 8)}@example.test`, requestKey = randomUUID(), carePlan) {
  const body = JSON.stringify({ requestKey, email, contactName: 'Sam Test', businessName: 'Fictional Garage Ltd', products, ...(carePlan ? { carePlan } : {}) });
  const r = await handleCheckoutHttp(new Request('https://fn.test', { method: 'POST', body, headers: { origin: ORIGIN } }), checkoutDeps);
  return { status: r.status, body: await r.json(), email, requestKey };
}
const lastSession = () => [...sessions.values()].at(-1);
async function send(type, s, extra = {}, eventId = 'evt_' + randomUUID().replace(/-/g, '')) {
  const event = { id: eventId, livemode: false, type, data: { object: { ...s, customer: 'cus_' + s.id.slice(-8),
    subscription: s.form?.get('mode') === 'subscription' ? 'sub_' + s.id.slice(-8) : null, payment_intent: s.pi ?? null, ...extra } } };
  const raw = JSON.stringify(event); const t = Math.floor(Date.now() / 1000);
  const r = await handleWebhookHttp(new Request('https://fn.test', { method: 'POST', body: raw,
    headers: { 'stripe-signature': `t=${t},v1=${await stripeSignature(raw, SECRET, t)}` } }), hookDeps);
  return { status: r.status, body: await r.json(), eventId };
}
const purchaseOf = (s) => JSON.parse(sql(`select row_to_json(p) from rev_billing_private.purchases p where stripe_session='${s.id}'`));
const results = [];
async function check(name, fn) {
  try { await fn(); results.push(['PASS', name]); } catch (e) { results.push(['FAIL', name, e.message]); }
}

// Setup: Mike's REV WEB pilot workspace (no entitlements row = unchanged behaviour) and intake settings.
const mike = await auth.createUser(`mike-${randomUUID().slice(0, 6)}@example.test`, {});
sql(`do $$ declare w uuid; begin
  insert into public.workspaces(name,slug,created_by) values('REV WEB Pilot (local)','rev-web-pilot-local-${mike.slice(0, 6)}','${mike}') returning id into w;
  insert into public.workspace_members(workspace_id,user_id,role) values(w,'${mike}','owner');
  delete from rev_web_private.intake_settings;
  insert into rev_web_private.intake_settings(workspace_id,notify_to,enabled) values(w,'info@example.test',true);
end $$;`);
const pilot = sql(`select workspace_id from rev_web_private.intake_settings`);

await check('prices come from the server catalogue (Scheduling: £99 setup today, £35/month from day 30)', async () => {
  const r = await buy(['scheduling']);
  assert.equal(r.status, 200);
  assert.equal(lastSession().amount_total, 9900);
});
await check('unknown module or extra price field is refused', async () => {
  assert.equal((await buy(['free_stuff'])).status, 400);
  const body = JSON.stringify({ requestKey: randomUUID(), email: 'a@b.test', contactName: 'A', businessName: 'B', products: ['scheduling'], price: 1 });
  const r = await handleCheckoutHttp(new Request('https://fn.test', { method: 'POST', body, headers: { origin: ORIGIN } }), checkoutDeps);
  assert.equal(r.status, 400);
});
await check('a bundle cannot be bought with something it already includes', async () => {
  assert.equal((await buy(['team', 'scheduling'])).status, 400);
  assert.equal((await buy(['suite', 'crm'])).status, 400);
  assert.equal((await buy(['suite', 'team'])).status, 400);
});
await check('Complete Suite: £499 setup today (monthly from day 30), opens Scheduling, CRM, REV and Growth', async () => {
  await buy(['suite']); const s = lastSession();
  assert.equal(s.amount_total, 49900);
  await send('checkout.session.completed', s, { payment_status: 'paid' });
  assert.deepEqual(purchaseOf(s).modules, ['customers', 'growth', 'rev', 'scheduling']);
});
await check('website rules: one package, one campaign, brand pack not with a logo, care plan needs a website', async () => {
  assert.equal((await buy(['web_starter', 'web_business'])).status, 400);
  assert.equal((await buy(['social_ad', 'social_reels'])).status, 400);
  assert.equal((await buy(['brand_pack', 'logo'])).status, 400);
  assert.equal((await buy(['scheduling'], undefined, undefined, 'care_growth')).status, 400);
});
let combo;
await check('one basket: Business website + logo + Team + care plan = £349.50 deposit + £49 logo in full + £129 setup = £527.50 today', async () => {
  const r = await buy(['web_business', 'logo', 'team'], undefined, undefined, 'care_growth');
  assert.equal(r.status, 200);
  const s = lastSession();
  assert.equal(s.amount_total, 34950 + 4900 + 12900);
  assert.equal(s.form.get('mode'), 'payment');
  await send('checkout.session.completed', s, { payment_status: 'paid' });
  combo = purchaseOf(s);
  assert.equal(combo.status, 'provisioned');
  assert.deepEqual(combo.modules, ['scheduling']);
  assert.ok(combo.workspace_id);
  assert.equal(combo.website_total_pence, 74800);
  assert.equal(combo.care_plan, 'care_growth');
  const deal = JSON.parse(sql(`select row_to_json(o) from public.opportunities o where id='${combo.website_opportunity_id}'`));
  assert.equal(deal.stage, 'won'); assert.match(deal.title, /^Website build/);
  assert.equal(deal.metadata.balance_due_pence, 34950); assert.equal(deal.metadata.care_plan, 'care_growth');
  assert.ok(combo.sales_opportunity_id);
  combo.session = s;
});
await check('monthly plan (Team £45 + Care Growth £79) starts the same day next month, from the saved card, once only', async () => {
  const p = purchaseOf(combo.session);
  assert.equal(p.monthly_plan_status, 'created');
  const sub = stripe.subs.get(`rev-plan-${p.id}`);
  assert.equal(p.stripe_subscription, sub.id);
  assert.equal(sub.form.get('proration_behavior'), 'none');
  assert.equal(sub.form.get('default_payment_method'), 'pm_' + combo.session.id.slice(-8));
  const items = [0, 1].map((i) => [sub.form.get(`items[${i}][price_data][product]`), sub.form.get(`items[${i}][price_data][unit_amount]`)]);
  assert.deepEqual(items, [['rev_care_growth', '7900'], ['rev_team', '4500']]);
  const days = (Number(sub.form.get('billing_cycle_anchor')) * 1000 - Date.parse(p.paid_at)) / 864e5;
  assert.ok(days > 27 && days < 32, String(days));
  const before = stripe.subs.size;
  await send('checkout.session.completed', combo.session, { payment_status: 'paid' });
  await send('checkout.session.completed', combo.session, { payment_status: 'paid' });
  assert.equal(stripe.subs.size, before);
});
await check('if the monthly plan cannot be made: account still created, Mike alerted once, retried until it works', async () => {
  stripe.failPlans = true; const a0 = alerts.length;
  await buy(['suite']); const s = lastSession();
  const e1 = await send('checkout.session.completed', s, { payment_status: 'paid' });
  assert.equal(e1.status, 500);
  let p = purchaseOf(s);
  assert.equal(p.status, 'provisioned'); assert.equal(p.monthly_plan_status, 'failed'); assert.equal(p.monthly_plan_error, 'card_declined');
  assert.equal((await send('checkout.session.completed', s, { payment_status: 'paid' }, e1.eventId)).status, 500);
  assert.equal(alerts.length - a0, 1);
  stripe.failPlans = false;
  assert.equal((await send('checkout.session.completed', s, { payment_status: 'paid' }, e1.eventId)).status, 200);
  p = purchaseOf(s);
  assert.equal(p.monthly_plan_status, 'created'); assert.ok(p.stripe_subscription);
});
await check('website-only order (Klarna-friendly one-off payment): no REV account, build job recorded', async () => {
  const before = Number(sql(`select count(*) from auth.users`));
  await buy(['web_starter', 'social_posts']); const s = lastSession();
  assert.equal(s.amount_total, 17450 + 7450);
  await send('checkout.session.completed', s, { payment_status: 'paid', subscription: null });
  const p = purchaseOf(s);
  assert.equal(p.status, 'provisioned'); assert.equal(p.workspace_id, null); assert.equal(p.owner_user_id, null);
  assert.ok(p.website_opportunity_id); assert.equal(p.sales_opportunity_id, null);
  assert.equal(Number(sql(`select count(*) from auth.users`)), before);
});
await check('double tap on Buy reuses one checkout session', async () => {
  const before = creates; const key = randomUUID(); const email = `tap-${randomUUID().slice(0, 6)}@example.test`;
  await buy(['crm'], email, key); await buy(['crm'], email, key);
  assert.equal(creates - before, 1);
});

let paid;
await check('card payment: one workspace, owner login, only Scheduling + Annual Leave area, set-password email', async () => {
  await buy(['scheduling', 'annual_leave']); const s = lastSession();
  const r = await send('checkout.session.completed', s, { payment_status: 'paid' });
  assert.equal(r.status, 200);
  paid = purchaseOf(s);
  assert.equal(paid.status, 'provisioned');
  assert.deepEqual(paid.modules, ['scheduling']);
  assert.equal(sql(`select count(*) from public.workspace_members where workspace_id='${paid.workspace_id}' and role='owner' and user_id='${paid.owner_user_id}'`), '1');
  assert.equal(sql(`select public.has_rev_module_access('${paid.workspace_id}','${paid.owner_user_id}','scheduling')`), 't');
  assert.equal(sql(`select public.has_rev_module_access('${paid.workspace_id}','${paid.owner_user_id}','growth')`), 'f');
  const shown = sql(`select set_config('request.jwt.claims','{"sub":"${paid.owner_user_id}","role":"authenticated"}',true), public.get_rev_workspace_module_access('${paid.workspace_id}')->>'modules'`);
  assert.match(shown, /\["scheduling"\]$/);
  assert.ok(invitesSent.includes(paid.email));
  paid.session = s;
});
await check('sale recorded once as "won" in the REV WEB pipeline', async () => {
  assert.equal(sql(`select count(*) from public.opportunities where workspace_id='${pilot}' and stage='won' and metadata->>'purchase_id'='${paid.id}'`), '1');
});
await check('same event repeated, and 12 parallel repeats: still one workspace, one invite', async () => {
  const again = await send('checkout.session.completed', paid.session, { payment_status: 'paid' }, 'evt_repeat_' + paid.id.slice(0, 8));
  await Promise.all(Array.from({ length: 12 }, () => send('checkout.session.completed', paid.session, { payment_status: 'paid' }, again.eventId)));
  await send('checkout.session.async_payment_succeeded', paid.session, { payment_status: 'paid' });
  assert.equal(sql(`select count(*) from public.workspaces where id in (select workspace_id from public.workspace_entitlements where purchase_id='${paid.id}')`), '1');
  assert.equal(sql(`select count(*) from public.workspace_members where user_id='${paid.owner_user_id}'`), '1');
  assert.equal(invitesSent.filter(e => e === paid.email).length, 1);
});
await check('existing workspaces without a purchase keep every module', async () => {
  assert.equal(sql(`select public.has_rev_module_access('${pilot}','${mike}','growth') and public.has_rev_module_access('${pilot}','${mike}','programme')`), 't');
});
await check('Klarna-style delayed payment: nothing until approved, then one workspace', async () => {
  await buy(['lead_generation']); const s = lastSession();
  await send('checkout.session.completed', s, { payment_status: 'unpaid' });
  assert.equal(purchaseOf(s).status, 'awaiting_payment');
  assert.equal(purchaseOf(s).workspace_id, null);
  await send('checkout.session.async_payment_succeeded', s, { payment_status: 'paid' });
  const p = purchaseOf(s);
  assert.equal(p.status, 'provisioned'); assert.deepEqual(p.modules, ['growth']);
});
await check('failed delayed payment creates nothing', async () => {
  await buy(['email_automation']); const s = lastSession();
  await send('checkout.session.completed', s, { payment_status: 'unpaid' });
  await send('checkout.session.async_payment_failed', s, { payment_status: 'unpaid' });
  const p = purchaseOf(s); assert.equal(p.status, 'failed'); assert.equal(p.workspace_id, null);
});
await check('abandoned checkout expires and creates nothing', async () => {
  await buy(['crm']); const s = lastSession();
  await send('checkout.session.expired', s, { payment_status: 'unpaid' });
  const p = purchaseOf(s); assert.equal(p.status, 'expired'); assert.equal(p.workspace_id, null);
});
await check('wrong amount in a signed event is held for review, not provisioned', async () => {
  await buy(['crm']); const s = lastSession();
  await send('checkout.session.completed', s, { payment_status: 'paid', amount_total: 100 });
  const p = purchaseOf(s); assert.equal(p.workspace_id, null); assert.equal(p.failure_code, 'amount_mismatch');
});
await check('bad signature is rejected and changes nothing', async () => {
  const before = sql(`select count(*) from rev_billing_private.stripe_events`);
  const r = await handleWebhookHttp(new Request('https://fn.test', { method: 'POST', body: '{"id":"evt_x","livemode":false}', headers: { 'stripe-signature': 't=1,v1=00' } }), hookDeps);
  assert.equal(r.status, 400);
  assert.equal(sql(`select count(*) from rev_billing_private.stripe_events`), before);
});
await check('a customer who already has a REV login is reused, not duplicated', async () => {
  const email = `existing-${randomUUID().slice(0, 6)}@example.test`;
  const existing = await auth.createUser(email, {});
  await buy(['crm'], email); const s = lastSession();
  await send('checkout.session.completed', s, { payment_status: 'paid' });
  assert.equal(purchaseOf(s).owner_user_id, existing);
});
await check('full refund pauses access (nothing deleted); repeat refund event is harmless', async () => {
  const s = paid.session;
  const refund = await send('charge.refunded', s, { object: 'charge', amount: 21300, amount_refunded: 21300, customer: 'cus_' + s.id.slice(-8) });
  await send('charge.refunded', s, { amount: 21300, amount_refunded: 21300, customer: 'cus_' + s.id.slice(-8) }, refund.eventId);
  assert.equal(sql(`select status from public.workspace_entitlements where purchase_id='${paid.id}'`), 'paused');
  assert.equal(sql(`select public.has_rev_module_access('${paid.workspace_id}','${paid.owner_user_id}','scheduling')`), 'f');
  assert.equal(sql(`select count(*) from public.workspaces where id='${paid.workspace_id}'`), '1');
});
await check('browser roles cannot call purchase functions or read billing tables', async () => {
  const anon = createClient(env.API_URL, env.ANON_KEY, { auth: { persistSession: false } });
  const { error } = await anon.rpc('rev_purchase_provision', { p_purchase: paid.id, p_owner: paid.owner_user_id });
  assert.ok(error);
  const { error: e2 } = await anon.rpc('rev_purchase_start', { p_request_key: randomUUID(), p_email: 'a@b.test', p_contact_name: 'a', p_business_name: 'b', p_products: ['crm'] });
  assert.ok(e2);
  const { data } = await anon.from('workspace_entitlements').select('*');
  assert.ok(!data?.length);
});

await check('Taster £29 charged today as a subscription (no trial, no extra plan); the old 9-day trial is refused; lead allowance set', async () => {
  sql(`create schema if not exists rev_leads_private; create table if not exists rev_leads_private.workspace_limits (
    workspace_id uuid primary key, monthly_leads integer not null default 100, updated_at timestamptz not null default now())`);
  await buy(['lead_taster']); const taster = lastSession();
  assert.equal(taster.amount_total, 2900);
  await send('checkout.session.completed', taster, { payment_status: 'paid' });
  const tp = purchaseOf(taster);
  assert.equal(sql(`select monthly_leads from rev_leads_private.workspace_limits where workspace_id='${tp.workspace_id}'`), '30');
  assert.equal(taster.form.get('mode'), 'subscription');
  assert.equal(taster.form.has('subscription_data[trial_period_days]'), false);
  assert.equal(tp.monthly_plan_status, 'not_needed');
  assert.equal((await buy(['lead_trial'])).status, 400);
});

for (const r of results) console.log(r.join(' | '));
const failed = results.filter(r => r[0] === 'FAIL').length;
console.log(`${results.length - failed}/${results.length} passed`);
process.exitCode = failed ? 1 : 0;
