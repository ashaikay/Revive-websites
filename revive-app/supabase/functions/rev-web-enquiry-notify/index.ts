// REV WEB website-enquiry alerts -> approved internal Outlook mailbox.
// Off unless REV_WEB_NOTIFY_ENABLED=true. Call with header x-rev-trigger-secret (e.g. from a cron).
// Server-only secrets: SUPABASE_SERVICE_ROLE_KEY, MICROSOFT_GRAPH_* . Never expose to the browser.
import { createClient } from 'npm:@supabase/supabase-js@2';
import { acquireMicrosoftGraphAccessToken } from '../_shared/microsoftGraphAuth.ts';
import { sendMicrosoftGraphEmail } from '../rev-email-execute/microsoftGraphProvider.ts';
import { handleNotifyRequest } from './notifyBoundary.mjs';

const env = (name: string) => Deno.env.get(name) ?? '';

Deno.serve(request => handleNotifyRequest(request, {
  REV_WEB_NOTIFY_ENABLED: env('REV_WEB_NOTIFY_ENABLED'),
  REV_WEB_NOTIFY_TRIGGER_SECRET: env('REV_WEB_NOTIFY_TRIGGER_SECRET'),
  REV_WEB_NOTIFY_ALLOWED_RECIPIENTS: env('REV_WEB_NOTIFY_ALLOWED_RECIPIENTS'),
}, async () => {
  const db = createClient(env('SUPABASE_URL'), env('SUPABASE_SERVICE_ROLE_KEY'), {
    auth: { persistSession: false, autoRefreshToken: false },
  });
  // Token first: if Microsoft auth fails, nothing is claimed.
  const token = await acquireMicrosoftGraphAccessToken({
    tenantId: env('MICROSOFT_GRAPH_TENANT_ID'),
    clientId: env('MICROSOFT_GRAPH_CLIENT_ID'),
    clientSecret: env('MICROSOFT_GRAPH_CLIENT_SECRET'),
  });
  return {
    async claim(limit: number) {
      const { data, error } = await db.rpc('rev_web_claim_enquiry_notifications', { p_limit: limit });
      if (error) throw new Error('claim failed');
      return data ?? [];
    },
    async finish(id: string, outcome: string) {
      const { error } = await db.rpc('rev_web_finish_enquiry_notification', { p_id: id, p_outcome: outcome });
      if (error) throw new Error('finish failed');
    },
    send: (email: { recipient: string; subject: string; body: string }) =>
      sendMicrosoftGraphEmail(email, { accessToken: token.accessToken, senderUserId: env('REV_WEB_NOTIFY_SENDER_MAILBOX') }),
  };
}));
