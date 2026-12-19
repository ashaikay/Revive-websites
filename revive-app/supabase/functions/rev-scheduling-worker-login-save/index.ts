import { createClient } from 'https://esm.sh/@supabase/supabase-js@2';
import { handleWorkerLoginSave,WorkerLoginRefusal } from './workerLoginBoundary.ts';
const url = Deno.env.get('SUPABASE_URL')!;
const anonKey = Deno.env.get('SUPABASE_ANON_KEY') ?? Deno.env.get('SUPABASE_PUBLISHABLE_KEY')!;
const caller = (authorization: string) => createClient(url,anonKey,{global:{headers:{Authorization:authorization}},auth:{persistSession:false,autoRefreshToken:false}});
const refusals: Record<string, 'stale_worker'|'worker_archived'|'staff_unavailable'|'login_in_use'> = {
  'Worker unavailable or changed':'stale_worker','Worker archived':'worker_archived','Staff member unavailable':'staff_unavailable','Login already linked to another worker':'login_in_use',
};
Deno.serve((request) => handleWorkerLoginSave(request,{
  allowedOrigin:Deno.env.get('REV_SCHEDULING_ALLOWED_ORIGINS') ?? Deno.env.get('REV_CALENDAR_OAUTH_ALLOWED_ORIGIN'),
  getUserId:async(authorization)=>{const {data,error}=await caller(authorization).auth.getUser();return error?null:data.user?.id??null;},
  canManage: async (authorization, workspaceId, userId) => { const { data, error } = await caller(authorization).rpc('get_rev_scheduling_management', { target_workspace_id: workspaceId, target_user_id: userId }); return !error && data?.workspaceId === workspaceId && data?.userId === userId && data?.canManage === true; },
  save:async(input)=>{
    const service=createClient(url,Deno.env.get('SUPABASE_SERVICE_ROLE_KEY')!,{auth:{persistSession:false,autoRefreshToken:false}});
    const {data,error}=await service.rpc('save_rev_scheduling_worker_login',input);
    if(error){const code=refusals[error.message];if(code)throw new WorkerLoginRefusal(code);throw new Error('Login link unavailable');}
    if(!data)throw new Error('Login link unavailable');return data;
  },
}));
