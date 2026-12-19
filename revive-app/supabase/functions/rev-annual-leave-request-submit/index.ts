import { createClient } from 'https://esm.sh/@supabase/supabase-js@2';
import { handleSubmit } from './submitBoundary.ts';
import { refusalFromDatabase } from '../_shared/leaveRequestBoundary.ts';
const url = Deno.env.get('SUPABASE_URL')!;
const anonKey = Deno.env.get('SUPABASE_ANON_KEY') ?? Deno.env.get('SUPABASE_PUBLISHABLE_KEY')!;
const caller = (authorization: string) => createClient(url,anonKey,{global:{headers:{Authorization:authorization}},auth:{persistSession:false,autoRefreshToken:false}});
Deno.serve((request) => handleSubmit(request,{
  allowedOrigin:Deno.env.get('REV_SCHEDULING_ALLOWED_ORIGINS') ?? Deno.env.get('REV_CALENDAR_OAUTH_ALLOWED_ORIGIN'),
  getUserId:async(authorization)=>{const {data,error}=await caller(authorization).auth.getUser();return error?null:data.user?.id??null;},
  save:async(input)=>{
    const service=createClient(url,Deno.env.get('SUPABASE_SERVICE_ROLE_KEY')!,{auth:{persistSession:false,autoRefreshToken:false}});
    const {data,error}=await service.rpc('submit_rev_annual_leave_request',input);
    if(error)throw refusalFromDatabase(error.message);
    if(!data)throw new Error('Leave request unavailable');return data;
  },
}));
