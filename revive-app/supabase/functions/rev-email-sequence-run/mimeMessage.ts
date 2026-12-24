// Builds and reads email messages (MIME) for mailboxes reached over SMTP and IMAP. No network here.
// Raw messages are handled as "byte strings": one character per byte.
export interface OutgoingMessage {
  from: string; fromName?: string | null; to: string; subject: string; text: string; html: string; messageId: string; date?: Date;
  headers?: Record<string, string>; attachments?: { name: string; contentType: string; contentBytes: string }[];
}
export interface ParsedMessage { from: string | null; fromName: string | null; subject: string; messageId: string | null; automatic: boolean; body: string; report: string; }

export const ADDRESS = /^[^@\s<>"(),;:\\]+@[^@\s<>"(),;:\\]+\.[^@\s<>"(),;:\\]+$/;
const utf8 = (v: string) => new TextEncoder().encode(v);
export const toBinary = (bytes: Uint8Array) => { let s = ''; for (let i = 0; i < bytes.length; i += 0x8000) s += String.fromCharCode(...bytes.subarray(i, i + 0x8000)); return s; };
export const fromBinary = (v: string) => { const out = new Uint8Array(v.length); for (let i = 0; i < v.length; i++) out[i] = v.charCodeAt(i) & 255; return out; };
const oneLine = (v: string) => v.replace(/[\r\n\0]+/g, ' ').trim();

// Plain words stay readable; anything else is sent as encoded words of at most 45 bytes (RFC 2047).
export function encodeWords(value: string): string {
  const v = oneLine(value);
  if (/^[\x20-\x7e]*$/.test(v) && !v.includes('=?') && v.length <= 200) return v;
  const words: string[] = []; let chunk = '';
  for (const ch of v) { if (utf8(chunk + ch).length > 45) { words.push(chunk); chunk = ''; } chunk += ch; }
  if (chunk) words.push(chunk);
  return words.map((w) => `=?UTF-8?B?${btoa(toBinary(utf8(w)))}?=`).join('\r\n ');
}
const displayName = (name: string) => { const v = oneLine(name); return !v ? '' : /^[\x20-\x7e]*$/.test(v) ? `"${v.replace(/[\\"]/g, '\\$&')}" ` : `${encodeWords(v)} `; };

function quotedPrintable(value: string): string {
  return value.replace(/\r\n?/g, '\n').split('\n').map((line) => {
    const bytes = utf8(line); const out: string[] = []; let row = '';
    bytes.forEach((b, i) => {
      const plain = (b >= 33 && b <= 126 && b !== 61) || ((b === 32 || b === 9) && i < bytes.length - 1);
      const token = plain ? String.fromCharCode(b) : `=${b.toString(16).toUpperCase().padStart(2, '0')}`;
      if (row.length + token.length > 75) { out.push(row + '='); row = ''; }
      row += token;
    });
    out.push(row); return out.join('\r\n');
  }).join('\r\n');
}

export function buildMessage(m: OutgoingMessage): string {
  if (!ADDRESS.test(m.from) || !ADDRESS.test(m.to)) throw new Error('Invalid address');
  if (!/^<[^\s<>]+>$/.test(m.messageId)) throw new Error('Invalid message id');
  const id = crypto.randomUUID().replace(/-/g, '');
  const part = (type: string, content: string) => `Content-Type: ${type}; charset=utf-8\r\nContent-Transfer-Encoding: quoted-printable\r\n\r\n${quotedPrintable(content)}`;
  const alt = `rev_alt_${id}`, mix = `rev_mix_${id}`;
  const body = `Content-Type: multipart/alternative; boundary="${alt}"\r\n\r\n--${alt}\r\n${part('text/plain', m.text)}\r\n--${alt}\r\n${part('text/html', m.html)}\r\n--${alt}--\r\n`;
  const files = (m.attachments ?? []).map((a) => {
    const name = oneLine(a.name), ascii = name.replace(/[^\x20-\x7e]|["\\]/g, '_');
    const extended = ascii === name ? '' : `;\r\n filename*=UTF-8''${encodeURIComponent(name).replace(/['()*]/g, (c) => `%${c.charCodeAt(0).toString(16).toUpperCase()}`)}`;
    if (!/^[\w.+-]+\/[\w.+-]+$/.test(a.contentType)) throw new Error('Invalid attachment');
    return `--${mix}\r\nContent-Type: ${a.contentType}\r\nContent-Transfer-Encoding: base64\r\nContent-Disposition: attachment; filename="${ascii}"${extended}\r\n\r\n${a.contentBytes.replace(/\s+/g, '').replace(/.{76}(?=.)/g, '$&\r\n')}\r\n`;
  });
  const extra = Object.entries(m.headers ?? {}).map(([k, v]) => `${k}: ${oneLine(v)}\r\n`).join('');
  return `From: ${displayName(m.fromName ?? '')}<${m.from}>\r\nTo: <${m.to}>\r\nSubject: ${encodeWords(m.subject)}\r\nDate: ${(m.date ?? new Date()).toUTCString().replace('GMT', '+0000')}\r\nMessage-ID: ${m.messageId}\r\n${extra}MIME-Version: 1.0\r\n`
    + (files.length ? `Content-Type: multipart/mixed; boundary="${mix}"\r\n\r\n--${mix}\r\n${body}${files.join('')}--${mix}--\r\n` : body);
}

const decodeBytes = (bytes: Uint8Array, charset: string) => { try { return new TextDecoder(charset || 'utf-8').decode(bytes); } catch { return new TextDecoder('utf-8').decode(bytes); } };
const fromQuoted = (v: string) => v.replace(/=[ \t]*\r?\n/g, '').replace(/=([0-9a-f]{2})/gi, (_m, h) => String.fromCharCode(parseInt(h, 16)));
// The end of a message may be cut off, so keep only whole groups of four.
const fromBase64 = (v: string) => { const clean = v.replace(/[^a-z0-9+/]/gi, ''); try { return atob(clean.slice(0, clean.length - (clean.length % 4 === 1 ? 1 : 0))); } catch { return ''; } };

export function decodeWords(value: string): string {
  const joined = value.replace(/(=\?[^?\s]+\?[bq]\?[^?]*\?=)\s+(?==\?[^?\s]+\?[bq]\?)/gi, '$1');
  if (!/=\?/.test(joined)) return decodeBytes(fromBinary(joined), 'utf-8');
  // Neighbouring words in the same character set are decoded together, since a letter can be split across them.
  return joined.replace(/(?:=\?[^?\s]+\?[bq]\?[^?]*\?=)+/gi, (run) => {
    let out = '', bytes = '', set = '';
    for (const [, charset, kind, data] of run.matchAll(/=\?([^?\s]+)\?([bq])\?([^?]*)\?=/gi)) {
      const cs = charset.split('*')[0].toLowerCase();
      if (cs !== set) { out += decodeBytes(fromBinary(bytes), set); bytes = ''; set = cs; }
      bytes += kind.toLowerCase() === 'b' ? fromBase64(data) : fromQuoted(data.replace(/_/g, ' '));
    }
    return out + decodeBytes(fromBinary(bytes), set);
  });
}

export function parseHeaders(raw: string): Map<string, string> {
  const out = new Map<string, string>();
  for (const line of raw.replace(/\r?\n[ \t]+/g, ' ').split(/\r?\n/)) {
    const at = line.indexOf(':'); if (at < 1) continue;
    const key = line.slice(0, at).trim().toLowerCase(); if (!out.has(key)) out.set(key, line.slice(at + 1).trim());
  }
  return out;
}
export function parseFrom(value: string | undefined): { email: string | null; name: string | null } {
  const v = value ?? '';
  const angle = v.match(/<\s*([^<>\s]+)\s*>[^<>]*$/);
  const email = (angle ? angle[1] : v.replace(/\([^)]*\)/g, '').trim()).toLowerCase();
  const name = angle ? decodeWords(v.slice(0, angle.index).trim().replace(/^"(.*)"$/s, '$1').replace(/\\(.)/g, '$1')).trim() : '';
  return { email: ADDRESS.test(email) ? email : null, name: name.slice(0, 200) || null };
}
const param = (value: string, key: string) => { const m = value.match(new RegExp(`;\\s*${key}\\s*=\\s*(?:"([^"]*)"|([^;\\s]+))`, 'i')); return m ? m[1] ?? m[2] : ''; };

interface Parts { plain: string[]; html: string[]; status: string[]; }
function collect(raw: string, parts: Parts, depth: number): Map<string, string> {
  const gap = raw.match(/^\r?\n|\r?\n\r?\n/);
  const headers = parseHeaders(gap ? raw.slice(0, gap.index) : raw), content = gap ? raw.slice(gap.index! + gap[0].length) : '';
  const type = headers.get('content-type') ?? 'text/plain', kind = type.split(';')[0].trim().toLowerCase();
  if (kind.startsWith('multipart/')) {
    const boundary = param(type, 'boundary');
    if (boundary && depth < 8) {
      const pieces = `\n${content}`.split(`\n--${boundary}`);
      for (const piece of pieces.slice(1)) { if (piece.startsWith('--')) break; collect(piece.replace(/^[ \t]*\r?\n/, ''), parts, depth + 1); }
    }
    return headers;
  }
  if (/^\s*attachment/i.test(headers.get('content-disposition') ?? '') || !['text/plain', 'text/html', 'message/delivery-status'].includes(kind)) return headers;
  const how = (headers.get('content-transfer-encoding') ?? '').trim().toLowerCase();
  const text = decodeBytes(fromBinary(how === 'base64' ? fromBase64(content) : how === 'quoted-printable' ? fromQuoted(content) : content), param(type, 'charset').toLowerCase()).replace(/\r\n?/g, '\n');
  (kind === 'text/plain' ? parts.plain : kind === 'text/html' ? parts.html : parts.status).push(text);
  return headers;
}

const ENTITIES: Record<string, string> = { amp: '&', lt: '<', gt: '>', quot: '"', apos: "'", nbsp: ' ', rsquo: '’', lsquo: '‘', rdquo: '”', ldquo: '“', ndash: '–', mdash: '—', hellip: '…', pound: '£', euro: '€' };
function dropQuotes(html: string): string {
  let out = '', depth = 0, last = 0;
  for (const m of html.matchAll(/<(\/?)blockquote\b[^>]*>/gi)) {
    if (depth === 0) out += html.slice(last, m.index);
    depth = m[1] ? Math.max(0, depth - 1) : depth + 1; last = m.index! + m[0].length;
  }
  return depth === 0 ? out + html.slice(last) : out;
}
export function htmlToText(html: string): string {
  const own = html.search(/<[^>]+(id="?(x_)?(divRplyFwdMsg|appendonsend|OLK_SRC_BODY_SECTION)|class="?(gmail_quote|moz-cite-prefix|yahoo_quoted))/i);
  const kept = own > 0 && strip(html.slice(0, own)) ? html.slice(0, own) : html;
  return strip(dropQuotes(kept));
}
const strip = (html: string) => html.replace(/<!--[\s\S]*?-->/g, '').replace(/<(style|script|head|title)\b[\s\S]*?<\/\1>/gi, '').replace(/\s+/g, ' ').replace(/<br\b[^>]*>|<\/(p|div|tr|li|h[1-6]|table)>/gi, '\n').replace(/<[^>]*>/g, '')
  .replace(/&(#x[0-9a-f]+|#\d+|[a-z]+);/gi, (all, e: string) => { if (e[0] !== '#') return ENTITIES[e.toLowerCase()] ?? all; const n = /^#x/i.test(e) ? parseInt(e.slice(2), 16) : Number(e.slice(1)); return n > 0 && n <= 0x10ffff ? String.fromCodePoint(n) : ''; })
  .replace(/[ \t\u00a0]*\n[ \t\u00a0]*/g, '\n').replace(/\n{3,}/g, '\n\n').trim();

// Just the new part of a reply. The email it answers is cut off, because our own emails contain the words "no thanks".
export function newPart(text: string): string {
  let t = text.split('\n').filter((l) => !/^\s*>/.test(l)).join('\n');
  for (const marker of [/^[ \t]*-{2,}\s*(original message|forwarded message)/im, /^[ \t]*_{8,}[ \t]*$/m, /^[ \t]*\*?from:\*?[ \t].*\n(?:.*\n){0,2}?[ \t]*\*?(sent|date|to|subject):/im, /^[ \t]*on [^\n]{4,200}(\n[^\n]{0,200})?wrote:[ \t]*$/im]) {
    const at = t.search(marker); if (at < 0) continue;
    // Answer written underneath: drop only the marker line.
    t = t.slice(0, at).trim() ? t.slice(0, at) : t.slice(at).replace(marker, '');
  }
  const footer = t.search(/don['’]t want these emails\?/i);
  if (footer >= 0) t = t.slice(0, footer);
  return t.replace(/\n{3,}/g, '\n\n').trim();
}

export function parseMessage(raw: string): ParsedMessage {
  const parts: Parts = { plain: [], html: [], status: [] };
  const headers = collect(raw, parts, 0);
  const from = parseFrom(headers.get('from'));
  const text = parts.plain.join('\n').trim() || htmlToText(parts.html.join('\n'));
  const id = headers.get('message-id') ?? '', auto = (headers.get('auto-submitted') ?? 'no').toLowerCase();
  return { from: from.email, fromName: from.name, subject: decodeWords(headers.get('subject') ?? '').replace(/\s+/g, ' ').trim().slice(0, 500), messageId: /^<[^\s<>]{1,380}>$/.test(id) ? id : null,
    automatic: !auto.startsWith('no'), body: newPart(text).slice(0, 20000), report: [text, ...parts.status].join('\n').slice(0, 20000) };
}
