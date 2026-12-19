import { resolveSchedulingOrigin } from './schedulingOrigins.ts';

// Shared HTTP boundary for leave requests. The actor always comes from the verified session.
const uuid=/^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
export const validId=(v:unknown):v is string=>typeof v==='string'&&uuid.test(v);
const isoDate=/^\d{4}-\d{2}-\d{2}$/;
export const validDate=(v:unknown):v is string=>typeof v==='string'&&isoDate.test(v)&&!Number.isNaN(Date.parse(v+'T00:00:00Z'))&&new Date(v+'T00:00:00Z').toISOString().slice(0,10)===v;
export const validText=(v:unknown)=>v===null||(typeof v==='string'&&v.length>=1&&v.length<=300&&v.trim()===v);

export const leaveRequestRefusals:Record<string,string>={
 'Linked worker login required':'not_linked','Leave dates must be in the future':'past_dates','Leave already requested for those dates':'already_requested',
 'Leave request unavailable or changed':'stale_request','Cancel affected assignments before recording annual leave':'shifts_booked',
 'Annual leave balance insufficient':'not_enough_leave','Annual leave overlaps existing leave':'overlaps_leave','Annual leave account unavailable':'leave_not_set_up',
 'Annual leave calendar unavailable':'leave_not_set_up','Annual leave calendar year unconfirmed':'leave_not_set_up','Working pattern unavailable':'no_working_hours',
 'Active worker required':'worker_archived',
};
export class LeaveRequestRefusal extends Error{readonly code:string;constructor(code:string){super(code);this.code=code;}}
export const refusalFromDatabase=(message:string|undefined)=>{const code=message?leaveRequestRefusals[message]:undefined;return code?new LeaveRequestRefusal(code):new Error('Leave request unavailable');};

export interface LeaveBoundaryDependencies<I>{
 allowedOrigin?:string;
 getUserId(authorization:string):Promise<string|null>;
 save(input:I):Promise<unknown>;
}
export async function handleLeaveRequest<I>(request:Request,deps:LeaveBoundaryDependencies<I>,keys:string,parse:(body:Record<string,unknown>,userId:string)=>I|null):Promise<Response>{
 const origin=resolveSchedulingOrigin(request.headers.get('Origin'),deps.allowedOrigin);
 if(!origin)return new Response(null,{status:403});
 const headers={'Access-Control-Allow-Origin':origin,Vary:'Origin','Cache-Control':'no-store','Content-Type':'application/json'};
 const reply=(status:number,body:unknown)=>new Response(JSON.stringify(body),{status,headers});
 if(request.method==='OPTIONS')return new Response(null,{status:204,headers:{...headers,'Access-Control-Allow-Methods':'POST, OPTIONS','Access-Control-Allow-Headers':'authorization, content-type, apikey, x-client-info'}});
 if(request.method!=='POST')return reply(405,{error:'Method not allowed.'});
 const authorization=request.headers.get('Authorization')??'';
 if(!/^Bearer\s+\S+$/i.test(authorization))return reply(401,{error:'Authentication required.'});
 if(request.headers.get('Content-Type')?.split(';')[0].trim().toLowerCase()!=='application/json')return reply(415,{error:'JSON required.'});
 try{
  const raw=await request.text();if(raw.length>4000)return reply(400,{error:'Invalid leave request.'});
  const body=JSON.parse(raw);
  if(!body||typeof body!=='object'||Array.isArray(body)||Object.keys(body).sort().join(',')!==keys||!validId(body.workspaceId)||!validId(body.requestId))return reply(400,{error:'Invalid leave request.'});
  const userId=await deps.getUserId(authorization);if(!validId(userId))return reply(401,{error:'Authentication required.'});
  const input=parse(body,userId);if(!input)return reply(400,{error:'Invalid leave request.'});
  let value:unknown;
  try{value=await deps.save(input);}catch(error){if(error instanceof LeaveRequestRefusal)return reply(409,{status:'refused',code:error.code,requestId:body.requestId});throw error;}
  const row=value as Record<string,unknown>|null;
  if(!row||typeof row!=='object'||!validId(row.request_id)||row.workspace_id!==body.workspaceId||typeof row.status!=='string'||!Number.isSafeInteger(row.version))throw new Error('Invalid result');
  return reply(200,{leaveRequestId:row.request_id,workspaceId:row.workspace_id,workerId:row.worker_id,firstDate:row.first_date,lastDate:row.last_date,note:row.note,status:row.status,declineReason:row.decline_reason,version:row.version});
 }catch{return reply(403,{error:'Leave request could not be saved.'});}
}
