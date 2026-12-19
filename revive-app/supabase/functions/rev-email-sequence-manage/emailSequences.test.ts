import test from 'node:test';
import assert from 'node:assert/strict';
import { handleManage } from './manageBoundary.ts';
import { handleEnrol } from '../rev-email-sequence-enrol/enrolBoundary.ts';
import { refusalFromDatabase } from '../_shared/emailSequenceBoundary.ts';
import { composeEmail, personalise } from '../rev-email-sequence-run/composeEmail.ts';
import { runSequences } from '../rev-email-sequence-run/runSequences.ts';
import { handleUnsubscribe } from '../rev-email-unsubscribe/unsubscribeBoundary.ts';

const ws = '11111111-1111-4111-8111-111111111111', actor = '22222222-2222-4222-8222-222222222222', rid = '44444444-4444-4444-8444-444444444444';
const seq = '55555555-5555-4555-8555-555555555555', opp = '66666666-6666-4666-8666-666666666666', tok = '77777777-7777-4777-8777-777777777777';
const origin = 'http://localhost:5180';
const req = (value: unknown, headers: Record<string, string> = {}, method = 'POST') => new Request('https://example.test', { method, headers: { Origin: origin, Authorization: 'Bearer fake', 'Content-Type': 'application/json', ...headers }, ...(method === 'POST' ? { body: JSON.stringify(value) } : {}) });
const fixture = (result: unknown = { ok: true }) => { const calls: unknown[] = []; return { calls, deps: { allowedOrigin: origin, getUserId: async () => actor, save: async (i: unknown) => { calls.push(i); return result; } } }; };
const settings = { workspaceId: ws, action: 'settings', requestId: rid, enabled: false, dailyLimit: 30, sendFromHour: 9, sendUntilHour: 17, senderName: 'Bright Care', businessAddress: '1 High St, Leeds', expectedVersion: 0 };
const save = { workspaceId: ws, action: 'save', requestId: rid, sequenceId: null, name: 'Follow-up', active: true, expectedVersion: 0, steps: [{ delayDays: 0, subject: 'Hi', body: 'Hello' }, { delayDays: 3, subject: 'Again', body: 'Hello again' }] };

test('settings: actor comes from the session, not the body', async () => {
  const f = fixture(); assert.equal((await handleManage(req(settings), f.deps)).status, 200);
  assert.deepEqual(f.calls, [{ rpc: 'save_rev_email_sending_settings', args: { target_workspace_id: ws, initiating_user_id: actor, target_request_id: rid, target_enabled: false, target_daily_limit: 30, target_send_from_hour: 9, target_send_until_hour: 17, target_sender_name: 'Bright Care', target_business_address: '1 High St, Leeds', expected_version: 0 } }]);
});
test('bad settings and sequences never reach the database', async () => {
  for (const change of [{ dailyLimit: 0 }, { dailyLimit: 201 }, { sendUntilHour: 9 }, { senderName: ' x' }, { enabled: 'yes' }, { initiatingUserId: actor }, { businessAddress: 'a'.repeat(301) }]) { const f = fixture(); assert.equal((await handleManage(req({ ...settings, ...change }), f.deps)).status, 400, JSON.stringify(change)); assert.deepEqual(f.calls, []); }
  const tooMany = Array.from({ length: 6 }, (_, i) => ({ delayDays: i, subject: 's', body: 'b' }));
  for (const change of [{ steps: [] }, { steps: tooMany }, { steps: [{ delayDays: 2, subject: 's', body: 'b' }] }, { steps: [{ delayDays: 0, subject: 's', body: ' ' }] }, { steps: [{ delayDays: 0, subject: 's', body: 'b', extra: 1 }] }, { steps: [{ delayDays: 0, subject: 's', body: 'b' }, { delayDays: 31, subject: 's', body: 'b' }] }, { name: '' }, { action: 'delete' }]) { const f = fixture(); assert.equal((await handleManage(req({ ...save, ...change }), f.deps)).status, 400, JSON.stringify(change)); assert.deepEqual(f.calls, []); }
});
test('sequence save maps steps; stop needs only an enrolment id', async () => {
  const f = fixture(); assert.equal((await handleManage(req(save), f.deps)).status, 200);
  assert.deepEqual((f.calls[0] as { args: { target_steps: unknown } }).args.target_steps, [{ delay_days: 0, subject: 'Hi', body: 'Hello' }, { delay_days: 3, subject: 'Again', body: 'Hello again' }]);
  const g = fixture(); assert.equal((await handleManage(req({ workspaceId: ws, action: 'stop', enrolmentId: opp }), g.deps)).status, 200);
  assert.deepEqual(g.calls, [{ rpc: 'stop_rev_email_enrolment', args: { target_workspace_id: ws, initiating_user_id: actor, target_enrolment_id: opp } }]);
});
test('enrol: 1 to 100 unique ids only', async () => {
  const body = { workspaceId: ws, requestId: rid, sequenceId: seq, opportunityIds: [opp] };
  const f = fixture({ enrolled: 1, skipped: [] }); assert.equal((await handleEnrol(req(body), f.deps)).status, 200);
  assert.deepEqual(f.calls, [{ target_workspace_id: ws, initiating_user_id: actor, target_request_id: rid, target_sequence_id: seq, target_opportunity_ids: [opp] }]);
  for (const change of [{ opportunityIds: [] }, { opportunityIds: [opp, opp] }, { opportunityIds: ['x'] }, { opportunityIds: Array.from({ length: 101 }, () => crypto.randomUUID()) }, { sequenceId: 'x' }, { extra: true }]) { const g = fixture(); assert.equal((await handleEnrol(req({ ...body, ...change }), g.deps)).status, 400, JSON.stringify(change).slice(0, 60)); assert.deepEqual(g.calls, []); }
});
test('refusals become safe codes; unknown errors stay private; origin and auth fail closed', async () => {
  const f = fixture(); f.deps.save = async () => { throw refusalFromDatabase('Sender name and business address required'); };
  const r = await handleManage(req(settings), f.deps); assert.equal(r.status, 409); assert.deepEqual(await r.json(), { status: 'refused', code: 'address_required' });
  const g = fixture(); g.deps.save = async () => { throw refusalFromDatabase('relation secret does not exist'); };
  const s = await handleManage(req(settings), g.deps); assert.equal(s.status, 403); assert.doesNotMatch(await s.text(), /secret/);
  for (const bad of [req(settings, { Origin: 'https://evil.test' }), req(settings, {}, 'GET'), req(settings, { Authorization: '' }), req(settings, { 'Content-Type': 'text/plain' })]) { const h = fixture(); assert.ok((await handleManage(bad, h.deps)).status >= 400); assert.deepEqual(h.calls, []); }
  const h = fixture(); h.deps.getUserId = async () => null; assert.equal((await handleManage(req(settings), h.deps)).status, 401); assert.deepEqual(h.calls, []);
});

const claim = { send_id: rid, workspace_id: ws, enrolment_id: opp, unsubscribe_token: tok, to: 'jo@acme.co.uk', subject: 'Hi {{first_name}}\r\nBcc: x@y.z', body: 'Hello {{first_name}} at {{company}}', contact_name: 'Jo Bloggs', company: 'Acme Ltd', sender_name: 'Bright Care', business_address: '1 High St, Leeds' };
const links = { page: 'https://rev11.netlify.app/', oneClick: 'https://x.supabase.co/functions/v1/rev-email-unsubscribe' };
test('every email has the address and an unsubscribe link; no header injection; html escaped', () => {
  const e = composeEmail(claim, links);
  assert.equal(e.subject, 'Hi Jo Bcc: x@y.z');
  assert.match(e.text, /Hello Jo at Acme Ltd/); assert.match(e.text, /1 High St, Leeds/); assert.match(e.text, new RegExp(`#unsubscribe=${tok}`));
  assert.equal(e.oneClickUrl, `${links.oneClick}?t=${tok}`);
  assert.match(composeEmail({ ...claim, body: '<script>x</script>' }, links).html, /&lt;script&gt;/);
  assert.equal(personalise('{{first_name}} {{company}}', { contact_name: null, company: null }), 'there your business');
  assert.throws(() => composeEmail(claim, { ...links, page: 'http://evil.test/' }));
});
test('runner claims nothing while sending is off', async () => {
  let claimed = 0; const r = await runSequences({ provider: 'off', unsubscribePage: links.page, unsubscribeOneClick: links.oneClick, sender: { send: async () => ({ messageId: 'm' }) }, claim: async () => { claimed++; return [claim]; }, record: async () => undefined });
  assert.equal(r.status, 'provider_off'); assert.equal(claimed, 0);
  const s = await runSequences({ provider: 'graph', unsubscribePage: links.page, unsubscribeOneClick: links.oneClick, sender: null, claim: async () => { claimed++; return []; }, record: async () => undefined });
  assert.equal(s.status, 'provider_off'); assert.equal(claimed, 0);
});
test('runner records each outcome once; a failed send is recorded as failed', async () => {
  const records: unknown[] = []; const sent: string[] = [];
  const second = { ...claim, send_id: seq, to: 'sam@beta.co.uk' };
  const r = await runSequences({ provider: 'graph', unsubscribePage: links.page, unsubscribeOneClick: links.oneClick, claim: async () => [claim, second, { bad: true }],
    sender: { send: async (_w, e) => { if (e.to === 'sam@beta.co.uk') throw new Error('rejected'); sent.push(e.to); return { messageId: 'm1' }; } },
    record: async (id, outcome, mid) => { records.push([id, outcome, mid]); } });
  assert.deepEqual(r, { status: 'ran', sent: 1, failed: 1 }); assert.deepEqual(sent, ['jo@acme.co.uk']);
  assert.deepEqual(records, [[rid, 'sent', 'm1'], [seq, 'failed', null]]);
});
test('unsubscribe: POST with a valid token only', async () => {
  const seen: string[] = []; const un = async (t: string) => { seen.push(t); return true; };
  assert.equal((await handleUnsubscribe(new Request(`https://x.test/?t=${tok}`), un)).status, 405);
  assert.equal((await handleUnsubscribe(new Request('https://x.test/?t=nope', { method: 'POST' }), un)).status, 400);
  const ok = await handleUnsubscribe(new Request(`https://x.test/?t=${tok}`, { method: 'POST', body: 'List-Unsubscribe=One-Click' }), un);
  assert.equal(ok.status, 200); assert.deepEqual(await ok.json(), { status: 'unsubscribed' }); assert.deepEqual(seen, [tok]);
  assert.equal((await handleUnsubscribe(new Request(`https://x.test/?t=${tok}`, { method: 'POST' }), async () => false)).status, 400);
});
