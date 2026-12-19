// REV WEB website-enquiry alerts -> approved internal Outlook mailbox.
// Called by the database (pg_net) when an alert is queued, with header x-rev-trigger-secret.
// On/off switch, sender mailbox and approved recipient live in rev_web_private.intake_settings,
// checked through rev_web_notify_config(). Microsoft Graph credentials come from the existing
// MICROSOFT_GRAPH_* function secrets; Telegram alerts use the existing TELEGRAM_BOT_TOKEN and
// TELEGRAM_CHAT_ID secrets. Deploy with verify_jwt = false (own authentication).
import { createClient } from 'npm:@supabase/supabase-js@2';
import { acquireMicrosoftGraphAccessToken } from '../_shared/microsoftGraphAuth.ts';
import { sendMicrosoftGraphEmail } from '../rev-email-execute/microsoftGraphProvider.ts';
import { handleNotifyRequest, makeTelegramSender } from './notifyBoundary.mjs';

const env = (name: string) => Deno.env.get(name) ?? '';
const db = () => createClient(env('SUPABASE_URL'), env('SUPABASE_SERVICE_ROLE_KEY'), {
  auth: { persistSession: false, autoRefreshToken: false },
});

Deno.serve(request => handleNotifyRequest(request, async (secret: string) => {
  const { data, error } = await db().rpc('rev_web_notify_config', { p_trigger_secret: secret });
  if (error) throw new Error('config unavailable');
  return data;
}, async (config: { from: string; channel: string }) => {
  const client = db();
  const store = {
    async claim(limit: number) {
      const { data, error } = await client.rpc('rev_web_claim_enquiry_notifications', { p_limit: limit });
      if (error) throw new Error('claim failed');
      return data ?? [];
    },
    async finish(id: string, outcome: string) {
      const { error } = await client.rpc('rev_web_finish_enquiry_notification', { p_id: id, p_outcome: outcome });
      if (error) throw new Error('finish failed');
    },
  };
  if (config.channel === 'telegram') {
    return { ...store, send: makeTelegramSender(env('TELEGRAM_BOT_TOKEN'), env('TELEGRAM_CHAT_ID')) };
  }
  // Token first: if Microsoft sign-in fails, nothing is claimed.
  const token = await acquireMicrosoftGraphAccessToken({
    tenantId: env('MICROSOFT_GRAPH_TENANT_ID'),
    clientId: env('MICROSOFT_GRAPH_CLIENT_ID'),
    clientSecret: env('MICROSOFT_GRAPH_CLIENT_SECRET'),
  });
  return {
    ...store,
    send: (email: { recipient: string; subject: string; body: string }) =>
      sendMicrosoftGraphEmail(email, { accessToken: token.accessToken, senderUserId: config.from }),
  };
}));
