// Server wiring for the REV self-serve purchase. Secrets come only from function secrets:
// REV_STRIPE_TEST_KEY (sk_test_/rk_test_), REV_STRIPE_TEST_WEBHOOK_SECRET (whsec_),
// REV_PURCHASE_ENABLED=on, REV_PURCHASE_ORIGINS (comma list of website origins),
// REV_PURCHASE_RETURN_ORIGIN (website origin for return pages), REV_APP_URL (rev11 address),
// REV_PURCHASE_SEND_INVITES=on (otherwise accounts are made but no email is sent).
// Going live: REV_STRIPE_MODE=live plus REV_STRIPE_LIVE_KEY (sk_live_/rk_live_) and REV_STRIPE_LIVE_WEBHOOK_SECRET.
import { createClient } from 'npm:@supabase/supabase-js@2';
import { makePurchaseAuth, makePurchaseDb } from './revPurchaseDb.mjs';

export const env = (name: string) => Deno.env.get(name) ?? '';
const client = createClient(env('SUPABASE_URL'), env('SUPABASE_SERVICE_ROLE_KEY'), {
  auth: { persistSession: false, autoRefreshToken: false },
});
export const db = makePurchaseDb(client);
// The signed-in person behind a request, checked by Supabase Auth; null when the session is not valid.
export async function getUserId(authorization: string) {
  const { data, error } = await client.auth.getUser(authorization.replace(/^Bearer /i, ''));
  return error ? null : data.user?.id ?? null;
}
// Welcome email after purchase, sent through Resend (RESEND_API_KEY). The sender defaults to the
// address already verified for REV login emails.
export const auth = makePurchaseAuth(client, env('REV_APP_URL'), {
  key: env('RESEND_API_KEY').trim(),
  from: env('REV_WELCOME_FROM').trim() || 'REV WEB <no-reply@auth.revivementors.com>',
});

// Runs a task after the response has gone back to Stripe (Supabase keeps the function alive for it).
export function later(task: () => Promise<void>) {
  const p = task().catch((e) => console.error('rev-purchase background task failed', e?.message));
  // deno-lint-ignore no-explicit-any
  const rt = (globalThis as any).EdgeRuntime;
  if (rt?.waitUntil) rt.waitUntil(p);
}

// Alerts Mike in the existing REV Telegram chat (TELEGRAM_BOT_TOKEN, TELEGRAM_CHAT_ID). Never throws.
export async function alert(text: string) {
  const token = env('TELEGRAM_BOT_TOKEN').trim(), chat = env('TELEGRAM_CHAT_ID').trim();
  if (!token || !chat) { console.error('rev-purchase alert not sent: Telegram not configured'); return; }
  try {
    const r = await fetch(`https://api.telegram.org/bot${token}/sendMessage`, { method: 'POST',
      headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ chat_id: chat, text }) });
    if (!r.ok) console.error('rev-purchase alert failed', r.status);
  } catch { console.error('rev-purchase alert failed', 'network'); }
}
