// Website "Buy REV" -> Stripe Checkout (TEST MODE). POST starts a checkout, GET ?session_id= reads
// the verified purchase status for the return page. Deploy with verify_jwt = false (public form).
import { handleCheckoutHttp, makeStripe } from '../_shared/revPurchase.mjs';
import { db, env } from '../_shared/revPurchaseServer.ts';

const allowedOrigins = new Set(env('REV_PURCHASE_ORIGINS').split(',').map((v) => v.trim()).filter(Boolean));

Deno.serve((request) => handleCheckoutHttp(request, {
  enabled: env('REV_PURCHASE_ENABLED') === 'on',
  allowedOrigins,
  origin: env('REV_PURCHASE_RETURN_ORIGIN'),
  db,
  get stripe() { return makeStripe(env('REV_STRIPE_TEST_KEY')); },
}));
