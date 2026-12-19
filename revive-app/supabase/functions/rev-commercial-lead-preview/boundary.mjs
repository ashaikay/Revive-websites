import { previewProspectImport } from '../_shared/commercialLeadPreview.mjs';

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const MAX_BYTES = 1024 * 1024;
const MAX_SNAPSHOT = 4000;
const object = x => x !== null && typeof x === 'object' && !Array.isArray(x);
const normEmail = x => typeof x === 'string' ? x.trim().toLowerCase() : '';
const validEmail = x => x.length <= 254 && /^[^\s@]+@[^\s@.]+(?:\.[^\s@.]+)+$/.test(x);
const allowedRole = m => m?.status === 'active' && ['owner', 'admin'].includes(m.role);
const trustedMembership = (m, w, u) => allowedRole(m) && m.workspace_id === w && m.user_id === u;

async function readBounded(request) {
  const length = request.headers.get('content-length');
  if (length !== null && (!/^\d+$/.test(length) || Number(length) > MAX_BYTES)) throw new RangeError();
  if (!request.body) throw new SyntaxError();
  const reader = request.body.getReader();
  const decoder = new TextDecoder('utf-8', { fatal: true });
  let bytes = 0, text = '';
  try {
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      bytes += value.byteLength;
      if (bytes > MAX_BYTES) { await reader.cancel(); throw new RangeError(); }
      text += decoder.decode(value, { stream: true });
    }
    text += decoder.decode();
    return JSON.parse(text);
  } finally { reader.releaseLock(); }
}

export async function handleCommercialLeadPreview(request, deps) {
  // Browser clients must originate from an explicitly configured frontend.
  const origin = request.headers.get('origin');
  const allow = Array.isArray(deps.allowedOrigins) && deps.allowedOrigins.includes(origin);
  const headers = {
    'Content-Type': 'application/json', 'Cache-Control': 'no-store',
    'Vary': 'Origin',
    ...(allow ? {
      'Access-Control-Allow-Origin': origin,
      'Access-Control-Allow-Headers': 'authorization, apikey, x-client-info, content-type',
      'Access-Control-Allow-Methods': 'POST, OPTIONS',
    } : {}),
  };
  const json = (status, body) => new Response(JSON.stringify(body), { status, headers });
  if (origin && !allow) return json(403, { error: 'Origin not permitted.' });
  if (request.method === 'OPTIONS') return new Response(null, { status: 204, headers });
  if (request.method !== 'POST') return json(405, { error: 'Method not allowed.' });
  const authorization = request.headers.get('authorization');
  if (!authorization || !/^Bearer [^\s]+$/i.test(authorization)) return json(401, { error: 'Authentication required.' });
  if (!/^application\/json(?:\s*;|$)/i.test(request.headers.get('content-type') || '')) {
    return json(415, { error: 'JSON required.' });
  }
  try {
    // User identity is verified with Auth; never taken from JSON or JWT claims alone.
    const userId = await deps.getUserId(authorization);
    if (!UUID.test(userId || '')) return json(401, { error: 'Invalid authentication.' });
    let payload;
    try { payload = await readBounded(request); }
    catch (error) { return json(error instanceof RangeError ? 413 : 400, { error: 'Invalid or oversized request.' }); }
    if (!object(payload) || Object.keys(payload).some(k => !['workspaceId', 'register'].includes(k)) ||
        typeof payload.workspaceId !== 'string' || !UUID.test(payload.workspaceId)) {
      return json(400, { error: 'Invalid preview request.' });
    }
    const w = payload.workspaceId.toLowerCase();
    if (!trustedMembership(await deps.getMembership(authorization, w, userId), w, userId)) {
      return json(403, { error: 'Active owner or admin required.' });
    }
    // Validate register structure before loading a snapshot; row-level invalidity is reported, not sent.
    try { previewProspectImport(payload.register, { workspaceId: w }); }
    catch { return json(400, { error: 'Invalid register.' }); }

    const snapshot = await deps.loadSnapshot(authorization, w);
    if (!object(snapshot) || snapshot.complete !== true || snapshot.workspaceId !== w ||
        !Array.isArray(snapshot.contacts) || !Array.isArray(snapshot.suppressions) ||
        snapshot.contacts.length > MAX_SNAPSHOT || snapshot.suppressions.length > MAX_SNAPSHOT) {
      return json(503, { error: 'Complete contact/suppression snapshot unavailable.' });
    }
    const byId = new Map();
    for (const c of snapshot.contacts) {
      if (!object(c) || c.workspace_id !== w || !UUID.test(c.id || '') || byId.has(c.id)) {
        return json(503, { error: 'Contact snapshot rejected.' });
      }
      byId.set(c.id, c);
    }
    const suppressedEmails = new Set();
    for (const s of snapshot.suppressions) {
      const c = byId.get(s?.contact_id);
      if (!object(s) || s.workspace_id !== w || !c) return json(503, { error: 'Suppression snapshot rejected.' });
      const email = normEmail(c.email);
      if (validEmail(email)) suppressedEmails.add(email);
      // Suppressed contacts without a valid email can still hold a matching company/name as duplicates.
    }
    // Reconfirm membership after reads; access may have changed mid-request.
    if (!trustedMembership(await deps.getMembership(authorization, w, userId), w, userId)) return json(403, { error: 'Active owner or admin required.' });
    const existingProspects = snapshot.contacts.flatMap(c => [
      { workspaceId: w, id: c.id, business: c.company, email: c.email },
      // A contact's display name may itself be the business name.
      { workspaceId: w, business: c.name },
    ]);
    const result = previewProspectImport(payload.register, {
      workspaceId: w, existingProspects,
      suppressedEmails: [...suppressedEmails], suppressionChecked: true,
    });
    // The contacts schema has no company number / provenance fields.
    // Existing-name collisions (including suppressed contacts) remain held as duplicates.
    // The current suppression table is contact-based; this is not a global/email opt-out check.
    return json(200, {
      ...result,
      checks: { scopedContactSuppression: 'checked', globalEmailSuppression: 'not_established', companyRegistry: 'not_independently_verified' },
      commitEnabled: false, sendEnabled: false,
    });
  } catch {
    // Never expose the raw contact snapshot, tokens, provider errors, or register.
    return json(503, { error: 'Preview unavailable.' });
  }
}
