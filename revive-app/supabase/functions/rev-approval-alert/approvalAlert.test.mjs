import assert from 'node:assert/strict';
import test from 'node:test';
import { alertText, runApprovalAlerts, telegramSender } from './approvalAlert.mjs';

const one = { workspaceId: 'w', workspace: 'Revive Mentors', total: 12, names: ['Alpha\nGarage', 'Beta Roofing'] };
test('lists who is waiting, on one line each, and says nothing is sent', () => {
  const t = alertText(one, 'https://app.example');
  assert.match(t, /^12 emails waiting/); assert.match(t, /• Alpha Garage\n• Beta Roofing\nand 10 more/); assert.match(t, /https:\/\/app\.example\/#customers/); assert.match(t, /Nothing is sent until you approve it/);
  assert.match(alertText({ ...one, total: 1, names: ['A'] }, ''), /^1 email waiting/);
});
test('a definite no is released to try again; an unclear answer never is', async () => {
  for (const [outcome, times] of [['sent', 0], ['refused', 1], ['unknown', 0]]) {
    let released = 0;
    const r = await runApprovalAlerts({ claim: async () => [one], release: async () => { released += 1; }, send: async () => outcome, appUrl: '' });
    assert.equal(r[outcome], 1); assert.equal(released, times);
  }
});
test('Telegram answers are read correctly', async () => {
  const say = (status, body) => telegramSender('t', 'c', async () => new Response(JSON.stringify(body), { status }))('hi');
  assert.equal(await say(200, { ok: true }), 'sent'); assert.equal(await say(403, { ok: false }), 'refused'); assert.equal(await say(502, {}), 'unknown');
  assert.equal(await telegramSender('t', 'c', async () => { throw new Error('x'); })('hi'), 'unknown');
});
