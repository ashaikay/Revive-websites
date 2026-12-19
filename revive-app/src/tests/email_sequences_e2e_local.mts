// Isolated local Supabase only. End to end through the real function code with a FAKE mailbox:
// manage + enrol HTTP boundaries -> database -> runner -> fake mailbox -> unsubscribe -> reply stop.
// Run: node --experimental-strip-types src/tests/email_sequences_e2e_local.mts
import { randomUUID } from 'node:crypto';
import { execFileSync } from 'node:child_process';
import { handleManage } from '../../supabase/functions/rev-email-sequence-manage/manageBoundary.ts';
import { handleEnrol } from '../../supabase/functions/rev-email-sequence-enrol/enrolBoundary.ts';
import { runSequences } from '../../supabase/functions/rev-email-sequence-run/runSequences.ts';
import { handleUnsubscribe } from '../../supabase/functions/rev-email-unsubscribe/unsubscribeBoundary.ts';
import type { ComposedEmail } from '../../supabase/functions/rev-email-sequence-run/composeEmail.ts';

const base = new URL(process.env.REV_LOCAL_SUPABASE_URL ?? 'http://127.0.0.1:55321');
if (!['127.0.0.1', 'localhost'].includes(base.hostname) || base.port !== '55321') throw new Error('Local Supabase required.');
const anon = process.env.REV_LOCAL_SUPABASE_ANON_KEY!, service = (process.env.REV_LOCAL_SUPABASE_SERVICE_KEY ?? process.env.REV_LOCAL_SUPABASE_SERVICE_ROLE_KEY)!;
if (!anon || !service) throw new Error('Local fixture keys required.');
const call = async (path: string, body?: unknown, token = service) => { const r = await fetch(base.origin + path, { method: body === undefined ? 'GET' : 'POST', headers: { apikey: token === service ? service : anon, Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' }, ...(body === undefined ? {} : { body: JSON.stringify(body) }) }); return { status: r.status, data: await r.json().catch(() => null) }; };
const rpc = async (fn: string, args: unknown) => { const r = await call('/rest/v1/rpc/' + fn, args); if (r.status !== 200) { const e = new Error(r.data?.message ?? 'rpc failed'); throw e; } return r.data; };
const sql = (q: string) => execFileSync('docker', ['exec', '-i', 'supabase_db_revive-app', 'psql', '-U', 'postgres', '-At', '-v', 'ON_ERROR_STOP=1'], { input: q }).toString().trim();
const pass = (label: string, ok: boolean) => { console.log(label + '=' + (ok ? 'PASS' : 'FAIL')); if (!ok) throw new Error(label + ' failed'); };
const origin = 'http://localhost:5180';
const tag = 'rev-email-e2e-' + randomUUID();
const mk = async (label: string) => { const email = `${tag}-${label}@example.test`, password = 'Local-' + randomUUID() + '!'; const c = await call('/auth/v1/admin/users', { email, password, email_confirm: true }); const l = await call('/auth/v1/token?grant_type=password', { email, password }, anon); return { id: c.data.id as string, token: l.data.access_token as string }; };
const owner = await mk('owner');
const ws = (await call('/rest/v1/rpc/create_workspace_with_owner', { workspace_name: tag, workspace_slug: tag }, owner.token)).data?.[0]?.created_workspace_id as string;
const getUserId = async (authorization: string) => { const r = await fetch(base.origin + '/auth/v1/user', { headers: { apikey: anon, Authorization: authorization } }); return r.ok ? (await r.json()).id : null; };
const { refusalFromDatabase } = await import('../../supabase/functions/_shared/emailSequenceBoundary.ts');
const deps = { allowedOrigin: origin, getUserId, save: async (input: { rpc?: string; args?: unknown }) => { try { return input.rpc ? await rpc(input.rpc, input.args) : await rpc('enrol_rev_email_sequence', input); } catch (e) { throw refusalFromDatabase((e as Error).message); } } };
const http = (body: unknown) => new Request('https://fn.test', { method: 'POST', headers: { Origin: origin, Authorization: `Bearer ${owner.token}`, 'Content-Type': 'application/json' }, body: JSON.stringify(body) });

const lead = (name: string, email: string) => { const c = sql(`insert into public.contacts(workspace_id,lifecycle,name,company,email) values('${ws}','lead','${name} Smith','${name} Ltd','${email}') returning id;`).split('\n')[0]; return sql(`insert into public.opportunities(workspace_id,contact_id,title,opportunity_type,source,created_by_type,metadata) values('${ws}','${c}','${name}','commercial_lead','manual_lead','user','{"company_number":"AB123456"}') returning id;`).split('\n')[0]; };
const a = lead('Acme', `acme-${tag}@example.test`), b = lead('Bolt', `bolt-${tag}@example.test`);

let r = await handleManage(http({ workspaceId: ws, action: 'save', requestId: randomUUID(), sequenceId: null, name: 'Intro', active: true, expectedVersion: 0, steps: [{ delayDays: 0, subject: 'Hello {{company}}', body: 'Hi {{first_name}}, quick question.' }, { delayDays: 3, subject: 'Following up', body: 'Just checking in.' }] }), deps as never);
const seq = (await r.json()).sequence_id; pass('E2E_SEQUENCE_SAVED_VIA_FUNCTION', r.status === 200 && typeof seq === 'string');
r = await handleEnrol(http({ workspaceId: ws, requestId: randomUUID(), sequenceId: seq, opportunityIds: [a, b] }), deps as never);
pass('E2E_ENROLLED_VIA_FUNCTION', r.status === 200 && (await r.json()).enrolled === 2);

const inbox: ComposedEmail[] = [];
const mailbox = { send: async (_ws: string, e: ComposedEmail) => { inbox.push(e); return { messageId: 'fake-' + inbox.length }; } };
const mine = async (limit: number) => ((await rpc('claim_rev_email_sequence_sends', { target_limit: limit })) as { workspace_id: string }[]).filter((x) => x.workspace_id === ws);
const runner = (provider: string) => runSequences({ provider, unsubscribePage: 'https://rev11.netlify.app/', unsubscribeOneClick: base.origin + '/functions/v1/rev-email-unsubscribe', sender: mailbox, claim: mine, record: async (id, outcome, mid) => { await rpc('record_rev_email_sequence_send', { target_send_id: id, target_outcome: outcome, target_provider_message_id: mid }); } });

pass('E2E_PROVIDER_OFF_SENDS_NOTHING', (await runner('off')).sent === 0 && inbox.length === 0);
pass('E2E_SWITCH_OFF_SENDS_NOTHING', (await runner('fake')).sent === 0 && inbox.length === 0);
r = await handleManage(http({ workspaceId: ws, action: 'settings', requestId: randomUUID(), enabled: true, dailyLimit: 10, sendFromHour: 0, sendUntilHour: 24, senderName: 'Acme Sales', businessAddress: '1 High St, Walsall', expectedVersion: 0 }), deps as never);
pass('E2E_SWITCHED_ON_VIA_FUNCTION', r.status === 200);
const first = await runner('fake');
pass('E2E_TWO_EMAILS_IN_FAKE_MAILBOX', first.sent === 2 && inbox.length === 2);
const toA = inbox.find((e) => e.to.startsWith('acme-'))!;
pass('E2E_PERSONALISED', toA.subject === 'Hello Acme Ltd' && toA.text.startsWith('Hi Acme, quick question.'));
pass('E2E_FOOTER_HAS_ADDRESS_AND_UNSUBSCRIBE', toA.text.includes('1 High St, Walsall') && /#unsubscribe=[0-9a-f-]{36}/.test(toA.unsubscribeUrl));
pass('E2E_RECORDED_SENT', sql(`select count(*) from public.email_sequence_sends where workspace_id='${ws}' and status='sent';`) === '2');
pass('E2E_RERUN_SENDS_NOTHING_MORE', (await runner('fake')).sent === 0 && inbox.length === 2);

// Recipient A presses Unsubscribe (one-click POST to the real handler).
const token = new URL(toA.oneClickUrl).searchParams.get('t')!;
const un = await handleUnsubscribe(new Request(toA.oneClickUrl, { method: 'POST', body: 'List-Unsubscribe=One-Click' }), async (t) => { try { await rpc('unsubscribe_rev_email', { target_token: t }); return true; } catch { return false; } });
pass('E2E_UNSUBSCRIBE_HANDLER', un.status === 200 && token.length === 36);
pass('E2E_UNSUBSCRIBED_AND_SUPPRESSED', sql(`select status from public.email_sequence_enrolments where opportunity_id='${a}';`) === 'unsubscribed' && sql(`select count(*) from public.contact_suppressions where workspace_id='${ws}';`) === '1');

// Recipient B replies; then step 2 falls due for everyone.
const bEmail = sql(`select email from public.email_sequence_enrolments where opportunity_id='${b}';`);
const thread = sql(`insert into public.rev_email_threads(workspace_id,provider_key,provider_conversation_id,subject) values('${ws}','microsoft_graph','conv-${tag}','Re: hi') returning id;`).split('\n')[0];
sql(`insert into public.rev_email_messages(workspace_id,thread_id,provider_message_id,direction,sender_email,recipient_emails,received_at,processing_status) values('${ws}','${thread}','reply-${tag}','inbound','${bEmail}','{sales@acme.test}',now(),'stored');`);
sql(`update public.email_sequence_enrolments set next_send_at=now() - interval '1 minute' where workspace_id='${ws}';`);
pass('E2E_NO_STEP2_AFTER_UNSUBSCRIBE_OR_REPLY', (await runner('fake')).sent === 0 && inbox.length === 2);
pass('E2E_REPLY_MARKED', sql(`select status from public.email_sequence_enrolments where opportunity_id='${b}';`) === 'replied');
console.log('EMAIL_SEQUENCES_E2E_LOCAL=PASS');
