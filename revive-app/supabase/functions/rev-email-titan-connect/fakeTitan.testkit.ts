// Tests only: never imported by a function.
import { TITAN_SERVERS, type Connect, type TitanServer } from '../rev-email-sequence-run/titanMailSender.ts';

// A made-up Titan: speaks just enough SMTP and IMAP to test against. Every name and message here is invented.
export interface Mail { uid: number; at: string; raw: string; }
export function fakeTitan(o: { password?: string; home?: TitanServer; mails?: Mail[]; spam?: Mail[]; spamName?: string; spamBroken?: boolean; dropAfter?: number; hangUpSmtp?: boolean; chunk?: number; down?: boolean; noSent?: boolean; email?: string } = {}) {
  const log: string[] = [], sent: string[] = [], copies: string[] = [], hosts: string[] = [];
  const home = TITAN_SERVERS[o.home ?? 'global'], password = o.password ?? 'p"a\\ss';
  const connect: Connect = async (host, port) => {
    hosts.push(`${host}:${port}`);
    if (o.down) throw new Error('down');
    let out = '', ended = false, wake: (() => void) | null = null, buffer = '', stage = 'line', dataText = '', literal = 0, held = '', box: Mail[] = [];
    const say = (v: string) => { out += v; wake?.(); };
    const mine = host === home.imap || host === home.smtp;
    const smtp = (l: string) => {
      if (stage === 'data') { if (l === '.') { stage = 'line'; sent.push(dataText); dataText = ''; say('250 2.0.0 queued\r\n'); if (o.hangUpSmtp) { ended = true; wake?.(); } } else dataText += (l.startsWith('.') ? l.slice(1) : l) + '\r\n'; return; }
      log.push(`S ${l.startsWith('AUTH') ? 'AUTH' : l}`);
      if (/^EHLO/.test(l)) say('250-hello\r\n250-SIZE 100\r\n250 AUTH PLAIN LOGIN\r\n');
      else if (/^AUTH PLAIN/.test(l)) say(mine && Buffer.from(l.slice(11), 'base64').toString() === `\0${o.email ?? 'hello@family.example'}\0${password}` ? '235 ok\r\n' : '535 5.7.8 authentication failed\r\n');
      else if (/^RCPT TO:<refused@/.test(l)) say('550 5.1.1 no\r\n');
      else if (l === 'DATA') { stage = 'data'; say('354 go\r\n'); }
      else say('250 ok\r\n');
    };
    const imap = (l: string, lit = '') => {
      const [tag, ...rest] = l.split(' '), cmd = rest.join(' ');
      log.push(`I ${cmd.startsWith('LOGIN') ? 'LOGIN' : cmd}`);
      if (cmd.startsWith('LOGIN')) { const pass = cmd.match(/^LOGIN "[^"]*" "(.*)"$/)?.[1].replace(/\\(.)/g, '$1') ?? cmd.replace(/^LOGIN \S+ /, ''); return say(mine && Buffer.from(pass, 'latin1').toString() === password ? `${tag} OK in\r\n` : `${tag} NO [AUTHENTICATIONFAILED] no\r\n`); }
      if (cmd.startsWith('EXAMINE')) {
        const isSpam = cmd !== 'EXAMINE INBOX'; if (isSpam && o.spamBroken) return say(`${tag} NO not now\r\n`);
        box = (isSpam ? o.spam : o.mails) ?? []; return say(`* 3 EXISTS\r\n* OK [UIDVALIDITY 77] ok\r\n${tag} OK [READ-ONLY] done\r\n`);
      }
      if (cmd.startsWith('UID SEARCH')) return say(`* SEARCH ${box.map((m) => m.uid).join(' ')}\r\n${tag} OK done\r\n`);
      if (cmd.startsWith('UID FETCH')) {
        const uids = cmd.split(' ')[2].split(',').map(Number);
        for (const m of box.filter((x) => uids.includes(x.uid))) {
          const part = cmd.includes('HEADER.FIELDS') ? (m.raw.match(/^From:.*(\r\n[ \t].*)*/im)?.[0] ?? '') + '\r\n\r\n' : m.raw;
          say(`* ${m.uid} FETCH (UID ${m.uid} INTERNALDATE "${m.at}" BODY[X] {${part.length}}\r\n${part})\r\n`);
        }
        return say(`${tag} OK done\r\n`);
      }
      if (cmd.startsWith('LIST')) return say(o.noSent ? `${tag} NO nope\r\n` : `* LIST (\\HasNoChildren) "/" INBOX\r\n* LIST (\\HasNoChildren \\Sent) "/" "Sent Items"\r\n${o.spam ? `* LIST (\\HasNoChildren${o.spamName ? '' : ' \\Junk'}) "/" "${o.spamName ?? 'Bulk Mail'}"\r\n` : ''}${tag} OK done\r\n`);
      if (cmd.startsWith('APPEND')) { copies.push(lit); return say(`${tag} OK done\r\n`); }
      say(`${tag} BAD\r\n`);
    };
    const take = () => {
      for (;;) {
        if (literal) { if (buffer.length < literal) return; const lit = buffer.slice(0, literal); buffer = buffer.slice(literal); literal = 0; if (held.includes('APPEND')) { const end = buffer.indexOf('\r\n'); if (end < 0) { buffer = lit + buffer; literal = lit.length; return; } buffer = buffer.slice(end + 2); imap(held, lit); held = ''; } else held += lit; continue; }
        const at = buffer.indexOf('\r\n'); if (at < 0) return;
        const l = held + buffer.slice(0, at); buffer = buffer.slice(at + 2); held = '';
        if (port === 465) { smtp(l); continue; }
        const lit = l.match(/\{(\d+)\}$/); if (lit) { held = l.slice(0, lit.index); literal = Number(lit[1]); say('+ go\r\n'); continue; }
        imap(l);
      }
    };
    say(port === 465 ? '220 ready\r\n' : '* OK ready\r\n');
    return {
      async read(into) { while (!out) { if (ended) return null; await new Promise<void>((r) => { wake = r; }); } const n = Math.min(out.length, into.length, o.chunk ?? 1e9); for (let i = 0; i < n; i++) into[i] = out.charCodeAt(i) & 255; out = out.slice(n); return n; },
      async write(bytes) { if (ended) throw new Error('closed'); buffer += Buffer.from(bytes).toString('latin1'); take(); return bytes.length; },
      close() { ended = true; wake?.(); },
    };
  };
  return { connect, log, sent, copies, hosts };
}
const latin = (v: string) => Buffer.from(v, 'utf8').toString('latin1');
export const inbox = (over: Partial<Mail> & { from: string; subject?: string; body?: string; extra?: string }): Mail => ({ uid: over.uid ?? 1, at: over.at ?? '24-Dec-2026 12:00:00 +0000', raw: latin(`From: ${over.from}\r\nSubject: ${over.subject ?? 'Re: hello'}\r\nMessage-ID: <m${over.uid ?? 1}@x.example>\r\n${over.extra ?? ''}Content-Type: text/plain; charset=utf-8\r\n\r\n${over.body ?? 'Yes please'}\r\n`) });
