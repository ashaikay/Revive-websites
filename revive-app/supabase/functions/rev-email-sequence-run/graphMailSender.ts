import type { ComposedEmail } from './composeEmail.ts';

// Sends one email from the business's own Outlook mailbox (Microsoft Graph, delegated Mail.Send).
export interface GraphMailConfig { clientId: string; clientSecret: string; authority: string; }
export class MailPermissionMissing extends Error { constructor() { super('Mail.Send permission missing'); } }
const uuid = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
export const validGraphMailConfig = (c: Partial<GraphMailConfig>): c is GraphMailConfig =>
  typeof c.clientId === 'string' && uuid.test(c.clientId) && typeof c.clientSecret === 'string' && c.clientSecret.length > 0
  && typeof c.authority === 'string' && (uuid.test(c.authority) || ['common', 'organizations'].includes(c.authority));

export async function refreshMailToken(config: GraphMailConfig, refreshToken: string, fetchImpl: typeof fetch = fetch): Promise<{ accessToken: string; refreshToken: string }> {
  if (!validGraphMailConfig(config) || !refreshToken || refreshToken.length > 32768) throw new Error('Mail configuration unavailable');
  const response = await fetchImpl(`https://login.microsoftonline.com/${config.authority}/oauth2/v2.0/token`, {
    method: 'POST', redirect: 'error', signal: AbortSignal.timeout(15000), headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
    body: new URLSearchParams({ client_id: config.clientId, client_secret: config.clientSecret, grant_type: 'refresh_token', refresh_token: refreshToken, scope: 'offline_access https://graph.microsoft.com/Mail.Send' }),
  });
  const data = await response.json().catch(() => null) as Record<string, unknown> | null;
  // invalid_grant / consent_required = the mailbox hasn't allowed sending (or was disconnected).
  if (!response.ok) { if (response.status === 400 || response.status === 401) throw new MailPermissionMissing(); throw new Error('Token service unavailable'); }
  const scopes = typeof data?.scope === 'string' ? data.scope.toLowerCase().split(/\s+/) : [];
  if (!scopes.some((s) => s === 'mail.send' || s === 'https://graph.microsoft.com/mail.send')) throw new MailPermissionMissing();
  if (typeof data?.access_token !== 'string' || !data.access_token || /[\r\n]/.test(data.access_token) || String(data.token_type).toLowerCase() !== 'bearer') throw new Error('Invalid token');
  const rotated = data.refresh_token === undefined ? refreshToken : data.refresh_token;
  if (typeof rotated !== 'string' || !rotated || rotated.length > 32768) throw new Error('Invalid refresh token');
  return { accessToken: data.access_token, refreshToken: rotated };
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
