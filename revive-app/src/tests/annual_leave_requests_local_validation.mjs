// Local Supabase only. Fake identities and scheduling data; no hosted operations.
// Leave requests: a linked worker asks; an owner approves (booked through the normal leave rules) or declines.
import {randomBytes,randomUUID} from 'node:crypto';
import {spawnSync} from 'node:child_process';
const baseUrl='http://127.0.0.1:55321';
const anonKey=process.env.REV_LOCAL_SUPABASE_ANON_KEY,serviceKey=process.env.REV_LOCAL_SUPABASE_SERVICE_ROLE_KEY;
if(!anonKey||!serviceKey)throw Error('Local Supabase test keys required.');
let failures=0;
const check=(name,value)=>{console.log(`${name}=${value?'PASS':'FAIL'}`);if(!value)failures++;};
async function request(token,method,path,body){
 const response=await fetch(baseUrl+path,{method,headers:{apikey:anonKey,Authorization:`Bearer ${token}`,'Content-Type':'application/json',Prefer:'return=representation'},body:body===undefined?undefined:JSON.stringify(body)});
 const payload=await response.json().catch(()=>null);return{status:response.status,payload,rows:Array.isArray(payload)?payload:[]};
}
const rpc=(token,name,body)=>request(token,'POST',`/rest/v1/rpc/${name}`,body);
const sql=statement=>{const r=spawnSync('docker',['exec','-i','supabase_db_revive-app','psql','-U','postgres','-v','ON_ERROR_STOP=1','-Atq'],{input:statement,encoding:'utf8'});if(r.status!==0)throw Error(r.stderr);return r.stdout.trim();};
async function identity(label){
 const email=`leave-requests-${Date.now()}-${label}-${randomBytes(4).toString('hex')}@example.test`,password=`Local-${randomBytes(24).toString('base64url')}`;
 const created=await request(serviceKey,'POST','/auth/v1/admin/users',{email,password,email_confirm:true});
 const login=await request(anonKey,'POST','/auth/v1/token?grant_type=password',{email,password});
 if(created.status!==200||login.status!==200)throw Error('Identity fixture failed');
 return{id:created.payload.id,token:login.payload.access_token};
}
const [owner,ricki,karol]=await Promise.all(['owner','ricki','karol'].map(identity));
const stamp=randomBytes(4).toString('hex');
const ws=(await rpc(owner.token,'create_workspace_with_owner',{workspace_name:`Leave requests ${stamp}`,workspace_slug:`leave-requests-${stamp}`})).payload?.[0]?.created_workspace_id;
for(const u of [ricki,karol])await request(serviceKey,'POST','/rest/v1/workspace_members',{workspace_id:ws,user_id:u.id,role:'member',status:'active'});
const ownerCall=(name,body)=>rpc(serviceKey,name,{target_workspace_id:ws,initiating_user_id:owner.id,target_request_id:randomUUID(),...body});
const makeWorker=async name=>{const w=(await ownerCall('save_rev_scheduling_worker',{target_worker_id:null,target_display_name:name,target_role_labels:[],target_skill_tags:[],target_active:true,expected_version:0})).payload.worker_id;
 await ownerCall('save_rev_worker_working_pattern',{target_worker_id:w,target_timezone:'Europe/London',target_working_days:[1,2,3,4,5],target_start_local:'09:00',target_end_local:'16:30',target_effective_from:'2026-01-01',target_effective_until:'2028-12-31',expected_version:0});
 const p=await ownerCall('save_rev_annual_leave_policy',{target_worker_id:w,target_effective_from_leave_year:2027,target_allowance_input_unit:'days',target_allowance_input_value:5,target_allowance_minutes:5*450,target_hours_per_day_minutes:450,target_leave_year_start_month:1,target_leave_year_start_day:1,target_bank_holiday_treatment:'included',expected_version:0});
 const a=await ownerCall('open_rev_annual_leave_account',{target_worker_id:w,target_leave_year_start:'2027-01-01',expected_version:0});
 if(p.status!==200||a.status!==200)throw Error('Leave fixture failed '+JSON.stringify([p.payload,a.payload]));
 return w;};
const [wr,wk]=[await makeWorker('Ricki'),await makeWorker('Karol')];
const cal=async patch=>ownerCall('configure_rev_annual_leave_calendar',{target_action:patch.action,target_calendar_id:patch.calendarId??null,target_worker_id:patch.workerId??null,target_name:patch.name??null,target_region_code:patch.regionCode??null,target_status:patch.status??null,target_calendar_year:patch.calendarYear??null,expected_version:patch.expectedVersion});
const calendarId=(await cal({action:'save_calendar',name:'England and Wales',regionCode:'GB-EAW',status:'active',expectedVersion:0})).payload.calendar_id;
for(const w of [wr,wk])await cal({action:'assign_worker',calendarId,workerId:w,expectedVersion:0});
const confirmed=await cal({action:'confirm_year',calendarId,calendarYear:2027,expectedVersion:0});
if(confirmed.status!==200)throw Error('Calendar year fixture failed '+JSON.stringify(confirmed.payload));
for(const [u,w] of [[ricki,wr],[karol,wk]])if((await ownerCall('save_rev_scheduling_worker_login',{target_worker_id:w,target_user_id:u.id,expected_version:0})).status!==200)throw Error('Login fixture failed');

const ask=(user,body)=>rpc(serviceKey,'submit_rev_annual_leave_request',{target_workspace_id:ws,initiating_user_id:user.id,target_request_id:randomUUID(),target_action:'request',target_leave_request_id:null,target_note:null,expected_version:0,...body});
const decide=(body,actor=owner)=>rpc(serviceKey,'decide_rev_annual_leave_request',{target_workspace_id:ws,initiating_user_id:actor.id,target_request_id:randomUUID(),target_decline_reason:null,...body});
const balance=w=>Number(sql(`select configured_allowance_minutes+adjustment_total_minutes-recorded_leave_minutes from public.annual_leave_accounts where workspace_id='${ws}' and worker_id='${w}';`));

check('REQUEST_BROWSER_RPC_DENIED',(await rpc(ricki.token,'submit_rev_annual_leave_request',{target_workspace_id:ws,initiating_user_id:ricki.id,target_request_id:randomUUID(),target_action:'request',target_leave_request_id:null,target_first_date:'2027-05-10',target_last_date:'2027-05-11',target_note:null,expected_version:0})).status>=400);
check('OWNER_WITHOUT_WORKER_LINK_CANNOT_REQUEST',(await ask(owner,{target_first_date:'2027-05-10',target_last_date:'2027-05-11'})).status>=400);
check('PAST_DATES_REFUSED',(await ask(ricki,{target_first_date:'2020-01-06',target_last_date:'2020-01-07'})).status>=400);
const requestId=randomUUID();
const body={target_workspace_id:ws,initiating_user_id:ricki.id,target_request_id:requestId,target_action:'request',target_leave_request_id:null,target_first_date:'2027-05-10',target_last_date:'2027-05-11',target_note:'Family visit',expected_version:0};
const twice=await Promise.all([rpc(serviceKey,'submit_rev_annual_leave_request',body),rpc(serviceKey,'submit_rev_annual_leave_request',body)]);
check('REQUEST_EXACT_REPLAY_ONE_ROW',twice.every(r=>r.status===200&&r.payload.status==='requested')&&twice[0].payload.request_id===twice[1].payload.request_id);
const req=twice[0].payload;
check('REQUEST_USES_NO_ALLOWANCE',balance(wr)===5*450);
check('OVERLAPPING_REQUEST_REFUSED',(await ask(ricki,{target_first_date:'2027-05-11',target_last_date:'2027-05-12'})).status>=400);
const seen=async user=>(await request(user.token,'GET',`/rest/v1/annual_leave_requests?workspace_id=eq.${ws}&select=worker_id`)).rows.map(r=>r.worker_id);
const k=await ask(karol,{target_first_date:'2027-06-07',target_last_date:'2027-06-07'});
check('WORKER_SEES_OWN_REQUESTS_ONLY',JSON.stringify(await seen(ricki))===JSON.stringify([wr]));
check('OWNER_SEES_ALL_REQUESTS',(await seen(owner)).length===2);
check('WORKER_CANNOT_APPROVE',(await decide({target_leave_request_id:req.request_id,target_decision:'approve',expected_version:1},ricki)).status>=400);
check('DECLINE_NEEDS_REASON',(await decide({target_leave_request_id:k.payload.request_id,target_decision:'decline',expected_version:1})).status>=400);
const declined=await decide({target_leave_request_id:k.payload.request_id,target_decision:'decline',target_decline_reason:'Busy week, sorry',expected_version:1});
check('DECLINE_RECORDED',declined.status===200&&declined.payload.status==='declined'&&balance(wk)===5*450);
const approved=await decide({target_leave_request_id:req.request_id,target_decision:'approve',expected_version:1});
check('APPROVE_BOOKS_LEAVE',approved.status===200&&approved.payload.status==='approved'&&typeof approved.payload.absence_id==='string');
check('APPROVE_USES_ALLOWANCE',balance(wr)===3*450);
check('APPROVED_LEAVE_ON_ROTA',sql(`select count(*) from public.scheduling_worker_unavailability where workspace_id='${ws}' and worker_id='${wr}' and category='leave' and status='active';`)==='1');
check('DECIDE_TWICE_REFUSED',(await decide({target_leave_request_id:req.request_id,target_decision:'decline',target_decline_reason:'x',expected_version:2})).status>=400);
// Too much leave: 5 more days when only 3 remain. The normal leave rules refuse; nothing changes.
const big=await ask(ricki,{target_first_date:'2027-07-05',target_last_date:'2027-07-09'});
const tooMuch=await decide({target_leave_request_id:big.payload.request_id,target_decision:'approve',expected_version:1});
check('INSUFFICIENT_BALANCE_REFUSED',tooMuch.status>=400&&balance(wr)===3*450&&sql(`select status from public.annual_leave_requests where id='${big.payload.request_id}';`)==='requested');
const withdrawn=await rpc(serviceKey,'submit_rev_annual_leave_request',{target_workspace_id:ws,initiating_user_id:ricki.id,target_request_id:randomUUID(),target_action:'withdraw',target_leave_request_id:big.payload.request_id,target_first_date:null,target_last_date:null,target_note:null,expected_version:1});
check('WORKER_CAN_WITHDRAW_OPEN_REQUEST',withdrawn.status===200&&withdrawn.payload.status==='withdrawn');
check('KAROL_CANNOT_WITHDRAW_RICKIS',(await rpc(serviceKey,'submit_rev_annual_leave_request',{target_workspace_id:ws,initiating_user_id:karol.id,target_request_id:randomUUID(),target_action:'withdraw',target_leave_request_id:req.request_id,target_first_date:null,target_last_date:null,target_note:null,expected_version:2})).status>=400);
check('AUDITED',Number(sql(`select count(*) from public.audit_log where workspace_id='${ws}' and action like 'annual_leave.request.%';`))===6);
console.log(`ANNUAL_LEAVE_REQUESTS_LOCAL=${failures===0?'PASS':'FAIL'}`);
if(failures)process.exitCode=1;
