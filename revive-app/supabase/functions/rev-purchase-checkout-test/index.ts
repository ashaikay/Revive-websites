// STRIPE TEST MODE ONLY copy of rev-purchase-checkout, for trying changes on Netlify deploy previews
// with Stripe test cards before they go live. Always uses REV_STRIPE_TEST_KEY (a live key is refused),
// accepts only https://deploy-preview-<n>--revivewebsites.netlify.app and sends customers back there.
// Deploy with verify_jwt = false. Delete this function when it is no longer needed.
import { handleCheckoutHttp, makeStripe } from '../_shared/revPurchase.mjs';
import { db, env } from '../_shared/revPurchaseServer.ts';

const PREVIEW = /^https:\/\/deploy-preview-\d+--revivewebsites\.netlify\.app$/;
const allowedOrigins = { has: (o: string) => PREVIEW.test(String(o ?? '')), size: 1 };

Deno.serve(async (request) => {
  const origin = request.headers.get('origin') ?? '';
  const response = await handleCheckoutHttp(request, {
    enabled: env('REV_PURCHASE_ENABLED').trim().toLowerCase() === 'on',
    allowedOrigins,
    origin: PREVIEW.test(origin) ? origin : 'https://revivementors.com',
    db,
    live: false,
    get stripe() { return makeStripe(env('REV_STRIPE_TEST_KEY').trim(), fetch, false); },
  });
  console.log(JSON.stringify({ test: true, method: request.method, status: response.status, originApproved: PREVIEW.test(origin) }));
  return response;
});
