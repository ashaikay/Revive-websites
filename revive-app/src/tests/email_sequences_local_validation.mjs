// Isolated local Supabase only. Email sequences: settings switch, steps, enrolment safety, claiming, limits, reply/unsubscribe stop.
import { randomUUID } from 'node:crypto';
import { execFileSync } from 'node:child_process';
const base = process.env.REV_LOCAL_SUPABASE_URL ?? 'http://127.0.0.1:55321';
const parsed = new URL(base);
if (!['127.0.0.1','localhost'].includes(parsed.hostname) || parsed.port !== '55321') throw new Error('Local Supabase required.');
const anon = process.env.REV_LOCAL_SUPABASE_ANON_KEY, service = process.env.REV_LOCAL_SUPABASE_SERVICE_KEY ?? process.env.REV_LOCAL_SUPABASE_SERVICE_ROLE_KEY;
if (!anon || !service) throw new Error('Local fixture keys required.');
const call = async (path, body, token = service, method = 'POST') => { const r = await fetch(parsed.origin + path, { method, headers: { apikey: token === service ? service : anon, Authorization: `Bearer ${token}`, 'Content-Type': 'application/json', Prefer: 'return=representation' }, ...(body === undefined ? {} : { body: JSON.stringify(body) }) }); return { status: r.status, data: await r.json().catch(() => null) }; };
const rpc = (fn, body, token) => call('/rest/v1/rpc/' + fn, body, token);
const pass = (label, ok) => { console.log(label + '=' + (ok ? 'PASS' : 'FAIL')); if (!ok) throw new Error(label + ' failed'); };
const sql = q => execFileSync('docker', ['exec','-i','supabase_db_revive-app','psql','-U','postgres','-At','-v','ON_ERROR_STOP=1'], { input: q }).toString().trim();
// These checks send whatever day it is, so they turn off the weekend and bank holiday pause in this throwaway database. The pause has its own SQL test.
sql(`create or replace function rev_email_private.is_quiet_day(tz text, at timestamptz default now()) returns boolean language sql stable set search_path='' as 'select false'`);
const tag = 'rev-email-seq-' + randomUUID();
const mk = async (label) => { const email = `${tag}-${label}@example.test`, password = 'Local-' + randomUUID() + '!'; const c = await call('/auth/v1/admin/users', { email, password, email_confirm: true }); const l = await call('/auth/v1/token?grant_type=password', { email, password }, anon); return { id: c.data.id, token: l.data.access_token }; };
const [owner, member, outsider] = await Promise.all(['owner','member','outsider'].map(mk));
const ws = (await rpc('create_workspace_with_owner', { workspace_name: tag, workspace_slug: tag }, owner.token)).data?.[0]?.created_workspace_id;
pass('SEQ_WORKSPACE', typeof ws === 'string');
await call('/rest/v1/workspace_members', { workspace_id: ws, user_id: member.id, role: 'member', status: 'active' });
sql(`insert into public.workspace_module_access(workspace_id,user_id,modules) values('${ws}','${member.id}','{growth}') on conflict do nothing;`);
const lead = (name, email, meta) => { const c = sql(`insert into public.contacts(workspace_id,lifecycle,name,company,email) values('${ws}','lead','${name}','${name} Ltd',${email ? `'${email}'` : 'null'}) returning id;`).split('\n')[0]; return sql(`insert into public.opportunities(workspace_id,contact_id,title,opportunity_type,source,created_by_type,metadata) values('${ws}','${c}','${name}','commercial_lead','manual_lead','user','${JSON.stringify(meta)}') returning id;`).split('\n')[0]; };
const okLead = lead('Acme', 'hello@acme.test', { company_number: 'AB123456' });
const okLead2 = lead('Bolt', 'hi@bolt.test', { is_company: 'true' });
const soleTrader = lead('Sam', 'sam@gmail.test', {});
const noEmail = lead('Nomail', null, { company_number: 'CD123456' });
const steps = [{ delay_days: 0, subject: 'Hello {{company}}', body: 'Hi {{first_name}}, quick question.' }, { delay_days: 3, subject: 'Following up', body: 'Just checking in.' }];
const save = (actor, extra = {}) => rpc('save_rev_email_sequence', { target_workspace_id: ws, initiating_user_id: actor.id, target_request_id: randomUUID(), target_sequence_id: null, target_name: 'Intro', target_active: true, target_steps: steps, expected_version: 0, ...extra });
pass('SEQ_NOT_CALLABLE_BY_BROWSER', (await rpc('save_rev_email_sequence', { target_workspace_id: ws, initiating_user_id: owner.id, target_request_id: randomUUID(), target_sequence_id: null, target_name: 'X', target_active: true, target_steps: steps, expected_version: 0 }, owner.token)).status >= 400);
pass('SEQ_MEMBER_CANNOT_SAVE', (await save(member)).status >= 400);
pass('SEQ_FIRST_STEP_MUST_BE_DAY_0', (await save(owner, { target_steps: [{ delay_days: 2, subject: 'a', body: 'b' }] })).status >= 400);
pass('SEQ_MAX_10_STEPS', (await save(owner, { target_steps: Array.from({ length: 11 }, (_, i) => ({ delay_days: i, subject: 's', body: 'b' })) })).status >= 400);
pass('SEQ_EMAILS_AT_LEAST_A_DAY_APART', (await save(owner, { target_steps: [{ delay_days: 0, subject: 's', body: 'b' }, { delay_days: 0, subject: 's', body: 'b' }] })).status >= 400);
pass('SEQ_DAY_90_LIMIT', (await save(owner, { target_steps: [{ delay_days: 0, subject: 's', body: 'b' }, { delay_days: 91, subject: 's', body: 'b' }] })).status >= 400);
const rid = randomUUID();
const saved = await Promise.all([save(owner, { target_request_id: rid }), save(owner, { target_request_id: rid })]);
pass('SEQ_SAVE_REPLAY_ONCE', saved.every(r => r.status === 200 && r.data.sequence_id === saved[0].data.sequence_id) && sql(`select count(*) from public.email_sequences where workspace_id='${ws}';`) === '1');
const seq = saved[0].data.sequence_id;
const enrol = (actor, ids, r = randomUUID()) => rpc('enrol_rev_email_sequence', { target_workspace_id: ws, initiating_user_id: actor.id, target_request_id: r, target_sequence_id: seq, target_opportunity_ids: ids });
pass('SEQ_OUTSIDER_CANNOT_ENROL', (await enrol(outsider, [okLead])).status >= 400);
const en = await enrol(member, [okLead, okLead2, soleTrader, noEmail, randomUUID()]);
const reasons = Object.fromEntries(en.data.skipped.map(s => [s.opportunityId, s.reason]));
pass('SEQ_ENROLS_COMPANIES_ONLY', en.status === 200 && en.data.enrolled === 2 && reasons[soleTrader] === 'not_company' && reasons[noEmail] === 'no_email' && Object.values(reasons).includes('not_found'));
pass('SEQ_NO_DOUBLE_ENROL', (await enrol(member, [okLead])).data.skipped[0]?.reason === 'already_enrolled');
pass('SEQ_MEMBERS_READ_OWN_WORKSPACE', (await call(`/rest/v1/email_sequence_enrolments?workspace_id=eq.${ws}&select=id`, undefined, member.token, 'GET')).data.length === 2);
pass('SEQ_OUTSIDER_READS_NOTHING', (await call(`/rest/v1/email_sequence_enrolments?workspace_id=eq.${ws}&select=id`, undefined, outsider.token, 'GET')).data.length === 0);
// Sending OFF by default: nothing is claimed.
const claim = () => rpc('claim_rev_email_sequence_sends', { target_limit: 50 });
const mine = c => (c.data ?? []).filter(x => x.workspace_id === ws);
pass('SEQ_OFF_BY_DEFAULT_NOTHING_CLAIMED', mine(await claim()).length === 0);
const settings = (extra = {}) => rpc('save_rev_email_sending_settings', { target_workspace_id: ws, initiating_user_id: owner.id, target_request_id: randomUUID(), target_enabled: true, target_daily_limit: 1, target_send_from_hour: 0, target_send_until_hour: 24, target_sender_name: 'Acme Sales', target_business_address: '1 High St, Walsall', expected_version: 0, ...extra });
pass('SEQ_SWITCH_NEEDS_ADDRESS', (await settings({ target_business_address: null })).status >= 400);
pass('SEQ_SWITCH_ON', (await settings()).status === 200);
const c1 = mine(await claim());
pass('SEQ_DAILY_LIMIT_RESPECTED', c1.length === 1 && typeof c1[0].unsubscribe_token === 'string' && c1[0].business_address === '1 High St, Walsall');
pass('SEQ_LIMIT_HOLDS_ON_SECOND_RUN', mine(await claim()).length === 0);
pass('SEQ_RECORD_SENT', (await rpc('record_rev_email_sequence_send', { target_send_id: c1[0].send_id, target_outcome: 'sent', target_provider_message_id: 'm1' })).status === 200);
pass('SEQ_RECORD_ONLY_ONCE', (await rpc('record_rev_email_sequence_send', { target_send_id: c1[0].send_id, target_outcome: 'sent', target_provider_message_id: 'm1' })).status >= 400);
// Step 2 scheduled 3 days later.
const nxt = sql(`select next_position, extract(day from (next_send_at - now()))::int from public.email_sequence_enrolments where id='${c1[0].enrolment_id}';`);
pass('SEQ_NEXT_STEP_SCHEDULED', nxt.startsWith('2|') && ['2','3'].includes(nxt.split('|')[1]));
// Unsubscribe stops it and suppresses.
pass('SEQ_UNSUBSCRIBE', (await rpc('unsubscribe_rev_email', { target_token: c1[0].unsubscribe_token })).status === 200);
pass('SEQ_UNSUBSCRIBED_ENDED', sql(`select status from public.email_sequence_enrolments where id='${c1[0].enrolment_id}';`) === 'unsubscribed' && sql(`select count(*) from public.contact_suppressions where workspace_id='${ws}';`) === '1');
pass('SEQ_SUPPRESSED_CANNOT_REENROL', (await enrol(member, [c1[0].enrolment_id && (sql(`select opportunity_id from public.email_sequence_enrolments where id='${c1[0].enrolment_id}';`))])).data.skipped[0]?.reason === 'suppressed');
// Reply stops the other one.
const other = sql(`select id||'|'||email||'|'||contact_id from public.email_sequence_enrolments where workspace_id='${ws}' and status='active';`).split('|');
const thread = sql(`insert into public.rev_email_threads(workspace_id,provider_key,provider_conversation_id,subject) values('${ws}','microsoft_graph','conv-${tag}','Re: hi') returning id;`).split('\n')[0];
sql(`insert into public.rev_email_messages(workspace_id,thread_id,provider_message_id,direction,sender_email,recipient_emails,received_at,processing_status) values('${ws}','${thread}','reply-${tag}','inbound','${other[1]}','{sales@acme.test}',now(),'stored');`);
sql(`update public.email_sending_settings set daily_limit=50 where workspace_id='${ws}';`);
pass('SEQ_REPLY_STOPS_BEFORE_SEND', mine(await claim()).length === 0 && sql(`select status from public.email_sequence_enrolments where id='${other[0]}';`) === 'replied');
// Switch off stops everything.
sql(`update public.email_sequence_enrolments set status='active', ended_at=null, next_send_at=now() where id='${other[0]}'; delete from public.rev_email_messages where workspace_id='${ws}';`);
sql(`update public.email_sending_settings set enabled=false where workspace_id='${ws}';`);
pass('SEQ_SWITCH_OFF_STOPS_SENDING', mine(await claim()).length === 0);
pass('SEQ_AUDITED', Number(sql(`select count(*) from public.audit_log where workspace_id='${ws}' and action like 'email.%';`)) >= 3);
// Attachments: recorded only through the service role, only by an owner/admin, checked when a sequence is saved, returned with the claim.
const fileId = randomUUID(), filePath = `${ws}/${fileId}.pdf`;
const attach = (actor, extra = {}, token) => rpc('save_rev_email_attachment', { target_workspace_id: ws, initiating_user_id: actor.id, target_attachment_id: fileId, target_original_name: 'Brochure.pdf', target_mime_type: 'application/pdf', target_size_bytes: 1200, target_sha256: 'a'.repeat(64), target_storage_path: filePath, ...extra }, token);
pass('ATT_BUCKET_PRIVATE', sql(`select public::text||'|'||file_size_limit from storage.buckets where id='rev-email-attachments';`) === 'false|2621440');
pass('ATT_NOT_CALLABLE_BY_BROWSER', (await attach(owner, {}, owner.token)).status >= 400);
pass('ATT_MEMBER_REFUSED', (await attach(member)).status >= 400);
pass('ATT_PATH_MUST_BE_OWN_WORKSPACE', (await attach(owner, { target_storage_path: `${randomUUID()}/${fileId}.pdf` })).status >= 400);
pass('ATT_SAVED', (await attach(owner)).status === 200 && (await attach(owner)).status === 200);
pass('ATT_OUTSIDER_READS_NOTHING', (await call(`/rest/v1/email_attachments?workspace_id=eq.${ws}&select=id`, undefined, outsider.token, 'GET')).data.length === 0);
const withFiles = (ids) => save(owner, { target_name: 'With files', target_steps: [{ ...steps[0], attachment_ids: ids }, steps[1]] });
pass('ATT_UNKNOWN_FILE_REFUSED', (await withFiles([randomUUID()])).status >= 400);
pass('ATT_MAX_3_PER_EMAIL', (await withFiles([fileId, randomUUID(), randomUUID(), randomUUID()])).status >= 400);
pass('ATT_NO_DUPLICATES', (await withFiles([fileId, fileId])).status >= 400);
const fileSeq = (await withFiles([fileId])).data?.sequence_id;
pass('ATT_SEQUENCE_SAVED', typeof fileSeq === 'string' && sql(`select attachment_ids::text from public.email_sequence_steps where sequence_id='${fileSeq}' order by position;`) === `{${fileId}}\n{}`);
sql(`update public.email_sequence_enrolments set status='stopped', ended_at=now(), next_send_at=null where workspace_id='${ws}' and status='active'; update public.email_sending_settings set enabled=true, daily_limit=200 where workspace_id='${ws}';`);
const fileLead = lead('Filed', 'files@filed.test', { company_number: 'EF123456' });
pass('ATT_ENROLLED', (await rpc('enrol_rev_email_sequence', { target_workspace_id: ws, initiating_user_id: owner.id, target_request_id: randomUUID(), target_sequence_id: fileSeq, target_opportunity_ids: [fileLead] })).data?.enrolled === 1);
const fileClaim = mine(await claim());
pass('ATT_RETURNED_WITH_CLAIM', fileClaim.length === 1 && JSON.stringify(fileClaim[0].attachments) === JSON.stringify([{ name: 'Brochure.pdf', mime_type: 'application/pdf', size_bytes: 1200, storage_path: filePath }]));
sql(`update public.email_sending_settings set enabled=false where workspace_id='${ws}';`);
// Replies seen in the sending mailbox stop that lead's sequence (only replies after they were started).
sql(`update public.email_sequence_enrolments set status='active', ended_at=null where workspace_id='${ws}' and email='files@filed.test';`);
pass('REPLY_NOT_CALLABLE_BY_BROWSER', (await rpc('record_rev_email_replies', { target_workspace_id: ws, target_replies: [], target_checked_at: null, target_status: 'on' }, owner.token)).status >= 400);
const watch = (await rpc('list_rev_email_reply_watch', { target_workspace_id: ws })).data;
pass('REPLY_WATCH_LISTS_ACTIVE_LEADS', Array.isArray(watch?.emails) && watch.emails.includes('files@filed.test') && typeof watch.since === 'string');
const before = new Date(Date.now() - 30 * 86400000).toISOString(), after = new Date().toISOString();
pass('REPLY_BEFORE_START_IGNORED', (await rpc('record_rev_email_replies', { target_workspace_id: ws, target_replies: [{ email: 'FILES@filed.test', received_at: before }], target_checked_at: after, target_status: 'on' })).data?.stopped === 0);
pass('REPLY_STOPS_SEQUENCE', (await rpc('record_rev_email_replies', { target_workspace_id: ws, target_replies: [{ email: 'FILES@filed.test', received_at: after }], target_checked_at: after, target_status: 'on' })).data?.stopped === 1
  && sql(`select status from public.email_sequence_enrolments where workspace_id='${ws}' and email='files@filed.test';`) === 'replied');
pass('REPLY_STATUS_SAVED', sql(`select reply_check_status||'|'||(replies_checked_at is not null) from public.email_sending_settings where workspace_id='${ws}';`) === 'on|true');
pass('REPLY_NO_PERMISSION_RECORDED', (await rpc('record_rev_email_replies', { target_workspace_id: ws, target_replies: [], target_checked_at: null, target_status: 'needs_permission' })).status === 200
  && sql(`select reply_check_status from public.email_sending_settings where workspace_id='${ws}';`) === 'needs_permission');
pass('REPLY_AUDITED', sql(`select count(*) from public.audit_log where workspace_id='${ws}' and action='email.sequence.replied';`) === '1');
console.log('EMAIL_SEQUENCES_LOCAL_VALIDATION=PASS');
