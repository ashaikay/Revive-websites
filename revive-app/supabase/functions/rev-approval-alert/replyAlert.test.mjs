import test from 'node:test';
import assert from 'node:assert/strict';
import { replyText, runReplyAlerts, suggestReply } from './replyAlert.mjs';
const m = { messageId: 'm', business: 'Alpha', body: 'check', ourEmail: 'Hello', seller: { name: 'REV WEB' } };
const answer = reply => async () => new Response(JSON.stringify({ output: [{ type: 'message', content: [{ type: 'output_text', text: JSON.stringify({ reply }) }] }] }));
test('says who replied and that nothing was sent back', () => {
  const t = replyText(m, 'Thanks, shall I ring you?', 'https://app'); assert.match(t, /^New reply from Alpha/); assert.match(t, /Suggested answer:\nThanks/); assert.match(t, /has not replied/);
  assert.doesNotMatch(replyText(m, null, ''), /Suggested/);
});
test('a suggestion with a link or a failure is left out, and the alert still goes', async () => {
  assert.equal(await suggestReply(m, 'k', answer('Thanks, shall I ring you?')), 'Thanks, shall I ring you?');
  assert.equal(await suggestReply(m, 'k', answer('Go to https://bad.example now')), null); assert.equal(await suggestReply(m, 'k', async () => { throw new Error('x'); }), null); assert.equal(await suggestReply(m, ''), null);
  for (const [outcome, times] of [['sent', 0], ['refused', 1], ['unknown', 0]]) { let n = 0; const r = await runReplyAlerts({ claim: async () => [m], release: async () => { n += 1; }, send: async () => outcome, suggest: async () => null, appUrl: '' }); assert.equal(r[outcome], 1); assert.equal(n, times); }
});
