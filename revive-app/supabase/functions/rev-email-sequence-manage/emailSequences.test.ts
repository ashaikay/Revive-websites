import test from 'node:test';
import assert from 'node:assert/strict';
import { handleManage } from './manageBoundary.ts';
import { handleEnrol } from '../rev-email-sequence-enrol/enrolBoundary.ts';
import { refusalFromDatabase } from '../_shared/emailSequenceBoundary.ts';
import { composeEmail, personalise } from '../rev-email-sequence-run/composeEmail.ts';
import { REV_LOGO_URL, isRevMailbox } from '../rev-email-sequence-run/emailDesign.ts';
import { runSequences } from '../rev-email-sequence-run/runSequences.ts';
import { MailPermissionMissing, readInboxSenders, refreshMailToken, sendGraphMail } from '../rev-email-sequence-run/graphMailSender.ts';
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
  const tooMany = Array.from({ length: 11 }, (_, i) => ({ delayDays: i, subject: 's', body: 'b' }));
  for (const change of [{ steps: [] }, { steps: tooMany }, { steps: [{ delayDays: 2, subject: 's', body: 'b' }] }, { steps: [{ delayDays: 0, subject: 's', body: ' ' }] }, { steps: [{ delayDays: 0, subject: 's', body: 'b', extra: 1 }] }, { steps: [{ delayDays: 0, subject: 's', body: 'b' }, { delayDays: 91, subject: 's', body: 'b' }] }, { name: '' }, { action: 'delete' }]) { const f = fixture(); assert.equal((await handleManage(req({ ...save, ...change }), f.deps)).status, 400, JSON.stringify(change)); assert.deepEqual(f.calls, []); }
});
test('sequence save maps steps; stop needs only an enrolment id', async () => {
  const f = fixture(); assert.equal((await handleManage(req(save), f.deps)).status, 200);
  assert.deepEqual((f.calls[0] as { args: { target_steps: unknown } }).args.target_steps, [{ delay_days: 0, subject: 'Hi', body: 'Hello', attachment_ids: [] }, { delay_days: 3, subject: 'Again', body: 'Hello again', attachment_ids: [] }]);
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
const runDeps = (over: Partial<Parameters<typeof runSequences>[0]> = {}) => ({ provider: 'microsoft_graph', unsubscribePage: links.page, unsubscribeOneClick: links.oneClick,
  listWorkspaces: async () => [ws], openSender: async () => ({ send: async () => ({ messageId: null }) }), claim: async () => [], record: async () => undefined, ...over });
test('runner claims nothing while sending is off', async () => {
  let claimed = 0; const r = await runSequences(runDeps({ provider: 'off', claim: async () => { claimed++; return [claim]; } }));
  assert.equal(r.status, 'provider_off'); assert.equal(claimed, 0);
});
test('a mailbox that cannot send yet never uses up a step', async () => {
  let claimed = 0;
  for (const openSender of [async () => null, async () => { throw new Error('token'); }]) {
    const r = await runSequences(runDeps({ openSender, claim: async () => { claimed++; return [claim]; } }));
    assert.equal(r.skipped, 1); assert.equal(r.sent, 0);
  }
  assert.equal(claimed, 0);
});
test('runner records each outcome once; a failed send is recorded as failed; other businesses are ignored', async () => {
  const records: unknown[] = []; const sent: string[] = [];
  const second = { ...claim, send_id: seq, to: 'sam@beta.co.uk' }, foreign = { ...claim, send_id: tok, workspace_id: actor };
  const r = await runSequences(runDeps({ claim: async (_l, w) => { assert.equal(w, ws); return [claim, second, foreign, { bad: true }]; },
    openSender: async () => ({ send: async (e) => { if (e.to === 'sam@beta.co.uk') throw new Error('rejected'); sent.push(e.to); return { messageId: 'm1' }; } }),
    record: async (id, outcome, mid) => { records.push([id, outcome, mid]); } }));
  assert.deepEqual(r, { status: 'ran', sent: 1, failed: 1, skipped: 0 }); assert.deepEqual(sent, ['jo@acme.co.uk']);
  assert.deepEqual(records, [[rid, 'sent', 'm1'], [seq, 'failed', null]]);
});
const config = { clientId: ws, clientSecret: 'secret', authority: 'common' };
const tokenReply = (body: unknown, status = 200) => async () => new Response(JSON.stringify(body), { status });
test('mail token: needs Mail.Send; a refused refresh means permission is missing', async () => {
  const ok = await refreshMailToken(config, 'r1', tokenReply({ access_token: 'a', token_type: 'Bearer', scope: 'https://graph.microsoft.com/Mail.Send', refresh_token: 'r2' }) as typeof fetch);
  assert.deepEqual(ok, { accessToken: 'a', refreshToken: 'r2', canReadReplies: false, canReadMail: false });
  await assert.rejects(refreshMailToken(config, 'r1', tokenReply({ access_token: 'a', token_type: 'Bearer', scope: 'Calendars.ReadWrite' }) as typeof fetch), MailPermissionMissing);
  await assert.rejects(refreshMailToken(config, 'r1', tokenReply({ error: 'invalid_grant' }, 400) as typeof fetch), MailPermissionMissing);
  await assert.rejects(refreshMailToken({ ...config, clientId: 'x' }, 'r1', tokenReply({}) as typeof fetch), /configuration/);
});
test('sendMail posts one message from the signed-in mailbox and needs 202', async () => {
  const calls: { url: string; init: RequestInit }[] = [];
  const f = (async (url: string, init: RequestInit) => { calls.push({ url, init }); return new Response(null, { status: 202 }); }) as unknown as typeof fetch;
  await sendGraphMail('tok', composeEmail(claim, links), f);
  assert.equal(calls[0].url, 'https://graph.microsoft.com/v1.0/me/sendMail');
  const body = JSON.parse(String(calls[0].init.body));
  assert.deepEqual(body.message.toRecipients, [{ emailAddress: { address: 'jo@acme.co.uk' } }]); assert.match(body.message.body.content, /Unsubscribe/); assert.match(body.message.body.content, /Reply "no thanks"/);
  await assert.rejects(sendGraphMail('tok', composeEmail(claim, links), (async () => new Response(null, { status: 403 })) as unknown as typeof fetch));
});
test('unsubscribe: POST with a valid token only', async () => {
  const seen: string[] = []; const un = async (t: string) => { seen.push(t); return true; };
  assert.equal((await handleUnsubscribe(new Request(`https://x.test/?t=${tok}`), un)).status, 405);
  assert.equal((await handleUnsubscribe(new Request('https://x.test/?t=nope', { method: 'POST' }), un)).status, 400);
  const ok = await handleUnsubscribe(new Request(`https://x.test/?t=${tok}`, { method: 'POST', body: 'List-Unsubscribe=One-Click' }), un);
  assert.equal(ok.status, 200); assert.deepEqual(await ok.json(), { status: 'unsubscribed' }); assert.deepEqual(seen, [tok]);
  assert.equal((await handleUnsubscribe(new Request(`https://x.test/?t=${tok}`, { method: 'POST' }), async () => false)).status, 400);
});

test('emails in a sequence must be at least a day apart', async () => {
  const f = fixture();
  assert.equal((await handleManage(req({ ...save, steps: [{ delayDays: 0, subject: 's', body: 'b' }, { delayDays: 0, subject: 's', body: 'b' }] }), f.deps)).status, 400);
  assert.deepEqual(f.calls, []);
});
test('signature: saved trimmed, cleared with null, refused when too long', async () => {
  const f = fixture();
  await handleManage(req({ workspaceId: ws, action: 'signature', signature: ' Jo Bloggs ' }), f.deps);
  assert.deepEqual(f.calls, [{ rpc: 'save_rev_email_signature', args: { target_workspace_id: ws, initiating_user_id: actor, target_signature: 'Jo Bloggs' } }]);
  const g = fixture(); await handleManage(req({ workspaceId: ws, action: 'signature', signature: null }), g.deps);
  assert.equal((g.calls[0] as { args: { target_signature: unknown } }).args.target_signature, null);
  const h = fixture(); assert.equal((await handleManage(req({ workspaceId: ws, action: 'signature', signature: 'x'.repeat(1001) }), h.deps)).status, 400);
});
test('signature goes above the footer and web links become clickable', () => {
  const e = composeEmail({ ...claim, body: 'See https://example.com/page.', signature: 'Jo\nhttps://bright.care' }, links);
  assert.match(e.html, /<a href="https:\/\/example.com\/page"[^>]*>example.com\/page<\/a>\./);
  assert.match(e.html, />Jo<\/strong><br><a href="https:\/\/bright.care"[^>]*>bright.care<\/a><\/p>.*1 High St, Leeds.*Unsubscribe/);
  assert.match(e.text, /Jo\nhttps:\/\/bright.care\n\n--/);
  assert.doesNotMatch(composeEmail({ ...claim, body: 'javascript:alert(1)' }, links).html, /<a href="javascript/);
});
test('attachments: save accepts up to 3 unique file ids per email', async () => {
  const fileA = '88888888-8888-4888-8888-888888888888', fileB = '99999999-9999-4999-8999-999999999999';
  const f = fixture();
  assert.equal((await handleManage(req({ ...save, steps: [{ delayDays: 0, subject: 'Hi', body: 'Hello', attachmentIds: [fileA, fileB] }] }), f.deps)).status, 200);
  assert.deepEqual((f.calls[0] as { args: { target_steps: { attachment_ids: string[] }[] } }).args.target_steps[0].attachment_ids, [fileA, fileB]);
  for (const attachmentIds of [[fileA, fileA], [fileA, fileB, seq, tok], ['nope'], 'x']) {
    const g = fixture(); assert.equal((await handleManage(req({ ...save, steps: [{ delayDays: 0, subject: 'Hi', body: 'Hello', attachmentIds }] }), g.deps)).status, 400); assert.deepEqual(g.calls, []);
  }
});
test('attachments: the runner fetches each file and Outlook gets them as file attachments', async () => {
  const file = { name: 'Brochure.pdf', mime_type: 'application/pdf', size_bytes: 5, storage_path: `${ws}/${seq}.pdf` };
  const sent: { attachments?: { name: string; contentBytes: string }[] }[] = [];
  const r = await runSequences(runDeps({ claim: async () => [{ ...claim, attachments: [file] }], loadAttachment: async (p) => { assert.equal(p, file.storage_path); return new TextEncoder().encode('%PDF-'); },
    openSender: async () => ({ send: async (e) => { sent.push(e); return { messageId: null }; } }) }));
  assert.equal(r.sent, 1); assert.deepEqual(sent[0].attachments, [{ name: 'Brochure.pdf', contentType: 'application/pdf', contentBytes: btoa('%PDF-') }]);
  // A missing or changed file, or one from another business, fails the email instead of sending it without the file.
  for (const over of [{ loadAttachment: async () => { throw new Error('gone'); } }, { loadAttachment: async () => new Uint8Array(2) }, { claim: async () => [{ ...claim, attachments: [{ ...file, storage_path: `${actor}/${seq}.pdf` }] }], loadAttachment: async () => new Uint8Array(5) }]) {
    const records: unknown[] = [];
    const q = await runSequences(runDeps({ claim: async () => [{ ...claim, attachments: [file] }], ...over, record: async (id, outcome) => { records.push([id, outcome]); } }));
    assert.equal(q.sent, 0); assert.deepEqual(records, [[rid, 'failed']]);
  }
  const calls: RequestInit[] = [];
  await sendGraphMail('tok', { ...composeEmail(claim, links), attachments: [{ name: 'a.png', contentType: 'image/png', contentBytes: 'iVBO' }] }, (async (_u: string, init: RequestInit) => { calls.push(init); return new Response(null, { status: 202 }); }) as unknown as typeof fetch);
  assert.deepEqual(JSON.parse(String(calls[0].body)).message.attachments, [{ '@odata.type': '#microsoft.graph.fileAttachment', name: 'a.png', contentType: 'image/png', contentBytes: 'iVBO' }]);
});
test('replies: whoever replied is stopped before anything is sent; no permission means carry on and say so', async () => {
  const order: string[] = []; const recorded: unknown[] = [];
  const sender = { send: async () => { order.push('send'); return { messageId: null }; }, readReplies: async (since: string) => { order.push('read:' + since); return { replies: [{ email: 'jo@acme.co.uk', receivedAt: '2026-12-21T10:00:00.000Z' }, { email: 'stranger@x.test', receivedAt: '2026-12-21T11:00:00.000Z' }], checkedAt: '2026-12-21T12:00:00.000Z' }; } };
  const deps = runDeps({ openSender: async () => sender, watchReplies: async () => ({ since: '2026-12-20T09:00:00Z', emails: ['Jo@Acme.co.uk'] }), recordReplies: async (...a: unknown[]) => { order.push('record'); recorded.push(a); }, claim: async () => { order.push('claim'); return []; } });
  await runSequences(deps);
  assert.deepEqual(order, ['read:2026-12-20T09:00:00Z', 'record', 'claim']);
  assert.deepEqual(recorded[0], [ws, [{ email: 'jo@acme.co.uk', received_at: '2026-12-21T10:00:00.000Z' }], '2026-12-21T12:00:00.000Z', 'on']);
  const noRead: unknown[] = []; let claimed = 0;
  await runSequences(runDeps({ watchReplies: async () => ({ since: 'x', emails: [] }), recordReplies: async (...a: unknown[]) => { noRead.push(a); }, claim: async () => { claimed++; return []; } }));
  assert.deepEqual(noRead, [[ws, [], null, 'needs_permission']]); assert.equal(claimed, 1);
  let claimedAfterFail = 0;
  const r = await runSequences(runDeps({ openSender: async () => ({ ...sender, readReplies: async () => { throw new Error('inbox down'); } }), watchReplies: async () => ({ since: 'x', emails: ['a@b.co'] }), recordReplies: async () => undefined, claim: async () => { claimedAfterFail++; return []; } }));
  assert.equal(claimedAfterFail, 0); assert.equal(r.skipped, 1);
});
test('replies: inbox read takes sender and time only, skips automatic replies, and follows pages', async () => {
  const urls: string[] = [];
  const pages = [
    { value: [{ from: { emailAddress: { address: 'Jo@Acme.co.uk' } }, receivedDateTime: '2026-12-21T10:00:00Z', subject: 'Re: Quick idea' }, { from: { emailAddress: { address: 'sam@beta.co.uk' } }, receivedDateTime: '2026-12-21T10:05:00Z', subject: 'Automatic reply: Quick idea' }], '@odata.nextLink': 'https://graph.microsoft.com/v1.0/next' },
    { value: [{ from: { emailAddress: { address: 'kim@gamma.co.uk' } }, receivedDateTime: '2026-12-21T11:00:00Z', subject: 'Out of Office' }] },
  ];
  const f = (async (url: string) => { urls.push(url); return new Response(JSON.stringify(pages[urls.length - 1] ?? { value: [] })); }) as unknown as typeof fetch;
  const out = await readInboxSenders('tok', '2026-12-20T09:00:00Z', f);
  assert.deepEqual(out.replies, [{ email: 'jo@acme.co.uk', receivedAt: '2026-12-21T10:00:00.000Z' }]);
  assert.match(decodeURIComponent(urls[0]), /\$select=from,receivedDateTime,subject/); assert.doesNotMatch(urls[0], /body/);
  assert.equal(urls.length, 3); assert.match(urls[2], /junkemail/); assert.ok(Math.abs(Date.parse(out.checkedAt) - Date.now()) < 5000); // all pages read, so checked up to now
  const ok = await refreshMailToken(config, 'r1', tokenReply({ access_token: 'a', token_type: 'Bearer', scope: 'https://graph.microsoft.com/Mail.Send https://graph.microsoft.com/Mail.ReadBasic' }) as typeof fetch);
  assert.equal(ok.canReadReplies, true);
  await assert.rejects(readInboxSenders('tok', 'x', f));
});

test('personal emails: no "Hi Acme" for a business name, and the opening line slots in or drops out cleanly', () => {
  const tpl = 'Hi {{first_name}},\n\n{{opener}}\n\nQuick question for {{company}}.';
  assert.equal(personalise(tpl, { contact_name: 'Acme Builders Ltd', company: 'Acme Builders Ltd' }), 'Hi there,\n\nQuick question for Acme Builders Ltd.');
  assert.equal(personalise(tpl, { contact_name: 'Swift Builders & Co', company: null }), 'Hi there,\n\nQuick question for your business.');
  assert.equal(personalise(tpl, { contact_name: 'Sarah Jones', company: 'Acme Ltd', opener: 'Loved the new kitchen photos on your site.' }),
    'Hi Sarah,\n\nLoved the new kitchen photos on your site.\n\nQuick question for Acme Ltd.');
});

test('token refresh asks for reply checking, and falls back to sending only if the mailbox never allowed it', async () => {
  const config = { clientId: '11111111-1111-4111-8111-111111111111', clientSecret: 's', authority: 'common' };
  const scopes: string[] = [];
  const f = (async (_u: string, init: RequestInit) => {
    const scope = new URLSearchParams(String(init.body)).get('scope') ?? ''; scopes.push(scope);
    return /Mail\.Read/.test(scope) ? new Response(JSON.stringify({ error: 'invalid_grant' }), { status: 400 })
      : new Response(JSON.stringify({ access_token: 'a', token_type: 'Bearer', scope: 'https://graph.microsoft.com/Mail.Send' }), { status: 200 });
  }) as unknown as typeof fetch;
  const ok = await refreshMailToken(config, 'r1', f);
  assert.equal(ok.canReadReplies, false); assert.equal(scopes.length, 3); assert.match(scopes[0], /Mail\.Read\b/); assert.match(scopes[1], /Mail\.ReadBasic/); assert.doesNotMatch(scopes[2], /Read/);
});

test('the REV WEB logo goes only on email from the REV WEB mailbox; campaigns get the full header', async () => {
  assert.equal(isRevMailbox('Info@ReviveMentors.com'), true);
  for (const other of ['jo@bright.care', 'x@notrevivementors.com', 'x@revivementors.com.evil.test', null]) assert.equal(isRevMailbox(other), false);
  const run = async (revBrand: boolean) => {
    const html: string[] = [];
    await runSequences(runDeps({ openSender: async () => ({ revBrand, send: async (e) => { html.push(e.html); return { messageId: null }; } }),
      claim: async () => [claim], claimCampaign: async () => [claim], recordCampaign: async () => undefined }));
    return html;
  };
  const [letter, campaign] = await run(true);
  assert.ok(letter.includes(REV_LOGO_URL) && campaign.includes(REV_LOGO_URL)); assert.match(letter, /^<div/); assert.match(campaign, /^<table/);
  const others = await run(false);
  for (const html of others) { assert.ok(!html.includes(REV_LOGO_URL)); assert.match(html, /1 High St, Leeds/); assert.match(html, new RegExp(`#unsubscribe=${tok}`)); }
  assert.match(others[1], /color:#ffffff">Bright Care</);
});
