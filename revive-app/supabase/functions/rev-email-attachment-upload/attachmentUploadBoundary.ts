import { resolveSchedulingOrigin } from '../_shared/schedulingOrigins.ts';

// Upload one file for follow-up emails. The browser sends it as base64 JSON; we check the type from its
// first bytes (not just the name), its size and its SHA-256, store it privately, then record it.
export const MAX_ATTACHMENT_BYTES = 2621440; // 2.5 MB: Outlook's send limit is 4 MB including encoding.
export const ATTACHMENT_TYPES: Record<string, string[]> = {
  'application/pdf': ['pdf'], 'image/png': ['png'], 'image/jpeg': ['jpg', 'jpeg'], 'image/gif': ['gif'], 'text/plain': ['txt'], 'text/csv': ['csv'],
  'application/vnd.openxmlformats-officedocument.wordprocessingml.document': ['docx'],
  'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet': ['xlsx'],
  'application/vnd.openxmlformats-officedocument.presentationml.presentation': ['pptx'],
};
export interface AttachmentSaveInput { target_workspace_id: string; initiating_user_id: string; target_attachment_id: string; target_original_name: string; target_mime_type: string; target_size_bytes: number; target_sha256: string; target_storage_path: string; }
export interface AttachmentUploadDependencies {
  allowedOrigin?: string;
  getUserId(authorization: string): Promise<string | null>;
  canManage(authorization: string, workspaceId: string, userId: string): Promise<boolean>;
  store(path: string, bytes: Uint8Array, mimeType: string, sha256: string): Promise<void>;
  save(input: AttachmentSaveInput): Promise<unknown>;
}
const uuid = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
const id = (v: unknown): v is string => typeof v === 'string' && uuid.test(v);
const fileName = (v: unknown): v is string => typeof v === 'string' && v === v.trim() && v.length >= 1 && v.length <= 180 && !/[\\/\u0000-\u001f\u007f]/.test(v);
export async function sha256Hex(bytes: Uint8Array) { const copy = Uint8Array.from(bytes); return [...new Uint8Array(await crypto.subtle.digest('SHA-256', copy.buffer))].map((b) => b.toString(16).padStart(2, '0')).join(''); }
function fromBase64(v: string) { if (!/^[A-Za-z0-9+/]*={0,2}$/.test(v) || v.length % 4 !== 0) throw new Error('Invalid base64'); const s = atob(v); const out = new Uint8Array(s.length); for (let i = 0; i < s.length; i++) out[i] = s.charCodeAt(i); return out; }
const starts = (b: Uint8Array, sig: number[]) => b.length >= sig.length && sig.every((x, i) => b[i] === x);
export function contentMatches(bytes: Uint8Array, mimeType: string): boolean {
  switch (mimeType) {
    case 'application/pdf': return starts(bytes, [0x25, 0x50, 0x44, 0x46, 0x2d]);
    case 'image/png': return starts(bytes, [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
    case 'image/jpeg': return starts(bytes, [0xff, 0xd8, 0xff]);
    case 'image/gif': return starts(bytes, [0x47, 0x49, 0x46, 0x38]);
    case 'text/plain': case 'text/csv': try { return !new TextDecoder('utf-8', { fatal: true }).decode(bytes).includes('\u0000'); } catch { return false; }
    default: return mimeType in ATTACHMENT_TYPES && starts(bytes, [0x50, 0x4b, 0x03, 0x04]); // Office files are zip files
  }
}

export async function handleAttachmentUpload(request: Request, deps: AttachmentUploadDependencies): Promise<Response> {
  const origin = resolveSchedulingOrigin(request.headers.get('Origin'), deps.allowedOrigin);
  if (!origin) return new Response(null, { status: 403 });
  const headers = { 'Access-Control-Allow-Origin': origin, Vary: 'Origin', 'Cache-Control': 'no-store', 'Content-Type': 'application/json' };
  const reply = (status: number, body: unknown) => new Response(JSON.stringify(body), { status, headers });
  if (request.method === 'OPTIONS') return new Response(null, { status: 204, headers: { ...headers, 'Access-Control-Allow-Methods': 'POST, OPTIONS', 'Access-Control-Allow-Headers': 'authorization, content-type, apikey, x-client-info' } });
  if (request.method !== 'POST') return reply(405, { error: 'Method not allowed.' });
  const authorization = request.headers.get('Authorization') ?? '';
  if (!/^Bearer\s+\S+$/i.test(authorization)) return reply(401, { error: 'Authentication required.' });
  if (request.headers.get('Content-Type')?.split(';')[0].trim().toLowerCase() !== 'application/json') return reply(415, { error: 'JSON required.' });
  try {
    const raw = await request.text(); if (raw.length > 3_600_000) return reply(400, { status: 'refused', code: 'too_large' });
    let body: Record<string, unknown>; try { body = JSON.parse(raw); } catch { return reply(400, { status: 'refused', code: 'invalid' }); }
    if (!body || typeof body !== 'object' || Array.isArray(body) || Object.keys(body).sort().join(',') !== 'attachmentId,base64,mimeType,originalName,sha256,sizeBytes,workspaceId'
      || !id(body.workspaceId) || !id(body.attachmentId) || !fileName(body.originalName) || typeof body.mimeType !== 'string' || !(body.mimeType in ATTACHMENT_TYPES)
      || !Number.isInteger(body.sizeBytes) || (body.sizeBytes as number) < 1 || typeof body.sha256 !== 'string' || !/^[0-9a-f]{64}$/.test(body.sha256) || typeof body.base64 !== 'string') return reply(400, { status: 'refused', code: 'invalid' });
    if ((body.sizeBytes as number) > MAX_ATTACHMENT_BYTES) return reply(400, { status: 'refused', code: 'too_large' });
    const extension = (body.originalName as string).toLowerCase().split('.').pop() ?? '';
    if (!ATTACHMENT_TYPES[body.mimeType as string].includes(extension)) return reply(400, { status: 'refused', code: 'wrong_type' });
    let bytes: Uint8Array; try { bytes = fromBase64(body.base64); } catch { return reply(400, { status: 'refused', code: 'invalid' }); }
    if (!contentMatches(bytes, body.mimeType as string)) return reply(400, { status: 'refused', code: 'wrong_type' });
    if (bytes.length !== body.sizeBytes || await sha256Hex(bytes) !== body.sha256) return reply(400, { status: 'refused', code: 'invalid' });
    const userId = await deps.getUserId(authorization); if (!id(userId)) return reply(401, { error: 'Authentication required.' });
    if (!await deps.canManage(authorization, body.workspaceId as string, userId)) return reply(403, { status: 'refused', code: 'not_allowed' });
    const path = `${body.workspaceId}/${body.attachmentId}.${extension}`;
    await deps.store(path, bytes, body.mimeType as string, body.sha256 as string);
    const saved = await deps.save({ target_workspace_id: body.workspaceId as string, initiating_user_id: userId, target_attachment_id: body.attachmentId as string, target_original_name: body.originalName as string, target_mime_type: body.mimeType as string, target_size_bytes: body.sizeBytes as number, target_sha256: body.sha256 as string, target_storage_path: path });
    const row = saved as Record<string, unknown> | null;
    if (!row || row.attachment_id !== body.attachmentId || row.workspace_id !== body.workspaceId) throw new Error('Invalid result');
    return reply(200, { attachmentId: row.attachment_id, name: row.original_name, mimeType: row.mime_type, sizeBytes: row.size_bytes });
  } catch { return reply(503, { status: 'refused', code: 'unavailable' }); }
}
