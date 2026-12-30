import { test } from 'node:test';
import assert from 'node:assert/strict';
import { handleTitan, saveTitan, type TitanInput } from './connectBoundary.ts';
import { SequenceRefusal } from '../_shared/emailSequenceBoundary.ts';
import { composeEmail } from '../rev-email-sequence-run/composeEmail.ts';
import { buildMessage, newPart, parseMessage } from '../rev-email-sequence-run/mimeMessage.ts';
import { MailLoginRefused, findTitanServer, isYahooAddress, openTitanSender } from '../rev-email-sequence-run/titanMailSender.ts';
import { fakeTitan, inbox } from './fakeTitan.testkit.ts';
import { titanMailbox } from '../rev-email-sequence-run/titanConnection.ts';
const box = { email: 'hello@family.example', password: 'p"a\\ss', server: 'global' as const, senderName: 'Family Légacy' };
const claim = { send_id: 's', workspace_id: 'w', enrolment_id: 'e', to: 'info@oakcare.example', subject: 'A free health day for Oak – £0', body: 'Hi there,\n\n.A dot first.\nThanks', contact_name: null, company: 'Oak', sender_name: 'Family Legacy', business_address: '1 Test St', unsubscribe_token: 'tok' };
const composed = composeEmail(claim, { page: 'https://rev.example/', oneClick: 'https://x.example/u' });

test('sends one email with text, one-click unsubscribe and the sender name, and keeps a copy in Sent', async () => {
  const t = fakeTitan({ chunk: 7 }); const s = await openTitanSender(box, t.connect, async () => []);
  const r = await s.send({ ...composed, attachments: [{ name: 'Café "plan".pdf', contentType: 'application/pdf', contentBytes: 'JVBERi0xLjQ=' }] });
  assert.deepEqual(t.hosts, ['smtp.titan.email:465', 'imap.titan.email:993']);
  assert.ok(t.log.includes('S MAIL FROM:<hello@family.example>') && t.log.includes('S RCPT TO:<info@oakcare.example>'));
  assert.equal(t.sent.length, 1);
  const raw = t.sent[0];
  assert.match(raw, /^From: =\?UTF-8\?B\?[^?]+\?= <hello@family\.example>\r\n/);
  assert.match(raw, /\r\nList-Unsubscribe: <https:\/\/x\.example\/u\?t=tok>\r\nList-Unsubscribe-Post: List-Unsubscribe=One-Click\r\n/);
  assert.ok(raw.includes(`Message-ID: ${r.messageId}`)); assert.match(raw, /filename\*=UTF-8''Caf%C3%A9/);
  assert.ok(raw.split('\r\n').every((l) => l.length <= 998 && /^[\x20-\x7e\t]*$/.test(l)));
  const back = parseMessage(raw);
  assert.equal(back.subject, claim.subject); assert.equal(back.fromName, 'Family Légacy'); assert.equal(back.body, claim.body + '\n\n--\nFamily Legacy\n1 Test St');
  assert.equal(t.copies.length, 1); assert.ok(t.log.some((l) => l.startsWith('I APPEND "Sent Items" (\\Seen)')));
  s.close();
});

test('a Sent copy that fails does not fail the email, and a refused address does', async () => {
  const t = fakeTitan({ noSent: true }); const s = await openTitanSender(box, t.connect, async () => []);
  await s.send(composed); assert.equal(t.sent.length, 1);
  await assert.rejects(s.send({ ...composed, to: 'refused@oakcare.example' }), /Send refused \(550\)/);
  await s.send(composed); assert.equal(t.sent.length, 2, 'the next email still goes');
  await assert.rejects(s.send({ ...composed, to: 'a@b.example>\r\nRCPT TO:<x@y.example' }), /Invalid address/);
});

test('a connection the server closed is reopened before the next email, never sending one twice', async () => {
  const t = fakeTitan({ hangUpSmtp: true }); const s = await openTitanSender(box, t.connect, async () => []);
  await s.send(composed); await s.send({ ...composed, to: 'b@oakcare.example' });
  assert.equal(t.sent.length, 2); assert.equal(t.hosts.filter((h) => h.startsWith('smtp')).length, 2);
});

test('privacy: only leads and delivery failures are opened, everyone else is seen by address alone', async () => {
  const mails = [
    inbox({ uid: 1, from: '"Oak, Care" <Info@OakCare.example>', body: "No thanks\r\n\r\nOn Thu, 24 Dec 2026 at 09:00, Family <hello@family.example> wrote:\r\n> Don't want these emails? Reply \"no thanks\"" }),
    inbox({ uid: 2, from: 'someone.private@mail.example', subject: 'Something very private', body: 'Please help' }),
    inbox({ uid: 3, from: 'MAILER-DAEMON@titan.email', subject: 'Undelivered Mail Returned to Sender', body: '<gone@elm.example>: host mx said: 550 5.1.1 user unknown' }),
    inbox({ uid: 4, from: 'info@oakcare.example', subject: 'Automatic reply: hello' }),
    inbox({ uid: 5, from: 'info@oakcare.example', subject: 'Away', extra: 'Auto-Submitted: auto-replied\r\n' }),
    inbox({ uid: 6, from: 'info@oakcare.example', at: '24-Dec-2026 08:00:00 +0000' }),
  ];
  const t = fakeTitan({ mails }); const asked: string[][] = [];
  const s = await openTitanSender(box, t.connect, async (emails) => { asked.push(emails); return ['info@oakcare.example']; });
  const found = await s.readInbox('2026-12-24T09:00:00.000Z');
  assert.deepEqual(found.messages, [{ id: '<m1@x.example>', email: 'info@oakcare.example', name: 'Oak, Care', subject: 'Re: hello', body: 'No thanks', receivedAt: '2026-12-24T12:00:00.000Z' }]);
  assert.deepEqual(found.bounces, [{ emails: ['gone@elm.example'], permanent: true, receivedAt: '2026-12-24T12:00:00.000Z' }]);
  assert.deepEqual(asked, [['info@oakcare.example', 'someone.private@mail.example', 'mailer-daemon@titan.email']]);
  const opened = t.log.filter((l) => l.includes('BODY.PEEK[]')).map((l) => Number(l.split(' ')[3]));
  assert.deepEqual(opened, [1, 3, 4, 5], 'the private message is never opened');
  assert.ok(t.log.includes('I EXAMINE INBOX') && !t.log.some((l) => /SELECT|STORE|EXPUNGE|BODY\[/.test(l)), 'read-only');
  const before = t.log.length; const replies = await s.readReplies('2026-12-24T10:00:00.000Z');
  assert.deepEqual(replies.replies, [{ email: 'info@oakcare.example', receivedAt: '2026-12-24T12:00:00.000Z' }]);
  assert.equal(t.log.length, before, 'the mailbox is looked at once per run');
  assert.ok(Date.parse(found.checkedAt) < Date.now());
});

test("a lead's answer or a delivery failure in the spam folder counts, and other spam is never opened", async () => {
  const mails = [inbox({ uid: 1, from: 'info@oakcare.example', at: '24-Dec-2026 13:00:00 +0000' })];
  const spam = [
    inbox({ uid: 1, from: 'win@prize.example', subject: 'You won' }),
    { ...inbox({ uid: 2, from: 'info@elm.example', body: 'No thanks' }), raw: inbox({ uid: 2, from: 'info@elm.example', body: 'No thanks' }).raw.replace('<m2@x.example>', '<spam2@x.example>') },
    inbox({ uid: 3, from: 'mailer-daemon@titan.email', subject: 'Undelivered Mail Returned to Sender', body: '<gone@ash.example>: 550 5.1.1 user unknown' }),
  ];
  for (const spamName of [undefined, 'Spam', 'INBOX.Junk', 'Bulk']) {
    const seen: string[] = [], t = fakeTitan({ mails, spam, spamName });
    const s = await openTitanSender(box, t.connect, async () => ['info@oakcare.example', 'info@elm.example'], (x) => seen.push(x));
    const found = await s.readInbox('2026-12-24T09:00:00.000Z');
    assert.deepEqual(found.messages.map((m) => [m.id, m.body]), [['<spam2@x.example>', 'No thanks'], ['<m1@x.example>', found.messages[1].body]]);
    assert.deepEqual(found.bounces.map((b) => b.emails), [['gone@ash.example']]);
    assert.deepEqual(seen, ['checked']);
    const opened = t.log.filter((l) => l.startsWith('I EXAMINE') || l.includes('BODY.PEEK[]')).map((l) => l.startsWith('I EXAMINE') ? l.slice(10) : Number(l.split(' ')[3]));
    assert.deepEqual(opened, ['INBOX', `"${spamName ?? 'Bulk Mail'}"`, 2, 3, 'INBOX', 1], 'the prize email is never opened');
    assert.ok(!t.log.some((l) => /SELECT|STORE|EXPUNGE|BODY\[/.test(l)), 'read-only');
  }
});

test('a spam folder that cannot be read fails the check, and a mailbox without one still works', async () => {
  const broken = await openTitanSender(box, fakeTitan({ spam: [], spamBroken: true }).connect, async () => []);
  await assert.rejects(broken.readReplies('2026-12-24T09:00:00.000Z'), /Mailbox unavailable/);
  const seen: string[] = [], none = await openTitanSender(box, fakeTitan({ mails: [inbox({ from: 'info@oakcare.example' })] }).connect, async () => ['info@oakcare.example'], (x) => seen.push(x));
  assert.equal((await none.readReplies('2026-12-24T09:00:00.000Z')).replies.length, 1); assert.deepEqual(seen, ['not_found']);
});

test('a wrong password is told apart from Titan being down, on both sets of servers', async () => {
  await assert.rejects(openTitanSender({ ...box, password: 'x' }, fakeTitan().connect, async () => []), MailLoginRefused);
  const eu = fakeTitan({ home: 'eu' });
  assert.equal(await findTitanServer(box.email, box.password, eu.connect), 'eu');
  assert.equal(await findTitanServer(box.email, box.password, fakeTitan().connect), 'global');
  assert.equal(await findTitanServer(box.email, 'pässword', fakeTitan({ password: 'pässword' }).connect).catch((e) => e.name), 'global');
  await assert.rejects(findTitanServer(box.email, 'wrong', fakeTitan().connect), MailLoginRefused);
  await assert.rejects(findTitanServer(box.email, 'wrong', fakeTitan({ down: true }).connect), /unavailable/);
});

test('a mailbox bought from 123 Reg or GoDaddy is found on their servers, and used there', async () => {
  const t = fakeTitan({ home: 'godaddy' }), seen: string[] = [];
  assert.equal(await findTitanServer(box.email, box.password, t.connect, (server, result) => seen.push(`${server} ${result}`)), 'godaddy');
  assert.deepEqual(seen, ['global read_refused', 'eu read_refused', 'godaddy ok']);
  assert.deepEqual(t.hosts.slice(-2), ['imap.secureserver.net:993', 'smtpout.secureserver.net:465']);
  const saved = titanMailbox({ email: box.email, password: box.password, server: 'godaddy', sender_name: 'Family', allowed: true })!;
  const u = fakeTitan({ home: 'godaddy' }); (await openTitanSender(saved, u.connect, async () => [])).close();
  assert.deepEqual(u.hosts, ['smtpout.secureserver.net:465']);
  assert.equal(titanMailbox({ email: box.email, password: 'x', server: 'toString' }), null);
});

test('Yahoo: only Yahoo is shown the password, and mail goes and comes through its servers', async () => {
  const email = 'oak.garage@yahoo.co.uk', password = 'abcdefghijklmnop', t = fakeTitan({ home: 'yahoo', email, password, mails: [inbox({ uid: 1, from: 'info@oakcare.example' }), inbox({ uid: 2, from: 'mailer-daemon@yahoo.com', subject: 'Failure Notice', body: '<gone@elm.example>: 550 5.1.1 user unknown' })] });
  assert.equal(await findTitanServer(email, password, t.connect), 'yahoo');
  assert.deepEqual(t.hosts, ['imap.mail.yahoo.com:993', 'smtp.mail.yahoo.com:465']);
  const s = await openTitanSender(titanMailbox({ email, password, server: 'yahoo', sender_name: 'Oak Garage', allowed: true })!, t.connect, async () => ['info@oakcare.example']);
  await s.send(composed); assert.match(t.sent[0], /<oak\.garage@yahoo\.co\.uk>/);
  const found = await s.readInbox('2026-12-24T09:00:00.000Z');
  assert.equal(found.messages.length, 1); assert.deepEqual(found.bounces.map((b) => b.emails), [['gone@elm.example']]);
  const refused = fakeTitan({ home: 'yahoo', email, password });
  await assert.rejects(findTitanServer(email, 'normal-password', refused.connect), MailLoginRefused);
  assert.ok(refused.hosts.every((h) => h.includes('yahoo')), 'never tried on Titan');
  const titan = fakeTitan({ home: 'godaddy' }); await findTitanServer(box.email, box.password, titan.connect);
  assert.ok(!titan.hosts.some((h) => h.includes('yahoo')), 'a Titan password is never tried on Yahoo');
  for (const yes of ['a@yahoo.com', 'a@yahoo.co.uk', 'a@ymail.com', 'a@rocketmail.com', 'a@yahoo.fr']) assert.ok(isYahooAddress(yes), yes);
  for (const no of ['a@yahoo.co.jp', 'a@notyahoo.com', 'a@yahoo.com.evil.example', 'yahoo.com@family.example']) assert.ok(!isYahooAddress(no), no);
});

test('answering a lead stays in the same conversation', async () => {
  const t = fakeTitan(); const s = await openTitanSender(box, t.connect, async () => []);
  await s.reply({ email: 'info@oakcare.example', subject: 'Re: hello', messageId: '<m1@x.example>' }, 'Hi <Jo>\nTuesday?', '<p>Nat</p>', 'Nat');
  assert.match(t.sent[0], /Subject: Re: hello\r\n[\s\S]*In-Reply-To: <m1@x\.example>\r\nReferences: <m1@x\.example>/);
  assert.equal(parseMessage(t.sent[0]).body, 'Hi <Jo>\nTuesday?\n\nNat'); assert.match(t.sent[0], /Hi &lt;Jo&gt;<br>Tuesday\?<p>Nat/);
});

test('reading messages: character sets, encodings, web-only emails and quoted history', () => {
  const m = parseMessage('From: =?iso-8859-1?Q?Ren=E9e?= <r@x.example>\r\nSubject: =?utf-8?B?Q2Fmw?=\r\n =?utf-8?B?6kgeWVz?=\r\nMessage-ID: <a b>\r\nContent-Type: multipart/mixed; boundary="B"\r\n\r\n--B\r\nContent-Type: multipart/alternative; boundary=C\r\n\r\n--C\r\nContent-Type: text/html; charset=windows-1252\r\nContent-Transfer-Encoding: quoted-printable\r\n\r\n<style>p{}</style><p>That=92s fine &amp; good</p><div>Bye</div><div class="gmail_quote">On x wrote:<blockquote>Reply no thanks</blockquote></div>\r\n--C--\r\n--B\r\nContent-Type: text/plain\r\nContent-Disposition: attachment; filename=a.txt\r\n\r\nsecret file\r\n--B--\r\n');
  assert.equal(m.fromName, 'Renée'); assert.equal(m.messageId, null); assert.equal(m.body, 'That’s fine & good\nBye');
  assert.equal(newPart('Yes\n\n-----Original Message-----\nFrom: a'), 'Yes');
  assert.equal(newPart('Yes\n\nFrom: Family <h@x>\nSent: Thursday\nTo: Oak\nReply "no thanks"'), 'Yes');
  assert.equal(newPart('Yes\n________________________________\nFrom: Family'), 'Yes');
  assert.equal(newPart('On Thu, 24 Dec 2026 at 09:00, Family\n<h@x> wrote:\n> hello\n\nSounds good'), 'Sounds good');
  assert.equal(newPart('Yes, call me on Monday.\nJo'), 'Yes, call me on Monday.\nJo');
  assert.throws(() => buildMessage({ from: 'a@b.example', to: 'x@y.example\r\nBcc: z@z.example', subject: 's', text: 't', html: 'h', messageId: '<a@b>' }));
  assert.ok(!/^Bcc:/m.test(buildMessage({ from: 'a@b.example', to: 'x@y.example', subject: 's\r\nBcc: z@z.example', fromName: 'N\r\nBcc: q', text: 't', html: 'h', messageId: '<a@b>' })));
});

const ws = '11111111-1111-4111-8111-111111111111', user = '22222222-2222-4222-8222-222222222222';
test('connect: checks who is asking first, saves only a password that works, and never repeats it', async () => {
  const input = { action: 'connect' as const, workspaceId: ws, userId: user, email: box.email, password: 'secret-pw' };
  const calls: string[] = []; const rpc = async (name: string) => { calls.push(name); return { ok: true }; };
  await saveTitan(input, rpc, async () => { calls.push('login'); return 'eu'; });
  assert.deepEqual(calls, ['begin_rev_titan_connect', 'login', 'save_rev_titan_mailbox']);
  calls.length = 0;
  await assert.rejects(saveTitan(input, rpc, async () => { throw new MailLoginRefused(); }), (e: SequenceRefusal) => e.code === 'login_refused');
  await assert.rejects(saveTitan(input, rpc, async () => { throw new Error('x'); }), (e: SequenceRefusal) => e.code === 'mail_unreachable');
  await assert.rejects(saveTitan(input, async () => { throw new SequenceRefusal('not_allowed'); }, async () => { calls.push('login'); return 'eu'; }), (e: SequenceRefusal) => e.code === 'not_allowed');
  assert.ok(!calls.includes('login') && !calls.includes('save_rev_titan_mailbox'));

  calls.length = 0;
  for (const email of ['jo@hotmail.co.uk', 'jo@outlook.com', 'jo@live.com', 'jo@msn.com']) await assert.rejects(saveTitan({ ...input, email }, rpc, async () => { calls.push('login'); return 'eu'; }), (e: SequenceRefusal) => e.code === 'use_outlook');
  assert.deepEqual(calls, [], 'a Microsoft password is never tried anywhere');

  const saved: TitanInput[] = [];
  const post = (body: unknown, origin = 'https://rev11.netlify.app') => handleTitan(new Request('https://x/f', { method: 'POST', headers: { Origin: origin, Authorization: 'Bearer t', 'Content-Type': 'application/json' }, body: JSON.stringify(body) }),
    { allowedOrigin: 'https://rev11.netlify.app', getUserId: async () => user, save: async (i) => { saved.push(i); return { sender_email: box.email }; } });
  const ok = await post({ action: 'connect', workspaceId: ws, email: ' Hello@Family.example ', password: 'secret-pw' });
  assert.equal(ok.status, 200); assert.ok(!(await ok.text()).includes('secret-pw'));
  assert.deepEqual(saved[0], { ...input });
  await post({ action: 'connect', workspaceId: ws, email: 'Oak@Yahoo.com', password: ' abcd efgh ijkl mnop ' });
  assert.equal((saved[1] as { password: string }).password, 'abcdefghijklmnop');
  assert.equal((await post({ action: 'disconnect', workspaceId: ws })).status, 200);
  for (const bad of [{ action: 'connect', workspaceId: ws, email: 'nope', password: 'x' }, { action: 'connect', workspaceId: ws, email: box.email, password: '' }, { action: 'connect', workspaceId: ws, email: box.email, password: 'a\r\nb' },
    { action: 'connect', workspaceId: ws, email: box.email, password: 'x', userId: ws }, { action: 'read', workspaceId: ws }]) assert.equal((await post(bad)).status, 400);
  assert.equal((await post({ action: 'disconnect', workspaceId: ws }, 'https://evil.example')).status, 403);
});
