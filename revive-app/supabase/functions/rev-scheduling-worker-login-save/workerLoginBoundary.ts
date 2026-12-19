import { resolveSchedulingOrigin } from '../_shared/schedulingOrigins.ts';

export interface WorkerLoginInput {
 target_workspace_id:string;initiating_user_id:string;target_request_id:string;target_worker_id:string;target_user_id:string|null;expected_version:number;
}
export interface WorkerLoginDependencies {
 allowedOrigin?:string;
 getUserId(authorization:string):Promise<string|null>;
 canManage(authorization:string,workspaceId:string,userId:string):Promise<boolean>;
 save(input:WorkerLoginInput):Promise<unknown>;
}
export type WorkerLoginRefusalCode='stale_worker'|'worker_archived'|'staff_unavailable'|'login_in_use';
export class WorkerLoginRefusal extends Error{readonly code:WorkerLoginRefusalCode;constructor(code:WorkerLoginRefusalCode){super(code);this.code=code;}}
const uuid=/^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
const validId=(value:unknown):value is string=>typeof value==='string'&&uuid.test(value);

export async function handleWorkerLoginSave(request:Request,deps:WorkerLoginDependencies):Promise<Response>{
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
  const raw=await request.text();if(raw.length>4000)return reply(400,{error:'Invalid login link.'});
  const body=JSON.parse(raw);
  if(!body||typeof body!=='object'||Array.isArray(body)||Object.keys(body).sort().join(',')!=='expectedVersion,requestId,userId,workerId,workspaceId'
   ||!validId(body.workspaceId)||!validId(body.requestId)||!validId(body.workerId)||(body.userId!==null&&!validId(body.userId))
   ||!Number.isSafeInteger(body.expectedVersion)||body.expectedVersion<0||body.expectedVersion>=Number.MAX_SAFE_INTEGER
   ||(body.userId===null&&body.expectedVersion===0))return reply(400,{error:'Invalid login link.'});
  const userId=await deps.getUserId(authorization);if(!validId(userId))return reply(401,{error:'Authentication required.'});
  if(!await deps.canManage(authorization,body.workspaceId,userId))return reply(403,{error:'Login link could not be saved.'});
  let value:unknown;
  try{value=await deps.save({target_workspace_id:body.workspaceId,initiating_user_id:userId,target_request_id:body.requestId,target_worker_id:body.workerId,target_user_id:body.userId,expected_version:body.expectedVersion});}
  catch(error){if(error instanceof WorkerLoginRefusal)return reply(409,{status:'refused',code:error.code,requestId:body.requestId});throw error;}
  if(!value||typeof value!=='object'||Array.isArray(value))throw new Error('Invalid result');
  const row=value as Record<string,unknown>;
  const expectedVersion=body.userId===null?0:null;
  if(row.worker_id!==body.workerId||row.workspace_id!==body.workspaceId||row.user_id!==body.userId||!Number.isSafeInteger(row.version)
   ||(expectedVersion===0?row.version!==0:(row.version as number)<1))throw new Error('Invalid result');
  return reply(200,{workerId:row.worker_id,workspaceId:row.workspace_id,userId:row.user_id,version:row.version});
 }catch{return reply(403,{error:'Login link could not be saved.'});}
}
