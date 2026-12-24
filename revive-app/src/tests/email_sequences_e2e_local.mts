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
const rpc = async (fn: string, args: unknown) => { const r = await call('/rest/v1/rpc/' + fn, args); if (r.status !== 200 && r.status !== 204) { const e = new Error(r.data?.message ?? 'rpc failed'); throw e; } return r.data; };
const sql = (q: string) => execFileSync('docker', ['exec', '-i', 'supabase_db_revive-app', 'psql', '-U', 'postgres', '-At', '-v', 'ON_ERROR_STOP=1'], { input: q }).toString().trim();
// These checks send whatever day it is, so they turn off the weekend and bank holiday pause in this throwaway database. The pause has its own SQL test.
sql(`create or replace function rev_email_private.is_quiet_day(tz text, at timestamptz default now()) returns boolean language sql stable set search_path='' as 'select false'`);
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

const lead = (name: string, email: string) => { const c = sql(`insert into public.contacts(workspace_id,lifecycle,name,company,email) values('${ws}','lead','${name} Smith','${name} Ltd','${email}') returning id;`).split('\n')[0]; return sql(`insert into public.opportunities(workspace_id,contact_id,title,opportunity_type,source,created_by_type,metadata) values('${ws}','${c}','${name}','commercial_lead','manual_lead','user','{"company_number":"${name}-${tag}"}') returning id;`).split('\n')[0]; };
const a = lead('Acme', `acme-${tag}@example.test`), b = lead('Bolt', `bolt-${tag}@example.test`);

let r = await handleManage(http({ workspaceId: ws, action: 'save', requestId: randomUUID(), sequenceId: null, name: 'Intro', active: true, expectedVersion: 0, steps: [{ delayDays: 0, subject: 'Hello {{company}}', body: 'Hi {{first_name}}, quick question.' }, { delayDays: 3, subject: 'Following up', body: 'Just checking in.' }] }), deps as never);
const seq = (await r.json()).sequence_id; pass('E2E_SEQUENCE_SAVED_VIA_FUNCTION', r.status === 200 && typeof seq === 'string');
r = await handleEnrol(http({ workspaceId: ws, requestId: randomUUID(), sequenceId: seq, opportunityIds: [a, b] }), deps as never);
pass('E2E_ENROLLED_VIA_FUNCTION', r.status === 200 && (await r.json()).enrolled === 2);

const inbox: ComposedEmail[] = [];
// A connected Outlook account for this business, with its refresh token in the vault (like a real connection).
const conn = sql(`insert into public.workspace_calendar_connections(workspace_id,provider_key,connection_status,authorized_by_user_id) values('${ws}','microsoft_graph','disconnected','${owner.id}') returning id;`).split('\n')[0];
const stored = await rpc('store_rev_calendar_credential', { target_workspace_id: ws, target_connection_id: conn, initiating_user_id: owner.id, refresh_token: 'refresh-1', expected_revision: 0 });
sql(`update public.workspace_calendar_connections set connection_status='connected', credential_reference='${stored[0].credential_reference}', provider_account_reference='sales-${tag}@example.test', authorized_at=now() where id='${conn}';`);
r = await handleManage(http({ workspaceId: ws, action: 'sender', connectionId: randomUUID() }), deps as never);
pass('E2E_UNKNOWN_MAILBOX_REFUSED', r.status === 409 && (await r.json()).code === 'mailbox_unavailable');
r = await handleManage(http({ workspaceId: ws, action: 'sender', connectionId: conn }), deps as never);
pass('E2E_MAILBOX_CHOSEN', r.status === 200 && (await r.json()).sender_email === `sales-${tag}@example.test`);
// Fake Microsoft: permission can be missing, then granted; tokens rotate.
let mailPermission = false; const refreshSeen: string[] = [];
const openSender = async (workspaceId: string) => {
  const cred = (await rpc('load_rev_email_sender_credential', { target_workspace_id: workspaceId }))[0];
  refreshSeen.push(cred.refresh_token);
  if (!mailPermission) { await rpc('set_rev_email_sender_status', { target_workspace_id: workspaceId, target_status: 'needs_permission' }); return null; }
  const next = 'refresh-' + (refreshSeen.length + 1);
  await rpc('rotate_rev_email_sender_credential', { target_workspace_id: workspaceId, target_connection_id: cred.connection_id, target_credential_reference: cred.credential_reference, expected_revision: cred.revision, refresh_token: next });
  await rpc('set_rev_email_sender_status', { target_workspace_id: workspaceId, target_status: 'ok' });
  return { send: async (e: ComposedEmail) => { inbox.push(e); return { messageId: null }; } };
};
const mine = async (limit: number, w: string) => rpc('claim_rev_email_sequence_sends', { target_limit: limit, target_workspace_id: w });
const listOwn = async () => ((await rpc('list_rev_email_sender_workspaces', {})) as string[]).filter((w) => w === ws);
const runner = (provider: string) => runSequences({ provider, unsubscribePage: 'https://rev11.netlify.app/', unsubscribeOneClick: base.origin + '/functions/v1/rev-email-unsubscribe', listWorkspaces: listOwn, openSender, claim: mine, record: async (id, outcome, mid) => { await rpc('record_rev_email_sequence_send', { target_send_id: id, target_outcome: outcome, target_provider_message_id: mid }); } });

pass('E2E_PROVIDER_OFF_SENDS_NOTHING', (await runner('off')).sent === 0 && inbox.length === 0);
pass('E2E_SWITCH_OFF_SENDS_NOTHING', (await runner('fake')).sent === 0 && inbox.length === 0);
r = await handleManage(http({ workspaceId: ws, action: 'settings', requestId: randomUUID(), enabled: true, dailyLimit: 10, sendFromHour: 0, sendUntilHour: 24, senderName: 'Acme Sales', businessAddress: '1 High St, Walsall', expectedVersion: 1 }), deps as never);
pass('E2E_SWITCHED_ON_VIA_FUNCTION', r.status === 200);
pass('E2E_NO_PERMISSION_SENDS_NOTHING', (await runner('fake')).sent === 0 && inbox.length === 0 && sql(`select sender_status from public.email_sending_settings where workspace_id='${ws}';`) === 'needs_permission');
pass('E2E_NO_PERMISSION_USES_NO_STEP', sql(`select count(*) from public.email_sequence_sends where workspace_id='${ws}';`) === '0');
mailPermission = true;
const spread = await runner('fake');
// 10 a day over a 24-hour window is 1 per 15-minute run, so the two due emails don't go back to back.
pass('E2E_SENDS_SPREAD_ACROSS_THE_DAY', spread.sent === 1 && inbox.length === 1);
const version = Number(sql(`select version from public.email_sending_settings where workspace_id='${ws}';`));
r = await handleManage(http({ workspaceId: ws, action: 'settings', requestId: randomUUID(), enabled: true, dailyLimit: 200, sendFromHour: 0, sendUntilHour: 24, senderName: 'Acme Sales', businessAddress: '1 High St, Walsall', expectedVersion: version }), deps as never);
pass('E2E_LIMIT_RAISED', r.status === 200);
const more = await runner('fake');
const first = { sent: spread.sent + more.sent };
pass('E2E_TOKEN_ROTATED_IN_VAULT', refreshSeen[0] === 'refresh-1' && (await rpc('load_rev_email_sender_credential', { target_workspace_id: ws }))[0].refresh_token === 'refresh-' + (refreshSeen.length + 1) && sql(`select sender_status from public.email_sending_settings where workspace_id='${ws}';`) === 'ok');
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
