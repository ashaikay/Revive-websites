// Isolated local Supabase only. The real runner and database with a made-up Titan mail server:
// connect -> follow-up sent -> "no thanks" read -> opted out -> delivery failure noted -> private mail left alone.
// Run: node --experimental-strip-types src/tests/titan_mailbox_e2e_local.mts
import { randomUUID } from 'node:crypto';
import { execFileSync } from 'node:child_process';
import { saveTitan } from '../../supabase/functions/rev-email-titan-connect/connectBoundary.ts';
import { fakeTitan, inbox, type Mail } from '../../supabase/functions/rev-email-titan-connect/fakeTitan.testkit.ts';
import { findTitanServer, openTitanSender, type TitanMailbox } from '../../supabase/functions/rev-email-sequence-run/titanMailSender.ts';
import { runSequences } from '../../supabase/functions/rev-email-sequence-run/runSequences.ts';

const sql = (q: string) => execFileSync('docker', ['exec', '-i', 'supabase_db_revive-app', 'psql', '-U', 'postgres', '-qAt', '-v', 'ON_ERROR_STOP=1'], { input: q }).toString().trim();
const lit = (v: unknown) => v === null || v === undefined ? 'null' : typeof v === 'number' ? String(v) : `'${(typeof v === 'object' ? JSON.stringify(v) : String(v)).replace(/'/g, "''")}'`;
const rpc = async (fn: string, args: Record<string, unknown>) => { const out = sql(`set role service_role; select to_jsonb(public.${fn}(${Object.entries(args).map(([k, v]) => `${k} => ${lit(v)}`).join(', ')}));`); return out ? JSON.parse(out) : null; };
const pass = (label: string, ok: boolean) => { console.log(`${label}=${ok ? 'PASS' : 'FAIL'}`); if (!ok) throw new Error(`${label} failed`); };
sql(`create or replace function rev_email_private.is_quiet_day(tz text, at timestamptz default now()) returns boolean language sql stable set search_path='' as 'select false'`);

const ws = randomUUID(), user = randomUUID(), tag = ws.slice(0, 8), oak = `info@oak-${tag}.example`, elm = `info@elm-${tag}.example`;
sql(`insert into auth.users(id,instance_id,aud,role,email,encrypted_password,email_confirmed_at,created_at,updated_at) values('${user}','00000000-0000-0000-0000-000000000000','authenticated','authenticated','${tag}@example.invalid','',now(),now(),now());
insert into public.workspaces(id,name,slug,created_by) values('${ws}','Titan e2e','titan-${tag}','${user}');
insert into public.workspace_members(workspace_id,user_id,role) values('${ws}','${user}','owner');`);
try {
  const mails: Mail[] = [], titan = fakeTitan({ mails });
  await saveTitan({ action: 'connect', workspaceId: ws, userId: user, email: 'hello@family.example', password: 'p"a\\ss' }, rpc, (e, p) => findTitanServer(e, p, titan.connect));
  const lead = (name: string, email: string) => sql(`set request.jwt.claims='${JSON.stringify({ sub: user, role: 'authenticated' })}';
with l as (select public.add_rev_lead('${ws}','business',null,'${name} Ltd','${email}',null,null)->>'opportunityId' id) select id from l;`);
  const company = (id: string) => { sql(`set request.jwt.claims='${JSON.stringify({ sub: user, role: 'authenticated' })}'; select public.set_rev_lead_company('${ws}','${id}',true);`); return id; };
  const ids = [lead('Oak', oak), lead('Elm', elm)].map(company), seq = randomUUID();
  sql(`update public.email_sending_settings set enabled=true, sender_name='Family', business_address='1 Test St', send_from_hour=0, send_until_hour=24, daily_limit=50 where workspace_id='${ws}';
insert into public.email_sequences(id,workspace_id,name,created_by_user_id) values('${seq}','${ws}','T','${user}');
insert into public.email_sequence_steps(workspace_id,sequence_id,position,delay_days,subject,body) values('${ws}','${seq}',1,0,'Hello {{company}}','Hi'),('${ws}','${seq}',2,3,'Again','Hi');`);
  sql(`select public.enrol_rev_email_sequence('${ws}','${user}','${randomUUID()}','${seq}',array['${ids.join("','")}']::uuid[])`);
  const run = () => runSequences({
    provider: 'microsoft_graph', unsubscribePage: 'https://rev.example/', unsubscribeOneClick: 'https://x.example/u', listWorkspaces: async () => (await rpc('list_rev_email_sender_workspaces', {}) as string[]).filter((w) => w === ws),
    openSender: async (w) => openTitanSender(await rpc('load_rev_titan_sender', { target_workspace_id: w }) as TitanMailbox, titan.connect, async (e) => await rpc('match_rev_lead_senders', { target_workspace_id: w, target_senders: e }) as string[]),
    claim: (n, w) => rpc('claim_rev_email_sequence_sends', { target_limit: n, target_workspace_id: w }),
    record: async (id, outcome, messageId) => { await rpc('record_rev_email_sequence_send', { target_send_id: id, target_outcome: outcome, target_provider_message_id: messageId }); },
    watchReplies: (w) => rpc('list_rev_email_reply_watch', { target_workspace_id: w }),
    recordReplies: async (w, r, at, s) => { await rpc('record_rev_email_replies', { target_workspace_id: w, target_replies: r, target_checked_at: at, target_status: s }); },
    inboxSince: (w) => rpc('get_rev_lead_inbox_since', { target_workspace_id: w }),
    recordInbox: async (w, m, at, s) => { await rpc('record_rev_lead_inbox', { target_workspace_id: w, target_messages: m, target_checked_at: at, target_status: s }); },
    recordBounces: async (w, b) => { await rpc('record_rev_email_bounces', { target_workspace_id: w, target_bounces: b }); },
  });
  for (let i = 0; i < 3 && titan.sent.length < 2; i++) { await run(); sql(`update public.email_sequence_sends set claimed_at=claimed_at - interval '20 minutes' where workspace_id='${ws}'`); }
  pass('TITAN_FOLLOW_UPS_SENT', titan.sent.length === 2 && titan.copies.length === 2);
  pass('TITAN_SEND_RECORDED', sql(`select count(*) from public.email_sequence_sends where workspace_id='${ws}' and status='sent'`) === '2');

  const at = new Date(Date.now() + 1000).toUTCString().replace(/^\w+, (\d\d) (\w+) (\d+) ([\d:]+) GMT$/, '$1-$2-$3 $4 +0000');
  mails.push(inbox({ uid: 1, at, from: `Jo <jo@oak-${tag}.example>`, body: 'No thanks\r\n\r\n> Reply "no thanks"' }),
    inbox({ uid: 2, at, from: 'someone@private.example', subject: 'Private', body: 'PRIVATE WORDS' }),
    inbox({ uid: 3, at, from: 'mailer-daemon@titan.email', subject: 'Undelivered Mail Returned to Sender', body: `<${elm}>: 550 5.1.1 user unknown` }));
  await run();
  pass('TITAN_COLLEAGUE_NO_THANKS_OPTS_OUT', sql(`select string_agg(s.source, ',') from public.contact_suppressions s join public.contacts c on c.id=s.contact_id where s.workspace_id='${ws}' and c.email='${oak}'`) === 'reply');
  pass('TITAN_BOUNCE_LISTED', sql(`select string_agg(s.source, ',') from public.contact_suppressions s join public.contacts c on c.id=s.contact_id where s.workspace_id='${ws}' and c.email='${elm}'`) === 'bounce');
  pass('TITAN_NOBODY_LEFT_IN_SEQUENCE', sql(`select count(*) from public.email_sequence_enrolments where workspace_id='${ws}' and status='active'`) === '0');
  pass('TITAN_PRIVATE_MAIL_NOT_OPENED', !titan.log.some((l) => l.startsWith('I UID FETCH 2 ')) && sql(`select count(*) from public.lead_inbox_messages where workspace_id='${ws}'`) === '1');
  await saveTitan({ action: 'disconnect', workspaceId: ws, userId: user }, rpc, async () => 'global');
  pass('TITAN_DISCONNECT_DELETES_PASSWORD', sql(`select count(*) from public.email_titan_mailboxes where workspace_id='${ws}'`) === '0'
    && sql(`select count(*) from vault.secrets s where s.description='REV Titan mailbox' and not exists (select 1 from public.email_titan_mailboxes t where t.secret_id=s.id)`) === '0');
} finally { sql(`update public.email_sending_settings set enabled=false where workspace_id='${ws}'`); }
