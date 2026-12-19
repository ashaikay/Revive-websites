// Stripe -> REV (TEST MODE). Verifies the Stripe signature on the untouched body, then records
// payment, creates the customer's workspace once, or pauses it after a refund/cancellation.
// Deploy with verify_jwt = false: Stripe authenticates with its signature, not a Supabase token.
import { handleWebhookHttp } from '../_shared/revPurchase.mjs';
import { auth, db, env } from '../_shared/revPurchaseServer.ts';

Deno.serve((request) => handleWebhookHttp(request, {
  webhookSecret: env('REV_STRIPE_TEST_WEBHOOK_SECRET').trim(), // a pasted space or newline would break every signature
  db, auth,
  invites: { enabled: env('REV_PURCHASE_SEND_INVITES') === 'on' },
}));
