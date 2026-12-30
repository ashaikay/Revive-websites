import test from 'node:test';
import assert from 'node:assert/strict';
import { InputError, checkoutForm, endReplacedPlans, makeStripe } from './revPurchase.mjs';
import { handleUpgradeHttp, parseUpgradeInput } from './revWorkspaceUpgrade.mjs';
import { welcomeEmail } from './revWelcomeEmail.mjs';

const WS = '2f1d7c1e-3b4a-4c5d-8e6f-7a8b9c0d1e2f', KEY = '3f1d7c1e-3b4a-4c5d-8e6f-7a8b9c0d1e2f', APP = 'https://rev11.test';

test('upgrade input: products only, no price or email from the browser is used', () => {
  assert.deepEqual(parseUpgradeInput({ action: 'options', workspaceId: WS }), { action: 'options', workspaceId: WS });
  const c = parseUpgradeInput({ action: 'checkout', workspaceId: WS, requestKey: KEY, products: ['scheduling'], setup: 1, email: 'x@y.test' });
  assert.deepEqual(Object.keys(c).sort(), ['action', 'products', 'requestKey', 'workspaceId']);
  for (const bad of [null, {}, { action: 'options' }, { action: 'buy', workspaceId: WS }, { action: 'checkout', workspaceId: WS, products: ['scheduling'] },
    { action: 'checkout', workspaceId: WS, requestKey: KEY, products: [] }, { action: 'checkout', workspaceId: WS, requestKey: KEY, products: ['a_b', 'a_b'] }]) {
    assert.throws(() => parseUpgradeInput(bad), InputError);
  }
});

test('upgrade HTTP: closed, other sites, no sign-in and preflight', async () => {
  const deps = { enabled: true, live: false, isAllowedOrigin: (o) => o === APP, getUserId: async () => 'u1', db: { upgradeOptions: async (...a) => a } };
  const req = (over = {}) => new Request('https://fn.test', { method: 'POST', headers: { origin: APP, authorization: 'Bearer t', ...over }, body: JSON.stringify({ action: 'options', workspaceId: WS }) });
  assert.deepEqual(await (await handleUpgradeHttp(req(), deps)).json(), ['u1', WS, false]);
  assert.equal((await handleUpgradeHttp(req({ origin: 'https://evil.test' }), deps)).status, 403);
  assert.equal((await handleUpgradeHttp(req(), { ...deps, enabled: false })).status, 503);
  assert.equal((await handleUpgradeHttp(req(), { ...deps, getUserId: async () => null })).status, 401);
  assert.equal((await handleUpgradeHttp(req({ authorization: '' }), deps)).status, 401);
  const pre = await handleUpgradeHttp(new Request('https://fn.test', { method: 'OPTIONS', headers: { origin: APP } }), deps);
  assert.equal(pre.status, 204); assert.match(pre.headers.get('access-control-allow-headers'), /authorization/);
});

test('upgrade checkout page says what stops and what was taken off; website orders are unchanged', () => {
  const p = { id: 'p1', email: 'a@b.test', setup: 10000, monthly: 14900, firstPayment: 10000, setupCredit: 19900,
    replaces: [{ product: 'lead_generation', label: 'Starter' }], lines: [{ product: 'lead_pro', kind: 'module', label: 'Pro', setup: 10000, monthly: 14900 }] };
  const f = checkoutForm(p, APP, Date.UTC(2026, 11, 30, 12), 'business', { success: APP + '/?rev_upgrade=done', cancel: APP + '/?rev_upgrade=cancelled' });
  assert.equal(f.get('custom_text[submit][message]'), 'You pay £100 today. Then £149 a month, taken automatically from 30 January 2027 from the card you pay with now, until you cancel. £199 of setup you have already paid has been taken off. This replaces Starter, which stops today, so you never pay for both.');
  assert.equal(f.get('cancel_url'), APP + '/?rev_upgrade=cancelled');
  assert.match(checkoutForm({ ...p, setupCredit: 0, replaces: [] }, APP).get('success_url'), /rev-purchase-return/);
});

test('old plan: never touches a subscription it cannot identify; tries every plan; alerts once', async () => {
  const done = [], calls = [], alerts = [];
  const subs = { sub_1: { status: 'active', metadata: { purchase: 'someone-else' } }, sub_2: { status: 'active', metadata: { purchase: 'o2' } },
    sub_3: { status: 'active', metadata: { purchase: 'o3' }, items: { data: [{ id: 'si_1', price: { product: 'prod_x' } }] } } };
  const deps = { alert: async (t) => alerts.push(t),
    db: { planEndings: async () => [{ oldPurchase: 'o1', subscription: 'sub_1', products: ['lead_taster'], keeps: 0 }, { oldPurchase: 'o2', subscription: 'sub_2', products: ['lead_taster'], keeps: 0 },
      { oldPurchase: 'o3', subscription: 'sub_3', products: ['lead_taster'], keeps: 1 }, { oldPurchase: 'o4', subscription: null, planStatus: 'pending', products: ['x'], keeps: 0 }],
    planEndingResult: async (_p, old, err) => { done.push([old, err]); return { firstFailure: !!err }; } },
    stripe: { getSubscription: async (id) => subs[id], cancelSubscription: async (id) => calls.push(id), removeSubscriptionItem: async (id) => calls.push(id) } };
  await assert.rejects(endReplacedPlans('p1', deps));
  assert.deepEqual(calls, ['sub_2']);
  assert.deepEqual(done, [['o1', 'old_plan_mismatch'], ['o2', null], ['o3', 'old_plan_lines_unknown'], ['o4', 'old_plan_still_starting']]);
  assert.equal(alerts.length, 3);
});

test('Stripe calls used to stop a plan: no refund, no extra charge', async () => {
  const seen = [];
  const s = makeStripe('sk_test_abc', async (url, o) => { seen.push([o.method, url, o.body]); return new Response('{}'); });
  await s.cancelSubscription('sub_1'); await s.removeSubscriptionItem('si_1');
  assert.deepEqual(seen, [['DELETE', 'https://api.stripe.com/v1/subscriptions/sub_1', undefined], ['DELETE', 'https://api.stripe.com/v1/subscription_items/si_1?proration_behavior=none', undefined]]);
});

test('upgrade email says it was added to the same account and what stopped', () => {
  const m = welcomeEmail({ contactName: 'Sam', businessName: 'Garage', email: 'a@b.test', plans: ['Starter'], existing: true, upgrade: { stopped: ['Taster'] }, link: 'https://x.test/l', appUrl: APP });
  assert.equal(m.subject, 'Your REV account has been updated');
  assert.match(m.text, /everything already in your account is still there\. It replaces Taster, which has stopped/);
  assert.doesNotMatch(m.html + m.text, /new workspace|Welcome to REV|you're in/i);
});
