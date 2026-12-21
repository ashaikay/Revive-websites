// ---- Find email: read the business's own website for a public contact email. No AI, no paid API.
// Only public web addresses are fetched (no IPs, no local names), with short timeouts and size caps.
const BLOCKED_HOST = /^(localhost|.*\.(local|internal|lan|home|test|invalid|example))$/i;
const SKIP_EMAIL = /(@(example\.|sentry|wixpress|.*\.wix\.com|domain\.|email\.com$|yourdomain))|\.(png|jpe?g|gif|svg|webp)$/i;
const CONTACT_PATHS = ['/contact', '/contact-us', '/about', '/about-us'];
const GOOD_BOXES = ['info', 'hello', 'contact', 'enquiries', 'enquiry', 'office', 'admin', 'sales', 'bookings'];

/** A safe public http(s) URL for a website, or null. */
export function safeWebsite(value) {
  if (typeof value !== 'string' || value.length > 300) return null;
  let url;
  try { url = new URL(/^https?:\/\//i.test(value.trim()) ? value.trim() : `https://${value.trim()}`); } catch { return null; }
  if (!['http:', 'https:'].includes(url.protocol) || url.username || url.password || url.port) return null;
  const host = url.hostname.toLowerCase();
  if (!host.includes('.') || BLOCKED_HOST.test(host) || /^[\d.]+$/.test(host) || host.includes(':')) return null;
  url.hash = '';
  return url;
}

function decodeCloudflare(hex) {
  const key = parseInt(hex.slice(0, 2), 16);
  let out = '';
  for (let i = 2; i < hex.length; i += 2) out += String.fromCharCode(parseInt(hex.slice(i, i + 2), 16) ^ key);
  return out;
}

/** Public emails written on a page, best first for this website. */
export function emailsFromHtml(html, host) {
  const text = html.replace(/&#64;|&#x40;|\s*\[at\]\s*|\s*\(at\)\s*/gi, '@').replace(/&#46;|\s*\[dot\]\s*/gi, '.');
  const found = new Set();
  for (const m of text.matchAll(/data-cfemail="([0-9a-f]+)"/gi)) found.add(decodeCloudflare(m[1]));
  for (const m of text.matchAll(/mailto:([^"'?\s>]+)/gi)) { try { found.add(decodeURIComponent(m[1])); } catch { found.add(m[1]); } }
  for (const m of text.matchAll(/[A-Z0-9._%+-]+@[A-Z0-9.-]+\.[A-Z]{2,}/gi)) found.add(m[0]);
  const site = host.replace(/^www\./, '');
  const clean = [...found].map(e => e.trim().toLowerCase().replace(/[.,;:]+$/, ''))
    .filter(e => /^[^\s@]+@[^\s@.]+(\.[^\s@.]+)+$/.test(e) && e.length <= 254 && !SKIP_EMAIL.test(e));
  const score = e => {
    const [box, domain] = e.split('@');
    const rank = GOOD_BOXES.indexOf(box);
    return (domain === site || domain.endsWith(`.${site}`) || site.endsWith(`.${domain}`) ? 0 : 100) + (rank < 0 ? 50 : rank);
  };
  return [...new Set(clean)].sort((a, b) => score(a) - score(b));
}

async function fetchPage(url, fetcher) {
  let current = url;
  for (let hop = 0; hop < 3; hop += 1) {
    const res = await fetcher(current.href, { redirect: 'manual', signal: AbortSignal.timeout(6000), headers: { 'User-Agent': 'REV lead check (contact page)', Accept: 'text/html' } });
    if (res.status >= 300 && res.status < 400) {
      const next = safeWebsite(new URL(res.headers.get('location') ?? '', current).href);
      if (!next) return { html: '', url: current };
      current = next; continue;
    }
    if (!res.ok || !/text\/html/i.test(res.headers.get('content-type') ?? '')) return { html: '', url: current };
    const reader = res.body?.getReader();
    if (!reader) return { html: '', url: current };
    let size = 0; const parts = [];
    while (size < 400000) { const { done, value } = await reader.read(); if (done) break; size += value.length; parts.push(value); }
    try { await reader.cancel(); } catch { /* closed */ }
    const all = new Uint8Array(size); let at = 0;
    for (const p of parts) { all.set(p, at); at += p.length; }
    return { html: new TextDecoder().decode(all), url: current };
  }
  return { html: '', url: current };
}

/** Homepage first, then the usual contact pages, until an email on the site's own domain turns up. */
export async function findEmailsOnWebsite(website, fetcher = fetch) {
  let base = safeWebsite(website);
  if (!base) return null;
  const all = [];
  for (const path of ['', ...CONTACT_PATHS]) {
    const page = path ? new URL(path, base.origin) : base;
    let html = '';
    try {
      const got = await fetchPage(page, fetcher);
      html = got.html;
      if (!path && got.url.hostname !== base.hostname) base = got.url; // the site moved (e.g. to www.)
    } catch { /* skip page */ }
    for (const e of emailsFromHtml(html, base.hostname)) if (!all.includes(e)) all.push(e);
    const site = base.hostname.replace(/^www\./, '');
    if (all.some(e => e.endsWith(`@${site}`))) break;
  }
  return emailsFromHtml(all.map(e => `mailto:${e}`).join(' '), base.hostname).slice(0, 3);
}

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/**
 * POST { workspaceId, website }. Caller must be an owner/admin with Lead Generation.
 * deps: allowedOrigins[], fetcher, getUserId(auth), canManage(auth, workspaceId, userId)
 */
export async function handleFindEmail(request, deps) {
  const origin = request.headers.get('origin');
  const allow = Boolean(origin) && Array.isArray(deps.allowedOrigins) && deps.allowedOrigins.includes(origin);
  const headers = {
    'Content-Type': 'application/json', 'Cache-Control': 'no-store', Vary: 'Origin',
    ...(allow ? { 'Access-Control-Allow-Origin': origin, 'Access-Control-Allow-Headers': 'authorization, apikey, x-client-info, content-type', 'Access-Control-Allow-Methods': 'POST, OPTIONS' } : {}),
  };
  const reply = (status, body) => new Response(JSON.stringify(body), { status, headers });
  if (!allow) return reply(403, { error: 'Origin not permitted.' });
  if (request.method === 'OPTIONS') return new Response(null, { status: 204, headers });
  if (request.method !== 'POST') return reply(405, { error: 'Method not allowed.' });
  const authorization = request.headers.get('authorization') ?? '';
  if (!/^Bearer \S+$/i.test(authorization)) return reply(401, { error: 'Authentication required.' });
  let body;
  try { const raw = await request.text(); if (raw.length > 1000) throw new Error(); body = JSON.parse(raw); } catch { return reply(400, { error: 'Invalid request.' }); }
  if (!body || typeof body !== 'object' || Object.keys(body).sort().join(',') !== 'website,workspaceId' || typeof body.workspaceId !== 'string' || !UUID.test(body.workspaceId)) {
    return reply(400, { error: 'Invalid request.' });
  }
  if (!safeWebsite(body.website)) return reply(400, { code: 'bad_website', error: 'That website address does not look right.' });
  try {
    const userId = await deps.getUserId(authorization);
    if (typeof userId !== 'string' || !UUID.test(userId)) return reply(401, { error: 'Authentication required.' });
    if (!await deps.canManage(authorization, body.workspaceId.toLowerCase(), userId)) return reply(403, { error: 'Only owners and admins with Lead Generation can do this.' });
  } catch { return reply(503, { error: 'Could not check the website. Try again.' }); }
  const emails = await findEmailsOnWebsite(body.website, deps.fetcher ?? fetch);
  return reply(200, { emails: emails ?? [] });
}
