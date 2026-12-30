import type { ComposedEmail } from './composeEmail.ts';
import { escapeHtml } from './emailDesign.ts';
import { AUTO_REPLY, readBounce, type InboxMessage, type InboxReply, type MailBounce } from './graphMailSender.ts';
import { ADDRESS, buildMessage, fromBinary, parseFrom, parseHeaders, parseMessage, toBinary } from './mimeMessage.ts';

// Sends and reads mail for a business whose mailbox is with Titan or Yahoo: SMTP on 465 and IMAP on 993, both encrypted from
// the first byte. The password is only ever sent to the servers below, and never logged or put in an error.
// PRIVACY: the inbox and the spam folder are opened read-only. REV first sees only who each message is from; it opens a message only when
// the sender is one of the business's leads (or a colleague), or it is a "could not be delivered" notice.
// godaddy = Titan mailboxes bought from GoDaddy or 123 Reg, which are reached through GoDaddy's own servers.
// yahoo = Yahoo Mail, with an app password made in the person's Yahoo account (Yahoo refuses the normal one).
export type TitanServer = 'global' | 'eu' | 'godaddy' | 'yahoo';
export const TITAN_SERVERS: Record<TitanServer, { imap: string; smtp: string }> = {
  global: { imap: 'imap.titan.email', smtp: 'smtp.titan.email' },
  eu: { imap: 'imap0101.titan.email', smtp: 'smtp0101.titan.email' },
  godaddy: { imap: 'imap.secureserver.net', smtp: 'smtpout.secureserver.net' },
  yahoo: { imap: 'imap.mail.yahoo.com', smtp: 'smtp.mail.yahoo.com' },
};
export interface MailConnection { read(into: Uint8Array): Promise<number | null>; write(bytes: Uint8Array): Promise<number>; close(): void; }
export type Connect = (hostname: string, port: number) => Promise<MailConnection>;
export interface TitanMailbox { email: string; password: string; server: TitanServer; senderName?: string | null; }
export class MailLoginRefused extends Error { constructor() { super('Mailbox login refused'); this.name = 'MailLoginRefused'; } }

const WAIT_MS = 20000, MAX_LITERAL = 1048576, MAX_LINE = 1048576;
const CRLF = '\r\n';
const binary = (v: string) => toBinary(new TextEncoder().encode(v));

class Wire {
  private buffer = ''; private conn: MailConnection;
  constructor(conn: MailConnection) { this.conn = conn; }
  static async open(connect: Connect, host: string, port: number): Promise<Wire> {
    let late = false; const opening = connect(host, port);
    opening.then((c) => { if (late) c.close(); }, () => undefined);
    try { return new Wire(await limit(opening)); } catch (error) { late = true; throw error; }
  }
  private async fill() {
    const chunk = new Uint8Array(32768); const n = await limit(this.conn.read(chunk));
    if (n === null) throw new Error('Mail server closed the connection');
    this.buffer += toBinary(chunk.subarray(0, n));
  }
  async line(): Promise<string> {
    let from = 0;
    for (;;) {
      const at = this.buffer.indexOf('\n', from);
      if (at >= 0) { const out = this.buffer.slice(0, at).replace(/\r$/, ''); this.buffer = this.buffer.slice(at + 1); return out; }
      if (this.buffer.length > MAX_LINE) throw new Error('Mail server sent too much');
      from = this.buffer.length; await this.fill();
    }
  }
  async bytes(n: number): Promise<string> {
    if (n > MAX_LITERAL) throw new Error('Mail server sent too much');
    const have: string[] = [this.buffer]; let size = this.buffer.length; this.buffer = '';
    while (size < n) { await this.fill(); have.push(this.buffer); size += this.buffer.length; this.buffer = ''; }
    const all = have.join(''); this.buffer = all.slice(n); return all.slice(0, n);
  }
  async send(data: string) {
    const all = fromBinary(data);
    for (let at = 0; at < all.length;) { const n = await limit(this.conn.write(all.subarray(at, at + 65536))); if (!(n > 0)) throw new Error('Mail server closed the connection'); at += n; }
  }
  close() { try { this.conn.close(); } catch { /* already closed */ } }
}
async function limit<T>(work: Promise<T>): Promise<T> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  try { return await Promise.race([work, new Promise<never>((_ok, fail) => { timer = setTimeout(() => fail(new Error('Mail server took too long')), WAIT_MS); })]); }
  finally { clearTimeout(timer); }
}

export class SmtpSession {
  private wire: Wire;
  private constructor(wire: Wire) { this.wire = wire; }
  static async open(box: TitanMailbox, connect: Connect): Promise<SmtpSession> {
    const session = new SmtpSession(await Wire.open(connect, TITAN_SERVERS[box.server].smtp, 465));
    try {
      await session.expect(220);
      const hello = await session.command(`EHLO ${box.email.split('@')[1]}`, 250);
      const ways = (hello.match(/^250[ -]AUTH[ =](.*)$/im)?.[1] ?? 'PLAIN').toUpperCase().split(/\s+/);
      let answer: string;
      if (ways.includes('PLAIN')) answer = await session.raw(`AUTH PLAIN ${btoa(binary(`\0${box.email}\0${box.password}`))}`);
      else { await session.command('AUTH LOGIN', 334); await session.command(btoa(binary(box.email)), 334); answer = await session.raw(btoa(binary(box.password))); }
      if (/^(530|534|535)/.test(answer)) throw new MailLoginRefused();
      if (!answer.startsWith('235')) throw new Error('Mail server unavailable');
      return session;
    } catch (error) { session.close(); throw error; }
  }
  private async answer(): Promise<string> { const lines: string[] = []; for (;;) { const l = await this.wire.line(); lines.push(l); if (!/^\d{3}-/.test(l)) return lines.join('\n'); if (lines.length > 100) throw new Error('Mail server sent too much'); } }
  private async raw(line: string) { await this.wire.send(line + CRLF); return this.answer(); }
  private async expect(code: number) { const a = await this.answer(); if (!a.startsWith(String(code))) throw new Error(`Send refused (${/^\d{3}/.exec(a)?.[0] ?? 'no code'})`); return a; }
  private async command(line: string, code: number) { await this.wire.send(line + CRLF); return this.expect(code); }
  // Clears any half-finished email and shows whether the connection is still open.
  async ready(): Promise<boolean> { try { return (await this.raw('RSET')).startsWith('250'); } catch { return false; } }
  async send(from: string, to: string, message: string) {
    if (!ADDRESS.test(from) || !ADDRESS.test(to)) throw new Error('Invalid address');
    await this.command(`MAIL FROM:<${from}>`, 250);
    await this.command(`RCPT TO:<${to}>`, 250);
    await this.command('DATA', 354);
    await this.wire.send(message.replace(/\r?\n/g, CRLF).replace(/\r\n$/, '').replace(/^\./gm, '..') + `${CRLF}.${CRLF}`);
    await this.expect(250);
  }
  close() { this.wire.close(); }
}

interface Untagged { text: string; literals: string[]; }
const quoted = (v: string) => `"${v.replace(/[\\"]/g, '\\$&')}"`;
const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
const imapDay = (d: Date) => `${d.getUTCDate()}-${MONTHS[d.getUTCMonth()]}-${d.getUTCFullYear()}`;
function imapTime(text: string): number {
  const m = text.match(/INTERNALDATE "\s?(\d{1,2})-(\w{3})-(\d{4}) (\d{2}):(\d{2}):(\d{2}) ([+-])(\d{2})(\d{2})"/i); if (!m) return NaN;
  return Date.UTC(+m[3], MONTHS.findIndex((x) => x.toLowerCase() === m[2].toLowerCase()), +m[1], +m[4], +m[5], +m[6]) - (m[7] === '+' ? 1 : -1) * (+m[8] * 60 + +m[9]) * 60000;
}
export class ImapSession {
  private wire: Wire; private count = 0;
  private constructor(wire: Wire) { this.wire = wire; }
  static async open(box: TitanMailbox, connect: Connect): Promise<ImapSession> {
    const session = new ImapSession(await Wire.open(connect, TITAN_SERVERS[box.server].imap, 993));
    try {
      if (!/^\* OK/i.test(await session.wire.line())) throw new Error('Mail server unavailable');
      const plain = /^[\x20-\x7e]+$/.test(box.email + box.password);
      const { status } = await session.run(plain ? [`LOGIN ${quoted(box.email)} ${quoted(box.password)}`] : ['LOGIN ', binary(box.email), ' ', binary(box.password)]);
      if (/^NO/i.test(status) && !/\[(UNAVAILABLE|LIMIT|INUSE|SERVERBUG|CONTACTADMIN)\]/i.test(status)) throw new MailLoginRefused();
      if (!/^OK/i.test(status)) throw new Error('Mail server unavailable');
      return session;
    } catch (error) { session.close(); throw error; }
  }
  // Odd entries in `pieces` are sent as literals (exact bytes), once the server says it is ready for them.
  private async run(pieces: string[]): Promise<{ status: string; lines: Untagged[] }> {
    const tag = `R${++this.count}`, lines: Untagged[] = []; let out = `${tag} `;
    for (let i = 0; i < pieces.length; i++) {
      if (i % 2 === 0) { out += pieces[i]; continue; }
      await this.wire.send(`${out}{${pieces[i].length}}${CRLF}`); out = pieces[i];
      for (;;) { const l = await this.wire.line(); if (l.startsWith('+')) break; if (l.startsWith(`${tag} `)) return { status: l.slice(tag.length + 1), lines }; }
    }
    await this.wire.send(out + CRLF);
    for (;;) {
      let l = await this.wire.line(); const literals: string[] = []; let text = '';
      for (let size = l.match(/\{(\d+)\}$/); size; size = l.match(/\{(\d+)\}$/)) { text += l.slice(0, size.index); literals.push(await this.wire.bytes(Number(size[1]))); l = await this.wire.line(); }
      text += l;
      if (!literals.length && text.startsWith(`${tag} `)) return { status: text.slice(tag.length + 1), lines };
      if (text.startsWith('* ')) lines.push({ text: text.slice(2), literals });
    }
  }
  async command(...pieces: string[]): Promise<Untagged[]> {
    const { status, lines } = await this.run(pieces);
    if (!/^OK/i.test(status)) throw new Error('Mailbox unavailable');
    return lines;
  }
  async messagesSince(day: Date): Promise<{ uid: number; at: number; from: string | null }[]> {
    const found = await this.command(`UID SEARCH SINCE ${imapDay(day)}`);
    const uids = found.filter((l) => /^SEARCH\b/i.test(l.text)).flatMap((l) => l.text.split(/\s+/).slice(1).map(Number)).filter((n) => Number.isInteger(n) && n > 0).sort((a, b) => a - b).slice(0, 5000);
    const out: { uid: number; at: number; from: string | null }[] = [];
    for (let i = 0; i < uids.length; i += 500) {
      for (const l of await this.command(`UID FETCH ${uids.slice(i, i + 500).join(',')} (UID INTERNALDATE BODY.PEEK[HEADER.FIELDS (FROM)])`)) {
        const uid = Number(l.text.match(/\bUID (\d+)/i)?.[1]), at = imapTime(l.text);
        if (uid && Number.isFinite(at)) out.push({ uid, at, from: parseFrom(parseHeaders(l.literals[0] ?? '').get('from')).email });
      }
    }
    return out.sort((a, b) => a.at - b.at || a.uid - b.uid);
  }
  // The start of one message: enough for the words, without downloading large attachments. Doesn't mark it as read.
  async open(uid: number): Promise<string | null> { return (await this.command(`UID FETCH ${uid} (UID BODY.PEEK[]<0.300000>)`)).find((l) => l.literals.length)?.literals[0] ?? null; }
  // Every folder with its flags, such as \Sent or \Junk.
  private async folders(): Promise<{ flags: string; name: string }[]> {
    return (await this.command('LIST "" "*"')).flatMap((l) => {
      const m = l.text.match(/^LIST \(([^)]*)\) (?:"(?:[^"\\]|\\.)*"|NIL) (?:"((?:[^"\\]|\\.)*)"|(\S+))?$/i); const name = m?.[2]?.replace(/\\(.)/g, '$1') ?? m?.[3] ?? l.literals[0];
      return m && name ? [{ flags: m[1], name }] : [];
    });
  }
  // The spam folder, by its flag or else by its usual names. Null when the mailbox doesn't show one.
  async spamFolder(): Promise<string | null> {
    const all = await this.folders();
    return (all.find((f) => /\\Junk\b/i.test(f.flags)) ?? all.find((f) => /^(?:INBOX[./])?(?:spam|junk|junk e-?mail|bulk(?: mail)?)$/i.test(f.name)))?.name ?? null;
  }
  // Opens a folder without being able to change it. Gives its id, which goes with each message number.
  async examine(folder: string): Promise<string> {
    return (await this.command(`EXAMINE ${folder === 'INBOX' ? folder : quoted(folder)}`)).map((l) => l.text.match(/UIDVALIDITY (\d+)/i)?.[1]).find(Boolean) ?? '0';
  }
  async saveToSent(message: string) {
    const folder = (await this.folders()).find((f) => /\\Sent\b/i.test(f.flags))?.name ?? 'Sent';
    await this.command(`APPEND ${quoted(folder)} (\\Seen) `, message);
  }
  close() { this.wire.close(); }
}

// Yahoo Japan is a different company with its own servers.
export const isYahooAddress = (email: string) => /@(yahoo\.(?!co\.jp$)[a-z]{2,3}(\.[a-z]{2})?|ymail\.com|rocketmail\.com)$/i.test(email);
export type TitanCheck = 'ok' | 'read_refused' | 'read_unreachable' | 'send_refused' | 'send_unreachable';
// Which Titan servers hold this mailbox, checked by signing in to both reading and sending. Nothing is read or sent.
// report says how each server answered, never the address or password, so a failed connection can be explained.
export async function findTitanServer(email: string, password: string, connect: Connect, report: (server: TitanServer, result: TitanCheck) => void = () => undefined): Promise<TitanServer> {
  let refused = false;
  // A Yahoo password is only ever shown to Yahoo, and every other password never is.
  const servers: readonly TitanServer[] = isYahooAddress(email) ? ['yahoo'] : ['global', 'eu', 'godaddy'];
  for (const server of servers) {
    let step: 'read' | 'send' = 'read';
    try {
      (await ImapSession.open({ email, password, server }, connect)).close();
      step = 'send';
      (await SmtpSession.open({ email, password, server }, connect)).close();
      report(server, 'ok');
      return server;
    } catch (error) { const no = error instanceof MailLoginRefused; if (no) refused = true; report(server, `${step}_${no ? 'refused' : 'unreachable'}`); }
  }
  throw refused ? new MailLoginRefused() : new Error('Mail server unavailable');
}

const BOUNCE_SENDER = /^(mailer-daemon|postmaster|mail-daemon|microsoftexchange\w*)@/i;
const MAX_OPENED = 200, OVERLAP_MS = 120000;
interface Scan { since: number; messages: InboxMessage[]; bounces: MailBounce[]; checkedAt: string; }

// One business's mailbox for one run. Signs in for sending straight away, so a wrong password never uses up an email.
export async function openTitanSender(box: TitanMailbox, connect: Connect, matchSenders: (emails: string[]) => Promise<string[]>, report: (spam: 'checked' | 'not_found') => void = () => undefined) {
  if (!ADDRESS.test(box.email)) throw new Error('Invalid address');
  let smtp = await SmtpSession.open(box, connect), imap: ImapSession | null = null, scan: Scan | null = null;
  const reading = async () => imap ??= await ImapSession.open(box, connect);
  const newId = () => `<${crypto.randomUUID()}@${box.email.split('@')[1]}>`;

  const deliver = async (to: string, messageId: string, message: string) => {
    // A connection that went quiet is reopened before the email starts, never after, so nobody gets it twice.
    if (!await smtp.ready()) { smtp.close(); smtp = await SmtpSession.open(box, connect); }
    await smtp.send(box.email, to, message);
    // Keep a copy in Sent, so the team can see it. The email has gone, so a problem here must not count as a failure.
    try { await (await reading()).saveToSent(message); } catch { imap?.close(); imap = null; }
    return { messageId };
  };

  const look = async (since: string): Promise<Scan> => {
    const start = Date.parse(since); if (!Number.isFinite(start)) throw new Error('Invalid time');
    if (scan && scan.since <= start) return scan;
    const now = Date.now(); const session = await reading();
    // A lead's answer or a delivery failure can land in spam, so look there too. If that folder can't be read, the whole
    // check fails and nothing is sent this run, so an answer is never missed.
    const spam = await session.spamFolder(), fresh: { uid: number; at: number; from: string | null; folder: string; validity: string }[] = [];
    for (const folder of spam ? ['INBOX', spam] : ['INBOX']) {
      const validity = await session.examine(folder);
      // Mail servers search by whole day in their own time zone, so ask for a day more and then keep the exact time.
      for (const m of await session.messagesSince(new Date(start - 86400000))) if (m.at >= start - (start % 1000) && m.from) fresh.push({ ...m, folder, validity });
    }
    report(spam ? 'checked' : 'not_found');
    fresh.sort((a, b) => a.at - b.at);
    const known = new Set((fresh.length ? await matchSenders([...new Set(fresh.map((m) => m.from!))]) : []).map((e) => e.toLowerCase()));
    const wanted = fresh.filter((m) => known.has(m.from!) || BOUNCE_SENDER.test(m.from!));
    const messages: InboxMessage[] = [], bounces: MailBounce[] = [];
    // One folder at a time, the spam folder first because it is already open.
    let open = spam ?? 'INBOX';
    for (const m of wanted.slice(0, MAX_OPENED).sort((a, b) => Number(a.folder === 'INBOX') - Number(b.folder === 'INBOX'))) {
      if (m.folder !== open) { await session.examine(m.folder); open = m.folder; }
      const raw = await session.open(m.uid); if (!raw) continue;
      const mail = parseMessage(raw), receivedAt = new Date(m.at).toISOString();
      const bounce = readBounce(mail.subject, mail.report, receivedAt);
      if (bounce) { bounces.push(bounce); continue; }
      if (!known.has(m.from!) || mail.automatic || AUTO_REPLY.test(mail.subject)) continue;
      messages.push({ id: mail.messageId ?? `uid:${m.validity}:${m.uid}`, email: m.from!, name: mail.fromName, subject: mail.subject || null, body: mail.body, receivedAt });
    }
    messages.sort((a, b) => a.receivedAt.localeCompare(b.receivedAt));
    // More than we open in one go: carry on from the last one next time. The small overlap catches a message that was
    // still arriving; the database ignores one it already has.
    const done = wanted.length > MAX_OPENED ? wanted[MAX_OPENED - 1].at : now - OVERLAP_MS;
    return scan = { since: start, messages, bounces, checkedAt: new Date(Math.max(done, start)).toISOString() };
  };

  return {
    send: async (email: ComposedEmail) => {
      const messageId = newId();
      return deliver(email.to, messageId, buildMessage({ from: box.email, fromName: box.senderName, to: email.to, subject: email.subject, text: email.text, html: email.html, messageId, attachments: email.attachments,
        headers: { 'List-Unsubscribe': `<${email.oneClickUrl}>`, 'List-Unsubscribe-Post': 'List-Unsubscribe=One-Click' } }));
    },
    // Answers a lead in the same conversation. signature is ready-made HTML from signatureHtml().
    reply: async (to: { email: string; subject: string | null; messageId: string }, body: string, signature = '', signatureText = '') => {
      const messageId = newId(), subject = (to.subject ?? '').trim();
      return deliver(to.email, messageId, buildMessage({ from: box.email, fromName: box.senderName, to: to.email, subject: /^re\s*:/i.test(subject) ? subject : `Re: ${subject}`.trim(), text: body + (signatureText.trim() ? `\n\n${signatureText.trim()}` : ''),
        html: escapeHtml(body).replace(/\n/g, '<br>') + signature, messageId, headers: /^<[^\s<>]+>$/.test(to.messageId) ? { 'In-Reply-To': to.messageId, References: to.messageId } : {} }));
    },
    readInbox: async (since: string) => { const s = await look(since); return { messages: s.messages, bounces: s.bounces, checkedAt: s.checkedAt }; },
    readReplies: async (since: string): Promise<{ replies: InboxReply[]; checkedAt: string }> => { const s = await look(since); return { replies: s.messages.map((m) => ({ email: m.email, receivedAt: m.receivedAt })), checkedAt: s.checkedAt }; },
    close: () => { smtp.close(); imap?.close(); },
  };
}
