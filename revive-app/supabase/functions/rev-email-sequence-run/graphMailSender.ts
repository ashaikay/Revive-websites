import type { ComposedEmail } from './composeEmail.ts';
import { escapeHtml } from './emailDesign.ts';

// Sends one email from the business's own Outlook mailbox (Microsoft Graph, delegated Mail.Send).
export interface GraphMailConfig { clientId: string; clientSecret: string; authority: string; }
export class MailPermissionMissing extends Error { constructor() { super('Mail.Send permission missing'); } }
const uuid = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
export const validGraphMailConfig = (c: Partial<GraphMailConfig>): c is GraphMailConfig =>
  typeof c.clientId === 'string' && uuid.test(c.clientId) && typeof c.clientSecret === 'string' && c.clientSecret.length > 0
  && typeof c.authority === 'string' && (uuid.test(c.authority) || ['common', 'organizations'].includes(c.authority));

const GRAPH = 'https://graph.microsoft.com/';
// Ask for the most the mailbox allowed: reading mail (Leads Inbox), then just who replied, then sending only.
// Microsoft refuses a refresh that asks for something the mailbox never allowed, so step down until one works.
const SCOPE_STEPS = [['Mail.Send', 'Mail.Read'], ['Mail.Send', 'Mail.ReadBasic'], ['Mail.Send']];
export async function refreshMailToken(config: GraphMailConfig, refreshToken: string, fetchImpl: typeof fetch = fetch): Promise<{ accessToken: string; refreshToken: string; canReadReplies: boolean; canReadMail: boolean }> {
  if (!validGraphMailConfig(config) || !refreshToken || refreshToken.length > 32768) throw new Error('Mail configuration unavailable');
  let data: Record<string, unknown> | null = null;
  for (const step of SCOPE_STEPS) {
    const response = await fetchImpl(`https://login.microsoftonline.com/${config.authority}/oauth2/v2.0/token`, {
      method: 'POST', redirect: 'error', signal: AbortSignal.timeout(15000), headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
      body: new URLSearchParams({ client_id: config.clientId, client_secret: config.clientSecret, grant_type: 'refresh_token', refresh_token: refreshToken, scope: ['offline_access', ...step.map((x) => GRAPH + x)].join(' ') }),
    });
    const body = await response.json().catch(() => null) as Record<string, unknown> | null;
    if (response.ok) { data = body; break; }
    // invalid_grant / consent_required = this mailbox hasn't allowed that much (or was disconnected): try asking for less.
    if (response.status !== 400 && response.status !== 401) throw new Error('Token service unavailable');
  }
  if (!data) throw new MailPermissionMissing();
  const scopes = typeof data.scope === 'string' ? data.scope.toLowerCase().split(/\s+/).map((s) => s.startsWith(GRAPH) ? s.slice(GRAPH.length) : s) : [];
  if (!scopes.includes('mail.send')) throw new MailPermissionMissing();
  if (typeof data.access_token !== 'string' || !data.access_token || /[\r\n]/.test(data.access_token) || String(data.token_type).toLowerCase() !== 'bearer') throw new Error('Invalid token');
  const rotated = data.refresh_token === undefined ? refreshToken : data.refresh_token;
  if (typeof rotated !== 'string' || !rotated || rotated.length > 32768) throw new Error('Invalid refresh token');
  // Mail.ReadBasic lets REV see who replied (not what they wrote); Mail.Read also shows the messages in the Leads Inbox.
  const canReadMail = scopes.includes('mail.read');
  return { accessToken: data.access_token, refreshToken: rotated, canReadReplies: canReadMail || scopes.includes('mail.readbasic'), canReadMail };
}

// Out-of-office and other automatic answers don't count as a reply.
export const AUTO_REPLY = /^\s*(automatic reply|auto(matic)?[- ]?(reply|response)|out of (the )?office|ooo\b|undeliverable|delivery status notification|mail delivery (failed|subsystem))/i;
// Mail servers saying an email could not be delivered. "Delayed" notices are not final, so they don't count.
const BOUNCE = /^\s*(undeliverable|undelivered mail|delivery status notification \(failure\)|mail delivery (failed|subsystem)|delivery (has )?failed|delivery failure|failure notice|returned mail)/i;
// The address itself is wrong (Microsoft's 5.1.1, 5.1.10, 5.4.1 and similar), not a full mailbox or a block.
const NO_SUCH_ADDRESS = /\b5\.1\.(1|2|3|6|10)\b|\b5\.4\.(1|310)\b|(was ?n['’]t|was not|could ?n['’]t be|could not be) found|(does ?n['’]t|does not) exist|no such (user|recipient|mailbox)|(user|recipient|mailbox) unknown|unknown (user|recipient)|recipient not found/i;
export interface MailBounce { emails: string[]; permanent: boolean; receivedAt: string; }
export function readBounce(subject: unknown, body: string, receivedAt: string): MailBounce | null {
  if (typeof subject !== 'string' || !BOUNCE.test(subject)) return null;
  const emails = [...new Set((body.match(/[a-z0-9._%+'-]+@[a-z0-9-]+(?:\.[a-z0-9-]+)+/gi) ?? []).map((e) => e.toLowerCase()))].slice(0, 20);
  return emails.length ? { emails, permanent: NO_SUCH_ADDRESS.test(body), receivedAt } : null;
}
// A lead's answer or a delivery failure can land in junk, so both folders are read. Both must work: if either can't be
// read the check fails, so an answer is never missed. checkedAt is the folder that got the least far.
// Junk needs no more permission than the inbox: Mail.Read and Mail.ReadBasic cover the whole mailbox.
const FOLDERS = ['inbox', 'junkemail'] as const;
type Folder = typeof FOLDERS[number];
const earliest = (times: string[]) => times.reduce((a, b) => (a < b ? a : b));
export interface InboxReply { email: string; receivedAt: string; }
// Who wrote to the inbox or junk since a time: sender address, time and subject only (never the message body).
// Reads up to 10 pages of 50 from each. checkedAt is how far it got, so the next run carries on from there.
export async function readInboxSenders(accessToken: string, since: string, fetchImpl: typeof fetch = fetch): Promise<{ replies: InboxReply[]; checkedAt: string }> {
  const found = []; for (const folder of FOLDERS) found.push(await folderSenders(folder, accessToken, since, fetchImpl));
  return { replies: found.flatMap((f) => f.replies), checkedAt: earliest(found.map((f) => f.checkedAt)) };
}
async function folderSenders(folder: Folder, accessToken: string, since: string, fetchImpl: typeof fetch): Promise<{ replies: InboxReply[]; checkedAt: string }> {
  const start = new Date(since); if (!Number.isFinite(start.getTime())) throw new Error('Invalid time');
  const now = new Date().toISOString();
  let url: string | null = `https://graph.microsoft.com/v1.0/me/mailFolders/${folder}/messages?${new URLSearchParams({ '$select': 'from,receivedDateTime,subject', '$filter': `receivedDateTime ge ${start.toISOString()}`, '$orderby': 'receivedDateTime asc', '$top': '50' })}`;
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

export interface InboxMessage { id: string; email: string; name: string | null; subject: string | null; body: string; receivedAt: string; }
const text = (v: unknown, max: number) => typeof v === 'string' ? v.replace(/\r\n/g, '\n').replace(/\n{3,}/g, '\n\n').trim().slice(0, max) : '';
// New messages in the inbox and junk since a time, with just the new part of each message (not the quoted history), as plain text.
// The database keeps only those from the business's own leads and customers. Up to 10 pages of 25 from each.
export async function readInboxMessages(accessToken: string, since: string, fetchImpl: typeof fetch = fetch): Promise<{ messages: InboxMessage[]; bounces: MailBounce[]; checkedAt: string }> {
  const found = []; for (const folder of FOLDERS) found.push(await folderMessages(folder, accessToken, since, fetchImpl));
  return { messages: found.flatMap((f) => f.messages).sort((a, b) => a.receivedAt.localeCompare(b.receivedAt)), bounces: found.flatMap((f) => f.bounces), checkedAt: earliest(found.map((f) => f.checkedAt)) };
}
async function folderMessages(folder: Folder, accessToken: string, since: string, fetchImpl: typeof fetch): Promise<{ messages: InboxMessage[]; bounces: MailBounce[]; checkedAt: string }> {
  const start = new Date(since); if (!Number.isFinite(start.getTime())) throw new Error('Invalid time');
  const now = new Date().toISOString();
  let url: string | null = `${GRAPH}v1.0/me/mailFolders/${folder}/messages?${new URLSearchParams({ '$select': 'id,from,receivedDateTime,subject,uniqueBody,bodyPreview', '$filter': `receivedDateTime ge ${start.toISOString()}`, '$orderby': 'receivedDateTime asc', '$top': '25' })}`;
  const messages: InboxMessage[] = [], bounces: MailBounce[] = []; let last: string | null = null;
  for (let page = 0; url && page < 10; page++) {
    if (!url.startsWith(GRAPH)) throw new Error('Unexpected link');
    const response = await fetchImpl(url, { redirect: 'error', signal: AbortSignal.timeout(20000), headers: { Authorization: `Bearer ${accessToken}`, Prefer: 'outlook.body-content-type="text"' } });
    if (!response.ok) throw new Error(`Inbox unavailable (${response.status})`);
    const data = await response.json() as { value?: unknown[]; '@odata.nextLink'?: string };
    for (const m of Array.isArray(data.value) ? data.value : []) {
      const msg = m as { id?: unknown; from?: { emailAddress?: { address?: unknown; name?: unknown } }; receivedDateTime?: unknown; subject?: unknown; uniqueBody?: { content?: unknown }; bodyPreview?: unknown };
      const address = msg.from?.emailAddress?.address, at = msg.receivedDateTime;
      if (typeof at !== 'string' || !Number.isFinite(Date.parse(at))) continue;
      last = new Date(at).toISOString();
      const body = text(msg.uniqueBody?.content, 20000) || text(msg.bodyPreview, 20000);
      const bounce = readBounce(msg.subject, body, last);
      if (bounce) { bounces.push(bounce); continue; }
      if (typeof msg.id !== 'string' || !msg.id || msg.id.length > 400 || typeof address !== 'string' || !/^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(address)) continue;
      if (typeof msg.subject === 'string' && AUTO_REPLY.test(msg.subject)) continue;
      messages.push({ id: msg.id, email: address.trim().toLowerCase(), name: text(msg.from?.emailAddress?.name, 200) || null, subject: text(msg.subject, 500) || null,
        body, receivedAt: last });
    }
    url = typeof data['@odata.nextLink'] === 'string' ? data['@odata.nextLink'] : null;
  }
  return { messages, bounces, checkedAt: url && last ? last : now };
}

// Answer a message as a normal Outlook reply (same thread, same subject), from the business's own mailbox.
// signature is ready-made HTML from signatureHtml().
export async function replyToMessage(accessToken: string, messageId: string, body: string, fetchImpl: typeof fetch = fetch, signature = ''): Promise<void> {
  if (!messageId || messageId.length > 400 || /\s/.test(messageId) || !body.trim()) throw new Error('Invalid message');
  const response = await fetchImpl(`${GRAPH}v1.0/me/messages/${encodeURIComponent(messageId)}/reply`, {
    method: 'POST', redirect: 'error', signal: AbortSignal.timeout(20000),
    headers: { Authorization: `Bearer ${accessToken}`, 'Content-Type': 'application/json' },
    body: JSON.stringify({ comment: escapeHtml(body).replace(/\n/g, '<br>') + signature }),
  });
  if (response.status !== 202) throw new Error(`Reply refused (${response.status})`);
}
