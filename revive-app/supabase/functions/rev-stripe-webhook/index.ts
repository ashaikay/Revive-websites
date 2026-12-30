// Stripe -> REV. Test mode unless REV_STRIPE_MODE=live (then REV_STRIPE_LIVE_WEBHOOK_SECRET). Verifies the Stripe signature on the untouched body, then records
// payment, creates the customer's workspace once, starts the monthly plan once, or pauses access after a refund/cancellation.
// Deploy with verify_jwt = false: Stripe authenticates with its signature, not a Supabase token.
import { handleWebhookHttp, makeStripe } from '../_shared/revPurchase.mjs';
import { alert, auth, db, env, later } from '../_shared/revPurchaseServer.ts';

const live = env('REV_STRIPE_MODE').trim().toLowerCase() === 'live';

Deno.serve((request) => handleWebhookHttp(request, {
  live,
  // a pasted space or newline would break every signature
  webhookSecret: env(live ? 'REV_STRIPE_LIVE_WEBHOOK_SECRET' : 'REV_STRIPE_TEST_WEBHOOK_SECRET').trim(),
  db, auth, alert, later,
  get stripe() { return makeStripe(env(live ? 'REV_STRIPE_LIVE_KEY' : 'REV_STRIPE_TEST_KEY').trim(), fetch, live); },
  invites: { enabled: env('REV_PURCHASE_SEND_INVITES') === 'on' },
}));
