// ---- Fill "Your business" from the business's own website. No AI, no paid API.
// Reads the homepage (and a contact/about page) and suggests details. Nothing is saved here:
// the owner checks the suggestions and presses Save on the page.
// Only public web addresses are fetched (no IPs, no local names), with short timeouts and size caps.
const BLOCKED_HOST = /^(localhost|.*\.(local|internal|lan|home|test|invalid|example))$/i;
const EXTRA_PATHS = ['/about', '/about-us', '/contact', '/contact-us', '/services'];
const DAYS = { mo: 'mon', tu: 'tue', we: 'wed', th: 'thu', fr: 'fri', sa: 'sat', su: 'sun' };
const DAY_NAMES = { monday: 'mon', tuesday: 'tue', wednesday: 'wed', thursday: 'thu', friday: 'fri', saturday: 'sat', sunday: 'sun' };
const NOT_A_SERVICE = /^(home|about|about us|contact|contact us|menu|blog|news|faqs?|reviews?|testimonials?|gallery|our team|team|careers|privacy|terms|cookies?|get in touch|follow us|quick links|useful links|opening hours|find us|location|call us|why choose us|latest news|our services|services|what we do|book now|search|cart|basket|login|sign in|subscribe|newsletter|.*\d{3,}.*)$/i;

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

const decode = (s) => s.replace(/&amp;/g, '&').replace(/&#39;|&apos;|&#x27;|&rsquo;|&lsquo;/g, "'").replace(/&quot;|&ldquo;|&rdquo;/g, '"')
  .replace(/&ndash;|&mdash;/g, '-').replace(/&nbsp;/g, ' ').replace(/&lt;/g, '<').replace(/&gt;/g, '>')
  .replace(/&#(\d+);/g, (_, n) => String.fromCharCode(Number(n)));
const text = (s) => decode(String(s ?? '').replace(/<[^>]*>/g, ' ')).replace(/\s+/g, ' ').trim();
const cut = (s, n) => { const t = text(s); return t.length > n ? `${t.slice(0, n - 1).replace(/\s+\S*$/, '')}…` : t; };

function meta(html, key) {
  const re = new RegExp(`<meta[^>]+(?:name|property)=["']${key}["'][^>]*>`, 'i');
  const tag = html.match(re)?.[0];
  return tag ? text(tag.match(/content=["']([^"']*)["']/i)?.[1] ?? '') : '';
}

/** schema.org objects from JSON-LD blocks, flattened (handles @graph and arrays). */
export function jsonLd(html) {
  const out = [];
  const walk = (v) => {
    if (Array.isArray(v)) v.forEach(walk);
    else if (v && typeof v === 'object') { out.push(v); if (v['@graph']) walk(v['@graph']); }
  };
  for (const m of html.matchAll(/<script[^>]+type=["']application\/ld\+json["'][^>]*>([\s\S]*?)<\/script>/gi)) {
    try { walk(JSON.parse(m[1].trim())); } catch { /* skip bad block */ }
  }
  return out;
}

const isBusiness = (o) => {
  const t = [].concat(o['@type'] ?? []).join(' ');
  return /Organization|Business|Store|Service|Restaurant|Clinic|Dentist|Contractor|Plumber|Electrician|Agency|Shop|Practice|Office|Salon|Repair|Dealer|Hotel|Physician|Professional/i.test(t);
};

function addressText(a) {
  if (!a) return '';
  if (typeof a === 'string') return text(a);
  const parts = [a.streetAddress, a.addressLocality, a.addressRegion, a.postalCode].map(text).filter(Boolean);
  return parts.join(', ');
}

/** "Mo-Fr 09:00-17:00" or openingHoursSpecification -> { mon: '09:00-17:00', ... } */
export function hoursFrom(o) {
  const out = {};
  const put = (day, value) => { if (day && value && !out[day]) out[day] = value.slice(0, 40); };
  for (const spec of [].concat(o?.openingHoursSpecification ?? [])) {
    if (!spec || typeof spec !== 'object') continue;
    const range = spec.opens && spec.closes ? `${String(spec.opens).slice(0, 5)}-${String(spec.closes).slice(0, 5)}` : '';
    for (const d of [].concat(spec.dayOfWeek ?? [])) put(DAY_NAMES[String(d).split('/').pop().toLowerCase()], range);
  }
  for (const line of [].concat(o?.openingHours ?? [])) {
    const m = String(line).match(/^([A-Za-z]{2})(?:\s*-\s*([A-Za-z]{2}))?(?:,[A-Za-z,]+)?\s+(\d{1,2}:\d{2}\s*-\s*\d{1,2}:\d{2})$/);
    if (!m) continue;
    const keys = Object.keys(DAYS);
    const from = keys.indexOf(m[1].toLowerCase()); const to = m[2] ? keys.indexOf(m[2].toLowerCase()) : from;
    if (from < 0 || to < 0) continue;
    for (let i = from; i <= to; i += 1) put(DAYS[keys[i]], m[3].replace(/\s+/g, ''));
  }
  return out;
}

function servicesFromLd(o) {
  const names = [];
  const add = (v) => { const n = text(typeof v === 'string' ? v : v?.name ?? v?.itemOffered?.name ?? ''); if (n) names.push(n); };
  const catalog = o?.hasOfferCatalog;
  for (const c of [].concat(catalog ?? [])) for (const item of [].concat(c?.itemListElement ?? [])) add(item);
  for (const offer of [].concat(o?.makesOffer ?? [])) add(offer);
  for (const s of [].concat(o?.knowsAbout ?? [])) if (typeof s === 'string') add(s);
  return names;
}

/** Headings that look like service names (short, not navigation words). */
export function servicesFromHeadings(html) {
  const found = [];
  for (const m of html.matchAll(/<h[234][^>]*>([\s\S]*?)<\/h[234]>/gi)) {
    const t = text(m[1]).replace(/[:.!]+$/, '');
    if (t.length < 3 || t.length > 50 || t.split(' ').length > 6 || NOT_A_SERVICE.test(t) || /[?]/.test(t)) continue;
    found.push(t);
  }
  return found;
}

function phoneFrom(html) {
  const tel = html.match(/href=["']tel:([^"']+)["']/i)?.[1];
  return tel ? decodeURIComponent(tel).replace(/[^\d+() -]/g, '').trim().slice(0, 40) : '';
}

function emailFrom(html, host) {
  const site = host.replace(/^www\./, '');
  const all = [...html.matchAll(/mailto:([^"'?\s>]+)/gi)].map(m => { try { return decodeURIComponent(m[1]).toLowerCase(); } catch { return m[1].toLowerCase(); } })
    .filter(e => /^[^\s@]+@[^\s@.]+(\.[^\s@.]+)+$/.test(e));
  return all.find(e => e.endsWith(`@${site}`)) ?? all[0] ?? '';
}

const uniq = (list, max) => {
  const seen = new Set(); const out = [];
  for (const v of list) { const k = v.toLowerCase(); if (v && !seen.has(k)) { seen.add(k); out.push(v); } if (out.length >= max) break; }
  return out;
};

/** Suggestions from the pages' HTML. Only fields that were found are returned. */
export function suggestFromPages(pages, host) {
  const home = pages[0] ?? '';
  const all = pages.join('\n');
  const ld = pages.flatMap(jsonLd);
  const biz = ld.find(isBusiness) ?? {};
  const name = text(biz.name) || meta(home, 'og:site_name') || text(home.match(/<title[^>]*>([\s\S]*?)<\/title>/i)?.[1] ?? '').split(/\s[|–—-]\s/)[0];
  const description = cut(text(biz.description) || meta(home, 'description') || meta(home, 'og:description'), 600);
  const areas = [].concat(biz.areaServed ?? []).map(a => text(typeof a === 'string' ? a : a?.name)).filter(Boolean);
  const out = {
    businessName: cut(name, 120),
    description,
    phone: text(biz.telephone).slice(0, 40) || phoneFrom(all),
    contactEmail: (text(biz.email).replace(/^mailto:/i, '').toLowerCase() || emailFrom(all, host)).slice(0, 254),
    address: cut(addressText(biz.address), 300),
    serviceAreas: uniq(areas.map(a => a.slice(0, 80)), 10),
    openingHours: hoursFrom(biz),
    services: uniq([...servicesFromLd(biz), ...servicesFromHeadings(home)].map(s => s.slice(0, 120)), 8).map(n => ({ name: n })),
  };
  return Object.fromEntries(Object.entries(out).filter(([, v]) => (Array.isArray(v) ? v.length : typeof v === 'object' ? Object.keys(v).length : v)));
}

async function fetchPage(url, fetcher) {
  let current = url;
  for (let hop = 0; hop < 3; hop += 1) {
    const res = await fetcher(current.href, { redirect: 'manual', signal: AbortSignal.timeout(6000), headers: { 'User-Agent': 'REV business profile (owner request)', Accept: 'text/html' } });
    if (res.status >= 300 && res.status < 400) {
      const next = safeWebsite(new URL(res.headers.get('location') ?? '', current).href);
      if (!next) return { html: '', url: current };
      current = next; continue;
    }
    if (!res.ok || !/text\/html/i.test(res.headers.get('content-type') ?? '')) return { html: '', url: current };
    const reader = res.body?.getReader();
    if (!reader) return { html: '', url: current };
    let size = 0; const parts = [];
    while (size < 600000) { const { done, value } = await reader.read(); if (done) break; size += value.length; parts.push(value); }
    try { await reader.cancel(); } catch { /* closed */ }
    const all = new Uint8Array(size); let at = 0;
    for (const p of parts) { all.set(p, at); at += p.length; }
    return { html: new TextDecoder().decode(all), url: current };
  }
  return { html: '', url: current };
}

/** Homepage plus up to two extra pages. Returns null for a bad address, {} when nothing was readable. */
export async function suggestFromWebsite(website, fetcher = fetch) {
  let base = safeWebsite(website);
  if (!base) return null;
  const pages = [];
  try {
    const got = await fetchPage(base, fetcher);
    if (got.html) { pages.push(got.html); base = got.url; }
  } catch { /* unreadable */ }
  if (!pages.length) return {};
  let extra = 0;
  for (const path of EXTRA_PATHS) {
    if (extra >= 2) break;
    try { const got = await fetchPage(new URL(path, base.origin), fetcher); if (got.html) { pages.push(got.html); extra += 1; } } catch { /* skip */ }
  }
  return { ...suggestFromPages(pages, base.hostname), website: base.origin };
}

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/**
 * POST { workspaceId, website }. Caller must be an owner/admin of the business.
 * deps: allowedOrigins[], fetcher, getUserId(auth), canEdit(auth, workspaceId, userId)
 */
export async function handleFill(request, deps) {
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
    if (!await deps.canEdit(authorization, body.workspaceId.toLowerCase(), userId)) return reply(403, { error: 'Only owners and admins can do this.' });
  } catch { return reply(503, { error: 'Could not read the website. Try again.' }); }
  const found = await suggestFromWebsite(body.website, deps.fetcher ?? fetch);
  return reply(200, { suggestions: found ?? {} });
}
