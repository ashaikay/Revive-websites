// STRIPE TEST MODE ONLY copy of rev-workspace-upgrade for REV 11 deploy previews. Always uses
// REV_STRIPE_TEST_KEY, and the database lets it touch only accounts that were bought with a test card,
// so a test card can never unlock a real customer's account. Deploy with verify_jwt = true.
import { makeStripe } from '../_shared/revPurchase.mjs';
import { handleUpgradeHttp } from '../_shared/revWorkspaceUpgrade.mjs';
import { db, env, getUserId } from '../_shared/revPurchaseServer.ts';

const PREVIEW = /^https:\/\/deploy-preview-\d+--rev11\.netlify\.app$/;

Deno.serve((request) => handleUpgradeHttp(request, {
  enabled: env('REV_PURCHASE_ENABLED').trim().toLowerCase() === 'on',
  live: false,
  isAllowedOrigin: (origin: string) => PREVIEW.test(origin),
  getUserId, db,
  get stripe() { return makeStripe(env('REV_STRIPE_TEST_KEY').trim(), fetch, false); },
}));
