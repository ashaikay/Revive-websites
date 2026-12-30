import test from 'node:test';
import assert from 'node:assert/strict';
import {
  assertTestKey, parsePurchaseInput, checkoutForm, monthlyStart, ensureMonthlyPlan, startCheckout, verifyStripeEvent, stripeSignature,
  handleStripeEvent, handleCheckoutHttp, handleWebhookHttp, InputError,
} from './revPurchase.mjs';

const KEY = '2f1d7c1e-3b4a-4c5d-8e6f-7a8b9c0d1e2f';
const input = { requestKey: KEY, email: ' Owner@Garage.test ', contactName: 'Sam Test', businessName: 'Test Garage', products: ['scheduling', 'annual_leave'] };
const purchase = (over = {}) => ({ id: 'p1', status: 'new', email: 'owner@garage.test', session: null, setup: 29800, monthly: 7800,
  firstPayment: 37600, lines: [{ product: 'annual_leave', label: 'REV Annual Leave', setup: 9900, monthly: 2900 },
    { product: 'scheduling', label: 'REV Scheduling', setup: 19900, monthly: 4900 }], ...over });
const session = (over = {}) => ({ id: 'cs_test_1', livemode: false, amount_total: 37600, currency: 'gbp',
  client_reference_id: 'p1', status: 'open', url: 'https://checkout.stripe.com/c/pay/cs_test_1', ...over });

test('only Stripe test keys are accepted', () => {
  assert.throws(() => assertTestKey('sk_live_abc'));
  assert.throws(() => assertTestKey(''));
  assertTestKey('sk_test_abc123');
  assertTestKey('rk_test_abc123');
});

test('purchase input: browser sends products only, never prices', () => {
  const parsed = parsePurchaseInput(input);
  assert.equal(parsed.email, 'owner@garage.test');
  assert.deepEqual(parsed.products, ['annual_leave', 'scheduling']);
  assert.equal(parsed.carePlan, 'none');
  assert.equal(parsePurchaseInput({ ...input, carePlan: 'care_growth' }).carePlan, 'care_growth');
  assert.equal(parsePurchaseInput(input).buyer, 'individual');
  assert.equal(parsePurchaseInput({ ...input, buyer: 'business' }).buyer, 'business');
  assert.throws(() => parsePurchaseInput({ ...input, buyer: 'company' }), /invalid_request/);
  assert.throws(() => parsePurchaseInput({ ...input, carePlan: 'care_free' }), InputError);
  assert.throws(() => parsePurchaseInput({ ...input, total: 1 }), InputError);
  assert.throws(() => parsePurchaseInput({ ...input, products: ['scheduling', 'scheduling'] }), InputError);
  assert.throws(() => parsePurchaseInput({ ...input, products: [] }), InputError);
  assert.throws(() => parsePurchaseInput({ ...input, email: 'nope' }), InputError);
  assert.throws(() => parsePurchaseInput({ ...input, requestKey: 'x' }), InputError);
});

test('checkout form: pay today + monthly plan later (no trial), Taster as subscription, Klarna only for website-only baskets', () => {
  const f = checkoutForm(purchase(), 'https://revivementors.com', Date.UTC(2026, 11, 26, 12));
  assert.equal(f.get('mode'), 'payment');
  assert.equal(f.get('client_reference_id'), 'p1');
  assert.equal(f.get('customer_creation'), 'always');
  assert.equal(f.get('payment_intent_data[setup_future_usage]'), 'off_session');
  assert.equal(f.get('payment_intent_data[metadata][purchase]'), 'p1');
  assert.equal([...f.keys()].some(k => k.includes('trial') || k.includes('[recurring]') || k === 'submit_type'), false);
  assert.equal(f.get('line_items[0][price_data][unit_amount]'), '9900');
  assert.equal([...f.keys()].some(k => k.startsWith('payment_method_types')), false);
  assert.equal(f.get('excluded_payment_method_types[0]'), 'klarna');
  const web = checkoutForm(purchase({ monthly: 0, firstPayment: 34950, lines: [{ kind: 'website', label: 'Business website - 50% deposit', setup: 34950, monthly: 0 }] }), 'https://a.test');
  assert.equal(web.get('line_items[0][price_data][product_data][name]'), 'Business website - 50% deposit');
  assert.equal(web.get('mode'), 'payment');
  assert.equal(web.get('excluded_payment_method_types[0]'), 'billie');
  assert.equal(web.get('custom_text[submit][message]'), 'Items marked deposit are half paid today; the rest is due when your website is finished.');
  const flyer = checkoutForm(purchase({ monthly: 0, firstPayment: 2900, lines: [{ kind: 'addon', label: 'Flyer design', setup: 2900, monthly: 0 }] }), 'https://a.test');
  assert.equal(flyer.has('custom_text[submit][message]'), false);
  const webBiz = checkoutForm(purchase({ monthly: 0, firstPayment: 34950, lines: [{ kind: 'website', label: 'Business website - 50% deposit', setup: 34950, monthly: 0 }] }), 'https://a.test', Date.now(), 'business');
  assert.equal(webBiz.get('excluded_payment_method_types[0]'), 'klarna');
  assert.equal(webBiz.has('excluded_payment_method_types[1]'), false);
  assert.equal(web.get('payment_intent_data[setup_future_usage]'), null);
  const care = checkoutForm(purchase({ monthly: 7900, setup: 17450, firstPayment: 17450, trialDays: 30, lines: [{ kind: 'website', label: 'Starter website - 50% deposit', setup: 17450, monthly: 0 }, { kind: 'care', label: 'Care Growth', setup: 0, monthly: 7900 }] }), 'https://a.test', Date.UTC(2026, 11, 26, 12));
  assert.equal(care.get('mode'), 'payment');
  assert.equal(care.get('excluded_payment_method_types[0]'), 'billie');
  assert.equal(care.get('custom_text[submit][message]'), 'You pay £174.50 today. Then £79 a month, taken automatically from 26 January 2027 from the card you pay with now, until you cancel. Items marked deposit are half paid today; the rest is due when your website is finished.');
  const taster = checkoutForm(purchase({ monthly: 2900, setup: 0, firstPayment: 2900, trialDays: 0, lines: [{ kind: 'module', label: 'Taster', setup: 0, monthly: 2900 }] }), 'https://a.test');
  assert.equal(taster.get('mode'), 'subscription');
  assert.equal(taster.get('line_items[0][price_data][recurring][interval]'), 'month');
  assert.equal(taster.has('subscription_data[trial_period_days]'), false);
  const once = checkoutForm(purchase({ monthly: 0, firstPayment: 29800, lines: [{ label: 'X', setup: 29800, monthly: 0 }] }), 'https://a.test');
  assert.equal(once.get('mode'), 'payment');
});

test('monthly plan starts the same day next month (last day for short months)', () => {
  assert.equal(new Date(monthlyStart(Date.UTC(2026, 11, 26, 12))).toISOString(), '2027-01-26T11:59:00.000Z');
  assert.equal(new Date(monthlyStart(Date.UTC(2027, 0, 31, 9))).toISOString(), '2027-02-28T08:59:00.000Z');
  assert.equal(new Date(monthlyStart(Date.UTC(2027, 11, 15, 0))).toISOString(), '2028-01-14T23:59:00.000Z');
});

test('monthly plan: created once from the saved card, never twice; failure alerts once and retries', async () => {
  const state = { planStatus: 'pending', calls: [], alerts: [] };
  const db = {
    planInfo: async () => ({ planStatus: state.planStatus, paymentIntent: 'pi_1', customer: 'cus_1', paidAt: '2026-12-26T12:00:00Z',
      items: [{ product: 'care_growth', label: 'Care Growth', monthly: 7900 }] }),
    planResult: async (id, sub, start, err) => { const first = !!err && state.planStatus !== 'failed';
      state.planStatus = sub ? 'created' : 'failed'; state.calls.push(['result', sub, start, err]); return { firstFailure: first }; },
  };
  let fail = true;
  const stripe = {
    getPaymentIntent: async () => ({ status: 'succeeded', customer: 'cus_1', payment_method: 'pm_1', metadata: { purchase: 'p1' } }),
    ensureProduct: async (id) => state.calls.push(['product', id]),
    createSubscription: async (form, key) => { state.calls.push(['sub', form.get('billing_cycle_anchor'), form.get('proration_behavior'), form.get('default_payment_method'), key]);
      if (fail) { const e = new Error('stripe_error'); e.code = 'card_declined'; throw e; } return { id: 'sub_1', metadata: { purchase: 'p1' } }; },
  };
  const alert = async (t) => state.alerts.push(t);
  const now = Date.UTC(2026, 11, 26, 13);
  await assert.rejects(ensureMonthlyPlan('p1', { db, stripe, alert, nowMs: now }));
  await assert.rejects(ensureMonthlyPlan('p1', { db, stripe, alert, nowMs: now }));
  assert.equal(state.alerts.length, 1);
  fail = false;
  assert.equal((await ensureMonthlyPlan('p1', { db, stripe, alert, nowMs: now })).plan, 'created');
  assert.equal((await ensureMonthlyPlan('p1', { db, stripe, alert, nowMs: now })).plan, 'created');
  const subs = state.calls.filter(c => c[0] === 'sub');
  assert.equal(subs.length, 3);
  assert.deepEqual(subs[2], ['sub', String(Date.UTC(2027, 0, 26, 11, 59) / 1000), 'none', 'pm_1', 'rev-plan-p1']);
  assert.deepEqual(state.calls.at(-1), ['result', 'sub_1', '2027-01-26T11:59:00.000Z', null]);
});

test('startCheckout binds one session; a double tap reuses the open session', async () => {
  const calls = { create: 0, bind: [] };
  let stored = purchase();
  const deps = {
    origin: 'https://revivementors.com',
    db: { start: async () => stored, bind: async (id, s, a) => { calls.bind.push([id, s, a]); stored = { ...stored, status: 'checkout', session: s }; } },
    stripe: { createSession: async (_f, key) => { calls.create++; assert.equal(key, 'rev-purchase-p1'); return session(); }, getSession: async () => session() },
  };
  assert.equal((await startCheckout(input, deps)).url, session().url);
  assert.equal((await startCheckout(input, deps)).url, session().url);
  assert.equal(calls.create, 1);
  assert.deepEqual(calls.bind, [['p1', 'cs_test_1', 37600]]);
});

test('startCheckout refuses a live or wrong-amount session', async () => {
  const deps = (s) => ({ origin: 'https://a.test', db: { start: async () => purchase(), bind: async () => assert.fail('bound') },
    stripe: { createSession: async () => s } });
  await assert.rejects(startCheckout(input, deps(session({ livemode: true }))));
  await assert.rejects(startCheckout(input, deps(session({ amount_total: 100 }))));
  await assert.rejects(startCheckout(input, deps(session({ client_reference_id: 'other' }))));
});

const SECRET = 'whsec_testsecret';
async function signed(event, t = 1_700_000_000) {
  const raw = JSON.stringify(event);
  return { raw, header: `t=${t},v1=${await stripeSignature(raw, SECRET, t)}` };
}

test('webhook signature: valid accepted; tampered, stale, unsigned or live rejected', async () => {
  const e = { id: 'evt_1', livemode: false, type: 'x', data: { object: {} } };
  const { raw, header } = await signed(e);
  assert.equal((await verifyStripeEvent(raw, header, SECRET, 1_700_000_010)).id, 'evt_1');
  await assert.rejects(verifyStripeEvent(raw.replace('evt_1', 'evt_2'), header, SECRET, 1_700_000_010));
  await assert.rejects(verifyStripeEvent(raw, header, SECRET, 1_700_001_000));
  await assert.rejects(verifyStripeEvent(raw, '', SECRET, 1_700_000_010));
  await assert.rejects(verifyStripeEvent(raw, header, 'nope', 1_700_000_010));
  const live = await signed({ ...e, livemode: true });
  await assert.rejects(verifyStripeEvent(live.raw, live.header, SECRET, 1_700_000_010));
});

function fakeDeps({ action = 'provision', userId = null, created = true, invites = false } = {}) {
  const log = [];
  return { log, invites: { enabled: invites },
    db: {
      applyCheckoutEvent: async (e) => { log.push(['apply', e.type, e.amount]); return { purchase: 'p1', action }; },
      ownerLookup: async () => ({ email: 'owner@garage.test', contactName: 'Sam', businessName: 'Test Garage', userId }),
      provision: async (p, u) => { log.push(['provision', p, u]); return { workspace: 'w1', created }; },
      pause: async (e) => { log.push(['pause', e.type, e.customer, e.subscription]); return { action: 'paused' }; },
    },
    auth: { createUser: async (email) => { log.push(['createUser', email]); return 'u-new'; },
      sendSetPasswordEmail: async (email) => { log.push(['invite', email]); } },
  };
}
const completed = { id: 'evt_c', livemode: false, type: 'checkout.session.completed', data: { object: {
  id: 'cs_test_1', client_reference_id: 'p1', metadata: { purchase: 'p1' }, payment_status: 'paid', amount_total: 37600,
  currency: 'gbp', customer: 'cus_1', subscription: 'sub_1', payment_intent: null } } };

test('paid checkout creates the owner login and workspace; invite held unless switched on', async () => {
  const d = fakeDeps();
  const r = await handleStripeEvent(completed, d);
  assert.deepEqual(r.provisioned, { workspace: 'w1', created: true, invite: 'held' });
  assert.deepEqual(d.log.map(x => x[0]), ['apply', 'createUser', 'provision']);
  const on = fakeDeps({ invites: true, userId: 'u-existing' });
  await handleStripeEvent(completed, on);
  assert.deepEqual(on.log.map(x => x[0]), ['apply', 'provision', 'invite']);
  assert.equal(on.log[1][2], 'u-existing');
});

test('website-only order: no REV login or workspace, just the recorded order', async () => {
  const d = fakeDeps(); d.db.ownerLookup = async () => ({ email: 'a@b.test', needsWorkspace: false });
  const r = await handleStripeEvent(completed, d);
  assert.deepEqual(r.provisioned, { workspace: null, created: true, invite: 'not_needed' });
  assert.deepEqual(d.log.map(x => x[0]), ['apply', 'provision']);
  assert.equal(d.log[1][2], null);
});

test('repeat or unpaid events do not provision; a mismatched purchase is refused', async () => {
  const d = fakeDeps({ action: 'none' });
  await handleStripeEvent(completed, d);
  assert.deepEqual(d.log.map(x => x[0]), ['apply']);
  const bad = structuredClone(completed); bad.data.object.metadata.purchase = 'p2';
  await assert.rejects(handleStripeEvent(bad, fakeDeps()));
  const none = fakeDeps(); none.db.applyCheckoutEvent = async () => null;
  assert.equal((await handleStripeEvent(completed, none)).action, 'ignored');
});

test('full refund and ended subscription pause; partial refund does not', async () => {
  const d = fakeDeps();
  await handleStripeEvent({ id: 'evt_r', type: 'charge.refunded', data: { object: { amount: 37600, amount_refunded: 37600, customer: 'cus_1' } } }, d);
  await handleStripeEvent({ id: 'evt_p', type: 'charge.refunded', data: { object: { amount: 37600, amount_refunded: 100, customer: 'cus_1' } } }, d);
  await handleStripeEvent({ id: 'evt_s', type: 'customer.subscription.deleted', data: { object: { id: 'sub_1', customer: 'cus_1' } } }, d);
  assert.deepEqual(d.log, [['pause', 'charge.refunded', 'cus_1', null], ['pause', 'customer.subscription.deleted', 'cus_1', 'sub_1']]);
});

test('HTTP: webhook rejects bad signature with 400, retries failures with 500', async () => {
  const { raw, header } = await signed(completed);
  const req = (h) => new Request('https://x.test', { method: 'POST', body: raw, headers: h ? { 'stripe-signature': h } : {} });
  const base = { webhookSecret: SECRET, now: () => 1_700_000_001 };
  assert.equal((await handleWebhookHttp(req(null), { ...base, ...fakeDeps() })).status, 400);
  assert.equal((await handleWebhookHttp(req(header), { ...base, ...fakeDeps() })).status, 200);
  const broken = fakeDeps(); broken.db.provision = async () => { throw new Error('db down'); };
  assert.equal((await handleWebhookHttp(req(header), { ...base, ...broken })).status, 500);
});

test('HTTP: checkout is closed until switched on and only for approved website origins', async () => {
  const req = (origin) => new Request('https://x.test', { method: 'POST', body: JSON.stringify(input), headers: origin ? { origin } : {} });
  const deps = { enabled: true, allowedOrigins: new Set(['https://revivementors.com']), origin: 'https://revivementors.com',
    db: { start: async () => purchase(), bind: async () => {} }, stripe: { createSession: async () => session() } };
  assert.equal((await handleCheckoutHttp(req('https://revivementors.com'), { ...deps, enabled: false })).status, 503);
  assert.equal((await handleCheckoutHttp(req('https://evil.test'), deps)).status, 403);
  const ok = await handleCheckoutHttp(req('https://revivementors.com'), deps);
  assert.equal(ok.status, 200);
  assert.equal((await ok.json()).url, session().url);
});

test('live mode: needs a live key, live session and live event; never mixes with test', async () => {
  const { assertKey } = await import('./revPurchase.mjs');
  assert.throws(() => assertKey('sk_test_abc', true));
  assertKey('sk_live_abc123', true);
  assertKey('rk_live_abc123', true);
  const e = { id: 'evt_1', livemode: true, type: 'x', data: { object: {} } };
  const { raw, header } = await signed(e);
  assert.equal((await verifyStripeEvent(raw, header, SECRET, 1_700_000_010, 300, true)).id, 'evt_1');
  const t = await signed({ ...e, livemode: false });
  await assert.rejects(verifyStripeEvent(t.raw, t.header, SECRET, 1_700_000_010, 300, true));
  const liveSession = session({ id: 'cs_live_1', livemode: true, url: 'https://checkout.stripe.com/c/pay/cs_live_1' });
  const db = { start: async () => purchase(), bind: async () => ({}) };
  const r = await startCheckout(input, { db, stripe: { createSession: async () => liveSession }, origin: 'https://a.test', live: true });
  assert.equal(r.url, liveSession.url);
  await assert.rejects(startCheckout(input, { db, stripe: { createSession: async () => session() }, origin: 'https://a.test', live: true }));
  await assert.rejects(startCheckout(input, { db, stripe: { createSession: async () => liveSession }, origin: 'https://a.test' }));
});

test('trial converted to paid raises the lead allowance once; other subscription updates ignored', async () => {
  const calls = [];
  const deps = { db: { trialConverted: async (e) => { calls.push(e); return { action: 'trial_converted' }; } } };
  const ev = (status, prev) => ({ id: 'evt_t', type: 'customer.subscription.updated', data: { object: { id: 'sub_1', status }, previous_attributes: prev } });
  assert.equal((await handleStripeEvent(ev('active', { status: 'trialing' }), deps)).action, 'trial_converted');
  assert.equal((await handleStripeEvent(ev('active', { items: {} }), deps)).action, 'ignored');
  assert.equal(calls.length, 1);
});

test('welcome email: new buyer gets a set-password link; existing account signs in as usual; repeat-safe fallbacks', async () => {
  const { welcomeEmail } = await import('./revWelcomeEmail.mjs');
  const fresh = welcomeEmail({ contactName: 'Sam Lee', businessName: 'Test <Garage>', email: 'sam@garage.test',
    plans: ['REV Lead Gen Taster (30 leads a month)'], existing: false, link: 'https://x.test/verify?t=1&type=recovery', appUrl: 'https://rev11.netlify.app' });
  assert.equal(fresh.subject, 'Your REV account is ready');
  assert.match(fresh.html, /Set my password/);
  assert.match(fresh.html, /Test &lt;Garage&gt;/);
  assert.match(fresh.html, /sam@garage\.test/);
  assert.match(fresh.html, /REV Lead Gen Taster/);
  assert.match(fresh.text, /Forgot password/);
  assert.doesNotMatch(fresh.html + fresh.text, /password:\s*(?!https:)\S{6,}/i);
  const old = welcomeEmail({ contactName: '', businessName: 'Rev WeB', email: 'a@b.test', plans: [], existing: true,
    link: 'https://x.test/l', appUrl: 'https://rev11.netlify.app' });
  assert.equal(old.subject, 'Your new REV workspace is ready');
  assert.match(old.html, /Sign in to REV/);
  assert.match(old.html, /Never set one, or forgotten it\?/);
  assert.match(old.html, /href="https:\/\/x.test\/l"[^>]*>Set my password</);
  assert.match(old.text, /Set my password: https:\/\/x.test\/l/);

  // provision: welcome used when available, with existing flag and plan names (care plans left out)
  const d = fakeDeps({ invites: true, userId: 'u-existing' });
  d.db.planInfo = async () => ({ items: [{ product: 'lead_taster', label: 'Taster' }, { product: 'care_growth', label: 'Care' }] });
  d.auth.sendWelcome = async (x) => { d.log.push(['welcome', x.existing, x.plans.join()]); };
  const r = await handleStripeEvent(completed, d);
  assert.equal(r.provisioned.invite, 'welcome');
  assert.deepEqual(d.log.filter(x => x[0] === 'welcome'), [['welcome', true, 'Taster']]);
  // welcome fails -> plain Supabase email; both fail -> one alert, purchase still succeeds
  const f = fakeDeps({ invites: true });
  f.auth.sendWelcome = async () => { throw new Error('x'); };
  assert.equal((await handleStripeEvent(completed, f)).provisioned.invite, 'sent');
  const g = fakeDeps({ invites: true }); const alerts = [];
  g.auth.sendWelcome = async () => { throw new Error('x'); };
  g.auth.sendSetPasswordEmail = async () => { throw new Error('y'); };
  g.alert = async (t) => { alerts.push(t); };
  assert.equal((await handleStripeEvent(completed, g)).provisioned.invite, 'failed');
  assert.equal(alerts.length, 2); // welcome refused (with reason), then both failed
  assert.match(alerts[0], /welcome email was not sent \(x\)/);
  // welcome refused after its link used Supabase's one-a-minute allowance: plain email waits, then goes
  const h = fakeDeps({ invites: true }); const tasks = []; let tries = 0;
  h.auth.sendWelcome = async () => { throw new Error('welcome_send_failed_400 validation_error: API key is invalid'); };
  h.auth.sendSetPasswordEmail = async () => { tries++; if (tries === 1) { const e = new Error('invite_failed'); e.code = 'rate_limited'; throw e; } };
  h.later = (t) => tasks.push(t); h.waitMs = 0; h.alert = async () => {};
  assert.equal((await handleStripeEvent(completed, h)).provisioned.invite, 'queued');
  assert.equal(tasks.length, 1); await tasks[0](); assert.equal(tries, 2);
});
