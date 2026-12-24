import { resolveSchedulingOrigin } from './schedulingOrigins.ts';

// Shared HTTP boundary for email sequence management. The actor always comes from the verified session.
const uuid = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
export const validId = (v: unknown): v is string => typeof v === 'string' && uuid.test(v);
export const validText = (v: unknown, max: number) => typeof v === 'string' && v.length >= 1 && v.length <= max && v.trim() === v;

export const sequenceRefusals: Record<string, string> = {
  'Owner or admin required': 'not_allowed', 'Growth access required': 'not_allowed', 'Settings changed': 'stale',
  'Sequence changed': 'stale', 'Sequence unavailable': 'sequence_unavailable', 'Enrolment unavailable': 'stale',
  'Sender name and business address required': 'address_required', 'Valid sequence required': 'invalid', 'Valid settings required': 'invalid', 'Mailbox unavailable': 'mailbox_unavailable',
  'Campaign changed': 'stale', 'Valid campaign required': 'invalid', 'Nobody to send to': 'nobody', 'Too many people': 'too_many', 'Too many tests': 'too_many_tests', 'Too many attempts': 'too_many_attempts',
};
export class SequenceRefusal extends Error { readonly code: string; constructor(code: string) { super(code); this.code = code; } }
export const refusalFromDatabase = (message: string | undefined) => { const code = message ? sequenceRefusals[message] : undefined; return code ? new SequenceRefusal(code) : new Error('Unavailable'); };

export interface SequenceBoundaryDependencies<I> {
  allowedOrigin?: string;
  getUserId(authorization: string): Promise<string | null>;
  save(input: I): Promise<unknown>;
}

export async function handleSequenceRequest<I>(request: Request, deps: SequenceBoundaryDependencies<I>, parse: (body: Record<string, unknown>, userId: string) => I | null): Promise<Response> {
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
    const raw = await request.text(); if (raw.length > 60000) return reply(400, { error: 'Invalid request.' });
    const body = JSON.parse(raw);
    if (!body || typeof body !== 'object' || Array.isArray(body) || !validId(body.workspaceId)) return reply(400, { error: 'Invalid request.' });
    const userId = await deps.getUserId(authorization); if (!validId(userId)) return reply(401, { error: 'Authentication required.' });
    const input = parse(body, userId); if (!input) return reply(400, { error: 'Invalid request.' });
    let value: unknown;
    try { value = await deps.save(input); } catch (error) { if (error instanceof SequenceRefusal) return reply(409, { status: 'refused', code: error.code }); throw error; }
    if (!value || typeof value !== 'object' || Array.isArray(value)) throw new Error('Invalid result');
    return reply(200, value);
  } catch { return reply(403, { error: 'Could not be saved.' }); }
}
