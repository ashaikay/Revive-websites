import test from 'node:test';
import assert from 'node:assert/strict';
import { buildAlertBody, deliverPendingAlerts, handleNotifyRequest, makeTelegramSender, parseAllowList } from './notifyBoundary.mjs';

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
class MicrosoftGraphRejectedError extends Error { name = 'MicrosoftGraphRejectedError'; status = 403; }

test('accepted alert is marked sent once, one provider call', async () => {
  const h = harness([alert('a')], async () => ({ outcome: 'accepted_by_provider' }));
  assert.deepEqual(await deliverPendingAlerts(h.deps), { claimed: 1, sent: 1, rejected: 0, unknown: 0, blocked: 0, providerStatuses: [] });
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
  const r = await deliverPendingAlerts(h.deps);
  assert.equal(r.rejected, 1);
  assert.deepEqual(r.providerStatuses, [403]);
  assert.deepEqual(h.finished, [['e', 'rejected']]);
});

test('capture failure alert tells staff to add the enquiry by hand; newlines cannot inject lines', () => {
  const body = buildAlertBody({ reference: 'x', crm_status: 'capture_failed', name: 'A\nCRM status: captured', email: 'a@example.invalid' });
  assert.match(body, /NOT added to the CRM/);
  assert.equal(body.split('\n').filter(l => l.startsWith('CRM status')).length, 1);
});

test('endpoint is closed unless POSTed with a valid secret and sending is switched on', async () => {
  const secret = 's'.repeat(64);
  const cfg = { enabled: true, from: 'pilot-inbox@example.invalid', allowed: ['pilot-inbox@example.invalid'] };
  const load = c => async given => (given === secret ? c : null);
  const never = async () => assert.fail('deps built');
  const req = (h = {}, method = 'POST') => new Request('https://x.test/', { method, headers: h });
  const ok = { 'x-rev-trigger-secret': secret };
  assert.equal((await handleNotifyRequest(req(ok, 'GET'), load(cfg), never)).status, 405);
  assert.equal((await handleNotifyRequest(req({}), load(cfg), never)).status, 401);
  assert.equal((await handleNotifyRequest(req({ 'x-rev-trigger-secret': 't'.repeat(64) }), load(cfg), never)).status, 401);
  assert.equal((await handleNotifyRequest(req(ok), load({ ...cfg, enabled: false }), never)).status, 503);
  assert.equal((await handleNotifyRequest(req(ok), load({ ...cfg, from: null }), never)).status, 503);
  assert.equal((await handleNotifyRequest(req(ok), load({ ...cfg, allowed: [] }), never)).status, 503);
  const good = await handleNotifyRequest(req(ok), load(cfg),
    async c => { assert.equal(c.from, 'pilot-inbox@example.invalid'); return { claim: async () => [], finish: async () => {}, send: async () => assert.fail() }; });
  assert.equal(good.status, 200);
  const failing = await handleNotifyRequest(req(ok), load(cfg), async () => { throw new Error('graph token secret=abc'); });
  assert.equal(failing.status, 503);
  assert.doesNotMatch(await failing.text(), /abc/);
});

test('telegram channel: sends to the configured chat regardless of e-mail list; outcomes mapped', async () => {
  const calls = [];
  const fake = responses => async (url, init) => { calls.push({ url, body: JSON.parse(init.body) }); const r = responses.shift(); if (r === 'throw') throw new TypeError('net'); return { ok: r.status === 200, status: r.status, json: async () => r.body }; };
  const send = makeTelegramSender('BOT', '12345', fake([{ status: 200, body: { ok: true } }, { status: 400, body: { ok: false } }, 'throw', { status: 502, body: null }]));
  const h = harness([alert('t1', { recipient: 'not-on-list@example.invalid' }), alert('t2'), alert('t3'), alert('t4')], e => send(e));
  const s = await deliverPendingAlerts({ ...h.deps, channel: 'telegram' });
  assert.deepEqual([s.sent, s.rejected, s.unknown, s.blocked], [1, 1, 2, 0]);
  assert.deepEqual(h.finished.map(f => f[1]), ['sent', 'rejected', 'unknown', 'unknown']);
  assert.equal(calls[0].body.chat_id, '12345');
  assert.match(calls[0].url, /\/botBOT\/sendMessage$/);
  assert.match(calls[0].body.text, /New website enquiry/);
  assert.throws(() => makeTelegramSender('', '1'));
});

test('telegram config needs no sender address; outlook still does', async () => {
  const secret = 's'.repeat(64);
  const req = new Request('https://x.test/', { method: 'POST', headers: { 'x-rev-trigger-secret': secret } });
  let got;
  const res = await handleNotifyRequest(req, async () => ({ enabled: true, channel: 'telegram', from: null, allowed: [] }),
    async c => { got = c.channel; return { claim: async () => [], finish: async () => {}, send: async () => assert.fail() }; });
  assert.equal(res.status, 200); assert.equal(got, 'telegram');
});
