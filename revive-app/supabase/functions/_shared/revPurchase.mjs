// REV self-serve purchase: website checkout + Stripe webhook. Pure logic; every side effect
// (database, Stripe, Supabase Auth) is an injected dependency so it can be tested offline.
// Rules: TEST MODE unless the server is explicitly switched to live (REV_STRIPE_MODE=live), and a
// test key/session/event is never accepted in live mode or the other way round; price comes from the database catalogue, never the browser;
// webhooks are accepted only with a valid Stripe signature; each event counts once; a purchase
// creates at most one workspace; refunds and cancellations pause access, never delete.

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
const EMAIL = /^[^\s@]+@[^\s@.]+(\.[^\s@.]+)+$/;
const PRODUCT = /^[a-z_]{2,40}$/;
const enc = new TextEncoder();

export class InputError extends Error {}

export function assertTestKey(key) { assertKey(key, false); }
export function assertKey(key, live = false) {
  const re = live ? /^(sk|rk)_live_[A-Za-z0-9]+$/ : /^(sk|rk)_test_[A-Za-z0-9]+$/;
  if (!re.test(String(key ?? ''))) throw new Error(live ? 'Stripe live key required' : 'Stripe test mode only');
}
const sessionPattern = (live) => (live ? /^cs_live_[A-Za-z0-9_]+$/ : /^cs_test_[A-Za-z0-9_]+$/);

export function parsePurchaseInput(body) {
  const b = body ?? {};
  const keys = Object.keys(b).filter(k => k !== 'carePlan' && k !== 'buyer').sort().join();
  if (keys !== 'businessName,contactName,email,products,requestKey') throw new InputError('invalid_request');
  const carePlan = b.carePlan ?? 'none';
  if (!['none', 'care_starter', 'care_growth', 'care_pro'].includes(carePlan)) throw new InputError('invalid_request');
  const buyer = b.buyer ?? 'individual';
  if (buyer !== 'business' && buyer !== 'individual') throw new InputError('invalid_request');
  const email = String(b.email).trim().toLowerCase();
  const contactName = String(b.contactName).trim();
  const businessName = String(b.businessName).trim();
  if (!UUID.test(String(b.requestKey)) || email.length > 254 || !EMAIL.test(email) ||
      !contactName || contactName.length > 120 || !businessName || businessName.length > 160 ||
      !Array.isArray(b.products) || !b.products.length || b.products.length > 15 ||
      !b.products.every(p => typeof p === 'string' && PRODUCT.test(p)) || new Set(b.products).size !== b.products.length) {
    throw new InputError('invalid_request');
  }
  return { requestKey: String(b.requestKey).toLowerCase(), email, contactName, businessName, products: [...b.products].sort(), carePlan, buyer };
}

// First monthly payment for an order paid today: the same day next month (shorter months use their
// last day), a minute early so Stripe accepts it as inside the first month.
export function monthlyStart(from = Date.now()) {
  const d = new Date(from);
  const y = d.getUTCFullYear(), m = d.getUTCMonth() + 1;
  const last = new Date(Date.UTC(y, m + 1, 0)).getUTCDate();
  return Date.UTC(y, m, Math.min(d.getUTCDate(), last), d.getUTCHours(), d.getUTCMinutes(), d.getUTCSeconds()) - 60e3;
}
const gbp = (pence) => `£${(pence / 100).toFixed(pence % 100 ? 2 : 0)}`;
const longDate = (ms) => new Date(ms).toLocaleDateString('en-GB', { day: 'numeric', month: 'long', year: 'numeric', timeZone: 'Europe/London' });

export const buyerType = (purchase, buyer) =>
  buyer === 'business' || purchase.lines.some((line) => !line.kind || line.kind === 'module') ? 'business' : 'individual';

// Stripe Checkout form body.
// - Something to pay today (setup fee, deposit) plus a monthly plan: a normal one-off payment that saves
//   the card; the webhook then starts the monthly plan from the same day next month. No "trial" anywhere.
// - Monthly only (the Taster): a subscription whose first month is paid today.
// - One-off only: a payment.
// No payment_method_types: Stripe shows card, Klarna etc. as enabled in the dashboard.
export function checkoutForm(purchase, origin, now = Date.now(), buyer = 'individual', returns = null) {
  const f = new URLSearchParams();
  const plan = purchase.monthly > 0 && purchase.setup > 0;
  const subscription = purchase.monthly > 0 && !plan;
  f.set('mode', subscription ? 'subscription' : 'payment');
  f.set('customer_email', purchase.email);
  f.set('client_reference_id', purchase.id);
  f.set('metadata[purchase]', purchase.id);
  if (subscription) {
    f.set('subscription_data[metadata][purchase]', purchase.id);
    const days = purchase.trialDays ?? 0;
    if (days > 0) f.set('subscription_data[trial_period_days]', String(days));
  } else {
    f.set('payment_intent_data[metadata][purchase]', purchase.id);
    if (plan) {
      f.set('customer_creation', 'always');
      f.set('payment_intent_data[setup_future_usage]', 'off_session');
    }
  }
  // Plain words above the Pay button: what today's payment is, any balance later, and the monthly plan.
  const deposit = purchase.lines.some((line) => line.kind && line.kind !== 'module' && /% deposit$/.test(line.label));
  const notes = [];
  if (plan) notes.push(`You pay ${gbp(purchase.firstPayment)} today. Then ${gbp(purchase.monthly)} a month, ` +
    `taken automatically from ${longDate(monthlyStart(now))} from the card you pay with now, until you cancel.`);
  if (deposit) notes.push('Items marked deposit are half paid today; the rest is due when your website is finished.');
  // Upgrades from inside REV: say what stops and what has been taken off.
  if (purchase.setupCredit > 0) notes.push(`${gbp(purchase.setupCredit)} of setup you have already paid has been taken off.`);
  if (purchase.replaces?.length) notes.push(`This replaces ${purchase.replaces.map((x) => x.label).join(' and ')}, which stops today, so you never pay for both.`);
  if (notes.length) f.set('custom_text[submit][message]', notes.join(' '));
  // Pay later: Klarna is for individuals only and Billie for businesses only (Stripe rules), so each
  // order offers at most one. REV software is sold to businesses, so a basket with a REV module always
  // counts as a business purchase. Stripe itself also hides Billie on orders with a monthly plan.
  if (buyerType(purchase, buyer) === 'business') f.set('excluded_payment_method_types[0]', 'klarna');
  else f.set('excluded_payment_method_types[0]', 'billie');
  let i = 0;
  for (const line of purchase.lines) {
    if (line.setup > 0) {
      f.set(`line_items[${i}][quantity]`, '1');
      f.set(`line_items[${i}][price_data][currency]`, 'gbp');
      f.set(`line_items[${i}][price_data][unit_amount]`, String(line.setup));
      f.set(`line_items[${i}][price_data][product_data][name]`, line.kind && line.kind !== 'module' ? line.label : `${line.label} - setup`);
      i++;
    }
    if (subscription && line.monthly > 0) {
      f.set(`line_items[${i}][quantity]`, '1');
      f.set(`line_items[${i}][price_data][currency]`, 'gbp');
      f.set(`line_items[${i}][price_data][unit_amount]`, String(line.monthly));
      f.set(`line_items[${i}][price_data][recurring][interval]`, 'month');
      f.set(`line_items[${i}][price_data][product_data][name]`, `${line.label} - monthly`);
      i++;
    }
  }
  f.set('success_url', returns?.success ?? `${origin}/rev-purchase-return.html?session_id={CHECKOUT_SESSION_ID}`);
  f.set('cancel_url', returns?.cancel ?? `${origin}/rev-purchase-return.html?cancelled=1`);
  return f;
}

// The monthly plan for an order paid today. Safe to repeat: the database records the plan once it
// exists, and Stripe's idempotency key stops a second plan if a retry races the first.
export async function ensureMonthlyPlan(purchaseId, deps) {
  const { db, alert } = deps; const now = deps.nowMs ?? Date.now();
  const info = await db.planInfo(purchaseId);
  if (!info || info.planStatus === 'not_needed' || info.planStatus === 'created') return { plan: info?.planStatus ?? 'none' };
  try {
    if (!info.paymentIntent || !info.items?.length) throw new Error('plan_missing_payment');
    const stripe = deps.stripe;
    const pi = await stripe.getPaymentIntent(info.paymentIntent);
    const customer = (pi.customer && typeof pi.customer === 'object' ? pi.customer.id : pi.customer) || info.customer;
    const card = pi.payment_method && typeof pi.payment_method === 'object' ? pi.payment_method.id : pi.payment_method;
    if (pi.status !== 'succeeded' || !customer || !card || pi.metadata?.purchase !== purchaseId) throw new Error('plan_payment_not_usable');
    const start = monthlyStart(Date.parse(info.paidAt) || now);
    if (start <= now) throw new Error('plan_start_passed');
    const form = new URLSearchParams();
    form.set('customer', customer);
    form.set('default_payment_method', card);
    form.set('billing_cycle_anchor', String(Math.floor(start / 1000)));
    form.set('proration_behavior', 'none');
    form.set('metadata[purchase]', purchaseId);
    let i = 0;
    for (const item of info.items) {
      const product = `rev_${item.product}`;
      await stripe.ensureProduct(product, item.label);
      form.set(`items[${i}][price_data][currency]`, 'gbp');
      form.set(`items[${i}][price_data][product]`, product);
      form.set(`items[${i}][price_data][unit_amount]`, String(item.monthly));
      form.set(`items[${i}][price_data][recurring][interval]`, 'month');
      i++;
    }
    const sub = await stripe.createSubscription(form, `rev-plan-${purchaseId}`);
    if (!/^sub_[A-Za-z0-9]+$/.test(String(sub?.id)) || sub.metadata?.purchase !== purchaseId) throw new Error('plan_unexpected');
    await db.planResult(purchaseId, sub.id, new Date(start).toISOString(), null);
    return { plan: 'created' };
  } catch (error) {
    // Another delivery of the same event is creating this plan right now: let Stripe retry later.
    if (error?.code === 'idempotency_key_in_use') throw error;
    const code = String(error?.code || error?.message || 'plan_failed').slice(0, 80);
    const r = await db.planResult(purchaseId, null, null, code).catch(() => null);
    // Tell Mike once, the first time it fails; Stripe keeps retrying the webhook meanwhile.
    if (r?.firstFailure && alert) await alert(`REV order ${purchaseId}: paid, but its monthly plan could not be set up in Stripe (${code}). It will retry; if it keeps failing, set the plan up in Stripe by hand.`).catch(() => {});
    throw error;
  }
}

// Stops the old monthly plans this order replaced, so the customer never pays for both. Nothing is
// refunded or charged: the old plan ends today and the new one's first monthly payment is a month away.
// If the old order also pays for other things, only the replaced lines are removed. Safe to repeat.
export async function endReplacedPlans(purchaseId, deps) {
  const { db, alert } = deps;
  const endings = await db.planEndings(purchaseId);
  let failure = null;
  for (const e of endings ?? []) {
    try {
      if (e.subscription) await stopLines(deps.stripe, e);
      else if (e.planStatus === 'pending') throw new Error('old_plan_still_starting'); // retry once it exists
      await db.planEndingResult(purchaseId, e.oldPurchase, null);
    } catch (error) {
      failure = error;
      const code = String(error?.code || error?.message || 'ending_failed').slice(0, 80);
      const r = await db.planEndingResult(purchaseId, e.oldPurchase, code).catch(() => null);
      if (r?.firstFailure && alert) await alert(`REV order ${purchaseId}: the customer upgraded, but their old monthly plan ${e.subscription ?? ''} could not be stopped in Stripe (${code}). It will retry; if it keeps failing, cancel it in Stripe by hand so they don't pay twice.`).catch(() => {});
    }
  }
  if (failure) throw failure; // Stripe sends the event again
  return endings?.length ?? 0;
}

async function stopLines(stripe, e) {
  const sub = await stripe.getSubscription(e.subscription);
  if (sub.metadata?.purchase !== e.oldPurchase) throw new Error('old_plan_mismatch');
  if (sub.status === 'canceled' || sub.status === 'incomplete_expired') return;
  if (!e.keeps) { await stripe.cancelSubscription(e.subscription); return; }
  const items = sub.items?.data ?? [];
  const productOf = (item) => (item.price?.product && typeof item.price.product === 'object' ? item.price.product.id : item.price?.product);
  if (sub.items?.has_more || items.some((item) => !String(productOf(item)).startsWith('rev_'))) throw new Error('old_plan_lines_unknown');
  const gone = items.filter((item) => e.products.includes(String(productOf(item)).slice(4)));
  if (gone.length && gone.length === items.length) throw new Error('old_plan_lines_unknown'); // the kept lines should be there
  for (const item of gone) await stripe.removeSubscriptionItem(item.id);
}

export function makeStripe(key, fetchImpl = fetch, live = false) {
  assertKey(key, live);
  const call = async (method, path, form, idempotencyKey, version = '2025-09-30.clover') => {
    const headers = { Authorization: `Bearer ${key}` };
    if (version) headers['Stripe-Version'] = version;
    if (form) headers['Content-Type'] = 'application/x-www-form-urlencoded';
    if (idempotencyKey) headers['Idempotency-Key'] = idempotencyKey;
    const r = await fetchImpl(`https://api.stripe.com/v1/${path}`, { method, headers, body: form ? form.toString() : undefined });
    const data = await r.json().catch(() => null);
    if (!r.ok || !data) { const e = new Error('stripe_error'); e.status = r.status; e.code = data?.error?.code; throw e; }
    return data;
  };
  return {
    // Every call is pinned to one API version (excluded_payment_method_types needs 2025-08-27.basil or later).
    createSession: (form, idempotencyKey) => call('POST', 'checkout/sessions', form, idempotencyKey),
    getSession: (id) => call('GET', `checkout/sessions/${encodeURIComponent(id)}`),
    getPaymentIntent: (id) => call('GET', `payment_intents/${encodeURIComponent(id)}`),
    async ensureProduct(id, name) {
      try { await call('POST', 'products', new URLSearchParams({ id, name }), `rev-product-${id}`); }
      catch (e) { if (e.code !== 'resource_already_exists') throw e; }
    },
    createSubscription: (form, idempotencyKey) => call('POST', 'subscriptions', form, idempotencyKey),
    getSubscription: (id) => call('GET', `subscriptions/${encodeURIComponent(id)}`),
    cancelSubscription: (id) => call('DELETE', `subscriptions/${encodeURIComponent(id)}`), // ends now; no refund, no extra invoice
    removeSubscriptionItem: (id) => call('DELETE', `subscription_items/${encodeURIComponent(id)}?proration_behavior=none`),
  };
}

function checkSession(s, purchase, live = false) {
  if (!s || s.livemode !== live || s.amount_total !== purchase.firstPayment || s.currency !== 'gbp' ||
      s.client_reference_id !== purchase.id || !sessionPattern(live).test(String(s.id))) throw new Error('unexpected_session');
}

// POST {requestKey,email,contactName,businessName,products} -> {url}
export async function startCheckout(body, { db, stripe, origin, live = false }) {
  const input = parsePurchaseInput(body);
  return openCheckout(await db.start(input), { db, stripe, origin, live, buyer: input.buyer });
}

// Opens (or reopens) the Stripe page for a recorded order. Shared with upgrades from inside REV.
export async function openCheckout(purchase, { db, stripe, origin, live = false, buyer = 'individual', returns = null }) {
  if (purchase.status !== 'new' && purchase.status !== 'checkout') throw new InputError('purchase_closed');
  if (purchase.session) {
    const existing = await stripe.getSession(purchase.session);
    checkSession(existing, purchase, live);
    if (existing.status !== 'open' || !existing.url) throw new InputError('purchase_closed');
    return { url: existing.url };
  }
  const session = await stripe.createSession(checkoutForm(purchase, origin, Date.now(), buyer, returns), `rev-purchase-${purchase.id}`);
  checkSession(session, purchase, live);
  if (!String(session.url ?? '').startsWith('https://checkout.stripe.com/')) throw new Error('unexpected_session');
  await db.bind(purchase.id, session.id, session.amount_total);
  return { url: session.url };
}

// --- Webhook -------------------------------------------------------------------------------

function hex(buffer) { return [...new Uint8Array(buffer)].map(b => b.toString(16).padStart(2, '0')).join(''); }
function safeEqual(a, b) {
  if (a.length !== b.length) return false;
  let diff = 0;
  for (let i = 0; i < a.length; i++) diff |= a.charCodeAt(i) ^ b.charCodeAt(i);
  return diff === 0;
}

export async function stripeSignature(raw, secret, timestamp) {
  const key = await crypto.subtle.importKey('raw', enc.encode(secret), { name: 'HMAC', hash: 'SHA-256' }, false, ['sign']);
  return hex(await crypto.subtle.sign('HMAC', key, enc.encode(`${timestamp}.${raw}`)));
}

// Verifies the Stripe-Signature header over the untouched body. Returns the parsed event or throws.
export async function verifyStripeEvent(raw, header, secret, nowSeconds = Math.floor(Date.now() / 1000), tolerance = 300, live = false) {
  if (!String(secret ?? '').startsWith('whsec_')) throw new Error('missing_secret');
  const parts = String(header ?? '').split(',').map(p => p.split('='));
  const t = parts.find(([k]) => k === 't')?.[1];
  const v1 = parts.filter(([k]) => k === 'v1').map(([, v]) => v ?? '');
  if (!t || !/^\d+$/.test(t) || !v1.length) throw new InputError('bad_signature');
  if (Math.abs(nowSeconds - Number(t)) > tolerance) throw new InputError('stale_signature');
  const expected = await stripeSignature(raw, secret, t);
  if (!v1.some(v => safeEqual(v, expected))) throw new InputError('bad_signature');
  const event = JSON.parse(raw);
  if (event?.livemode !== live) throw new InputError('wrong_mode');
  if (!/^evt_[A-Za-z0-9_]+$/.test(String(event.id))) throw new InputError('bad_event');
  return event;
}

const CHECKOUT_EVENTS = new Set(['checkout.session.completed', 'checkout.session.async_payment_succeeded',
  'checkout.session.async_payment_failed', 'checkout.session.expired']);
const id = (v) => (v && typeof v === 'object' ? v.id : v) ?? null;

// Creates (or reuses) the owner's login, then the workspace, then sends the set-password email.
export async function provisionPurchase(purchaseId, { db, auth, invites, alert, later, waitMs }) {
  const owner = await db.ownerLookup(purchaseId);
  if (!owner) throw new Error('unknown_purchase');
  // Website-only orders need no REV login: just record the paid order and the build job.
  if (owner.needsWorkspace === false) {
    const r = await db.provision(purchaseId, null);
    return { workspace: null, created: r.created, invite: 'not_needed' };
  }
  let userId = owner.userId;
  const existing = !!userId;
  if (!userId) userId = await auth.createUser(owner.email, { name: owner.contactName, business: owner.businessName });
  const result = await db.provision(purchaseId, userId);
  let invite = 'not_needed';
  if (result.created) {
    if (result.joined) await tellMikeAboutJoin(purchaseId, owner, result, alert);
    if (invites.enabled) invite = await sendLogin(purchaseId, owner, existing, { db, auth, alert, later, waitMs }, result);
    else invite = 'held';
  }
  return { workspace: result.workspace, created: result.created, invite };
}

// Only the cases worth a look: a repeat order placed on the website, or something they already had.
async function tellMikeAboutJoin(purchaseId, owner, result, alert) {
  if (!alert) return;
  const lines = [];
  if (result.fromWebsite) lines.push(`${owner.businessName} bought again on the website, so it was added to their existing REV account.`);
  if (result.stopped?.length && result.fromWebsite) lines.push(`It replaces: ${result.stopped.join(', ')}.`);
  if (result.overlap?.length) lines.push(`They already had: ${result.overlap.join(', ')}. Check in Stripe whether they are now paying twice, and refund if so.`);
  if (lines.length) await alert(`REV order ${purchaseId}: ${lines.join(' ')}`).catch(() => {});
}

// Sends the login email once, right after the workspace is made. The workspace already exists, so a
// failed email never fails the purchase: it falls back to the plain Supabase email, then alerts Mike.
// Supabase sends one recovery email per address a minute, and making the welcome link uses that up,
// so after a refused welcome email the plain email waits a minute in the background (deps.later).
async function sendLogin(purchaseId, owner, existing, { db, auth, alert, later, waitMs = 62e3 }, result = {}) {
  const tell = (text) => (alert ? alert(text).catch(() => {}) : null);
  if (auth.sendWelcome) {
    try {
      const info = db.planInfo ? await db.planInfo(purchaseId).catch(() => null) : null;
      const plans = (info?.items ?? []).filter((x) => !String(x.product).startsWith('care_')).map((x) => x.label);
      await auth.sendWelcome({ purchase: purchaseId, email: owner.email, contactName: owner.contactName,
        businessName: owner.businessName, plans, existing, ...(result.joined ? { upgrade: { stopped: result.stopped ?? [] } } : {}) });
      return 'welcome';
    } catch (error) {
      const why = String(error?.message || 'unknown').slice(0, 200);
      console.error('rev-purchase welcome email failed', why);
      await tell(`REV order ${purchaseId}: the ${result.joined ? 'upgrade' : 'welcome'} email was not sent (${why}). ${result.joined ? 'Their upgrade itself worked.' : 'Sending the plain set-password email instead.'}`);
    }
  }
  // They already sign in to this account, so a "set your password" email would only confuse.
  if (result.joined) return 'failed';
  const failed = async () => {
    await tell(`REV order ${purchaseId}: workspace created, but the login email could not be sent. Ask the customer to use "Forgot password" on REV.`);
    return 'failed';
  };
  try { await auth.sendSetPasswordEmail(owner.email); return 'sent'; }
  catch (error) {
    if (error?.code !== 'rate_limited' || !later) return failed();
    later(async () => {
      await new Promise((ok) => setTimeout(ok, waitMs));
      try { await auth.sendSetPasswordEmail(owner.email); console.log('rev-purchase login email sent after wait'); }
      catch (e) { console.error('rev-purchase login email failed after wait', e?.code ?? e?.message); await failed(); }
    });
    return 'queued';
  }
}

export async function handleStripeEvent(event, deps) {
  const o = event.data?.object ?? {};
  if (CHECKOUT_EVENTS.has(event.type)) {
    const r = await deps.db.applyCheckoutEvent({
      eventId: event.id, type: event.type, session: o.id, paymentStatus: o.payment_status ?? null,
      amount: o.amount_total ?? null, currency: o.currency ?? null, customer: id(o.customer),
      subscription: id(o.subscription), paymentIntent: id(o.payment_intent),
    });
    if (!r) return { action: 'ignored', reason: 'not_a_rev_purchase' }; // e.g. another Stripe link on the account
    if (o.client_reference_id !== r.purchase || o.metadata?.purchase !== r.purchase) throw new Error('purchase_mismatch');
    let out = r;
    if (r.action === 'provision') out = { ...r, provisioned: await provisionPurchase(r.purchase, deps) };
    // Paid today with a monthly plan to follow: start the plan (also on a retry after a failure).
    if ((r.status === 'paid' || r.status === 'provisioned') && deps.db.planInfo) {
      // Old plans stop even if the new one can't start yet; either problem makes Stripe retry.
      let failure = null;
      try { out = { ...out, ...(await ensureMonthlyPlan(r.purchase, deps)) }; } catch (error) { failure = error; }
      if (deps.db.planEndings) await endReplacedPlans(r.purchase, deps);
      if (failure) throw failure;
    }
    return out;
  }
  if (event.type === 'charge.refunded') {
    if (!(o.amount > 0 && o.amount_refunded === o.amount)) return { action: 'none', reason: 'partial_refund' };
    return deps.db.pause({ eventId: event.id, type: event.type, customer: id(o.customer), subscription: null });
  }
  if (event.type === 'customer.subscription.updated') {
    // A free trial turned into a paid plan: give the full lead allowance.
    if (o.status === 'active' && event.data?.previous_attributes?.status === 'trialing' && deps.db.trialConverted) {
      return deps.db.trialConverted({ eventId: event.id, subscription: o.id ?? null });
    }
    return { action: 'ignored' };
  }
  if (event.type === 'customer.subscription.deleted') {
    return deps.db.pause({ eventId: event.id, type: event.type, customer: id(o.customer), subscription: o.id ?? null });
  }
  return { action: 'ignored' };
}

// --- HTTP ----------------------------------------------------------------------------------

const json = (status, body, headers = {}) =>
  new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json', ...headers } });

export function corsHeaders(request, allowed) {
  const origin = request.headers.get('origin');
  return origin && allowed.has(origin)
    ? { 'Access-Control-Allow-Origin': origin, 'Access-Control-Allow-Methods': 'GET,POST,OPTIONS',
        'Access-Control-Allow-Headers': 'content-type', Vary: 'Origin' }
    : {};
}

export async function handleCheckoutHttp(request, deps) {
  const cors = corsHeaders(request, deps.allowedOrigins);
  if (request.method === 'OPTIONS') return new Response(null, { status: cors['Access-Control-Allow-Origin'] ? 204 : 403, headers: cors });
  if (!deps.enabled) return json(503, { error: 'Online purchase is not open yet.' }, cors);
  try {
    if (request.method === 'GET') {
      const session = new URL(request.url).searchParams.get('session_id') ?? '';
      if (!sessionPattern(!!deps.live).test(session)) return json(400, { error: 'invalid_session' }, cors);
      const status = await deps.db.status(session);
      return json(status ? 200 : 404, status ?? { error: 'not_found' }, cors);
    }
    if (request.method !== 'POST') return json(405, { error: 'method' }, cors);
    if (!cors['Access-Control-Allow-Origin']) return json(403, { error: 'origin' });
    const text = await request.text();
    if (text.length > 4000) return json(413, { error: 'too_large' }, cors);
    let body; try { body = JSON.parse(text); } catch { return json(400, { error: 'invalid_request' }, cors); }
    return json(200, await startCheckout(body, deps), cors);
  } catch (error) {
    // Reason codes only (never request bodies, emails or keys), so failures can be diagnosed.
    console.error('rev-purchase-checkout', error instanceof InputError ? 'input' : 'server', error?.message, error?.status ?? error?.code ?? '');
    if (error instanceof InputError) return json(400, { error: error.message }, cors);
    return json(502, { error: 'Checkout could not start. Please try again.' }, cors);
  }
}

export async function handleWebhookHttp(request, deps) {
  if (request.method !== 'POST') return json(405, { error: 'method' });
  const raw = await request.text();
  let event;
  try { event = await verifyStripeEvent(raw, request.headers.get('stripe-signature'), deps.webhookSecret, deps.now?.(), 300, !!deps.live); }
  catch (error) {
    // Reason code only (bad_signature, stale_signature, wrong_mode, missing_secret): never the body or secret.
    console.error('rev-stripe-webhook refused', error?.message);
    return json(400, { error: 'signature' });
  }
  try {
    const result = await handleStripeEvent(event, deps);
    console.log('rev-stripe-webhook', event.type, result.action ?? 'none');
    return json(200, { received: true, action: result.action ?? 'none' });
  } catch (error) {
    console.error('rev-stripe-webhook retry', event.type, error?.message, error?.code ?? '');
    // 500 makes Stripe retry later; every step above is safe to repeat.
    return json(500, { error: 'retry' });
  }
}
