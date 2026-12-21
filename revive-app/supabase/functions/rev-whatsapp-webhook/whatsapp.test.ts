import test from 'node:test';
import assert from 'node:assert/strict';
import { handleWebhook, parseWebhook } from './webhookBoundary.ts';
import { handleWhatsApp, sendWhatsAppText } from '../rev-whatsapp-send/sendBoundary.ts';

const secret = 'app-secret-for-tests';
const sign = async (raw: string) => { const key = await crypto.subtle.importKey('raw', new TextEncoder().encode(secret), { name: 'HMAC', hash: 'SHA-256' }, false, ['sign']); return 'sha256=' + [...new Uint8Array(await crypto.subtle.sign('HMAC', key, new TextEncoder().encode(raw)))].map((x) => x.toString(16).padStart(2, '0')).join(''); };
const payload = { object: 'whatsapp_business_account', entry: [{ changes: [{ field: 'messages', value: {
  metadata: { phone_number_id: '123456789' }, contacts: [{ wa_id: '447700900123', profile: { name: 'Jo Smith' } }],
  messages: [{ from: '447700900123', id: 'wamid.A', timestamp: '1797760000', type: 'text', text: { body: 'Hi, is Tuesday OK?' } }, { from: '447700900123', id: 'wamid.B', timestamp: '1797760001', type: 'image', image: { caption: 'Our shop' } }],
  statuses: [{ id: 'wamid.OUT', status: 'delivered' }] } }] }] };
const fixture = () => { const inbound: unknown[] = [], statuses: unknown[] = []; return { inbound, statuses, deps: { appSecret: secret, verifyToken: 'verify-token-1234567', recordInbound: async (m: unknown) => { inbound.push(m); }, recordStatus: async (s: unknown) => { statuses.push(s); } } }; };

test('webhook: only Meta-signed posts are stored; messages and receipts are read', async () => {
  const raw = JSON.stringify(payload); const f = fixture();
  const res = await handleWebhook(new Request('https://x.test', { method: 'POST', headers: { 'X-Hub-Signature-256': await sign(raw) }, body: raw }), f.deps);
  assert.equal(res.status, 200);
  assert.deepEqual(f.inbound[0], { phoneNumberId: '123456789', waId: '447700900123', profileName: 'Jo Smith', waMessageId: 'wamid.A', kind: 'text', body: 'Hi, is Tuesday OK?', sentAt: new Date(1797760000 * 1000).toISOString() });
  assert.equal((f.inbound[1] as { body: string }).body, 'Our shop');
  assert.deepEqual(f.statuses, [{ phoneNumberId: '123456789', waMessageId: 'wamid.OUT', status: 'delivered' }]);
  for (const sig of [null, 'sha256=00', await sign(raw + ' ')]) {
    const g = fixture(); const r = await handleWebhook(new Request('https://x.test', { method: 'POST', headers: sig ? { 'X-Hub-Signature-256': sig } : {}, body: raw }), g.deps);
    assert.equal(r.status, 403); assert.deepEqual(g.inbound, []);
  }
  const off = fixture(); assert.equal((await handleWebhook(new Request('https://x.test', { method: 'POST', headers: { 'X-Hub-Signature-256': await sign(raw) }, body: raw }), { ...off.deps, appSecret: undefined })).status, 403);
});
test('webhook: subscribe check needs the right token', async () => {
  const f = fixture();
  const ok = await handleWebhook(new Request('https://x.test/?hub.mode=subscribe&hub.verify_token=verify-token-1234567&hub.challenge=1158201444'), f.deps);
  assert.equal(ok.status, 200); assert.equal(await ok.text(), '1158201444');
  assert.equal((await handleWebhook(new Request('https://x.test/?hub.mode=subscribe&hub.verify_token=wrong&hub.challenge=1'), f.deps)).status, 403);
  assert.deepEqual(parseWebhook({ object: 'page' }), { messages: [], statuses: [] });
});
const ws = '11111111-1111-4111-8111-111111111111', actor = '22222222-2222-4222-8222-222222222222', conv = '33333333-3333-4333-8333-333333333333', rid = '44444444-4444-4444-8444-444444444444';
const origin = 'http://localhost:5180';
const req = (v: unknown) => new Request('https://x.test', { method: 'POST', headers: { Origin: origin, Authorization: 'Bearer t', 'Content-Type': 'application/json' }, body: JSON.stringify(v) });
test('send: actor from the session; bad input never reaches the database', async () => {
  const calls: unknown[] = []; const deps = { allowedOrigin: origin, getUserId: async () => actor, save: async (i: unknown) => { calls.push(i); return { ok: true }; } };
  assert.equal((await handleWhatsApp(req({ workspaceId: ws, action: 'send', conversationId: conv, requestId: rid, body: 'Yes, Tuesday works' }), deps)).status, 200);
  assert.deepEqual(calls[0], { action: 'send', args: { target_workspace_id: ws, initiating_user_id: actor, target_conversation_id: conv, target_request_id: rid, target_body: 'Yes, Tuesday works' } });
  for (const bad of [{ body: ' ' }, { body: 'x'.repeat(4097) }, { conversationId: 'x' }, { extra: 1 }]) { const n = calls.length; assert.equal((await handleWhatsApp(req({ workspaceId: ws, action: 'send', conversationId: conv, requestId: rid, body: 'hi', ...bad }), deps)).status, 400); assert.equal(calls.length, n); }
  assert.equal((await handleWhatsApp(req({ workspaceId: ws, action: 'settings', phoneNumberId: '12ab', displayNumber: null, enabled: true, monthlyLimit: 10, expectedVersion: 0 }), deps)).status, 400);
});
test('send: posts one text to Meta and needs a message id back', async () => {
  const calls: { url: string; body: string }[] = [];
  const f = (async (url: string, init: RequestInit) => { calls.push({ url, body: String(init.body) }); return new Response(JSON.stringify({ messages: [{ id: 'wamid.OUT' }] })); }) as unknown as typeof fetch;
  assert.equal(await sendWhatsAppText({ token: 't', version: 'v23.0' }, '123456789', '447700900123', 'Hello', f), 'wamid.OUT');
  assert.equal(calls[0].url, 'https://graph.facebook.com/v23.0/123456789/messages');
  assert.deepEqual(JSON.parse(calls[0].body), { messaging_product: 'whatsapp', recipient_type: 'individual', to: '447700900123', type: 'text', text: { preview_url: true, body: 'Hello' } });
  await assert.rejects(sendWhatsAppText({ token: 't', version: 'v23.0' }, '123456789', '447700900123', 'Hello', (async () => new Response('{}', { status: 400 })) as unknown as typeof fetch));
  await assert.rejects(sendWhatsAppText({ token: 't', version: 'v23.0' }, '123/../x', '447700900123', 'Hello', f));
});
