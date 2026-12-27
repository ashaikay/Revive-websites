import { ImportError, leadsFromCsv, requestFromJson } from '../_shared/leadImport.mjs';

// Server-to-server import of researched businesses. One secret key, one business, no reading of leads, no emails.
const MAX_BYTES = 200_000;
const BATCH = /^[A-Za-z0-9][A-Za-z0-9._:-]{2,79}$/;
const DB_ERRORS = {
  'Import is off': [503, 'import_off', 'Importing is switched off in REV.'],
  'Batch already used': [409, 'batch_already_used', 'This batchId was used for a different list. Use a new batchId.'],
  'Too many imports': [429, 'too_many_imports', 'Too many imports this hour. Try again later.'],
  'Invalid batch': [400, 'invalid_batch_id', 'batchId must be 3 to 80 letters, numbers, dots, dashes, colons or underscores.'],
  'Invalid leads': [400, 'invalid_leads', 'Send 1 to 100 businesses.'],
};
const reply = (status, body, headers = {}) => new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store', ...headers } });
const fail = (status, code, message, headers) => reply(status, { error: { code, message } }, headers);
const digest = async (v) => new Uint8Array(await crypto.subtle.digest('SHA-256', new TextEncoder().encode(v)));
const sameKey = async (a, b) => { const [x, y] = await Promise.all([digest(a), digest(b)]); let d = 0; for (let i = 0; i < x.length; i++) d |= x[i] ^ y[i]; return d === 0; };

async function readLimited(request) {
  if (Number(request.headers.get('content-length') ?? 0) > MAX_BYTES) return null;
  if (!request.body) return '';
  const reader = request.body.getReader(); const parts = []; let size = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    size += value.byteLength;
    if (size > MAX_BYTES) { await reader.cancel(); return null; }
    parts.push(value);
  }
  const all = new Uint8Array(size); let at = 0;
  for (const p of parts) { all.set(p, at); at += p.byteLength; }
  return new TextDecoder().decode(all);
}

/** deps: importKey (secret), importLeads({ batchId, leads, preview }) -> { data, error } */
export async function handleLeadImport(request, deps) {
  if (request.method !== 'POST') return fail(405, 'method_not_allowed', 'Use POST.', { Allow: 'POST' });
  if (typeof deps.importKey !== 'string' || deps.importKey.length < 32) return fail(503, 'import_off', 'Importing is switched off in REV.');
  const given = /^Bearer (.+)$/i.exec(request.headers.get('authorization') ?? '')?.[1]?.trim() ?? '';
  if (!given || !(await sameKey(given, deps.importKey))) return fail(401, 'not_authorised', 'The import key is missing or wrong.', { 'WWW-Authenticate': 'Bearer' });
  const type = (request.headers.get('content-type') ?? '').split(';')[0].trim().toLowerCase();
  if (type !== 'application/json' && type !== 'text/csv') return fail(415, 'unsupported_type', 'Send application/json or text/csv.');
  const text = await readLimited(request);
  if (text === null) return fail(413, 'too_large', 'Send 200 KB at most.');
  let input;
  try {
    if (type === 'text/csv') {
      const q = new URL(request.url).searchParams; const p = q.get('preview');
      input = { batchId: q.get('batchId'), preview: p === null || p === 'true' ? true : p === 'false' ? false : p, leads: leadsFromCsv(text) };
    } else input = requestFromJson(text);
  } catch (e) { return fail(400, 'invalid_file', e instanceof ImportError ? e.message : 'That list could not be read.'); }
  if (typeof input.batchId !== 'string' || !BATCH.test(input.batchId)) return fail(400, ...DB_ERRORS['Invalid batch'].slice(1));
  // Nothing is added unless the caller says preview: false.
  const preview = input.preview ?? true;
  if (typeof preview !== 'boolean') return fail(400, 'invalid_preview', 'preview must be true or false.');
  try {
    const { data, error } = await deps.importLeads({ batchId: input.batchId, leads: input.leads, preview });
    if (error) { const known = DB_ERRORS[error.message]; if (known) return fail(...known); throw new Error('import failed'); }
    return reply(200, data);
  } catch { return fail(500, 'import_failed', 'Nothing was added. Try again with the same batchId.'); }
}
