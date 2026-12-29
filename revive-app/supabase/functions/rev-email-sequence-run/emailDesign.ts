// How REV's outgoing emails look. Tables and inline styles only, because Outlook ignores most CSS.
// The REV WEB logo appears only on email from REV WEB's own mailbox. Every other business gets the same
// layout with its own name, never REV WEB's logo.
export const REV_LOGO_URL = 'https://rev11.netlify.app/email/rev-web-logo.gif';
const NAVY = '#010524'; // the logo's own background, so its edges don't show
const SANS = "'Helvetica Neue',Helvetica,Arial,sans-serif";
const SERIF = "Georgia,'Times New Roman',serif";

// letter = one-to-one follow-up; campaign = one email to many people, with a full header.
export type EmailStyle = 'letter' | 'campaign';
export interface EmailParts { body: string; signature: string; senderName: string; businessAddress: string; unsubscribeUrl: string; style: EmailStyle; revBrand: boolean; }

export const isRevMailbox = (email: unknown): boolean => typeof email === 'string' && email.trim().toLowerCase().endsWith('@revivementors.com');

export const escapeHtml = (v: string) => v.replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]!));
// Escape, keep line breaks, and make web links clickable (http/https only; nothing else becomes a link).
// Links wrap and leave out https://, so a long one never makes the email wider than a phone.
export function toHtml(text: string): string {
  return escapeHtml(text).replace(/https?:\/\/[^\s<>"']+[^\s<>"'.,;:!?)]/g, (url) => `<a href="${url}" style="color:#4338ca;text-decoration:underline;word-break:break-word;overflow-wrap:anywhere">${url.replace(/^https?:\/\//, '')}</a>`).replace(/\r?\n/g, '<br>');
}
const paragraphs = (text: string) => text.split(/\r?\n[ \t]*\r?\n/).map((p) => p.trim()).filter(Boolean)
  .map((p) => `<p style="margin:0 0 18px;font:400 16px/1.65 ${SANS};color:#23283b">${toHtml(p)}</p>`).join('');
const logo = (width: number, height: number) => `<img src="${REV_LOGO_URL}" width="${width}" height="${height}" alt="REV WEB" style="display:block;border:0;color:#ffffff;font:700 16px ${SANS};letter-spacing:2px">`;

// The sign-off under an email: the signature, beside the logo when it comes from REV WEB. Empty when there is nothing to show.
export function signatureHtml(signature: string, revBrand: boolean): string {
  const lines = signature.trim().split(/\r?\n/);
  const words = lines[0] ? `<strong style="color:${NAVY}">${toHtml(lines[0])}</strong>${lines.length > 1 ? `<br>${toHtml(lines.slice(1).join('\n'))}` : ''}` : '';
  const text = `font:400 14px/1.6 ${SANS};color:#454b5e`;
  if (!revBrand) return words ? `<p style="margin:28px 0 0;${text}">${words}</p>` : '';
  return `<table role="presentation" cellpadding="0" cellspacing="0" border="0" style="margin:28px 0 0"><tr><td bgcolor="${NAVY}" style="background-color:${NAVY};padding:8px">${logo(88, 84)}</td>${words ? `<td valign="middle" style="padding:0 0 0 18px;${text}">${words}</td>` : ''}</tr></table>`;
}

export function renderEmail(e: EmailParts): string {
  const footer = `<p style="margin:0;font:400 12px/1.7 ${SANS};color:#6b7183">${escapeHtml(e.senderName)}<br>${escapeHtml(e.businessAddress)}<br>Don't want these emails? Reply "no thanks", or press <a href="${escapeHtml(e.unsubscribeUrl)}" style="color:#6b7183;text-decoration:underline">Unsubscribe</a></p>`;
  if (e.style === 'letter') {
    return `<div style="max-width:600px">${paragraphs(e.body)}${signatureHtml(e.signature, e.revBrand)}<div style="margin:28px 0 0;padding:16px 0 0;border-top:1px solid #e6e8f0">${footer}</div></div>`;
  }
  // The header already carries the logo, so the sign-off is words only.
  const header = e.revBrand ? logo(150, 143) : `<span style="font:400 24px/1.3 ${SERIF};color:#ffffff">${escapeHtml(e.senderName)}</span>`;
  return `<table role="presentation" width="100%" cellpadding="0" cellspacing="0" border="0" bgcolor="#eceef3"><tr><td align="center" style="padding:28px 10px">`
    + `<table role="presentation" width="600" cellpadding="0" cellspacing="0" border="0" style="width:100%;max-width:600px;background-color:#ffffff">`
    + `<tr><td align="center" bgcolor="${NAVY}" style="background-color:${NAVY};padding:30px 24px 26px">${header}</td></tr>`
    + `<tr><td height="3" bgcolor="#0ea5e9" style="height:3px;font-size:0;line-height:0;background-color:#0ea5e9;background-image:linear-gradient(90deg,#4f46e5,#22d3ee)">&nbsp;</td></tr>`
    + `<tr><td style="padding:40px 36px 36px">${paragraphs(e.body)}${signatureHtml(e.signature, false)}</td></tr>`
    + `<tr><td style="padding:22px 36px 28px;border-top:1px solid #e6e8f0">${footer}</td></tr></table></td></tr></table>`;
}
