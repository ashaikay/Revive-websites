import {supabaseClient} from '@/data/supabaseClient';

// Staff logins for Scheduling. A manager links a worker record to one staff login; that
// login then sees only its own rota, time off and leave balance ("My rota").
const uuid=/^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
const validId=(v:unknown):v is string=>typeof v==='string'&&uuid.test(v);

export interface WorkerLogin {workerId:string;userId:string;version:number;}
export type WorkerLoginInvoke=(name:string,body:Record<string,unknown>)=>Promise<{status:number;data:unknown}>;
export const workerLoginRefusalMessages={
 stale_worker:'This worker changed. Refresh and try again.',
 worker_archived:'Archived workers cannot be linked to a login.',
 staff_unavailable:'That staff member is no longer active in this organisation.',
 login_in_use:'That login is already linked to another worker.',
} as const;
export class WorkerLoginRefused extends Error{readonly code:keyof typeof workerLoginRefusalMessages;constructor(code:keyof typeof workerLoginRefusalMessages){super(workerLoginRefusalMessages[code]);this.code=code;}}

export async function loadWorkerLogins(workspaceId:string):Promise<WorkerLogin[]>{
 if(!supabaseClient||!validId(workspaceId))return [];
 const {data,error}=await supabaseClient.from('scheduling_worker_logins').select('worker_id,user_id,version').eq('workspace_id',workspaceId).order('worker_id').range(0,4999);
 if(error||!Array.isArray(data))throw new Error('Staff logins unavailable');
 return data.filter(r=>validId(r.worker_id)&&validId(r.user_id)&&Number.isSafeInteger(r.version)).map(r=>({workerId:r.worker_id,userId:r.user_id,version:r.version}));
}

/** Links (userId set) or unlinks (userId null). One call per click; never retried automatically. */
export async function saveWorkerLogin(input:{workspaceId:string;requestId:string;workerId:string;userId:string|null;expectedVersion:number},invoke:WorkerLoginInvoke):Promise<WorkerLogin|null>{
 if(!validId(input.workspaceId)||!validId(input.requestId)||!validId(input.workerId)||(input.userId!==null&&!validId(input.userId))||!Number.isSafeInteger(input.expectedVersion)||input.expectedVersion<0)throw new Error('Valid login link required');
 const response=await invoke('rev-scheduling-worker-login-save',{...input});
 if(response.status===409){const r=response.data as Record<string,unknown>|null;if(r&&r.status==='refused'&&typeof r.code==='string'&&r.code in workerLoginRefusalMessages)throw new WorkerLoginRefused(r.code as keyof typeof workerLoginRefusalMessages);throw new Error('Login link could not be confirmed');}
 const v=response.data as Record<string,unknown>|null;
 if(response.status!==200||!v||v.workerId!==input.workerId||v.workspaceId!==input.workspaceId||v.userId!==input.userId||!Number.isSafeInteger(v.version))throw new Error('Login link could not be confirmed');
 return input.userId===null?null:{workerId:input.workerId,userId:input.userId,version:v.version as number};
}

export async function loadMyWorkerId(workspaceId:string):Promise<string|null>{
 if(!supabaseClient||!validId(workspaceId))return null;
 const {data,error}=await supabaseClient.rpc('my_rev_scheduling_worker_id',{target_workspace_id:workspaceId});
 if(error)throw new Error('Rota unavailable');
 return validId(data)?data:null;
}

export interface MyShift {assignmentId:string;title:string;location:string;startAt:string;endAt:string;}
export interface MyTimeOff {id:string;category:'leave'|'unavailable'|'sickness';startAt:string;endAt:string;}
export interface MyLeaveBalance {leaveYearStart:string;leaveYearEndExclusive:string;remainingMinutes:number;hoursPerDayMinutes:number;}
export interface MyRota {workerName:string;shifts:MyShift[];timeOff:MyTimeOff[];balance:MyLeaveBalance|null;}

/** Reads through the worker's own session; database policies return only this worker's rows. */
export async function loadMyRota(workspaceId:string,workerId:string,now=new Date()):Promise<MyRota>{
 if(!supabaseClient||!validId(workspaceId)||!validId(workerId))throw new Error('Rota unavailable');
 const from=new Date(now.getTime()-24*3600e3).toISOString();
 const [worker,assignments,jobs,leave,accounts]=await Promise.all([
  supabaseClient.from('scheduling_workers').select('id,display_name').eq('workspace_id',workspaceId).eq('id',workerId).range(0,0),
  supabaseClient.from('scheduling_assignments').select('id,job_id,start_at,end_at,status').eq('workspace_id',workspaceId).eq('worker_id',workerId).eq('status','active').gte('end_at',from).order('start_at').range(0,499),
  supabaseClient.from('scheduling_jobs').select('id,title,location').eq('workspace_id',workspaceId).range(0,999),
  supabaseClient.from('scheduling_worker_unavailability').select('id,category,start_at,end_at,status').eq('workspace_id',workspaceId).eq('worker_id',workerId).eq('status','active').gte('end_at',from).order('start_at').range(0,499),
  supabaseClient.from('annual_leave_accounts').select('leave_year_start,leave_year_end_exclusive,configured_allowance_minutes,adjustment_total_minutes,recorded_leave_minutes,hours_per_day_minutes').eq('workspace_id',workspaceId).eq('worker_id',workerId).order('leave_year_start').range(0,19),
 ]);
 if(worker.error||assignments.error||jobs.error||leave.error||accounts.error||!worker.data?.[0])throw new Error('Rota unavailable');
 const jobById=new Map((jobs.data??[]).map(j=>[j.id,j]));
 const shifts=(assignments.data??[]).flatMap(a=>{const job=jobById.get(a.job_id);return job?[{assignmentId:a.id,title:job.title,location:job.location,startAt:a.start_at,endAt:a.end_at}]:[];});
 const timeOff=(leave.data??[]).map(p=>({id:p.id,category:p.category,startAt:p.start_at,endAt:p.end_at}));
 const today=now.toISOString().slice(0,10);
 const current=(accounts.data??[]).find(a=>a.leave_year_start<=today&&today<a.leave_year_end_exclusive);
 const balance=current?{leaveYearStart:current.leave_year_start,leaveYearEndExclusive:current.leave_year_end_exclusive,
  remainingMinutes:current.configured_allowance_minutes+(current.adjustment_total_minutes??0)-(current.recorded_leave_minutes??0),hoursPerDayMinutes:current.hours_per_day_minutes}:null;
 return {workerName:worker.data[0].display_name,shifts,timeOff,balance};
}

export function formatLeaveBalance(balance:MyLeaveBalance):string{
 const days=balance.remainingMinutes/balance.hoursPerDayMinutes;
 const rounded=Math.round(days*10)/10;
 return `${rounded} ${rounded===1?'day':'days'} left`;
}
