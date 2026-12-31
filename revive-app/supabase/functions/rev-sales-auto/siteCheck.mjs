// Reads a business's own website and looks for faults that can be proved from the page itself.
// No AI: every finding is a fact taken from the page, so an email can never claim something REV didn't see.
import { emailsFromHtml, safeWebsite } from '../rev-lead-find-email/findEmail.mjs';

const MAX_BYTES = 1500000, TIMEOUT = 8000;
const AGENT = 'Mozilla/5.0 (compatible; REV website check)';

export function decode(s) {
  return s.replace(/&(?:nbsp|#160);/gi, ' ').replace(/&amp;/gi, '&').replace(/&quot;/gi, '"').replace(/&(?:#0?39|apos|rsquo|#8217);/gi, "'").replace(/&lt;/gi, '<').replace(/&gt;/gi, '>')
    .replace(/&copy;|&#169;/gi, '©').replace(/&(?:ndash|mdash|#8211|#8212);/gi, '-').replace(/&#x([0-9a-f]{1,6});/gi, (m, h) => point(parseInt(h, 16), m)).replace(/&#(\d{1,7});/g, (m, d) => point(Number(d), m));
}
const point = (n, fallback) => { try { return String.fromCodePoint(n); } catch { return fallback; } };
/** The page without code, comments and hidden templates. */
const strip = html => html.replace(/<!--[\s\S]*?-->/g, ' ').replace(/<(script|style|template|noscript|svg|head)\b[\s\S]*?<\/\1\s*>/gi, ' ');
const seenPages = new Map();
/** Worked out once per page: a long page read five times over is what ran REV out of computing time. */
export function visible(html) {
  let v = seenPages.get(html);
  if (v === undefined) { v = strip(html); if (seenPages.size >= 12) seenPages.clear(); seenPages.set(html, v); }
  return v;
}
/** Without pictures and fonts pasted in as code, or long gaps. They hold nothing to read and are very slow to search. */
export const slim = html => html.replace(/[A-Za-z0-9+/=_%.-]{300,}/g, ' ').replace(/\s{2,}/g, ' ');
export const words = html => decode(visible(html).replace(/<[^>]+>/g, ' ')).replace(/\s+/g, ' ').trim();

export function links(html, base) {
  const out = [];
  for (const m of visible(html).matchAll(/<a\b([^>]*)>([\s\S]*?)<\/a\s*>/gi)) {
    const attr = m[1].match(/\bhref\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s"'>]+))/i);
    if (!attr) continue;
    // A link the page hides isn't something a visitor can press.
    if (/\bhidden\b(?!\s*=\s*"?false)|display\s*:\s*none|visibility\s*:\s*hidden/i.test(m[1])) continue;
    const href = decode((attr[1] ?? attr[2] ?? attr[3] ?? '').trim());
    const text = decode(m[2].replace(/<[^>]+>/g, ' ')).replace(/\s+/g, ' ').trim();
    const label = decode(m[1].match(/\baria-label\s*=\s*"([^"]*)"/i)?.[1] ?? '').trim();
    let url = null; try { url = new URL(href, base); } catch { /* not a web address */ }
    out.push({ href, text, label, url });
  }
  return out;
}

const digits = s => { let d = s.replace(/\(0\)/g, '').replace(/[^\d+]/g, ''); d = d.replace(/^\+44|^0044/, '0').replace(/\+/g, ''); return /^44\d{10}$/.test(d) ? `0${d.slice(2)}` : d; };
const UK_PHONE = /(?:\+44|0044|0)[\d\s().-]{8,16}\d/g;
const phonesIn = s => (s.match(UK_PHONE) ?? []).map(x => x.trim()).filter(x => /^0\d{9,10}$/.test(digits(x)));
const EMAIL = /[A-Z0-9._%+-]+@[A-Z0-9-]+(?:\.[A-Z0-9-]+)*\.[A-Z]{2,}/gi;
const unescape = s => { try { return decodeURIComponent(s); } catch { return s; } };
const pretty = d => /^02\d{9}$/.test(d) ? `${d.slice(0, 3)} ${d.slice(3, 7)} ${d.slice(7)}` : /^0(?:11|1\d1)\d{8}$/.test(d) ? `${d.slice(0, 4)} ${d.slice(4, 7)} ${d.slice(7)}` : d.length >= 10 ? `${d.slice(0, 5)} ${d.slice(5, 8)} ${d.slice(8)}` : d;
const SOCIAL = { 'facebook.com': 'Facebook', 'instagram.com': 'Instagram', 'linkedin.com': 'LinkedIn', 'x.com': 'X', 'twitter.com': 'Twitter', 'tiktok.com': 'TikTok', 'youtube.com': 'YouTube' };

// Words that website builders fill in for you, which only stay on a page by mistake.
const LEFTOVER = [/lorem ipsum/i, /click on the edit content button to edit\/add the content/i, /your content goes here\. edit or remove this text inline/i, /click (?:the )?edit button to change this text/i, /add your heading text here/i, /just another wordpress site/i, /(?<!e\.?g\.?:? ?|example:? ?|such as |like )\bemail@email\.com\b/i];

/** Faults visible in one page, surest and most useful first. */
export function findingsOnPage(html, pageUrl) {
  const base = new URL(pageUrl), all = links(html, base), found = [];
  const add = (kind, subject, lines, evidence) => { if (!found.some(f => f.kind === kind)) found.push({ kind, subject, lines, evidence }); };
  for (const l of all) {
    if (/^tel:/i.test(l.href)) {
      const rings = digits(unescape(l.href.slice(4)).split(/[;,pxw]/i)[0]), shown = phonesIn(l.text), mail = l.text.match(EMAIL);
      if (shown.length === 1 && rings && digits(shown[0]) !== rings) add('phone_link', 'Your phone link rings another number', [`Your website shows ${shown[0]}, but pressing it rings ${pretty(rings)}.`, 'Callers on a phone could be going astray.'], { shows: shown[0], rings });
      else if (!shown.length && mail?.length === 1 && rings) add('email_rings', 'The email link on your website', ['The email address on your website rings a phone number instead of opening an email.'], { shows: mail[0], rings });
    } else if (/^mailto:/i.test(l.href)) {
      const to = unescape(l.href.slice(7).split('?')[0]).trim().toLowerCase(), shown = [...new Set((l.text.match(EMAIL) ?? []).map(x => x.toLowerCase()))];
      if (shown.length === 1 && /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(to) && !to.includes(',') && shown[0] !== to) add('email_link', 'Your email link goes somewhere else', [`Your website shows ${shown[0]}, but pressing it writes to ${to}.`], { shows: shown[0], writesTo: to });
    } else if (l.url && /^(wa\.me|api\.whatsapp\.com)$/i.test(l.url.hostname)) {
      const n = (l.url.hostname === 'wa.me' ? l.url.pathname.slice(1) : l.url.searchParams.get('phone') ?? '').replace(/[^\d]/g, '');
      if (/^07\d{9}$/.test(n)) add('whatsapp', 'Your WhatsApp button', ['The WhatsApp button is missing the UK code.', `The number should start with 44${n.slice(1, 4)}.`], { number: n });
    }
  }
  // A button that promises a booking and has no address at all. '#' is left alone: it may open a pop-up.
  const dead = [...visible(html).matchAll(/<a\b[^>]*\bhref\s*=\s*(?:""|'')[^>]*>([\s\S]*?)<\/a\s*>/gi)].map(m => decode(m[1].replace(/<[^>]+>/g, ' ')).replace(/\s+/g, ' ').trim()).find(t => t.length <= 40 && /\b(book|appointment)/i.test(t));
  if (dead) add('book_dead', 'Your booking button', [`The "${dead}" button on your website doesn't open anything.`], { button: dead });
  const text = words(html);
  const filler = LEFTOVER.map(re => text.match(re)?.[0]).find(Boolean);
  if (filler) add('placeholder', 'Leftover text on your website', [`It still has leftover template text on it: "${filler}".`], { says: filler });
  for (const l of all) {
    const host = l.url?.hostname.replace(/^(www|m|en-gb)\./i, '').toLowerCase(), name = SOCIAL[host];
    if (name && /^https?:$/.test(l.url.protocol) && !l.url.search && (l.url.pathname === '/' || l.url.pathname === '')) add('social', `Your ${name} button`, [`The ${name} button on your website opens ${name}'s own homepage, not your page.`], { opens: l.url.href });
    if (name && /^\/wix\/?$/i.test(l.url.pathname)) add('social', `Your ${name} button`, [`The ${name} button on your website opens Wix's page, not yours.`], { opens: l.url.href });
  }
  if (html.length < MAX_BYTES && /<\/head>/i.test(html) && !/<meta\b[^>]*name\s*=\s*["']?viewport/i.test(html)) add('phones', 'Your website on a phone', ["Your website isn't set up for phones.", 'It opens as a shrunken desktop page, so people have to zoom in to read it.'], { missing: 'viewport' });
  if (base.protocol === 'http:') add('padlock', 'The padlock on your website', ['Your website opens without the padlock.', 'Many browsers show "Not secure" next to your name.'], { opens: base.href });
  return found;
}

/** Trades people normally book by time slot. */
const BOOKABLE = /\b(MOTs?|garage|car servicing|dental|dentist|aesthetics?|clinic|salon|barbers?|physio\w*)\b/i;
/** True only when nothing on any page read, including its code, hints at booking online. Any doubt means no claim. */
export const noBooking = pages => pages.length > 1 && BOOKABLE.test(words(pages[0].html)) && !pages.some(p => /\bbook(?!s?hop|let|keep|mark|s\b)|appointment|schedul|calendly|fresha|pabau|treatwell/i.test(p.html.replace(/facebook/gi, '')));

/** One page, following safe redirects only. status 0 = couldn't be reached. */
export async function getPage(url, fetcher, wantBody = true) {
  let current = safeWebsite(url);
  try {
    for (let hop = 0; hop < 5 && current; hop += 1) {
      const res = await fetcher(current.href, { redirect: 'manual', signal: AbortSignal.timeout(TIMEOUT), headers: { 'User-Agent': AGENT, Accept: 'text/html,*/*;q=0.5', 'Accept-Language': 'en-GB' } });
      if (res.status >= 300 && res.status < 400) { await res.body?.cancel().catch(() => undefined); current = safeWebsite(new URL(res.headers.get('location') ?? '', current).href); continue; }
      if (!wantBody || !res.ok || !/html/i.test(res.headers.get('content-type') ?? '')) { await res.body?.cancel().catch(() => undefined); return { status: res.status, html: '', url: current.href }; }
      const reader = res.body.getReader(), parts = []; let size = 0;
      while (size < MAX_BYTES) { const { done, value } = await reader.read(); if (done) break; parts.push(value); size += value.length; }
      await reader.cancel().catch(() => undefined);
      const all = new Uint8Array(size); let at = 0; for (const p of parts) { all.set(p, at); at += p.length; }
      return { status: res.status, html: slim(new TextDecoder().decode(all)), url: current.href };
    }
  } catch { /* treated as unreachable */ }
  return { status: 0, html: '', url: null };
}
const bare = h => h.replace(/^www\./, '').toLowerCase();

/** Links on the site's own menu that lead to a page that isn't there. Asked twice, so a hiccup never counts. */
async function brokenLink(all, base, fetcher) {
  const seen = new Set(), own = [];
  for (const l of all) {
    if (!l.url || !/^https?:$/.test(l.url.protocol) || bare(l.url.hostname) !== bare(base.hostname) || !l.text || l.text.length > 40 || /cdn-cgi|\.(pdf|jpe?g|png|zip)$|logout|cart|add-to/i.test(l.url.href)) continue;
    l.url.hash = ''; if (seen.has(l.url.href) || l.url.pathname === '/') continue;
    seen.add(l.url.href); own.push(l); if (own.length >= 15) break;
  }
  const gone = s => s === 404 || s === 410;
  for (let i = 0; i < own.length; i += 5) {
    const got = await Promise.all(own.slice(i, i + 5).map(async l => ({ l, s: (await getPage(l.url.href, fetcher, false)).status })));
    for (const { l, s } of got) if (gone(s) && gone((await getPage(l.url.href, fetcher, false)).status)) {
      return { kind: 'broken_link', subject: 'A broken link on your website', lines: [`Your "${l.text}" link opens a page that isn't there.`, 'Visitors see an error instead.'], evidence: { link: l.text, opens: l.url.href } };
    }
  }
  return null;
}

/** Everything REV needs from the site, or null if it can't be read. */
export async function checkSite(website, fetcher = fetch, unread = () => undefined) {
  let home = await getPage(website, fetcher);
  if (home.status === 0 || home.status >= 500) home = await getPage(website, fetcher);
  if (home.status !== 200 || words(home.html).length < 200) { unread(home.status); return null; }
  const base = new URL(home.url), all = links(home.html, base), more = [], seen = new Set([base.href]);
  for (const re of [/contact/i, /privacy/i, /terms|legal/i, /about/i]) {
    const l = all.find(x => x.url && /^https?:$/.test(x.url.protocol) && bare(x.url.hostname) === bare(base.hostname) && re.test(`${x.url.pathname} ${x.text}`) && !seen.has(x.url.href.split('#')[0]));
    if (l) { const href = l.url.href.split('#')[0]; seen.add(href); more.push(href); }
  }
  const others = (await Promise.all(more.map(u => getPage(u, fetcher)))).filter(p => p.status === 200 && p.html);
  const found = findingsOnPage(home.html, home.url);
  const contact = others.find(p => /contact/i.test(p.url));
  // On other pages, only wrong links count: the rest would repeat the homepage.
  if (contact) for (const f of findingsOnPage(contact.html, contact.url)) if (['phone_link', 'email_rings', 'email_link', 'whatsapp'].includes(f.kind) && !found.some(x => x.kind === f.kind)) found.push(f);
  const order = ['phone_link', 'email_rings', 'email_link', 'whatsapp', 'book_dead', 'broken_link', 'placeholder', 'no_booking', 'social', 'phones', 'padlock'];
  if (!found.some(f => order.indexOf(f.kind) < 4)) { const b = await brokenLink(all, base, fetcher); if (b) found.push(b); }
  if (noBooking([home, ...others])) found.push({ kind: 'no_booking', subject: 'Booking online', lines: ["I couldn't find a way to book online, so it looks like customers have to ring or email."], evidence: { pages: 1 + others.length } });
  // http is only a fault if the padlocked address doesn't work either.
  if (found.some(f => f.kind === 'padlock') && (await getPage(`https://${base.host}/`, fetcher, false)).status === 200) found.splice(found.findIndex(f => f.kind === 'padlock'), 1);
  found.sort((a, b) => order.indexOf(a.kind) - order.indexOf(b.kind));
  const pages = [home, ...others];
  return { host: bare(base.hostname), finding: found[0] ?? null, text: pages.map(p => words(p.html)).join('\n'), emails: [...new Set(pages.flatMap(p => emailsFromHtml(p.html, base.hostname)))] };
}
