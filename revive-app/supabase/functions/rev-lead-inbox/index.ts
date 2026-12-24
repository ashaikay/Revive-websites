import { createClient } from 'https://esm.sh/@supabase/supabase-js@2';
import { SequenceRefusal } from '../_shared/emailSequenceBoundary.ts';
import { handleLeadInbox } from './leadInboxBoundary.ts';
import { isRevMailbox, signatureHtml } from '../rev-email-sequence-run/emailDesign.ts';
import { MailPermissionMissing, refreshMailToken, replyToMessage, validGraphMailConfig } from '../rev-email-sequence-run/graphMailSender.ts';
import { MailLoginRefused, openTitanSender } from '../rev-email-sequence-run/titanMailSender.ts';
import { connectTls, titanMailbox } from '../rev-email-sequence-run/titanConnection.ts';

// verify_jwt on. Sends a reply to a lead's message from the business's own mailbox: Outlook (delegated Mail.Send) or Titan.
// The reply is noted before it is sent and marked sent or failed after, so a retry never sends it twice.
const url = Deno.env.get('SUPABASE_URL')!;
const anon = Deno.env.get('SUPABASE_ANON_KEY') ?? Deno.env.get('SUPABASE_PUBLISHABLE_KEY')!;
const service = createClient(url, Deno.env.get('SUPABASE_SERVICE_ROLE_KEY')!, { auth: { persistSession: false, autoRefreshToken: false } });
const caller = (authorization: string) => createClient(url, anon, { global: { headers: { Authorization: authorization } }, auth: { persistSession: false, autoRefreshToken: false } });
const config = { clientId: Deno.env.get('REV_CALENDAR_OAUTH_CLIENT_ID') ?? '', clientSecret: Deno.env.get('REV_CALENDAR_OAUTH_CLIENT_SECRET') ?? '', authority: Deno.env.get('REV_CALENDAR_OAUTH_AUTHORITY') ?? '' };
const refusals: Record<string, string> = { 'Growth access required': 'not_allowed', 'Message not found': 'stale', 'Mailbox not connected': 'mailbox_unavailable', 'Valid reply required': 'invalid' };
// Titan: answer the address the message came from, in the same conversation. The database noted who wrote it.
async function replyFromTitan(row: unknown, input: { workspaceId: string; messageId: string; body: string }, signature: string): Promise<boolean> {
  const box = titanMailbox(row); if (!box) return false;
  if (!box.allowed) throw new SequenceRefusal('mailbox_unavailable');
  const { data, error } = await service.from('lead_inbox_messages').select('from_email,subject,provider_message_id').eq('workspace_id', input.workspaceId).eq('id', input.messageId).eq('direction', 'in').single();
  if (error || !data) throw new Error('Message unavailable');
  const sender = await openTitanSender(box, connectTls, async () => []);
  try { await sender.reply({ email: data.from_email, subject: data.subject, messageId: data.provider_message_id ?? '' }, input.body, signatureHtml(signature, isRevMailbox(box.email)), signature); }
  finally { sender.close(); }
  return true;
}
const rpc = async (name: string, args: Record<string, unknown>) => {
  const { data, error } = await service.rpc(name, args);
  if (error) { const code = refusals[error.message]; throw code ? new SequenceRefusal(code) : new Error(name + ' failed'); }
  return data;
};

Deno.serve((request) => handleLeadInbox(request, {
  allowedOrigin: Deno.env.get('REV_EMAIL_ALLOWED_ORIGINS') ?? Deno.env.get('REV_SCHEDULING_ALLOWED_ORIGINS'),
  getUserId: async (authorization) => { const { data, error } = await caller(authorization).auth.getUser(); return error ? null : data.user?.id ?? null; },
  save: async (input) => {
    const begun = await rpc('begin_rev_lead_inbox_reply', { target_workspace_id: input.workspaceId, initiating_user_id: input.userId, target_message_id: input.messageId, target_request_id: input.requestId, target_body: input.body }) as Record<string, unknown>;
    if (begun.replay) return { status: begun.status, replyId: begun.reply_id };
    const replyId = begun.reply_id as string;
    try {
      const signature = typeof begun.signature === 'string' ? begun.signature : '';
      if (!await replyFromTitan(await rpc('load_rev_titan_sender', { target_workspace_id: input.workspaceId }), input, signature)) {
        if (!validGraphMailConfig(config)) throw new Error('Sender configuration unavailable');
        const rows = await rpc('load_rev_email_sender_credential', { target_workspace_id: input.workspaceId });
        const cred = Array.isArray(rows) ? rows[0] : rows;
        if (!cred?.refresh_token) throw new SequenceRefusal('mailbox_unavailable');
        const token = await refreshMailToken(config, cred.refresh_token);
        if (token.refreshToken !== cred.refresh_token) await rpc('rotate_rev_email_sender_credential', { target_workspace_id: input.workspaceId, target_connection_id: cred.connection_id, target_credential_reference: cred.credential_reference, expected_revision: cred.revision, refresh_token: token.refreshToken }).catch(() => undefined);
        await replyToMessage(token.accessToken, begun.provider_message_id as string, input.body, fetch, signatureHtml(signature, isRevMailbox(cred.sender_email)));
      }
    } catch (error) {
      await rpc('finish_rev_lead_inbox_reply', { target_workspace_id: input.workspaceId, target_reply_id: replyId, target_outcome: 'failed' }).catch(() => undefined);
      console.log(JSON.stringify({ event: 'lead_inbox_reply_failed', errorName: error instanceof Error ? error.name : 'unknown' }));
      throw error instanceof SequenceRefusal ? error : new SequenceRefusal(error instanceof MailPermissionMissing || error instanceof MailLoginRefused ? 'mailbox_unavailable' : 'send_failed');
    }
    await rpc('finish_rev_lead_inbox_reply', { target_workspace_id: input.workspaceId, target_reply_id: replyId, target_outcome: 'sent' });
    return { status: 'sent', replyId };
  },
}));
