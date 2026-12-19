// Public unsubscribe endpoint (recipients are not REV users). Only POST with an unguessable token
// unsubscribes, so link scanners that follow GET links can't unsubscribe anyone. Accepts the
// RFC 8058 one-click POST that mail apps send from the List-Unsubscribe header, and the rev11 page.
const uuid = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
const headers = { 'Access-Control-Allow-Origin': '*', 'Cache-Control': 'no-store', 'Content-Type': 'application/json' };
const reply = (status: number, body: unknown) => new Response(JSON.stringify(body), { status, headers });

export async function handleUnsubscribe(request: Request, unsubscribe: (token: string) => Promise<boolean>): Promise<Response> {
  if (request.method === 'OPTIONS') return new Response(null, { status: 204, headers: { ...headers, 'Access-Control-Allow-Methods': 'POST, OPTIONS', 'Access-Control-Allow-Headers': 'content-type, apikey, x-client-info, authorization' } });
  if (request.method !== 'POST') return reply(405, { error: 'Method not allowed.' });
  const token = new URL(request.url).searchParams.get('t') ?? '';
  if (!uuid.test(token)) return reply(400, { status: 'invalid' });
  const ok = await unsubscribe(token).catch(() => false);
  return ok ? reply(200, { status: 'unsubscribed' }) : reply(400, { status: 'invalid' });
}
