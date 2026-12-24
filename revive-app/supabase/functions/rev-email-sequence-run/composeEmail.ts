import { renderEmail, type EmailStyle } from './emailDesign.ts';

// Builds the exact email for one claimed step. Every email ends with the sender, the business
// address and an unsubscribe link (UK PECR / GDPR). Placeholders: {{first_name}}, {{name}}, {{company}}, {{opener}}.
export interface ClaimedSend {
  send_id: string; workspace_id: string; enrolment_id: string; to: string; subject: string; body: string;
  contact_name: string | null; company: string | null; opener?: string | null; sender_name: string; business_address: string; unsubscribe_token: string; signature?: string | null;
  attachments?: ClaimedAttachment[];
}
export interface ClaimedAttachment { name: string; mime_type: string; size_bytes: number; storage_path: string; }
export interface EmailAttachment { name: string; contentType: string; contentBytes: string; }
export interface ComposedEmail { to: string; subject: string; text: string; html: string; unsubscribeUrl: string; oneClickUrl: string; attachments?: EmailAttachment[]; }
export interface UnsubscribeLinks { page: string; oneClick: string; }
export interface EmailLook { style: EmailStyle; revBrand: boolean; }

const oneLine = (v: string) => v.replace(/[\r\n]+/g, ' ').trim();

// A contact name that is really the business ("Acme Builders Ltd") gets "there", not "Hi Acme".
const BUSINESS_WORDS = /(^|\s)(ltd|limited|llp|plc|inc|llc|gmbh|co|company|group|services|solutions|&)(\s|\.|$)/i;
export function firstName(name: string, company: string): string {
  const n = name.trim();
  if (!n || (company && n.toLowerCase() === company.trim().toLowerCase()) || BUSINESS_WORDS.test(n)) return 'there';
  return n.split(/\s+/)[0];
}

export function personalise(template: string, send: Pick<ClaimedSend, 'contact_name' | 'company'> & { opener?: string | null }): string {
  const name = (send.contact_name ?? '').trim();
  const company = (send.company ?? '').trim();
  const first = firstName(name, company);
  const opener = (send.opener ?? '').replace(/[\r\n]+/g, ' ').trim();
  return template
    // No opening line for this lead: drop the placeholder and the blank line after it.
    .replace(/\{\{\s*opener\s*\}\}[ \t]*(\r?\n[ \t]*\r?\n)?/gi, (_m, gap) => (opener ? opener + (gap ?? '') : ''))
    .replace(/\{\{\s*first_name\s*\}\}/gi, first)
    .replace(/\{\{\s*name\s*\}\}/gi, first === 'there' ? 'there' : name)
    .replace(/\{\{\s*company\s*\}\}/gi, company || 'your business');
}

const safeBase = (value: string) => { const u = new URL(value); if (u.protocol !== 'https:' && !['localhost', '127.0.0.1'].includes(u.hostname)) throw new Error('Unsubscribe address must be https'); return u; };

// page: rev11 address; the token goes in the #fragment so it never reaches server logs.
// oneClick: the rev-email-unsubscribe function, for the List-Unsubscribe header (RFC 8058).
export function composeEmail(send: ClaimedSend, links: UnsubscribeLinks, look: EmailLook = { style: 'letter', revBrand: false }): ComposedEmail {
  const page = safeBase(links.page); page.hash = `unsubscribe=${send.unsubscribe_token}`;
  const click = safeBase(links.oneClick); click.searchParams.set('t', send.unsubscribe_token);
  const unsubscribeUrl = page.href, oneClickUrl = click.href;
  const subject = oneLine(personalise(send.subject, send)).slice(0, 150);
  const body = personalise(send.body, send).trim();
  const signature = (send.signature ?? '').trim();
  const footer = `--\n${oneLine(send.sender_name)}\n${oneLine(send.business_address)}\nDon't want these emails? Reply "no thanks", or press Unsubscribe: ${unsubscribeUrl}`;
  const text = `${body}${signature ? `\n\n${signature}` : ''}\n\n${footer}`;
  const html = renderEmail({ body, signature, senderName: oneLine(send.sender_name), businessAddress: oneLine(send.business_address), unsubscribeUrl, ...look });
  return { to: send.to, subject, text, html, unsubscribeUrl, oneClickUrl };
}
