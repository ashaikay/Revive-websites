// Local end-to-end: phone-style enquiry via the public API -> CRM -> alert delivered by the
// notifier to a MOCK Outlook. Local Supabase only. Never point at production.
// Usage: API_URL=... ANON_KEY=... SERVICE_ROLE_KEY=... node scripts/rev-web-intake/e2e-local.mjs
import { createClient } from '@supabase/supabase-js';
import { deliverPendingAlerts, parseAllowList } from '../../supabase/functions/rev-web-enquiry-notify/notifyBoundary.mjs';
const { API_URL, ANON_KEY, SERVICE_ROLE_KEY } = process.env;
if (!/^http:\/\/(127\.0\.0\.1|localhost)/.test(API_URL ?? '')) throw new Error('Local stack only.');
const mobile = { global: { headers: { 'User-Agent': 'Mozilla/5.0 (iPhone; CPU iPhone OS 18_0 like Mac OS X) Mobile/15E148 Safari/604.1' } } };
const browser = createClient(API_URL, ANON_KEY, mobile);
const server = createClient(API_URL, SERVICE_ROLE_KEY, { auth: { persistSession: false } });
const enquiry = { name: 'Jo Example', email: `jo.${Date.now()}@example.invalid`, phone: '07700 900789', business: 'Example Autos (fictional)', sector: 'garage', message: 'Synthetic e2e test', package: 'starter' };
const key = crypto.randomUUID();
const first = await browser.rpc('submit_rev_web_enquiry', { p_idempotency_key: key, p_enquiry: enquiry });
const again = await browser.rpc('submit_rev_web_enquiry', { p_idempotency_key: key, p_enquiry: enquiry });
console.log('submit', first.data, '| repeat duplicate =', again.data?.duplicate);
const inbox = [];
const deps = {
  allowedRecipients: parseAllowList('pilot-inbox@example.invalid'),
  claim: async n => (await server.rpc('rev_web_claim_enquiry_notifications', { p_limit: n })).data ?? [],
  finish: async (id, o) => { const { error } = await server.rpc('rev_web_finish_enquiry_notification', { p_id: id, p_outcome: o }); if (error) throw error; },
  send: async email => { inbox.push(email); return { outcome: 'accepted_by_provider' }; },
};
console.log('run 1', await deliverPendingAlerts(deps));
console.log('run 2', await deliverPendingAlerts(deps));
console.log('mock inbox:', inbox.length, 'message(s) ->', inbox.map(m => `${m.recipient} | ${m.subject}`).join('; '));
const { count } = await server.from('opportunities').select('id', { count: 'exact', head: true }).eq('source', 'website_enquiry');
console.log('website_enquiry opportunities in DB:', count);
