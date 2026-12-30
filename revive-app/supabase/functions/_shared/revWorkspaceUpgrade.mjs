// "Unlock" from inside REV: the signed-in owner sees what they can add and pays on Stripe's page.
// The order is tied to the account they are in, so the webhook adds to it instead of making a new one.
// Prices always come from the database. Pure logic; database, Stripe and sign-in checks are injected.
import { InputError, openCheckout } from './revPurchase.mjs';

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
const PRODUCT = /^[a-z_]{2,40}$/;

const json = (status, body, headers) => new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json', ...headers } });

export function parseUpgradeInput(body) {
  const b = body ?? {};
  if (typeof b !== 'object' || Array.isArray(b) || !UUID.test(String(b.workspaceId))) throw new InputError('invalid_request');
  const workspaceId = String(b.workspaceId).toLowerCase();
  if (b.action === 'options') return { action: 'options', workspaceId };
  if (b.action !== 'checkout' || !UUID.test(String(b.requestKey)) || !Array.isArray(b.products) || !b.products.length ||
      b.products.length > 6 || !b.products.every((p) => typeof p === 'string' && PRODUCT.test(p)) ||
      new Set(b.products).size !== b.products.length) throw new InputError('invalid_request');
  return { action: 'checkout', workspaceId, requestKey: String(b.requestKey).toLowerCase(), products: [...b.products].sort() };
}

// deps: { enabled, live, isAllowedOrigin(origin), getUserId(authorization), db, stripe }
export async function handleUpgradeHttp(request, deps) {
  const origin = request.headers.get('origin') ?? '';
  const allowed = deps.isAllowedOrigin(origin);
  const cors = allowed ? { 'Access-Control-Allow-Origin': origin, 'Access-Control-Allow-Methods': 'POST,OPTIONS',
    'Access-Control-Allow-Headers': 'authorization,apikey,content-type,x-client-info', Vary: 'Origin' } : {};
  if (request.method === 'OPTIONS') return new Response(null, { status: allowed ? 204 : 403, headers: cors });
  if (!allowed) return json(403, { error: 'origin' }, cors);
  if (request.method !== 'POST') return json(405, { error: 'method' }, cors);
  if (!deps.enabled) return json(503, { error: 'Online purchase is not open yet.' }, cors);
  try {
    const authorization = request.headers.get('authorization') ?? '';
    const userId = /^Bearer \S+$/i.test(authorization) ? await deps.getUserId(authorization) : null;
    if (!userId) return json(401, { error: 'sign_in' }, cors);
    const text = await request.text();
    if (text.length > 4000) return json(413, { error: 'too_large' }, cors);
    let body; try { body = JSON.parse(text); } catch { throw new InputError('invalid_request'); }
    const input = parseUpgradeInput(body);
    const live = !!deps.live;
    if (input.action === 'options') return json(200, await deps.db.upgradeOptions(userId, input.workspaceId, live), cors);
    const purchase = await deps.db.upgradeStart({ ...input, userId, live });
    const out = await openCheckout(purchase, { db: deps.db, stripe: deps.stripe, origin, live, buyer: 'business',
      returns: { success: `${origin}/?rev_upgrade=done`, cancel: `${origin}/?rev_upgrade=cancelled` } });
    return json(200, out, cors);
  } catch (error) {
    // Reason codes only: never request bodies, emails or keys.
    console.error('rev-workspace-upgrade', error instanceof InputError ? 'input' : 'server', error?.message, error?.status ?? error?.code ?? '');
    if (error instanceof InputError) return json(error.message === 'not_allowed' ? 403 : 400, { error: error.message }, cors);
    return json(502, { error: 'Checkout could not start. Please try again.' }, cors);
  }
}
