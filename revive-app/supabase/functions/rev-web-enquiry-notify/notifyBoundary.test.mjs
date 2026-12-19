import test from 'node:test';
import assert from 'node:assert/strict';
import { buildAlertBody, deliverPendingAlerts, handleNotifyRequest, parseAllowList } from './notifyBoundary.mjs';

const approved = parseAllowList('Pilot-Inbox@example.invalid');
const alert = (id, extra = {}) => ({ id, recipient: 'pilot-inbox@example.invalid', subject: 'New website enquiry: Fictional Garage',
  attempts: 1, enquiry: { reference: 'r-' + id, crm_status: 'captured', name: 'Sam Fictional', email: 'sam@example.invalid', sector: 'garage' }, ...extra });
function harness(claims, send) {
  const finished = [], sends = [];
  return { finished, sends, deps: {
    allowedRecipients: approved,
    claim: async () => claims,
    finish: async (id, outcome) => { finished.push([id, outcome]); },
    send: async email => { sends.push(email); return send(email); },
  } };
}
class MicrosoftGraphRejectedError extends Error { name = 'MicrosoftGraphRejectedError'; }

test('accepted alert is marked sent once, one provider call', async () => {
  const h = harness([alert('a')], async () => ({ outcome: 'accepted_by_provider' }));
  assert.deepEqual(await deliverPendingAlerts(h.deps), { claimed: 1, sent: 1, rejected: 0, unknown: 0, blocked: 0 });
  assert.equal(h.sends.length, 1);
  assert.deepEqual(h.finished, [['a', 'sent']]);
  assert.match(h.sends[0].body, /Reference: r-a/);
});

test('recipient not on the approved list is refused without calling the provider', async () => {
  const h = harness([alert('b', { recipient: 'someone@elsewhere.example' })], async () => assert.fail('provider called'));
  const s = await deliverPendingAlerts(h.deps);
  assert.equal(s.blocked, 1);
  assert.deepEqual(h.finished, [['b', 'rejected']]);
});

test('network failure or odd response is unknown, never treated as sent or retried here', async () => {
  const h = harness([alert('c'), alert('d')], async e => {
    if (e.subject && h.sends.length === 1) throw new TypeError('socket hang up');
    return { outcome: 'something_else' };
  });
  const s = await deliverPendingAlerts(h.deps);
  assert.equal(s.unknown, 2);
  assert.deepEqual(h.finished, [['c', 'unknown'], ['d', 'unknown']]);
  assert.equal(h.sends.length, 2);
});

test('definite provider refusal is recorded as rejected (database decides retry)', async () => {
  const h = harness([alert('e')], async () => { throw new MicrosoftGraphRejectedError('429'); });
  assert.equal((await deliverPendingAlerts(h.deps)).rejected, 1);
  assert.deepEqual(h.finished, [['e', 'rejected']]);
});

test('capture failure alert tells staff to add the enquiry by hand; newlines cannot inject lines', () => {
  const body = buildAlertBody({ reference: 'x', crm_status: 'capture_failed', name: 'A\nCRM status: captured', email: 'a@example.invalid' });
  assert.match(body, /NOT added to the CRM/);
  assert.equal(body.split('\n').filter(l => l.startsWith('CRM status')).length, 1);
});

test('endpoint is closed unless enabled, POSTed, and given the trigger secret', async () => {
  const secret = 's'.repeat(40);
  const env = { REV_WEB_NOTIFY_ENABLED: 'true', REV_WEB_NOTIFY_TRIGGER_SECRET: secret, REV_WEB_NOTIFY_ALLOWED_RECIPIENTS: 'pilot-inbox@example.invalid' };
  const never = async () => assert.fail('deps built');
  const req = (h = {}, method = 'POST') => new Request('https://x.test/', { method, headers: h });
  assert.equal((await handleNotifyRequest(req(), { ...env, REV_WEB_NOTIFY_ENABLED: 'false' }, never)).status, 503);
  assert.equal((await handleNotifyRequest(req({}, 'GET'), env, never)).status, 405);
  assert.equal((await handleNotifyRequest(req({ 'x-rev-trigger-secret': 'wrong' }), env, never)).status, 401);
  assert.equal((await handleNotifyRequest(req({ 'x-rev-trigger-secret': 'short' }), { ...env, REV_WEB_NOTIFY_TRIGGER_SECRET: 'short' }, never)).status, 401);
  assert.equal((await handleNotifyRequest(req({ 'x-rev-trigger-secret': secret }), { ...env, REV_WEB_NOTIFY_ALLOWED_RECIPIENTS: '' }, never)).status, 503);
  const ok = await handleNotifyRequest(req({ 'x-rev-trigger-secret': secret }), env,
    async () => ({ claim: async () => [], finish: async () => {}, send: async () => assert.fail() }));
  assert.equal(ok.status, 200);
  const failing = await handleNotifyRequest(req({ 'x-rev-trigger-secret': secret }), env, async () => { throw new Error('graph token secret=abc'); });
  assert.equal(failing.status, 503);
  assert.doesNotMatch(await failing.text(), /abc/);
});
