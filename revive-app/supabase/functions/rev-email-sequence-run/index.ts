import { createClient } from 'https://esm.sh/@supabase/supabase-js@2';
import { runSequences } from './runSequences.ts';
import { isRevMailbox } from './emailDesign.ts';
import { MailPermissionMissing, readInboxMessages, readInboxSenders, refreshMailToken, sendGraphMail, validGraphMailConfig } from './graphMailSender.ts';
import { MailLoginRefused, openTitanSender } from './titanMailSender.ts';
import { connectTls, titanMailbox } from './titanConnection.ts';

// Called on a schedule by the database (pg_cron + pg_net) with a shared secret. verify_jwt is off.
// SENDING GATE: REV_EMAIL_SEQUENCES_PROVIDER must be 'microsoft_graph'; unset = nothing is claimed or sent.
// Each business sends from its own mailbox, never a shared one: Outlook (delegated Mail.Send) or Titan (SMTP and IMAP).
// The caller proves itself with the secret kept in the database vault (no copy in function settings).
Deno.serve(async (request) => {
  const candidate = request.headers.get('x-rev-run-secret') ?? '';
  if (request.method !== 'POST' || candidate.length < 32 || candidate.length > 200) return new Response(null, { status: 403 });
  const service = createClient(Deno.env.get('SUPABASE_URL')!, Deno.env.get('SUPABASE_SERVICE_ROLE_KEY')!, { auth: { persistSession: false, autoRefreshToken: false } });
  const rpc = async (name: string, args: Record<string, unknown> = {}) => { const { data, error } = await service.rpc(name, args); if (error) throw new Error(name + ' failed'); return data; };
  if ((await service.rpc('verify_rev_email_run_secret', { candidate }).then((r) => r.data, () => false)) !== true) return new Response(null, { status: 403 });
  const provider = Deno.env.get('REV_EMAIL_SEQUENCES_PROVIDER') ?? 'off';
  const config = { clientId: Deno.env.get('REV_CALENDAR_OAUTH_CLIENT_ID') ?? '', clientSecret: Deno.env.get('REV_CALENDAR_OAUTH_CLIENT_SECRET') ?? '', authority: Deno.env.get('REV_CALENDAR_OAUTH_AUTHORITY') ?? '' };
  const open: { close(): void }[] = [];
  try {
    if (provider !== 'off' && (provider !== 'microsoft_graph' || !validGraphMailConfig(config))) throw new Error('Sender configuration unavailable');
    const result = await runSequences({
      provider,
      unsubscribePage: Deno.env.get('REV_EMAIL_UNSUBSCRIBE_PAGE') ?? Deno.env.get('REV_APP_URL'),
      unsubscribeOneClick: `${Deno.env.get('SUPABASE_URL')}/functions/v1/rev-email-unsubscribe`,
      listWorkspaces: () => rpc('list_rev_email_sender_workspaces'),
      openSender: async (workspaceId) => {
        const titan = titanMailbox(await rpc('load_rev_titan_sender', { target_workspace_id: workspaceId }));
        if (titan) {
          if (!titan.allowed) { await rpc('set_rev_email_sender_status', { target_workspace_id: workspaceId, target_status: 'needs_permission' }); return null; }
          try {
            const sender = await openTitanSender(titan, connectTls, async (emails) => (await rpc('match_rev_lead_senders', { target_workspace_id: workspaceId, target_senders: emails })) as string[],
              (spam) => console.log(JSON.stringify({ event: 'titan_spam_folder', workspaceId, spam })));
            open.push(sender);
            await rpc('set_rev_email_sender_status', { target_workspace_id: workspaceId, target_status: 'ok' });
            return { revBrand: isRevMailbox(titan.email), ...sender };
          } catch (error) {
            console.log(JSON.stringify({ event: 'titan_mailbox_unavailable', refused: error instanceof MailLoginRefused }));
            if (error instanceof MailLoginRefused) await rpc('set_rev_email_sender_status', { target_workspace_id: workspaceId, target_status: 'needs_permission' });
            return null;
          }
        }
        const rows = await rpc('load_rev_email_sender_credential', { target_workspace_id: workspaceId });
        const cred = Array.isArray(rows) ? rows[0] : rows;
        if (!cred?.refresh_token) return null;
        let token;
        try { token = await refreshMailToken(config, cred.refresh_token); }
        catch (error) { if (error instanceof MailPermissionMissing) await rpc('set_rev_email_sender_status', { target_workspace_id: workspaceId, target_status: 'needs_permission' }); return null; }
        if (token.refreshToken !== cred.refresh_token) await rpc('rotate_rev_email_sender_credential', { target_workspace_id: workspaceId, target_connection_id: cred.connection_id, target_credential_reference: cred.credential_reference, expected_revision: cred.revision, refresh_token: token.refreshToken });
        await rpc('set_rev_email_sender_status', { target_workspace_id: workspaceId, target_status: 'ok' });
        return { revBrand: isRevMailbox(cred.sender_email), send: (email) => sendGraphMail(token.accessToken, email), ...(token.canReadReplies ? { readReplies: (since: string) => readInboxSenders(token.accessToken, since) } : {}),
          ...(token.canReadMail ? { readInbox: (since: string) => readInboxMessages(token.accessToken, since) } : {}) };
      },
      claim: (limit, workspaceId) => rpc('claim_rev_email_sequence_sends', { target_limit: limit, target_workspace_id: workspaceId }),
      loadAttachment: async (path) => { const { data, error } = await service.storage.from('rev-email-attachments').download(path); if (error || !data) throw new Error('Attachment unavailable'); return new Uint8Array(await data.arrayBuffer()); },
      watchReplies: (workspaceId) => rpc('list_rev_email_reply_watch', { target_workspace_id: workspaceId }),
      recordReplies: async (workspaceId, replies, checkedAt, status) => { await rpc('record_rev_email_replies', { target_workspace_id: workspaceId, target_replies: replies, target_checked_at: checkedAt, target_status: status }); },
      inboxSince: (workspaceId) => rpc('get_rev_lead_inbox_since', { target_workspace_id: workspaceId }),
      recordInbox: async (workspaceId, messages, checkedAt, status) => { await rpc('record_rev_lead_inbox', { target_workspace_id: workspaceId, target_messages: messages, target_checked_at: checkedAt, target_status: status }); },
      recordBounces: async (workspaceId, bounces) => { await rpc('record_rev_email_bounces', { target_workspace_id: workspaceId, target_bounces: bounces }); },
      record: async (sendId, outcome, messageId) => { await rpc('record_rev_email_sequence_send', { target_send_id: sendId, target_outcome: outcome, target_provider_message_id: messageId }); },
      claimCampaign: (limit, workspaceId) => rpc('claim_rev_email_campaign_sends', { target_limit: limit, target_workspace_id: workspaceId }),
      recordCampaign: async (sendId, outcome, messageId) => { await rpc('record_rev_email_campaign_send', { target_send_id: sendId, target_outcome: outcome, target_provider_message_id: messageId }); },
    });
    console.log(JSON.stringify({ event: 'email_sequence_run', ...result }));
    return new Response(JSON.stringify(result), { status: 200, headers: { 'Content-Type': 'application/json' } });
  } catch (error) {
    console.log(JSON.stringify({ event: 'email_sequence_run_failed', errorName: error instanceof Error ? error.name : 'unknown' }));
    return new Response(JSON.stringify({ status: 'failed' }), { status: 500, headers: { 'Content-Type': 'application/json' } });
  } finally { for (const sender of open) sender.close(); }
});
