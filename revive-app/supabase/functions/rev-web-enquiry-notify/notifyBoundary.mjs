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
  const { claim, finish, send, allowedRecipients, limit = 10 } = deps;
  const summary = { claimed: 0, sent: 0, rejected: 0, unknown: 0, blocked: 0 };
  const claims = await claim(limit);
  for (const n of claims) {
    summary.claimed++;
    const recipient = String(n.recipient ?? '').trim().toLowerCase();
    if (!allowedRecipients.has(recipient)) {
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
    }
    summary[outcome === 'sent' ? 'sent' : outcome]++;
    await finish(n.id, outcome);
  }
  return summary;
}

export async function handleNotifyRequest(request, env, makeDeps) {
  const json = (status, body) => new Response(JSON.stringify(body), {
    status, headers: { 'Content-Type': 'application/json', 'Cache-Control': 'no-store' },
  });
  if (env.REV_WEB_NOTIFY_ENABLED !== 'true') return json(503, { error: 'Notifications disabled.' });
  if (request.method !== 'POST') return json(405, { error: 'Method not allowed.' });
  const secret = env.REV_WEB_NOTIFY_TRIGGER_SECRET ?? '';
  const given = request.headers.get('x-rev-trigger-secret') ?? '';
  if (secret.length < 32 || !timingSafeEqual(given, secret)) return json(401, { error: 'Not authorised.' });
  const allowedRecipients = parseAllowList(env.REV_WEB_NOTIFY_ALLOWED_RECIPIENTS);
  if (allowedRecipients.size === 0) return json(503, { error: 'No approved recipient configured.' });
  try {
    const deps = await makeDeps();
    return json(200, await deliverPendingAlerts({ ...deps, allowedRecipients }));
  } catch {
    return json(503, { error: 'Delivery run failed.' });
  }
}

function timingSafeEqual(a, b) {
  if (a.length !== b.length) return false;
  let diff = 0;
  for (let i = 0; i < a.length; i++) diff |= a.charCodeAt(i) ^ b.charCodeAt(i);
  return diff === 0;
}
