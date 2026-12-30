// Unlock buttons inside REV -> Stripe Checkout for the account the owner is signed in to.
// Test mode unless REV_STRIPE_MODE=live. Deploy with verify_jwt = true.
// Origins: REV_APP_URL, plus REV_UPGRADE_ORIGINS (optional comma list).
import { makeStripe } from '../_shared/revPurchase.mjs';
import { handleUpgradeHttp } from '../_shared/revWorkspaceUpgrade.mjs';
import { db, env, getUserId } from '../_shared/revPurchaseServer.ts';

const live = env('REV_STRIPE_MODE').trim().toLowerCase() === 'live';
const allowed = new Set([env('REV_APP_URL'), ...env('REV_UPGRADE_ORIGINS').split(',')]
  .map((v) => { try { return new URL(v.trim()).origin; } catch { return ''; } }).filter(Boolean));

Deno.serve((request) => handleUpgradeHttp(request, {
  enabled: env('REV_PURCHASE_ENABLED').trim().toLowerCase() === 'on',
  live,
  isAllowedOrigin: (origin: string) => allowed.has(origin),
  getUserId, db,
  get stripe() { return makeStripe(env(live ? 'REV_STRIPE_LIVE_KEY' : 'REV_STRIPE_TEST_KEY').trim(), fetch, live); },
}));
