// Welcome email after a REV software purchase (Mike, 30 Dec 2026: the plain "Choose your password"
// email did not say what was bought or how to sign in). Never contains a password.
// - New account: a one-time "Set my password" link that opens REV.
// - Upgrade or add-on: what was added, what it replaces, and that nothing in the account was lost.
// - Existing account: sign in with the usual password; the set-password link is offered as a backup.

const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const FONT = "'Helvetica Neue',Helvetica,Arial,sans-serif";

export function welcomeEmail({ contactName, businessName, email, plans = [], existing = false, upgrade = null, link, appUrl }) {
  const first = String(contactName ?? '').trim().split(/\s+/)[0] || 'there';
  const hello = upgrade ? `Hi ${first}, it's ready.` : `Hi ${first}, you're in.`;
  const planText = plans.length ? plans.join(', ') : 'REV';
  const subject = upgrade ? 'Your REV account has been updated' : existing ? 'Your new REV workspace is ready' : 'Your REV account is ready';
  const stopped = upgrade?.stopped ?? [];
  const intro = upgrade
    ? `Thank you for buying ${planText}. It has been added to ${businessName}, and everything already in your account is still there.`
      + (stopped.length ? ` It replaces ${stopped.join(' and ')}, which has stopped, so you won't pay for both.` : '')
    : existing
    ? `Thank you for buying ${planText}. Your new workspace, ${businessName}, has been added to your REV account.`
    : `Thank you for buying ${planText}. Your workspace, ${businessName}, is ready.`;
  // Existing account (Mike, 30 Dec: people forget or never knew it): both buttons, equally visible.
  const howTo = existing
    ? 'This email already has a REV account. Know your password? Sign in. Never set one, or forgotten it? Press Set my password. It opens REV and signs you in.'
    : 'First, set your password with the button below. It opens REV and signs you in.';
  const button = { href: link, label: 'Set my password' };
  const after = existing
    ? 'The Set my password button works once and expires soon.'
    : `The button works once and expires soon. After that, go to ${appUrl.replace(/^https:\/\//, '').replace(/\/$/, '')}, choose "Forgot password" and enter this email.`;

  const p = (text, extra = '') => `<p style="margin:0 0 18px;font:400 16px/1.65 ${FONT};color:#454b5e${extra}">${text}</p>`;
  const html = `<!DOCTYPE html>
<html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
<meta name="color-scheme" content="light only"><title>${esc(subject)}</title>
<style>@media (max-width:480px){.pad{padding-left:28px!important;padding-right:28px!important}.h1{font-size:28px!important}}</style></head>
<body style="margin:0;padding:0;background-color:#eceef3">
<div style="display:none;max-height:0;overflow:hidden;opacity:0">${esc(intro)}</div>
<table role="presentation" width="100%" cellpadding="0" cellspacing="0" border="0" bgcolor="#eceef3"><tr><td align="center" style="padding:32px 12px">
<table role="presentation" width="560" cellpadding="0" cellspacing="0" border="0" style="width:100%;max-width:560px;background-color:#ffffff">
<tr><td align="center" bgcolor="#010524" style="background-color:#010524;padding:36px 24px 32px"><img src="https://rev11.netlify.app/email/rev-web-logo.gif" width="170" height="162" alt="REV WEB" style="display:block;border:0;color:#ffffff;font:700 24px ${FONT};letter-spacing:4px"></td></tr>
<tr><td height="3" bgcolor="#0ea5e9" style="height:3px;font-size:0;line-height:0;background-color:#0ea5e9;background-image:linear-gradient(90deg,#4f46e5,#22d3ee)">&nbsp;</td></tr>
<tr><td class="pad" style="padding:44px 56px 40px">
<p style="margin:0 0 16px;font:600 11px/16px ${FONT};letter-spacing:3px;text-transform:uppercase;color:#4f46e5">${upgrade ? 'Your REV account' : 'Welcome to REV'}</p>
<h1 class="h1" style="margin:0 0 18px;font:400 32px/1.2 Georgia,'Times New Roman',serif;color:#010524">${esc(hello)}</h1>
${p(esc(intro))}
<table role="presentation" width="100%" cellpadding="0" cellspacing="0" border="0" style="margin:0 0 22px;background-color:#f4f5f9;border-radius:4px"><tr><td style="padding:16px 18px;font:400 15px/1.7 ${FONT};color:#454b5e">
<strong style="color:#010524">Workspace:</strong> ${esc(businessName)}<br>
<strong style="color:#010524">You bought:</strong> ${esc(planText)}<br>
<strong style="color:#010524">Sign in with:</strong> ${esc(email)}<br>
<strong style="color:#010524">Sign in at:</strong> <a href="${esc(appUrl)}" style="color:#010524">${esc(appUrl.replace(/^https:\/\//, '').replace(/\/$/, ''))}</a></td></tr></table>
${p(esc(howTo))}
${existing ? `<table role="presentation" cellpadding="0" cellspacing="0" border="0" align="center" style="margin:0 auto 18px"><tr>
<td align="center" bgcolor="#010524" style="background-color:#010524;border-radius:3px"><a href="${esc(link)}" style="display:inline-block;padding:17px 30px;font:600 14px/18px ${FONT};letter-spacing:.6px;color:#ffffff;text-decoration:none">Set my password</a></td>
<td width="12" style="font-size:0">&nbsp;</td>
<td align="center" style="border:2px solid #010524;border-radius:3px"><a href="${esc(appUrl)}" style="display:inline-block;padding:15px 30px;font:600 14px/18px ${FONT};letter-spacing:.6px;color:#010524;text-decoration:none">Sign in to REV</a></td>
</tr></table>
<p style="margin:0 0 6px;font:400 13px/1.6 ${FONT};color:#6b7183;text-align:center">${esc(after)}</p>`
    : `<table role="presentation" cellpadding="0" cellspacing="0" border="0" align="center" style="margin:0 auto 18px"><tr><td align="center" bgcolor="#010524" style="background-color:#010524;border-radius:3px"><a href="${esc(button.href)}" style="display:inline-block;padding:17px 38px;font:600 14px/18px ${FONT};letter-spacing:.6px;color:#ffffff;text-decoration:none">${esc(button.label)}</a></td></tr></table>`}
${existing ? ''
    : `<p style="margin:0 0 6px;font:400 13px/1.6 ${FONT};color:#6b7183;text-align:center">Button not working? <a href="${esc(link)}" style="color:#010524;text-decoration:underline">Open the secure link</a>. ${esc(after)}</p>`}
<p style="margin:20px 0 0;font:400 13px/1.6 ${FONT};color:#6b7183">We will never email you a password. Your receipt comes separately from Stripe.</p>
</td></tr>
<tr><td class="pad" align="center" style="padding:24px 56px 30px;border-top:1px solid #e6e8f0">
<p style="margin:0;font:400 12px/1.7 ${FONT};color:#6b7183">Questions? <a href="mailto:info@revivementors.com" style="color:#010524;text-decoration:underline">info@revivementors.com</a><br><a href="https://revivementors.com" style="color:#010524;text-decoration:none">revivementors.com</a></p>
</td></tr></table></td></tr></table></body></html>`;

  const text = [hello, '', intro, '', `Workspace: ${businessName}`, `You bought: ${planText}`,
    `Sign in with: ${email}`, `Sign in at: ${appUrl}`, '', howTo, '',
    `Set my password: ${link}`, ...(existing ? [`Sign in to REV: ${appUrl}`] : []), '', after, '',
    'We will never email you a password. Your receipt comes separately from Stripe.', '', 'Questions? info@revivementors.com'].join('\n');
  return { subject, html, text };
}
