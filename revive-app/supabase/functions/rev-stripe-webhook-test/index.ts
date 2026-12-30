// STRIPE TEST MODE ONLY copy of rev-stripe-webhook: accepts only test-mode events signed with
// REV_STRIPE_TEST_WEBHOOK_SECRET and calls Stripe with REV_STRIPE_TEST_KEY. Point the Stripe
// test-mode webhook endpoint here while testing. Deploy with verify_jwt = false.
import { handleWebhookHttp, makeStripe } from '../_shared/revPurchase.mjs';
import { alert, auth, db, env, later } from '../_shared/revPurchaseServer.ts';

Deno.serve((request) => handleWebhookHttp(request, {
  live: false,
  webhookSecret: env('REV_STRIPE_TEST_WEBHOOK_SECRET').trim(),
  db, auth, later,
  alert: (text: string) => alert('[TEST MODE] ' + text),
  get stripe() { return makeStripe(env('REV_STRIPE_TEST_KEY').trim(), fetch, false); },
  invites: { enabled: env('REV_PURCHASE_SEND_INVITES') === 'on' },
}));
