// Builds the exact email for one claimed step. Every email ends with the sender, the business
// address and an unsubscribe link (UK PECR / GDPR). Placeholders: {{first_name}}, {{name}}, {{company}}.
export interface ClaimedSend {
  send_id: string; workspace_id: string; enrolment_id: string; to: string; subject: string; body: string;
  contact_name: string | null; company: string | null; sender_name: string; business_address: string; unsubscribe_token: string;
}
export interface ComposedEmail { to: string; subject: string; text: string; html: string; unsubscribeUrl: string; oneClickUrl: string; }
export interface UnsubscribeLinks { page: string; oneClick: string; }

const escapeHtml = (v: string) => v.replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]!));
const oneLine = (v: string) => v.replace(/[\r\n]+/g, ' ').trim();

export function personalise(template: string, send: Pick<ClaimedSend, 'contact_name' | 'company'>): string {
  const name = (send.contact_name ?? '').trim();
  const first = name.split(/\s+/)[0] || 'there';
  return template
    .replace(/\{\{\s*first_name\s*\}\}/gi, first)
    .replace(/\{\{\s*name\s*\}\}/gi, name || 'there')
    .replace(/\{\{\s*company\s*\}\}/gi, (send.company ?? '').trim() || 'your business');
}

const safeBase = (value: string) => { const u = new URL(value); if (u.protocol !== 'https:' && !['localhost', '127.0.0.1'].includes(u.hostname)) throw new Error('Unsubscribe address must be https'); return u; };

// page: rev11 address; the token goes in the #fragment so it never reaches server logs.
// oneClick: the rev-email-unsubscribe function, for the List-Unsubscribe header (RFC 8058).
export function composeEmail(send: ClaimedSend, links: UnsubscribeLinks): ComposedEmail {
  const page = safeBase(links.page); page.hash = `unsubscribe=${send.unsubscribe_token}`;
  const click = safeBase(links.oneClick); click.searchParams.set('t', send.unsubscribe_token);
  const unsubscribeUrl = page.href, oneClickUrl = click.href;
  const subject = oneLine(personalise(send.subject, send)).slice(0, 150);
  const body = personalise(send.body, send).trim();
  const footer = `--\n${oneLine(send.sender_name)}\n${oneLine(send.business_address)}\nDon't want these emails? Unsubscribe: ${unsubscribeUrl}`;
  const text = `${body}\n\n${footer}`;
  const html = `<div>${escapeHtml(body).replace(/\n/g, '<br>')}</div><hr><p style="color:#666;font-size:12px">${escapeHtml(oneLine(send.sender_name))}<br>${escapeHtml(oneLine(send.business_address))}<br>Don't want these emails? <a href="${escapeHtml(unsubscribeUrl)}">Unsubscribe</a></p>`;
  return { to: send.to, subject, text, html, unsubscribeUrl, oneClickUrl };
}
