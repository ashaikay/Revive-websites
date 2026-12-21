// Website "Buy REV" -> Stripe Checkout. Test mode unless REV_STRIPE_MODE=live (then REV_STRIPE_LIVE_KEY). POST starts a checkout, GET ?session_id= reads
// the verified purchase status for the return page. Deploy with verify_jwt = false (public form).
import { handleCheckoutHttp, makeStripe } from '../_shared/revPurchase.mjs';
import { db, env } from '../_shared/revPurchaseServer.ts';

// Tolerates spaces, capitals and a trailing slash in the secret.
const allowedOrigins = new Set(env('REV_PURCHASE_ORIGINS').split(',').map((v) => v.trim().replace(/\/+$/, '').toLowerCase()).filter(Boolean));
const enabled = env('REV_PURCHASE_ENABLED').trim().toLowerCase() === 'on';
const live = env('REV_STRIPE_MODE').trim().toLowerCase() === 'live';

Deno.serve(async (request) => {
  const response = await handleCheckoutHttp(request, {
  enabled,
  allowedOrigins,
  origin: env('REV_PURCHASE_RETURN_ORIGIN').trim().replace(/\/+$/, ''),
  db,
  live,
  get stripe() { return makeStripe(env(live ? 'REV_STRIPE_LIVE_KEY' : 'REV_STRIPE_TEST_KEY').trim(), fetch, live); },
  });
  // Outcome only: method, status, whether on, whether the website address is approved.
  console.log(JSON.stringify({ method: request.method, status: response.status, enabled, live,
    origin: request.headers.get('origin') ?? '', originApproved: allowedOrigins.has((request.headers.get('origin') ?? '').toLowerCase()), approvedOrigins: allowedOrigins.size }));
  return response;
});
