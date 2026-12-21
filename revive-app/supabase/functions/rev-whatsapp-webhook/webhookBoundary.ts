// Meta WhatsApp Cloud API webhook. verify_jwt is off: Meta signs each POST with the app secret
// (X-Hub-Signature-256) and the GET subscribe check uses a verify token we choose.
export interface InboundMessage { phoneNumberId: string; waId: string; profileName: string | null; waMessageId: string; kind: string; body: string | null; sentAt: string | null; }
export interface StatusUpdate { phoneNumberId: string; waMessageId: string; status: string; }
export interface WebhookDependencies {
  appSecret?: string;
  verifyToken?: string;
  recordInbound(message: InboundMessage): Promise<void>;
  recordStatus(update: StatusUpdate): Promise<void>;
}
const hex = (b: ArrayBuffer) => [...new Uint8Array(b)].map((x) => x.toString(16).padStart(2, '0')).join('');
const equal = (a: string, b: string) => { if (a.length !== b.length) return false; let d = 0; for (let i = 0; i < a.length; i++) d |= a.charCodeAt(i) ^ b.charCodeAt(i); return d === 0; };
export async function signatureValid(raw: string, header: string | null, secret: string): Promise<boolean> {
  if (!header?.startsWith('sha256=')) return false;
  const key = await crypto.subtle.importKey('raw', new TextEncoder().encode(secret), { name: 'HMAC', hash: 'SHA-256' }, false, ['sign']);
  return equal(hex(await crypto.subtle.sign('HMAC', key, new TextEncoder().encode(raw))), header.slice(7).toLowerCase());
}
const str = (v: unknown, max: number) => typeof v === 'string' && v.length > 0 && v.length <= max ? v : null;
// The words to show for each kind of message. Media is shown as a label (files are not downloaded).
function bodyOf(m: Record<string, any>): string | null {
  switch (m.type) {
    case 'text': return str(m.text?.body, 4096);
    case 'button': return str(m.button?.text, 4096);
    case 'interactive': return str(m.interactive?.button_reply?.title ?? m.interactive?.list_reply?.title, 4096);
    case 'reaction': return str(m.reaction?.emoji, 20);
    case 'image': case 'video': case 'document': return str(m[m.type]?.caption, 4096) ?? `[${m.type}]`;
    case 'audio': return '[voice note]';
    case 'location': return '[location]';
    case 'contacts': return '[contact card]';
    case 'sticker': return '[sticker]';
    default: return '[message]';
  }
}
export function parseWebhook(payload: unknown): { messages: InboundMessage[]; statuses: StatusUpdate[] } {
  const out = { messages: [] as InboundMessage[], statuses: [] as StatusUpdate[] };
  const p = payload as Record<string, any>;
  if (!p || p.object !== 'whatsapp_business_account' || !Array.isArray(p.entry)) return out;
  for (const entry of p.entry.slice(0, 50)) for (const change of Array.isArray(entry?.changes) ? entry.changes.slice(0, 50) : []) {
    if (change?.field !== 'messages') continue;
    const v = change.value ?? {}; const phoneNumberId = str(v.metadata?.phone_number_id, 30);
    if (!phoneNumberId || !/^[0-9]+$/.test(phoneNumberId)) continue;
    const names = new Map<string, string>((Array.isArray(v.contacts) ? v.contacts : []).map((c: any) => [String(c?.wa_id ?? ''), String(c?.profile?.name ?? '').slice(0, 200)]));
    for (const m of Array.isArray(v.messages) ? v.messages.slice(0, 100) : []) {
      const waId = str(m?.from, 20), id = str(m?.id, 200);
      if (!waId || !/^[0-9]{6,20}$/.test(waId) || !id) continue;
      const ts = Number(m.timestamp);
      out.messages.push({ phoneNumberId, waId, profileName: names.get(waId) || null, waMessageId: id, kind: typeof m.type === 'string' ? m.type : 'other', body: bodyOf(m), sentAt: Number.isFinite(ts) && ts > 0 ? new Date(ts * 1000).toISOString() : null });
    }
    for (const s of Array.isArray(v.statuses) ? v.statuses.slice(0, 100) : []) {
      const id = str(s?.id, 200), status = str(s?.status, 20);
      if (id && status) out.statuses.push({ phoneNumberId, waMessageId: id, status });
    }
  }
  return out;
}

export async function handleWebhook(request: Request, deps: WebhookDependencies): Promise<Response> {
  const url = new URL(request.url);
  if (request.method === 'GET') {
    // Meta's one-time subscribe check.
    const ok = deps.verifyToken && deps.verifyToken.length >= 16 && url.searchParams.get('hub.mode') === 'subscribe' && equal(url.searchParams.get('hub.verify_token') ?? '', deps.verifyToken);
    const challenge = url.searchParams.get('hub.challenge') ?? '';
    return ok && /^[A-Za-z0-9_-]{1,100}$/.test(challenge) ? new Response(challenge, { status: 200, headers: { 'Content-Type': 'text/plain' } }) : new Response(null, { status: 403 });
  }
  if (request.method !== 'POST' || !deps.appSecret) return new Response(null, { status: 403 });
  const raw = await request.text();
  if (raw.length > 1_000_000 || !await signatureValid(raw, request.headers.get('X-Hub-Signature-256'), deps.appSecret)) return new Response(null, { status: 403 });
  let payload: unknown; try { payload = JSON.parse(raw); } catch { return new Response(null, { status: 400 }); }
  const { messages, statuses } = parseWebhook(payload);
  try {
    for (const m of messages) await deps.recordInbound(m);
    for (const s of statuses) await deps.recordStatus(s);
  } catch {
    return new Response(null, { status: 500 }); // Meta retries; each message is stored once.
  }
  return new Response('ok', { status: 200 });
}
