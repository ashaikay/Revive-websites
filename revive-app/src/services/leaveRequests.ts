import {supabaseClient} from '@/data/supabaseClient';

const uuid=/^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
const validId=(v:unknown):v is string=>typeof v==='string'&&uuid.test(v);

export type LeaveRequestStatus='requested'|'approved'|'declined'|'withdrawn';
export interface LeaveRequest {leaveRequestId:string;workerId:string;firstDate:string;lastDate:string;note:string|null;status:LeaveRequestStatus;declineReason:string|null;version:number;}
export const leaveRequestMessages:Record<string,string>={
 not_linked:'Your login is not linked to a worker yet. Ask your manager.',
 past_dates:'Pick dates from today onwards.',
 already_requested:'You have already asked for some of those days.',
 stale_request:'This request has changed. Refresh to see the latest.',
 shifts_booked:'This worker has shifts on those days. Move or cancel the shifts first, then approve.',
 not_enough_leave:'Not enough annual leave left for those days.',
 overlaps_leave:'Leave is already booked on some of those days.',
 leave_not_set_up:'Annual leave is not set up for this worker for those dates yet. Set it up in Annual Leave first.',
 no_working_hours:'This worker has no working hours set for those dates.',
 worker_archived:'This worker is archived.',
};
export class LeaveRequestRefused extends Error{readonly code:string;constructor(code:string){super(leaveRequestMessages[code]??'That could not be saved.');this.code=code;}}

type Invoke=(name:string,body:Record<string,unknown>)=>Promise<{status:number;data:unknown}>;
export const invokeFunction:Invoke=async(name,body)=>{
 if(!supabaseClient)throw new Error('Unavailable');
 const {data,error}=await supabaseClient.functions.invoke(name,{body});
 if(error){const context=(error as {context?:unknown}).context;if(context instanceof Response&&context.status===409)return{status:409,data:await context.clone().json()};throw new Error('Uncertain result');}
 return{status:200,data};
};

function parse(row:Record<string,unknown>):LeaveRequest|null{
 if(!validId(row.id)||!validId(row.worker_id)||typeof row.first_date!=='string'||typeof row.last_date!=='string'||!Number.isSafeInteger(row.version))return null;
 return{leaveRequestId:row.id,workerId:row.worker_id,firstDate:row.first_date,lastDate:row.last_date,note:(row.note as string|null)??null,status:row.status as LeaveRequestStatus,declineReason:(row.decline_reason as string|null)??null,version:row.version as number};
}

/** Managers see every request; a worker sees only their own (enforced by the database). */
export async function loadLeaveRequests(workspaceId:string,onlyOpen=false):Promise<LeaveRequest[]>{
 if(!supabaseClient||!validId(workspaceId))return [];
 let query=supabaseClient.from('annual_leave_requests').select('id,worker_id,first_date,last_date,note,status,decline_reason,version').eq('workspace_id',workspaceId);
 if(onlyOpen)query=query.eq('status','requested');
 const {data,error}=await query.order('first_date').range(0,499);
 if(error||!Array.isArray(data))throw new Error('Leave requests unavailable');
 return data.map(r=>parse(r as Record<string,unknown>)).filter((r):r is LeaveRequest=>r!==null);
}

async function send(name:string,body:Record<string,unknown>,invoke:Invoke):Promise<LeaveRequest>{
 const response=await invoke(name,body);
 if(response.status===409){const r=response.data as Record<string,unknown>|null;if(r?.status==='refused'&&typeof r.code==='string')throw new LeaveRequestRefused(r.code);throw new Error('Not confirmed');}
 const v=response.data as Record<string,unknown>|null;
 if(response.status!==200||!v||!validId(v.leaveRequestId)||v.workspaceId!==body.workspaceId)throw new Error('Not confirmed');
 return{leaveRequestId:v.leaveRequestId,workerId:v.workerId as string,firstDate:v.firstDate as string,lastDate:v.lastDate as string,note:(v.note as string|null)??null,status:v.status as LeaveRequestStatus,declineReason:(v.declineReason as string|null)??null,version:v.version as number};
}

export const requestLeave=(workspaceId:string,firstDate:string,lastDate:string,note:string|null,invoke:Invoke=invokeFunction)=>
 send('rev-annual-leave-request-submit',{workspaceId,requestId:crypto.randomUUID(),action:'request',leaveRequestId:null,firstDate,lastDate,note,expectedVersion:0},invoke);
export const withdrawLeave=(workspaceId:string,request:LeaveRequest,invoke:Invoke=invokeFunction)=>
 send('rev-annual-leave-request-submit',{workspaceId,requestId:crypto.randomUUID(),action:'withdraw',leaveRequestId:request.leaveRequestId,firstDate:null,lastDate:null,note:null,expectedVersion:request.version},invoke);
export const decideLeave=(workspaceId:string,request:LeaveRequest,decision:'approve'|'decline',declineReason:string|null,invoke:Invoke=invokeFunction)=>
 send('rev-annual-leave-request-decide',{workspaceId,requestId:crypto.randomUUID(),leaveRequestId:request.leaveRequestId,decision,declineReason,expectedVersion:request.version},invoke);

export function formatLeaveDates(first:string,last:string):string{
 const fmt=(d:string)=>new Date(d+'T12:00:00Z').toLocaleDateString('en-GB',{weekday:'short',day:'numeric',month:'short',year:'numeric',timeZone:'UTC'});
 return first===last?fmt(first):`${fmt(first)} to ${fmt(last)}`;
}
export const statusLabel:Record<LeaveRequestStatus,string>={requested:'Waiting for approval',approved:'Approved',declined:'Declined',withdrawn:'Withdrawn'};
