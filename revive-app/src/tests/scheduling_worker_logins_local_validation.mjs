// Isolated local Supabase only. No hosted project, real staff or external messages.
// Staff logins for Scheduling: link a worker to a login; that login reads only its own rota and leave.
import { randomUUID } from 'node:crypto';
const base = process.env.REV_LOCAL_SUPABASE_URL ?? 'http://127.0.0.1:55321';
const parsed = new URL(base);
if (!['127.0.0.1','localhost'].includes(parsed.hostname) || parsed.port !== '55321' || parsed.protocol !== 'http:' || parsed.pathname !== '/' || parsed.search || parsed.hash || parsed.username || parsed.password) throw new Error('Local Supabase required.');
const anon = process.env.REV_LOCAL_SUPABASE_ANON_KEY, service = process.env.REV_LOCAL_SUPABASE_SERVICE_KEY ?? process.env.REV_LOCAL_SUPABASE_SERVICE_ROLE_KEY;
if (!anon || !service) throw new Error('Local fixture keys required.');
const call = async (path, body, token = service, method = 'POST') => {
  const response = await fetch(parsed.origin + path, { method, redirect: 'error', headers: { apikey: token === service ? service : anon, Authorization: `Bearer ${token}`, 'Content-Type':'application/json', Prefer:'return=representation' }, ...(body === undefined ? {} : { body: JSON.stringify(body) }) });
  return { status:response.status, data:await response.json().catch(()=>null) };
};
const rpc = (fn,body,token) => call('/rest/v1/rpc/'+fn,body,token);
const get = (path,token) => call('/rest/v1/'+path,undefined,token,'GET');
const pass = (label,condition) => { console.log(label+'='+(condition?'PASS':'FAIL')); if(!condition)throw new Error(label+' failed'); };
const tag = 'rev-worker-logins-test-'+randomUUID();
const makeUser = async (label) => {
  const email=`${tag}-${label}@example.test`, password='Local-test-'+randomUUID()+'!';
  const created=await call('/auth/v1/admin/users',{email,password,email_confirm:true});
  const login=await call('/auth/v1/token?grant_type=password',{email,password},anon);
  pass('LOGIN_FIXTURE_'+label.toUpperCase(),created.status<300&&login.status===200);
  return {id:created.data.id,token:login.data.access_token};
};

const [owner,alice,bob,outsider]=await Promise.all(['owner','alice','bob','outsider'].map(makeUser));
const boot=await rpc('create_workspace_with_owner',{workspace_name:tag,workspace_slug:tag},owner.token);
const ws=boot.data?.[0]?.created_workspace_id;pass('LOGIN_WORKSPACE',typeof ws==='string');
for(const user of [alice,bob])pass('LOGIN_MEMBER',(await call('/rest/v1/workspace_members',{workspace_id:ws,user_id:user.id,role:'member',status:'active'})).status<300);
// Fixtures are written as the local database owner (the service role cannot insert scheduling rows directly).
const { execFileSync } = await import('node:child_process');
const sql=q=>{try{return execFileSync('docker',['exec','-i','supabase_db_revive-app','psql','-U','postgres','-At','-v','ON_ERROR_STOP=1'],{input:q,stdio:['pipe','pipe','pipe']}).toString().trim();}catch(e){throw new Error(String(e.stderr));}};
const worker=name=>sql(`insert into public.scheduling_workers(workspace_id,display_name,created_by_user_id,updated_by_user_id) values('${ws}','${name}','${owner.id}','${owner.id}') returning id;`).split('\n')[0];
const [wa,wb]=[worker('Alice Worker'),worker('Bob Worker')];
for(const w of [wa,wb])sql(`insert into public.scheduling_worker_patterns(workspace_id,worker_id,timezone,working_days,start_local,end_local,effective_from,updated_by_user_id) values('${ws}','${w}','Europe/London','{1,2,3,4,5}','08:00','18:00','2026-01-01','${owner.id}');`);
const job=title=>sql(`insert into public.scheduling_jobs(workspace_id,title,start_at,end_at,timezone,location,staffing_count,created_by_user_id,updated_by_user_id) values('${ws}','${title}','2027-01-04T09:00:00Z','2027-01-04T17:00:00Z','Europe/London','Walsall',1,'${owner.id}','${owner.id}') returning id;`).split('\n')[0];
const [ja,jb]=[job('Alice job'),job('Bob job')];
for(const [w,j] of [[wa,ja],[wb,jb]])sql(`insert into public.scheduling_assignments(workspace_id,worker_id,job_id,start_at,end_at,status,created_by_user_id,updated_by_user_id) values('${ws}','${w}','${j}','2027-01-04T09:00:00Z','2027-01-04T17:00:00Z','active','${owner.id}','${owner.id}');`);
for(const w of [wa,wb])sql(`insert into public.scheduling_worker_unavailability(workspace_id,worker_id,start_at,end_at,category,status,created_by_user_id,updated_by_user_id) values('${ws}','${w}','2027-01-05T00:00:00Z','2027-01-06T00:00:00Z','unavailable','active','${owner.id}','${owner.id}');`);
pass('LOGIN_ROTA_FIXTURES',[wa,wb,ja,jb].every(v=>/^[0-9a-f-]{36}$/.test(v)));

const link=(actor,workerId,userId,version,requestId=randomUUID())=>rpc('save_rev_scheduling_worker_login',{target_workspace_id:ws,initiating_user_id:actor.id,target_request_id:requestId,target_worker_id:workerId,target_user_id:userId,expected_version:version},service);
const mine=async user=>({
  workers:(await get(`scheduling_workers?workspace_id=eq.${ws}&select=id`,user.token)).data?.map(r=>r.id)??[],
  jobs:(await get(`scheduling_jobs?workspace_id=eq.${ws}&select=id`,user.token)).data?.map(r=>r.id)??[],
  assignments:(await get(`scheduling_assignments?workspace_id=eq.${ws}&select=worker_id`,user.token)).data?.map(r=>r.worker_id)??[],
  timeOff:(await get(`scheduling_worker_unavailability?workspace_id=eq.${ws}&select=worker_id`,user.token)).data?.map(r=>r.worker_id)??[],
});

pass('LOGIN_NOT_CALLABLE_BY_BROWSER',(await rpc('save_rev_scheduling_worker_login',{target_workspace_id:ws,initiating_user_id:alice.id,target_request_id:randomUUID(),target_worker_id:wa,target_user_id:alice.id,expected_version:0},alice.token)).status>=400);
pass('LOGIN_UNLINKED_SEES_NOTHING',JSON.stringify(await mine(alice))===JSON.stringify({workers:[],jobs:[],assignments:[],timeOff:[]}));
pass('LOGIN_MEMBER_CANNOT_LINK_SELF',(await link(alice,wa,alice.id,0)).status>=400);
pass('LOGIN_OUTSIDER_NOT_LINKABLE',(await link(owner,wa,outsider.id,0)).status>=400);
const requestId=randomUUID();
const linked=await Promise.all([link(owner,wa,alice.id,0,requestId),link(owner,wa,alice.id,0,requestId)]);
pass('LOGIN_LINK_EXACT_REPLAY',linked.every(r=>r.status===200&&r.data.user_id===alice.id&&r.data.version===1));
pass('LOGIN_CHANGED_RETRY_DENIED',(await link(owner,wa,bob.id,0,requestId)).status>=400);
pass('LOGIN_STALE_VERSION_DENIED',(await link(owner,wa,bob.id,0)).status>=400);
pass('LOGIN_ONE_WORKER_PER_LOGIN',(await link(owner,wb,alice.id,0)).status>=400);
const a=await mine(alice);
pass('LOGIN_SELF_WORKER_ONLY',JSON.stringify(a.workers)===JSON.stringify([wa]));
pass('LOGIN_SELF_JOBS_ONLY',JSON.stringify(a.jobs)===JSON.stringify([ja]));
pass('LOGIN_SELF_ASSIGNMENTS_ONLY',a.assignments.length===1&&a.assignments[0]===wa);
pass('LOGIN_SELF_TIME_OFF_ONLY',a.timeOff.length===1&&a.timeOff[0]===wa);
pass('LOGIN_OTHER_MEMBER_STILL_BLIND',(await mine(bob)).workers.length===0);
pass('LOGIN_OWNER_STILL_SEES_ALL',(await mine(owner)).workers.length===2);
pass('LOGIN_SELF_LINK_VISIBLE',(await get(`scheduling_worker_logins?workspace_id=eq.${ws}&select=worker_id`,alice.token)).data?.length===1);
pass('LOGIN_OTHERS_LINK_HIDDEN',(await get(`scheduling_worker_logins?workspace_id=eq.${ws}&select=worker_id`,bob.token)).data?.length===0);
pass('LOGIN_WORKER_CANNOT_WRITE_LINK',(await call('/rest/v1/scheduling_worker_logins',{workspace_id:ws,worker_id:wb,user_id:alice.id,linked_by_user_id:alice.id},alice.token)).status>=400);
pass('LOGIN_WORKER_CANNOT_EDIT_ROTA',(await call(`/rest/v1/scheduling_assignments?worker_id=eq.${wa}`,{status:'cancelled'},alice.token,'PATCH')).data?.length!==1);
sql(`update public.workspace_members set status='suspended' where workspace_id='${ws}' and user_id='${alice.id}';`);
pass('LOGIN_SUSPENDED_MEMBER_BLIND',(await mine(alice)).workers.length===0);
sql(`update public.workspace_members set status='active' where workspace_id='${ws}' and user_id='${alice.id}';`);
const unlinked=await link(owner,wa,null,1);
pass('LOGIN_UNLINK',unlinked.status===200&&unlinked.data.user_id===null&&(await mine(alice)).workers.length===0);
pass('LOGIN_AUDITED',sql(`select count(*) from public.audit_log where workspace_id='${ws}' and action like 'scheduling.worker.login%';`)==='2');
