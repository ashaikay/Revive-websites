import test from 'node:test';
import assert from 'node:assert/strict';
import { handleCampaign } from './campaignBoundary.ts';
import { runSequences, CAMPAIGN_GAP_MS } from '../rev-email-sequence-run/runSequences.ts';
import { composeEmail } from '../rev-email-sequence-run/composeEmail.ts';
import { refusalFromDatabase } from '../_shared/emailSequenceBoundary.ts';

const ws = '11111111-1111-4111-8111-111111111111', actor = '22222222-2222-4222-8222-222222222222', rid = '44444444-4444-4444-8444-444444444444';
const cmp = '55555555-5555-4555-8555-555555555555', file = '66666666-6666-4666-8666-666666666666', tok = '77777777-7777-4777-8777-777777777777';
const origin = 'http://localhost:5180';
const req = (value: unknown, headers: Record<string, string> = {}) => new Request('https://example.test', { method: 'POST', headers: { Origin: origin, Authorization: 'Bearer fake', 'Content-Type': 'application/json', ...headers }, body: JSON.stringify(value) });
const fixture = (result: unknown = { ok: true }) => { const calls: unknown[] = []; return { calls, deps: { allowedOrigin: origin, getUserId: async () => actor, save: async (i: unknown) => { calls.push(i); return result; } } }; };
const audience = { groups: ['leads', 'customers'], stages: ['new'], skipInSequence: true };
const save = { workspaceId: ws, action: 'save', requestId: rid, campaignId: null, name: 'Christmas offer', subject: 'Hi {{first_name}}', body: 'Hello {{first_name}} at {{company}}', attachmentIds: [file], audience, expectedVersion: 0 };

test('save: actor from the session, audience mapped, files passed through', async () => {
  const f = fixture(); assert.equal((await handleCampaign(req(save), f.deps)).status, 200);
  assert.deepEqual(f.calls, [{ rpc: 'save_rev_email_campaign', args: { target_workspace_id: ws, initiating_user_id: actor, target_request_id: rid, target_campaign_id: null, target_name: 'Christmas offer',
    target_subject: 'Hi {{first_name}}', target_body: 'Hello {{first_name}} at {{company}}', target_attachment_ids: [file], target_audience: { groups: ['leads', 'customers'], stages: ['new'], skip_in_sequence: true }, expected_version: 0 } }]);
});
test('bad campaigns never reach the database', async () => {
  for (const change of [{ name: '' }, { subject: ' x' }, { body: ' ' }, { body: 'a'.repeat(10001) }, { attachmentIds: [file, file] }, { attachmentIds: ['x'] }, { attachmentIds: [file, cmp, rid, tok] },
    { audience: { ...audience, groups: [] } }, { audience: { ...audience, groups: ['everyone'] } }, { audience: { ...audience, stages: ['nope'] } }, { audience: { groups: ['leads'] } },
    { audience: { ...audience, skipInSequence: 'yes' } }, { initiatingUserId: actor }, { action: 'delete' }]) {
    const f = fixture(); assert.equal((await handleCampaign(req({ ...save, ...change }), f.deps)).status, 400, JSON.stringify(change).slice(0, 80)); assert.deepEqual(f.calls, []);
  }
});
test('start, pause/resume/cancel, test, preview and limit map to their own database calls', async () => {
  const cases: [Record<string, unknown>, string][] = [
    [{ action: 'start', requestId: rid, campaignId: cmp, sendAfter: null, expectedVersion: 2 }, 'start_rev_email_campaign'],
    [{ action: 'start', requestId: rid, campaignId: cmp, sendAfter: '2026-12-22T09:00:00.000Z', expectedVersion: 2 }, 'start_rev_email_campaign'],
    [{ action: 'pause', campaignId: cmp }, 'set_rev_email_campaign_status'], [{ action: 'resume', campaignId: cmp }, 'set_rev_email_campaign_status'], [{ action: 'cancel', campaignId: cmp }, 'set_rev_email_campaign_status'],
    [{ action: 'test', campaignId: cmp }, 'queue_rev_email_campaign_test'], [{ action: 'preview', audience }, 'preview_rev_email_campaign_audience'], [{ action: 'limit', dailyLimit: 300 }, 'save_rev_email_campaign_limit'],
  ];
  for (const [body, rpc] of cases) { const f = fixture(); assert.equal((await handleCampaign(req({ workspaceId: ws, ...body }), f.deps)).status, 200); assert.equal((f.calls[0] as { rpc: string }).rpc, rpc); assert.equal((f.calls[0] as { args: Record<string, unknown> }).args.initiating_user_id, actor); }
  for (const body of [{ action: 'start', requestId: rid, campaignId: cmp, sendAfter: 'tomorrow', expectedVersion: 2 }, { action: 'limit', dailyLimit: 501 }, { action: 'limit', dailyLimit: 0 }, { action: 'test', campaignId: 'x' }]) {
    const f = fixture(); assert.equal((await handleCampaign(req({ workspaceId: ws, ...body }), f.deps)).status, 400); assert.deepEqual(f.calls, []);
  }
});
test('refusals become plain codes; other origins are refused', async () => {
  for (const [message, code] of [['Nobody to send to', 'nobody'], ['Too many people', 'too_many'], ['Campaign changed', 'stale'], ['Too many tests', 'too_many_tests']]) {
    const f = fixture(); f.deps.save = async () => { throw refusalFromDatabase(message); };
    const r = await handleCampaign(req({ workspaceId: ws, action: 'test', campaignId: cmp }), f.deps); assert.equal(r.status, 409); assert.deepEqual(await r.json(), { status: 'refused', code });
  }
  const f = fixture(); assert.equal((await handleCampaign(req(save, { Origin: 'https://evil.test' }), f.deps)).status, 403); assert.deepEqual(f.calls, []);
});

const links = { page: 'https://rev11.netlify.app/', oneClick: 'https://x.supabase.co/functions/v1/rev-email-unsubscribe' };
const row = (to: string, name: string, company: string) => ({ kind: 'campaign', send_id: crypto.randomUUID(), workspace_id: ws, enrolment_id: cmp, unsubscribe_token: crypto.randomUUID(), to,
  subject: 'Quick idea for {{company}}', body: 'Hi {{first_name}},\n\n{{opener}}\n\nWe help firms like {{company}}.', contact_name: name, company, opener: null, sender_name: 'Revive Mentors', business_address: '1 High St, Leeds', attachments: [] });

test('campaign: each person gets their own email, only their address, personalised, with the unsubscribe link', async () => {
  const sent: { to: string; subject: string; text: string }[] = []; const recorded: [string, string][] = []; const gaps: number[] = []; const order: string[] = [];
  const rows = [row('jo@acme.co.uk', 'Jo Bloggs', 'Acme Ltd'), row('sam@bright.co.uk', 'Bright Care Ltd', 'Bright Care Ltd'), row('ann@x.co.uk', 'Ann Lee', 'X Ltd')];
  const r = await runSequences({ provider: 'microsoft_graph', unsubscribePage: links.page, unsubscribeOneClick: links.oneClick, listWorkspaces: async () => [ws],
    openSender: async () => ({ send: async (e) => { sent.push(e); return { messageId: null }; } }),
    claim: async () => { order.push('sequences'); return []; }, record: async () => { throw new Error('sequence record used for a campaign'); },
    claimCampaign: async (limit, w) => { order.push('campaign'); assert.equal(w, ws); assert.ok(limit <= 25); return [...rows, { ...rows[0], workspace_id: '99999999-9999-4999-8999-999999999999' }]; },
    recordCampaign: async (id, outcome) => { recorded.push([id, outcome]); }, pause: async (ms) => { gaps.push(ms); } });
  assert.deepEqual(order, ['sequences', 'campaign'], 'follow-ups go first');
  assert.equal(r.sent, 3); assert.equal(sent.length, 3, 'another business\'s row is ignored');
  assert.deepEqual(sent.map((e) => e.to), ['jo@acme.co.uk', 'sam@bright.co.uk', 'ann@x.co.uk']);
  assert.equal(sent[0].subject, 'Quick idea for Acme Ltd'); assert.match(sent[0].text, /^Hi Jo,\n\nWe help firms like Acme Ltd\./);
  assert.match(sent[1].text, /^Hi there,/, 'a business name is never used as a first name');
  for (const e of sent) assert.match(e.text, /Unsubscribe: https:\/\/rev11\.netlify\.app\/#unsubscribe=/);
  assert.deepEqual(recorded.map((x) => x[1]), ['sent', 'sent', 'sent']); assert.deepEqual(gaps, [CAMPAIGN_GAP_MS, CAMPAIGN_GAP_MS], 'a gap between emails, none before the first');
  assert.ok(CAMPAIGN_GAP_MS >= 2000, 'stays under 30 a minute');
});
test('campaign: a failed send is recorded failed and the rest carry on; a database problem sends nothing', async () => {
  const recorded: string[] = [];
  const rows = [row('jo@acme.co.uk', 'Jo', 'Acme Ltd'), row('sam@b.co.uk', 'Sam', 'B Ltd')];
  const r = await runSequences({ provider: 'microsoft_graph', unsubscribePage: links.page, unsubscribeOneClick: links.oneClick, listWorkspaces: async () => [ws],
    openSender: async () => ({ send: async (e) => { if (e.to === 'jo@acme.co.uk') throw new Error('refused'); return { messageId: null }; } }), claim: async () => [], record: async () => undefined,
    claimCampaign: async () => rows, recordCampaign: async (_id, outcome) => { recorded.push(outcome); }, pause: async () => undefined });
  assert.deepEqual(recorded, ['failed', 'sent']); assert.equal(r.failed, 1); assert.equal(r.sent, 1);
  let sends = 0;
  await runSequences({ provider: 'microsoft_graph', unsubscribePage: links.page, unsubscribeOneClick: links.oneClick, listWorkspaces: async () => [ws],
    openSender: async () => ({ send: async () => { sends++; return { messageId: null }; } }), claim: async () => [], record: async () => undefined,
    claimCampaign: async () => { throw new Error('function missing'); }, recordCampaign: async () => undefined });
  assert.equal(sends, 0);
  let claimed = 0;
  await runSequences({ provider: 'off', unsubscribePage: links.page, unsubscribeOneClick: links.oneClick, listWorkspaces: async () => [ws], openSender: async () => null,
    claim: async () => [], record: async () => undefined, claimCampaign: async () => { claimed++; return rows; }, recordCampaign: async () => undefined });
  assert.equal(claimed, 0, 'sending switched off: nothing is claimed');
});
test('campaign test email carries [Test] and still has the unsubscribe footer', () => {
  const e = composeEmail({ ...row('info@revivementors.com', 'Jo Bloggs', 'Acme Ltd'), subject: '[Test] Quick idea for {{company}}', unsubscribe_token: tok }, links);
  assert.equal(e.subject, '[Test] Quick idea for Acme Ltd'); assert.match(e.html, /Unsubscribe<\/a>/);
});
test('ready-made lists: new audience shape is checked and mapped; people action lists them', async () => {
  const listed = { ...audience, list: 'top', kind: 'business', contactIds: [] };
  let f = fixture(); assert.equal((await handleCampaign(req({ workspaceId: ws, action: 'people', audience: listed }), f.deps)).status, 200);
  assert.deepEqual(f.calls, [{ rpc: 'list_rev_email_campaign_people', args: { target_workspace_id: ws, initiating_user_id: actor, target_audience: { groups: ['leads', 'customers'], stages: ['new'], skip_in_sequence: true, list: 'top', kind: 'business', contact_ids: [] } } }]);
  f = fixture(); assert.equal((await handleCampaign(req({ ...save, audience: { ...audience, list: 'picked', kind: 'any', contactIds: [file] } }), f.deps)).status, 200);
  assert.deepEqual(((f.calls[0] as { args: Record<string, unknown> }).args.target_audience as Record<string, unknown>).contact_ids, [file]);
  for (const bad of [{ ...listed, list: 'vip' }, { ...listed, kind: 'robot' }, { ...listed, list: 'picked' }, { ...listed, contactIds: [file] }, { ...listed, list: 'picked', contactIds: ['x'] }, { ...listed, extra: 1 }]) {
    f = fixture(); assert.equal((await handleCampaign(req({ workspaceId: ws, action: 'people', audience: bad }), f.deps)).status, 400, JSON.stringify(bad)); assert.deepEqual(f.calls, []);
  }
});
