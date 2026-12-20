import test from 'node:test';
import assert from 'node:assert/strict';
import { handleAttachmentUpload, sha256Hex, contentMatches } from './attachmentUploadBoundary.ts';

const ws = '11111111-1111-4111-8111-111111111111', actor = '22222222-2222-4222-8222-222222222222', att = '33333333-3333-4333-8333-333333333333';
const origin = 'http://localhost:5180';
const pdf = new TextEncoder().encode('%PDF-1.4 test');
const b64 = (b: Uint8Array) => btoa(String.fromCharCode(...b));
const body = async (over: Record<string, unknown> = {}, bytes = pdf) => ({ workspaceId: ws, attachmentId: att, originalName: 'Brochure.pdf', mimeType: 'application/pdf', sizeBytes: bytes.length, sha256: await sha256Hex(bytes), base64: b64(bytes), ...over });
const req = (value: unknown, headers: Record<string, string> = {}) => new Request('https://x.test', { method: 'POST', headers: { Origin: origin, Authorization: 'Bearer t', 'Content-Type': 'application/json', ...headers }, body: JSON.stringify(value) });
const fixture = (canManage = true) => { const stored: string[] = []; const saved: unknown[] = []; return { stored, saved, deps: {
  allowedOrigin: origin, getUserId: async () => actor, canManage: async () => canManage,
  store: async (path: string) => { stored.push(path); },
  save: async (i: { target_attachment_id: string; target_workspace_id: string; target_original_name: string }) => { saved.push(i); return { attachment_id: i.target_attachment_id, workspace_id: i.target_workspace_id, original_name: i.target_original_name, mime_type: 'application/pdf', size_bytes: pdf.length }; },
} }; };

test('a PDF is stored under its business and recorded', async () => {
  const f = fixture(); const res = await handleAttachmentUpload(req(await body()), f.deps);
  assert.equal(res.status, 200); assert.deepEqual(await res.json(), { attachmentId: att, name: 'Brochure.pdf', mimeType: 'application/pdf', sizeBytes: pdf.length });
  assert.deepEqual(f.stored, [`${ws}/${att}.pdf`]); assert.equal((f.saved[0] as { initiating_user_id: string }).initiating_user_id, actor);
});
test('wrong type, renamed files, bad hashes, too big and non-managers are refused before storing', async () => {
  const png = Uint8Array.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 1]);
  const cases: [Record<string, unknown>, string][] = [
    [{ mimeType: 'application/x-msdownload', originalName: 'a.exe' }, 'invalid'],
    [{ originalName: 'Brochure.png' }, 'wrong_type'],
    [{ mimeType: 'image/png', originalName: 'a.png' }, 'wrong_type'], // PDF bytes named as an image
    [{ sha256: 'a'.repeat(64) }, 'invalid'],
    [{ sizeBytes: 2621441 }, 'too_large'],
    [{ originalName: '../x.pdf' }, 'invalid'],
  ];
  for (const [over, code] of cases) { const f = fixture(); const res = await handleAttachmentUpload(req(await body(over)), f.deps); assert.equal(res.status, 400, JSON.stringify(over)); assert.equal((await res.json()).code, code); assert.deepEqual(f.stored, []); }
  const f = fixture(false); assert.equal((await handleAttachmentUpload(req(await body()), f.deps)).status, 403); assert.deepEqual(f.stored, []);
  assert.equal(contentMatches(png, 'image/png'), true); assert.equal(contentMatches(Uint8Array.from([0x50, 0x4b, 3, 4]), 'application/vnd.openxmlformats-officedocument.wordprocessingml.document'), true);
  assert.equal((await handleAttachmentUpload(req(await body(), { Origin: 'https://evil.test' }), fixture().deps)).status, 403);
});
