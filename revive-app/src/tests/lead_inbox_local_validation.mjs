// Isolated local Supabase only. Leads Inbox: keeps only messages from known leads, once each; replies are member-only, replay-safe and audited.
import { randomUUID } from 'node:crypto';
import { execFileSync } from 'node:child_process';
const base = process.env.REV_LOCAL_SUPABASE_URL ?? 'http://127.0.0.1:55321';
const parsed = new URL(base);
if (!['127.0.0.1', 'localhost'].includes(parsed.hostname) || parsed.port !== '55321') throw new Error('Local Supabase required.');
const anon = process.env.REV_LOCAL_SUPABASE_ANON_KEY, service = process.env.REV_LOCAL_SUPABASE_SERVICE_KEY ?? process.env.REV_LOCAL_SUPABASE_SERVICE_ROLE_KEY;
if (!anon || !service) throw new Error('Local fixture keys required.');
const call = async (path, body, token = service, method = 'POST') => { const r = await fetch(parsed.origin + path, { method, headers: { apikey: token === service ? service : anon, Authorization: `Bearer ${token}`, 'Content-Type': 'application/json', Prefer: 'return=representation' }, ...(body === undefined ? {} : { body: JSON.stringify(body) }) }); return { status: r.status, data: await r.json().catch(() => null) }; };
const rpc = (fn, body, token) => call('/rest/v1/rpc/' + fn, body, token);
const pass = (label, ok) => { console.log(label + '=' + (ok ? 'PASS' : 'FAIL')); if (!ok) throw new Error(label + ' failed'); };
const sql = (q) => execFileSync('docker', ['exec', '-i', 'supabase_db_revive-app', 'psql', '-U', 'postgres', '-At', '-v', 'ON_ERROR_STOP=1'], { input: q }).toString().trim();
const tag = 'rev-inbox-' + randomUUID();
const mk = async (label) => { const email = `${tag}-${label}@example.test`, password = 'Local-' + randomUUID() + '!'; const c = await call('/auth/v1/admin/users', { email, password, email_confirm: true }); const l = await call('/auth/v1/token?grant_type=password', { email, password }, anon); return { id: c.data.id, token: l.data.access_token }; };
const [owner, member, outsider] = await Promise.all(['owner', 'member', 'outsider'].map(mk));
const ws = (await rpc('create_workspace_with_owner', { workspace_name: tag, workspace_slug: tag }, owner.token)).data?.[0]?.created_workspace_id;
pass('INBOX_WORKSPACE', typeof ws === 'string');
await call('/rest/v1/workspace_members', { workspace_id: ws, user_id: member.id, role: 'member', status: 'active' });
sql(`insert into public.workspace_module_access(workspace_id,user_id,modules) values('${ws}','${member.id}','{growth}') on conflict do nothing;`);
const contact = sql(`insert into public.contacts(workspace_id,lifecycle,name,company,email) values('${ws}','lead','Jo Smith','Acme Ltd','Jo@Acme.test') returning id;`).split('\n')[0];
const opp = sql(`insert into public.opportunities(workspace_id,contact_id,title,opportunity_type,source,created_by_type,stage) values('${ws}','${contact}','Acme','commercial_lead','manual_lead','user','contacted') returning id;`).split('\n')[0];
const conn = sql(`insert into public.workspace_calendar_connections(workspace_id,provider_key,connection_status,provider_account_reference,credential_reference) values('${ws}','microsoft_graph','connected','sales@mybiz.test','${randomUUID()}') returning id;`).split('\n')[0];
sql(`insert into public.email_sending_settings(workspace_id,sender_connection_id,sender_email,sender_status,enabled,signature) values('${ws}','${conn}','sales@mybiz.test','ok',true,'Mike, Revive Mentors') on conflict (workspace_id) do update set sender_connection_id=excluded.sender_connection_id, sender_email=excluded.sender_email, enabled=true, signature=excluded.signature;`);

const at = new Date(Date.now() - 60000).toISOString();
const msgs = [
  { id: `m1-${tag}`, email: 'jo@acme.test', name: 'Jo Smith', subject: 'Re: Quick idea', body: 'Yes, call me Tuesday.', received_at: at },
  { id: `m2-${tag}`, email: 'updates-noreply@linkedin.test', name: 'LinkedIn', subject: 'You appeared in 5 searches', body: 'x', received_at: at },
  { id: `m3-${tag}`, email: 'sales@mybiz.test', name: 'Me', subject: 'Note to self', body: 'x', received_at: at },
];
const record = (m = msgs, token) => rpc('record_rev_lead_inbox', { target_workspace_id: ws, target_messages: m, target_checked_at: new Date().toISOString(), target_status: 'on' }, token);
pass('INBOX_NOT_CALLABLE_BY_BROWSER', (await record(msgs, owner.token)).status >= 400);
pass('INBOX_SINCE_NOT_CALLABLE_BY_BROWSER', (await rpc('get_rev_lead_inbox_since', { target_workspace_id: ws }, owner.token)).status >= 400);
const since = (await rpc('get_rev_lead_inbox_since', { target_workspace_id: ws })).data;
pass('INBOX_FIRST_LOOKS_BACK_14_DAYS', Math.abs(Date.parse(since) - (Date.now() - 14 * 864e5)) < 120000);
const first = await record();
pass('INBOX_KEEPS_ONLY_KNOWN_LEADS', first.status === 200 && first.data?.kept === 1 && sql(`select count(*) from public.lead_inbox_messages where workspace_id='${ws}';`) === '1');
pass('INBOX_ONCE_PER_MESSAGE', (await record()).data?.kept === 0 && sql(`select count(*) from public.lead_inbox_messages where workspace_id='${ws}';`) === '1');
pass('INBOX_LINKS_LEAD', sql(`select contact_id||'|'||opportunity_id||'|'||status from public.lead_inbox_messages where workspace_id='${ws}';`) === `${contact}|${opp}|new`);
pass('INBOX_LEAD_MOVES_TO_CONVERSATION', sql(`select stage||'|'||(last_activity_at is not null) from public.opportunities where id='${opp}';`) === 'conversation|true');
pass('INBOX_STATUS_AND_WATERMARK', sql(`select inbox_status||'|'||(inbox_checked_at is not null) from public.email_sending_settings where workspace_id='${ws}';`) === 'on|true');
pass('INBOX_BAD_INPUT_REFUSED', (await record([{ id: 1, email: 'x' }])).status >= 400);
pass('INBOX_MEMBER_READS', (await call(`/rest/v1/lead_inbox_messages?workspace_id=eq.${ws}&select=id,body`, undefined, member.token, 'GET')).data?.[0]?.body === 'Yes, call me Tuesday.');
pass('INBOX_OUTSIDER_READS_NOTHING', (await call(`/rest/v1/lead_inbox_messages?workspace_id=eq.${ws}&select=id`, undefined, outsider.token, 'GET')).data?.length === 0);
pass('INBOX_BROWSER_CANNOT_WRITE', (await call(`/rest/v1/lead_inbox_messages?workspace_id=eq.${ws}`, { status: 'done' }, member.token, 'PATCH')).status >= 400
  && sql(`select status from public.lead_inbox_messages where workspace_id='${ws}';`) === 'new');
const inbound = sql(`select id from public.lead_inbox_messages where workspace_id='${ws}';`);

const begin = (actor, r = randomUUID(), body = 'Tuesday 10am works.', token) => rpc('begin_rev_lead_inbox_reply', { target_workspace_id: ws, initiating_user_id: actor.id, target_message_id: inbound, target_request_id: r, target_body: body }, token);
pass('REPLY_NOT_CALLABLE_BY_BROWSER', (await begin(member, randomUUID(), 'x', member.token)).status >= 400);
pass('REPLY_OUTSIDER_REFUSED', (await begin(outsider)).status >= 400);
pass('REPLY_EMPTY_REFUSED', (await begin(member, randomUUID(), '   ')).status >= 400);
const rid = randomUUID();
const b1 = await begin(member, rid);
pass('REPLY_BEGINS', b1.status === 200 && b1.data.status === 'sending' && b1.data.provider_message_id === `m1-${tag}` && b1.data.signature === 'Mike, Revive Mentors' && b1.data.replay === false);
const b2 = await begin(member, rid);
pass('REPLY_REPLAY_SAFE', b2.data.replay === true && b2.data.reply_id === b1.data.reply_id && sql(`select count(*) from public.lead_inbox_messages where workspace_id='${ws}' and direction='out';`) === '1');
pass('REPLY_FINISH_SERVICE_ONLY', (await rpc('finish_rev_lead_inbox_reply', { target_workspace_id: ws, target_reply_id: b1.data.reply_id, target_outcome: 'sent' }, member.token)).status >= 400);
pass('REPLY_SENT', (await rpc('finish_rev_lead_inbox_reply', { target_workspace_id: ws, target_reply_id: b1.data.reply_id, target_outcome: 'sent' })).status === 200
  && sql(`select status from public.lead_inbox_messages where id='${inbound}';`) === 'done');
pass('REPLY_FINISH_ONCE', (await rpc('finish_rev_lead_inbox_reply', { target_workspace_id: ws, target_reply_id: b1.data.reply_id, target_outcome: 'failed' })).status >= 400);

const setStatus = (token, status = 'new') => rpc('set_rev_lead_inbox_status', { target_workspace_id: ws, target_message_id: inbound, target_status: status }, token);
pass('STATUS_OUTSIDER_REFUSED', (await setStatus(outsider.token)).status >= 400);
pass('STATUS_MEMBER_CAN_REOPEN', (await setStatus(member.token)).status === 200 && sql(`select status from public.lead_inbox_messages where id='${inbound}';`) === 'new');
pass('STATUS_ANON_REFUSED', (await setStatus(anon, 'done')).status >= 400);
sql(`update public.email_sending_settings set enabled=false where workspace_id='${ws}';`);
pass('REPLY_NEEDS_MAILBOX', (await begin(member)).status >= 400);
pass('INBOX_NO_PERMISSION_RECORDED', (await rpc('record_rev_lead_inbox', { target_workspace_id: ws, target_messages: [], target_checked_at: null, target_status: 'needs_permission' })).status === 200
  && sql(`select inbox_status from public.email_sending_settings where workspace_id='${ws}';`) === 'needs_permission');
pass('INBOX_AUDITED', sql(`select count(*) from public.audit_log where workspace_id='${ws}' and action like 'lead.inbox.%';`) === '3');
