import { createClient } from 'https://esm.sh/@supabase/supabase-js@2';
// @ts-ignore Deno resolves the .mjs module directly.
import { runApprovalAlerts, telegramSender } from './approvalAlert.mjs';
// @ts-ignore Deno resolves the .mjs module directly.
import { runReplyAlerts, suggestReply } from './replyAlert.mjs';

// Called on a schedule by the database with the same vault secret as rev-email-sequence-run. verify_jwt is off.
// Uses the Telegram bot and chat that already receive website enquiries.
Deno.serve(async (request) => {
  const candidate = request.headers.get('x-rev-run-secret') ?? '';
  if (request.method !== 'POST' || candidate.length < 32 || candidate.length > 200) return new Response(null, { status: 403 });
  const service = createClient(Deno.env.get('SUPABASE_URL')!, Deno.env.get('SUPABASE_SERVICE_ROLE_KEY')!, { auth: { persistSession: false, autoRefreshToken: false } });
  const rpc = async (name: string, args: Record<string, unknown> = {}) => { const { data, error } = await service.rpc(name, args); if (error) throw new Error(name + ' failed'); return data; };
  if ((await service.rpc('verify_rev_email_run_secret', { candidate }).then((r) => r.data, () => false)) !== true) return new Response(null, { status: 403 });
  const reply = (status: number, body: Record<string, unknown>) => { console.log(JSON.stringify({ event: 'approval_alert', ...body })); return new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json' } }); };
  const token = Deno.env.get('TELEGRAM_BOT_TOKEN')?.trim(), chat = Deno.env.get('TELEGRAM_CHAT_ID')?.trim();
  if (!token || !chat) return reply(503, { status: 'telegram_not_set_up' });
  const send = telegramSender(token, chat), appUrl = (Deno.env.get('REV_APP_URL') ?? 'https://rev11.netlify.app').replace(/\/+$/, '');
  const aiKey = Deno.env.get('REV_LEAD_AI_ENABLED')?.trim().toLowerCase() === 'true' ? Deno.env.get('OPENAI_API_KEY')?.trim() ?? '' : '';
  try {
    // Replies first: an interested customer matters more than the daily list.
    const replies = await runReplyAlerts({ claim: () => rpc('claim_rev_reply_alerts'), release: (id: string) => rpc('release_rev_reply_alert', { target_message_id: id }), send, suggest: (m: unknown) => suggestReply(m, aiKey), appUrl });
    return reply(200, { status: 'ran', replies, ...await runApprovalAlerts({
      claim: () => rpc('claim_rev_approval_alerts'), release: (id: string) => rpc('release_rev_approval_alert', { target_workspace_id: id }),
      send, appUrl,
    }) });
  } catch (error) { return reply(500, { status: 'failed', errorName: error instanceof Error ? error.name : 'unknown' }); }
});
