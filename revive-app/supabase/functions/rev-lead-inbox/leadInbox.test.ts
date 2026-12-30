import { test } from 'node:test';
import assert from 'node:assert/strict';
import { REV_LOGO_URL, isRevMailbox, signatureHtml } from '../rev-email-sequence-run/emailDesign.ts';
import { handleLeadInbox, type ReplyInput } from './leadInboxBoundary.ts';
import { readBounce, readInboxMessages, readInboxSenders, refreshMailToken, replyToMessage, MailPermissionMissing } from '../rev-email-sequence-run/graphMailSender.ts';
import { runSequences, type RunDependencies } from '../rev-email-sequence-run/runSequences.ts';

const ws = '11111111-1111-4111-8111-111111111111', user = '22222222-2222-4222-8222-222222222222', msg = '33333333-3333-4333-8333-333333333333', req = '44444444-4444-4444-8444-444444444444';
const config = { clientId: '55555555-5555-4555-8555-555555555555', clientSecret: 's', authority: 'organizations' };
const post = (body: unknown, origin = 'https://rev11.netlify.app') => new Request('https://x/functions/v1/rev-lead-inbox', { method: 'POST', headers: { Origin: origin, Authorization: 'Bearer t', 'Content-Type': 'application/json' }, body: JSON.stringify(body) });
const deps = (saved: ReplyInput[]) => ({ allowedOrigin: 'https://rev11.netlify.app', getUserId: async () => user, save: async (i: ReplyInput) => { saved.push(i); return { status: 'sent' }; } });

test('reply: only a well-formed reply from the signed-in user is accepted', async () => {
  const saved: ReplyInput[] = [];
  const ok = await handleLeadInbox(post({ action: 'reply', workspaceId: ws, messageId: msg, requestId: req, body: '  Thanks, Tuesday works.  ' }), deps(saved));
  assert.equal(ok.status, 200);
  assert.deepEqual(saved, [{ workspaceId: ws, userId: user, messageId: msg, requestId: req, body: 'Thanks, Tuesday works.' }]);
  for (const bad of [
    { action: 'reply', workspaceId: ws, messageId: msg, requestId: req, body: '   ' },
    { action: 'reply', workspaceId: ws, messageId: 'x', requestId: req, body: 'hi' },
    { action: 'reply', workspaceId: ws, messageId: msg, requestId: req, body: 'x'.repeat(10001) },
    { action: 'reply', workspaceId: ws, messageId: msg, requestId: req, body: 'hi', userId: user },
    { action: 'delete', workspaceId: ws, messageId: msg, requestId: req, body: 'hi' },
  ]) assert.equal((await handleLeadInbox(post(bad), deps(saved))).status, 400);
  assert.equal((await handleLeadInbox(post({ action: 'reply', workspaceId: ws, messageId: msg, requestId: req, body: 'hi' }, 'https://evil.example'), deps(saved))).status, 403);
  assert.equal(saved.length, 1);
});

test('a reply ends with the signature; only the REV WEB mailbox adds the REV WEB logo', async () => {
  const sent: string[] = [];
  const fake = (async (_u: unknown, init: RequestInit) => { sent.push(JSON.parse(init.body as string).comment); return new Response(null, { status: 202 }); }) as typeof fetch;
  await replyToMessage('t', 'm1', 'Hi <Jo>', fake, signatureHtml('Mike\nRevive Mentors', isRevMailbox('info@revivementors.com')));
  await replyToMessage('t', 'm1', 'Hi Jo', fake, signatureHtml('Sam', isRevMailbox('sam@bright.care')));
  await replyToMessage('t', 'm1', 'Hi Jo', fake, signatureHtml('  ', false));
  assert.match(sent[0], /^Hi &lt;Jo&gt;<table/); assert.ok(sent[0].includes(REV_LOGO_URL)); assert.match(sent[0], /Mike<\/strong><br>Revive Mentors/);
  assert.match(sent[1], /Sam/); assert.ok(!sent[1].includes(REV_LOGO_URL));
  assert.equal(sent[2], 'Hi Jo');
});

test('token refresh asks for reading mail first, then steps down to what the mailbox allowed', async () => {
  const scopes: string[] = [];
  const f = (allowed: string[]) => (async (_u: string, init: RequestInit) => {
    const scope = new URLSearchParams(String(init.body)).get('scope')!; scopes.push(scope);
    const ok = scope.split(' ').filter((s) => s !== 'offline_access').every((s) => allowed.includes(s));
    return new Response(JSON.stringify(ok ? { access_token: 'a', token_type: 'Bearer', scope } : { error: 'invalid_grant' }), { status: ok ? 200 : 400 });
  }) as unknown as typeof fetch;
  const full = await refreshMailToken(config, 'r', f(['https://graph.microsoft.com/Mail.Send', 'https://graph.microsoft.com/Mail.Read']));
  assert.deepEqual([full.canReadMail, full.canReadReplies, scopes.length], [true, true, 1]);
  scopes.length = 0;
  const basic = await refreshMailToken(config, 'r', f(['https://graph.microsoft.com/Mail.Send', 'https://graph.microsoft.com/Mail.ReadBasic']));
  assert.deepEqual([basic.canReadMail, basic.canReadReplies, scopes.length], [false, true, 2]);
  scopes.length = 0;
  const send = await refreshMailToken(config, 'r', f(['https://graph.microsoft.com/Mail.Send']));
  assert.deepEqual([send.canReadMail, send.canReadReplies, scopes.length], [false, false, 3]);
  await assert.rejects(refreshMailToken(config, 'r', f([])), MailPermissionMissing);
  await assert.rejects(refreshMailToken(config, 'r', (async () => new Response('{}', { status: 503 })) as unknown as typeof fetch), /unavailable/);
});

test('inbox read: new part of each message as text, skips automatic replies, pages on', async () => {
  const urls: string[] = []; const prefer: string[] = [];
  const pages = [
    { value: [
      { id: 'm1', from: { emailAddress: { address: 'Jo@Acme.co.uk', name: 'Jo Smith' } }, receivedDateTime: '2026-12-21T10:00:00Z', subject: 'Re: Quick idea', uniqueBody: { content: 'Yes please.\r\n\r\n\r\n\r\nCall me.' } },
      { id: 'm2', from: { emailAddress: { address: 'sam@beta.co.uk' } }, receivedDateTime: '2026-12-21T10:05:00Z', subject: 'Automatic reply: Quick idea', uniqueBody: { content: 'Away' } },
    ], '@odata.nextLink': 'https://graph.microsoft.com/v1.0/next' },
    { value: [{ id: 'm3', from: { emailAddress: { address: 'kim@gamma.co.uk' } }, receivedDateTime: '2026-12-21T11:00:00Z', subject: 'Hello', bodyPreview: 'Preview only' }] },
  ];
  const f = (async (url: string, init: RequestInit) => { urls.push(url); prefer.push(String((init.headers as Record<string, string>).Prefer)); return new Response(JSON.stringify(pages[urls.length - 1] ?? { value: [] })); }) as unknown as typeof fetch;
  const out = await readInboxMessages('tok', '2026-12-20T09:00:00Z', f);
  assert.deepEqual(out.messages, [
    { id: 'm1', email: 'jo@acme.co.uk', name: 'Jo Smith', subject: 'Re: Quick idea', body: 'Yes please.\n\nCall me.', receivedAt: '2026-12-21T10:00:00.000Z' },
    { id: 'm3', email: 'kim@gamma.co.uk', name: null, subject: 'Hello', body: 'Preview only', receivedAt: '2026-12-21T11:00:00.000Z' },
  ]);
  assert.match(decodeURIComponent(urls[0]), /uniqueBody/); assert.equal(prefer[0], 'outlook.body-content-type="text"');
  assert.ok(Math.abs(Date.parse(out.checkedAt) - Date.now()) < 5000);
  await assert.rejects(readInboxMessages('tok', 'x', f));
  const evil = (async () => new Response(JSON.stringify({ value: [], '@odata.nextLink': 'https://evil.example/x' }))) as unknown as typeof fetch;
  await assert.rejects(readInboxMessages('tok', '2026-12-20T09:00:00Z', evil), /Unexpected link/);
});

test('junk is read too: answers and bounces there count, and if it cannot be read the whole check fails', async () => {
  const at = '2026-12-21T10:00:00.000Z', early = '2026-12-21T09:00:00.000Z';
  const junk = [{ id: 'j1', from: { emailAddress: { address: 'jo@acme.co.uk' } }, receivedDateTime: early, subject: 'Re: Quick idea', uniqueBody: { content: 'No thanks' } },
    { id: 'j2', from: { emailAddress: { address: 'postmaster@beta.co.uk' } }, receivedDateTime: early, subject: 'Undeliverable: Quick idea', uniqueBody: { content: "sam@beta.co.uk doesn't exist" } }];
  const urls: string[] = [];
  const graph = (over: { status?: number; more?: boolean } = {}) => (async (url: string) => {
    urls.push(url); const isJunk = url.includes('junkemail');
    if (isJunk && over.status) return new Response('{}', { status: over.status });
    return new Response(JSON.stringify({ value: isJunk ? junk : [{ id: 'm1', from: { emailAddress: { address: 'kim@gamma.co.uk' } }, receivedDateTime: at, subject: 'Re: Hi', uniqueBody: { content: 'Yes' } }],
      ...(isJunk && over.more ? { '@odata.nextLink': 'https://graph.microsoft.com/v1.0/junkemail-next' } : {}) }));
  }) as unknown as typeof fetch;
  const out = await readInboxMessages('tok', '2026-12-20T09:00:00Z', graph());
  assert.deepEqual(out.messages.map((m) => [m.id, m.body]), [['j1', 'No thanks'], ['m1', 'Yes']]);
  assert.deepEqual(out.bounces.map((b) => b.emails), [['sam@beta.co.uk']]);
  assert.deepEqual(urls.map((u) => u.match(/mailFolders\/(\w+)\//)?.[1]), ['inbox', 'junkemail']);
  assert.deepEqual((await readInboxSenders('tok', '2026-12-20T09:00:00Z', graph())).replies.map((r) => r.email), ['kim@gamma.co.uk', 'jo@acme.co.uk']);
  assert.equal((await readInboxMessages('tok', '2026-12-20T09:00:00Z', graph({ more: true }))).checkedAt, early, 'a full junk folder is carried on next time');
  await assert.rejects(readInboxMessages('tok', '2026-12-20T09:00:00Z', graph({ status: 403 })), /unavailable/);
  await assert.rejects(readInboxSenders('tok', '2026-12-20T09:00:00Z', graph({ status: 403 })), /unavailable/);
});

test('reply goes to the original message as an Outlook reply, text escaped', async () => {
  const calls: { url: string; body: string }[] = [];
  const f = (async (url: string, init: RequestInit) => { calls.push({ url, body: String(init.body) }); return new Response(null, { status: 202 }); }) as unknown as typeof fetch;
  await replyToMessage('tok', 'AAMk=abc/def', 'Hi <Jo>\nTuesday?', f);
  assert.equal(calls[0].url, 'https://graph.microsoft.com/v1.0/me/messages/AAMk%3Dabc%2Fdef/reply');
  assert.deepEqual(JSON.parse(calls[0].body), { comment: 'Hi &lt;Jo&gt;<br>Tuesday?' });
  await assert.rejects(replyToMessage('tok', 'id', 'x', (async () => new Response(null, { status: 403 })) as unknown as typeof fetch), /refused/);
  await assert.rejects(replyToMessage('tok', 'has space', 'x', f), /Invalid/);
});

test('runner hands inbox messages over; a broken inbox never stops the emails', async () => {
  const recorded: unknown[] = []; let claimed = 0;
  const base = (readInbox?: () => Promise<{ messages: { id: string; email: string; name: string | null; subject: string | null; body: string; receivedAt: string }[]; checkedAt: string }>): RunDependencies => ({
    provider: 'microsoft_graph', unsubscribePage: 'https://rev11.netlify.app/', unsubscribeOneClick: 'https://x/fn',
    listWorkspaces: async () => [ws],
    openSender: async () => ({ send: async () => ({ messageId: null }), ...(readInbox ? { readInbox } : {}) }),
    claim: async () => { claimed++; return []; }, record: async () => undefined,
    inboxSince: async () => '2026-12-20T00:00:00.000Z',
    recordInbox: async (_w, messages, checkedAt, status) => { recorded.push({ messages, checkedAt, status }); },
  });
  await runSequences(base(async () => ({ messages: [{ id: 'm1', email: 'jo@acme.co.uk', name: 'Jo', subject: 'Re', body: 'Yes', receivedAt: '2026-12-21T10:00:00.000Z' }], checkedAt: '2026-12-21T10:01:00.000Z' })));
  assert.deepEqual(recorded[0], { messages: [{ id: 'm1', email: 'jo@acme.co.uk', name: 'Jo', subject: 'Re', body: 'Yes', received_at: '2026-12-21T10:00:00.000Z' }], checkedAt: '2026-12-21T10:01:00.000Z', status: 'on' });
  await runSequences(base());
  assert.deepEqual(recorded[1], { messages: [], checkedAt: null, status: 'needs_permission' });
  await runSequences(base(async () => { throw new Error('Inbox unavailable (500)'); }));
  assert.equal(recorded.length, 2);
  assert.equal(claimed, 3);
});

test('undeliverable notices: wrong address is permanent, a full mailbox is not, delays are ignored', async () => {
  const at = '2026-12-21T10:00:00.000Z';
  assert.deepEqual(readBounce('Undeliverable: Quick idea', "Your message to Jo@Acme.co.uk couldn't be delivered.\njo wasn't found at acme.co.uk.", at), { emails: ['jo@acme.co.uk'], permanent: true, receivedAt: at });
  assert.equal(readBounce('Delivery Status Notification (Failure)', 'jo@acme.co.uk 550 5.1.1 user unknown', at)?.permanent, true);
  assert.equal(readBounce('Undeliverable: Quick idea', 'jo@acme.co.uk: the mailbox is full. 552 5.2.2', at)?.permanent, false);
  for (const subject of ['Delivery Status Notification (Delay)', 'Re: Quick idea', 'Automatic reply: Quick idea', null]) assert.equal(readBounce(subject, 'jo@acme.co.uk does not exist', at), null);
  const f = (async (url: string) => new Response(JSON.stringify({ value: url.includes('/junkemail/') ? [] : [
    { id: 'b1', from: { emailAddress: { address: 'postmaster@acme.co.uk' } }, receivedDateTime: at, subject: 'Undeliverable: Quick idea', uniqueBody: { content: "jo@acme.co.uk doesn't exist" } },
    { id: 'm1', from: { emailAddress: { address: 'sam@beta.co.uk' } }, receivedDateTime: at, subject: 'Re: Hi', uniqueBody: { content: 'Yes' } }] }))) as unknown as typeof fetch;
  const out = await readInboxMessages('tok', at, f);
  assert.deepEqual([out.messages.length, out.bounces], [1, [{ emails: ['jo@acme.co.uk'], permanent: true, receivedAt: at }]]);
});

test('runner saves bounces before the inbox, and if that fails the inbox time is not moved on', async () => {
  const steps: unknown[] = []; const at = '2026-12-21T10:00:00.000Z';
  const deps = (fail = false): RunDependencies => ({
    provider: 'microsoft_graph', unsubscribePage: 'https://rev11.netlify.app/', unsubscribeOneClick: 'https://x/fn', listWorkspaces: async () => [ws],
    openSender: async () => ({ send: async () => ({ messageId: null }), readInbox: async () => ({ messages: [], bounces: [{ emails: ['jo@acme.co.uk'], permanent: true, receivedAt: at }], checkedAt: at }) }),
    claim: async () => { steps.push('claim'); return []; }, record: async () => undefined, inboxSince: async () => at,
    recordBounces: async (_w, b) => { if (fail) throw new Error('down'); steps.push(b); }, recordInbox: async () => { steps.push('inbox'); },
  });
  await runSequences(deps());
  assert.deepEqual(steps, [[{ emails: ['jo@acme.co.uk'], permanent: true, received_at: at }], 'inbox', 'claim']);
  steps.length = 0; await runSequences(deps(true)); assert.deepEqual(steps, ['claim']);
});
