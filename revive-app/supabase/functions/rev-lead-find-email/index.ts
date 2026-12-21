import { createClient } from 'https://esm.sh/@supabase/supabase-js@2';
// @ts-ignore Deno resolves the .mjs module directly.
import { handleFindEmail } from './findEmail.mjs';

// Reads a lead's own website for a public contact email. Uses the Leads allowed origins.
const url = Deno.env.get('SUPABASE_URL')!;
const anonKey = Deno.env.get('SUPABASE_ANON_KEY') ?? Deno.env.get('SUPABASE_PUBLISHABLE_KEY')!;
const caller = (authorization: string) => createClient(url, anonKey, { global: { headers: { Authorization: authorization } }, auth: { persistSession: false, autoRefreshToken: false } });
const service = () => createClient(url, Deno.env.get('SUPABASE_SERVICE_ROLE_KEY')!, { auth: { persistSession: false, autoRefreshToken: false } });
Deno.serve((request) => handleFindEmail(request, {
  allowedOrigins: (Deno.env.get('REV_LEAD_FINDER_ALLOWED_ORIGINS') ?? Deno.env.get('REV_SCHEDULING_ALLOWED_ORIGINS') ?? '')
    .split(',').map((v) => v.trim()).filter(Boolean),
  fetcher: fetch,
  getUserId: async (authorization: string) => {
    const { data, error } = await caller(authorization).auth.getUser();
    return error ? null : data.user?.id ?? null;
  },
  canManage: async (authorization: string, workspaceId: string, userId: string) => {
    const { data: member } = await caller(authorization).from('workspace_members').select('role,status')
      .eq('workspace_id', workspaceId).eq('user_id', userId).maybeSingle();
    if (!member || member.status !== 'active' || !['owner', 'admin'].includes(member.role)) return false;
    const { data, error } = await service().rpc('has_rev_module_access', { target_workspace_id: workspaceId, target_user_id: userId, target_module: 'growth' });
    return !error && data === true;
  },
}));
