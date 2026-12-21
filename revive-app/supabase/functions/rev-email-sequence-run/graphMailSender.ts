import type { ComposedEmail } from './composeEmail.ts';

// Sends one email from the business's own Outlook mailbox (Microsoft Graph, delegated Mail.Send).
export interface GraphMailConfig { clientId: string; clientSecret: string; authority: string; }
export class MailPermissionMissing extends Error { constructor() { super('Mail.Send permission missing'); } }
const uuid = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
export const validGraphMailConfig = (c: Partial<GraphMailConfig>): c is GraphMailConfig =>
  typeof c.clientId === 'string' && uuid.test(c.clientId) && typeof c.clientSecret === 'string' && c.clientSecret.length > 0
  && typeof c.authority === 'string' && (uuid.test(c.authority) || ['common', 'organizations'].includes(c.authority));

export async function refreshMailToken(config: GraphMailConfig, refreshToken: string, fetchImpl: typeof fetch = fetch): Promise<{ accessToken: string; refreshToken: string; canReadReplies: boolean }> {
  if (!validGraphMailConfig(config) || !refreshToken || refreshToken.length > 32768) throw new Error('Mail configuration unavailable');
  const ask = (scope: string) => fetchImpl(`https://login.microsoftonline.com/${config.authority}/oauth2/v2.0/token`, {
    method: 'POST', redirect: 'error', signal: AbortSignal.timeout(15000), headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
    body: new URLSearchParams({ client_id: config.clientId, client_secret: config.clientSecret, grant_type: 'refresh_token', refresh_token: refreshToken, scope }),
  });
  // Ask for reply checking too (Mail.ReadBasic). The token only lists the scopes asked for, so without this
  // REV could never see that Reconnect worked. If the mailbox never allowed it, fall back to sending only.
  let response = await ask('offline_access https://graph.microsoft.com/Mail.Send https://graph.microsoft.com/Mail.ReadBasic');
  if (response.status === 400) response = await ask('offline_access https://graph.microsoft.com/Mail.Send');
  const data = await response.json().catch(() => null) as Record<string, unknown> | null;
  // invalid_grant / consent_required = the mailbox hasn't allowed sending (or was disconnected).
  if (!response.ok) { if (response.status === 400 || response.status === 401) throw new MailPermissionMissing(); throw new Error('Token service unavailable'); }
  const scopes = typeof data?.scope === 'string' ? data.scope.toLowerCase().split(/\s+/) : [];
  if (!scopes.some((s) => s === 'mail.send' || s === 'https://graph.microsoft.com/mail.send')) throw new MailPermissionMissing();
  if (typeof data?.access_token !== 'string' || !data.access_token || /[\r\n]/.test(data.access_token) || String(data.token_type).toLowerCase() !== 'bearer') throw new Error('Invalid token');
  const rotated = data.refresh_token === undefined ? refreshToken : data.refresh_token;
  if (typeof rotated !== 'string' || !rotated || rotated.length > 32768) throw new Error('Invalid refresh token');
  // Mail.ReadBasic (or Mail.Read) lets REV see who replied, without reading the messages themselves.
  const canReadReplies = scopes.some((s) => ['mail.readbasic', 'mail.read', 'https://graph.microsoft.com/mail.readbasic', 'https://graph.microsoft.com/mail.read'].includes(s));
  return { accessToken: data.access_token, refreshToken: rotated, canReadReplies };
}

// Out-of-office and other automatic answers don't count as a reply.
const AUTO_REPLY = /^\s*(automatic reply|auto(matic)?[- ]?(reply|response)|out of (the )?office|ooo\b|undeliverable|delivery status notification|mail delivery (failed|subsystem))/i;
export interface InboxReply { email: string; receivedAt: string; }
// Who wrote to the inbox since a time: sender address, time and subject only (never the message body).
// Reads up to 10 pages of 50. checkedAt is how far it got, so the next run carries on from there.
export async function readInboxSenders(accessToken: string, since: string, fetchImpl: typeof fetch = fetch): Promise<{ replies: InboxReply[]; checkedAt: string }> {
  const start = new Date(since); if (!Number.isFinite(start.getTime())) throw new Error('Invalid time');
  const now = new Date().toISOString();
  let url: string | null = `https://graph.microsoft.com/v1.0/me/mailFolders/inbox/messages?${new URLSearchParams({ '$select': 'from,receivedDateTime,subject', '$filter': `receivedDateTime ge ${start.toISOString()}`, '$orderby': 'receivedDateTime asc', '$top': '50' })}`;
  const replies: InboxReply[] = []; let last: string | null = null;
  for (let page = 0; url && page < 10; page++) {
    if (!url.startsWith('https://graph.microsoft.com/')) throw new Error('Unexpected link');
    const response = await fetchImpl(url, { redirect: 'error', signal: AbortSignal.timeout(20000), headers: { Authorization: `Bearer ${accessToken}` } });
    if (!response.ok) throw new Error(`Inbox unavailable (${response.status})`);
    const data = await response.json() as { value?: unknown[]; '@odata.nextLink'?: string };
    for (const m of Array.isArray(data.value) ? data.value : []) {
      const msg = m as { from?: { emailAddress?: { address?: unknown } }; receivedDateTime?: unknown; subject?: unknown };
      const address = msg.from?.emailAddress?.address, at = msg.receivedDateTime;
      if (typeof at !== 'string' || !Number.isFinite(Date.parse(at))) continue;
      last = new Date(at).toISOString();
      if (typeof address !== 'string' || !/^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(address) || (typeof msg.subject === 'string' && AUTO_REPLY.test(msg.subject))) continue;
      replies.push({ email: address.trim().toLowerCase(), receivedAt: last });
    }
    url = typeof data['@odata.nextLink'] === 'string' ? data['@odata.nextLink'] : null;
  }
  // If there were more pages than we read, pick up from the last message seen; otherwise everything up to now is checked.
  return { replies, checkedAt: url && last ? last : now };
}

export async function sendGraphMail(accessToken: string, email: ComposedEmail, fetchImpl: typeof fetch = fetch): Promise<{ messageId: string | null }> {
  const response = await fetchImpl('https://graph.microsoft.com/v1.0/me/sendMail', {
    method: 'POST', redirect: 'error', signal: AbortSignal.timeout(20000),
    headers: { Authorization: `Bearer ${accessToken}`, 'Content-Type': 'application/json' },
    body: JSON.stringify({ message: {
      subject: email.subject, body: { contentType: 'HTML', content: email.html }, toRecipients: [{ emailAddress: { address: email.to } }],
      ...(email.attachments?.length ? { attachments: email.attachments.map((a) => ({ '@odata.type': '#microsoft.graph.fileAttachment', name: a.name, contentType: a.contentType, contentBytes: a.contentBytes })) } : {}),
    }, saveToSentItems: true }),
  });
  if (response.status !== 202) throw new Error(`Send refused (${response.status})`);
  return { messageId: null };
}
