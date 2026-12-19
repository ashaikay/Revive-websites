// Delivers website-enquiry alerts. Pure logic; every side effect is an injected dependency.
// Rules: only approved recipients; one provider call per claim; an uncertain outcome is
// recorded as 'unknown' and never retried here; a definite refusal is retried (max 3 attempts).

const LINES = [
  ['Reference', 'reference'], ['CRM status', 'crm_status'], ['Received', 'received_at'],
  ['Name', 'name'], ['Business', 'business'], ['Email', 'email'], ['Phone', 'phone'],
  ['Sector', 'sector'], ['Package', 'package'], ['Message', 'message'],
];

export function buildAlertBody(enquiry) {
  const body = LINES
    .filter(([, k]) => enquiry?.[k] !== undefined && enquiry?.[k] !== null && String(enquiry[k]).trim() !== '')
    .map(([label, k]) => `${label}: ${String(enquiry[k]).replace(/[\r\n]+/g, ' ').slice(0, 2000)}`)
    .join('\n');
  const recovery = enquiry?.crm_status === 'capture_failed'
    ? '\n\nThis enquiry was NOT added to the CRM. Add it by hand using the details above.'
    : '';
  return body + recovery + '\n\nSent by REV WEB. Do not reply to the enquirer from this alert without approval.';
}

export function parseAllowList(value) {
  return new Set(String(value ?? '').split(',').map(v => v.trim().toLowerCase()).filter(Boolean));
}

export async function deliverPendingAlerts(deps) {
  const { claim, finish, send, allowedRecipients, channel = 'outlook', limit = 10 } = deps;
  const summary = { claimed: 0, sent: 0, rejected: 0, unknown: 0, blocked: 0, providerStatuses: [] };
  const claims = await claim(limit);
  for (const n of claims) {
    summary.claimed++;
    const recipient = String(n.recipient ?? '').trim().toLowerCase();
    // Telegram goes only to the server-configured alert chat; e-mail only to approved addresses.
    if (channel !== 'telegram' && !allowedRecipients.has(recipient)) {
      // Not an approved destination: refuse without calling the provider.
      summary.blocked++;
      await finish(n.id, 'rejected');
      continue;
    }
    let outcome;
    try {
      const r = await send({ recipient, subject: n.subject, body: buildAlertBody(n.enquiry) });
      outcome = r?.outcome === 'accepted_by_provider' ? 'sent' : 'unknown';
    } catch (error) {
      outcome = error?.name === 'MicrosoftGraphRejectedError' ? 'rejected' : 'unknown';
      // HTTP status only (e.g. 403, 404): enough to diagnose, never message bodies or tokens.
      if (Number.isInteger(error?.status)) summary.providerStatuses.push(error.status);
      // Error type name only (e.g. TimeoutError, TypeError): never messages, URLs or tokens.
      else summary.providerStatuses.push(String(error?.detail ?? error?.name ?? 'Error').slice(0, 40));
    }
    summary[outcome === 'sent' ? 'sent' : outcome]++;
    await finish(n.id, outcome);
  }
  return summary;
}

// loadConfig(secret) checks the trigger secret in the database (Vault) and returns
// { enabled, channel, from, allowed: [...] } or null. Nothing is claimed unless sending is on
// and, for Outlook, a sender and an approved recipient are set.
export async function handleNotifyRequest(request, loadConfig, makeDeps) {
  const json = (status, body) => new Response(JSON.stringify(body), {
    status, headers: { 'Content-Type': 'application/json', 'Cache-Control': 'no-store' },
  });
  if (request.method !== 'POST') return json(405, { error: 'Method not allowed.' });
  const given = request.headers.get('x-rev-trigger-secret') ?? '';
  if (given.length < 32) return json(401, { error: 'Not authorised.' });
  try {
    const config = await loadConfig(given);
    if (!config) return json(401, { error: 'Not authorised.' });
    const allowedRecipients = parseAllowList((config.allowed ?? []).join(','));
    const channel = config.channel === 'telegram' ? 'telegram' : 'outlook';
    if (config.enabled !== true || (channel === 'outlook' && (!config.from || allowedRecipients.size === 0))) {
      return json(503, { error: 'Notifications disabled.' });
    }
    const deps = await makeDeps({ ...config, channel });
    return json(200, await deliverPendingAlerts({ ...deps, allowedRecipients, channel }));
  } catch {
    return json(503, { error: 'Delivery run failed.' });
  }
}

// Telegram Bot API sender. ok:true -> accepted; a definite HTTP refusal -> rejected;
// network error or timeout -> unknown (never re-sent automatically).
export function makeTelegramSender(botToken, chatId, fetchImpl = fetch) {
  if (!botToken || !chatId) throw new Error('Telegram alert chat is not configured.');
  return async ({ subject, body }) => {
    let response;
    try {
      response = await fetchImpl(`https://api.telegram.org/bot${botToken}/sendMessage`, {
        method: 'POST', headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ chat_id: chatId, text: `🚨 ${subject}\n\n${body}`.slice(0, 4000) }),
        signal: AbortSignal.timeout(10000),
      });
    } catch (cause) {
      const e = new Error('Telegram outcome unknown.'); e.name = 'TelegramOutcomeUnknownError';
      e.detail = String(cause?.name ?? 'Error').slice(0, 40); throw e;
    }
    const data = await response.json().catch(() => null);
    if (response.ok && data?.ok === true) return { outcome: 'accepted_by_provider' };
    if (response.status >= 500) { const e = new Error('Telegram outcome unknown.'); e.name = 'TelegramOutcomeUnknownError'; e.status = response.status; throw e; }
    const e = new Error('Telegram refused the alert.'); e.name = 'MicrosoftGraphRejectedError'; e.status = response.status; throw e;
  };
}
