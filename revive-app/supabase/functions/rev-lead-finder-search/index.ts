import { createClient } from 'https://esm.sh/@supabase/supabase-js@2';
// @ts-ignore Deno resolves the .mjs module directly.
import { handleLeadFinderSearch } from './leadFinder.mjs';

const url = Deno.env.get('SUPABASE_URL')!;
const anonKey = Deno.env.get('SUPABASE_ANON_KEY') ?? Deno.env.get('SUPABASE_PUBLISHABLE_KEY')!;
const caller = (authorization: string) => createClient(url, anonKey, { global: { headers: { Authorization: authorization } }, auth: { persistSession: false, autoRefreshToken: false } });
const service = () => createClient(url, Deno.env.get('SUPABASE_SERVICE_ROLE_KEY')!, { auth: { persistSession: false, autoRefreshToken: false } });

// REV_LEAD_FINDER_PROVIDER: unset = off, "sample" = made-up companies for testing,
// "companies_house" = real register (needs COMPANIES_HOUSE_API_KEY, free from Companies House).
Deno.serve((request) => handleLeadFinderSearch(request, {
  allowedOrigins: (Deno.env.get('REV_LEAD_FINDER_ALLOWED_ORIGINS') ?? Deno.env.get('REV_SCHEDULING_ALLOWED_ORIGINS') ?? '')
    .split(',').map((v) => v.trim()).filter(Boolean),
  provider: (Deno.env.get('REV_LEAD_FINDER_PROVIDER') ?? '').trim(),
  apiKey: (Deno.env.get('COMPANIES_HOUSE_API_KEY') ?? '').trim(),
  fetcher: fetch,
  getUserId: async (authorization: string) => {
    const { data, error } = await caller(authorization).auth.getUser();
    return error ? null : data.user?.id ?? null;
  },
  canManage: async (authorization: string, workspaceId: string, userId: string) => {
    // Owner/admin check through the caller's own session (RLS), module check server-side.
    const { data: member } = await caller(authorization).from('workspace_members').select('role,status')
      .eq('workspace_id', workspaceId).eq('user_id', userId).maybeSingle();
    if (!member || member.status !== 'active' || !['owner', 'admin'].includes(member.role)) return false;
    const { data, error } = await service().rpc('has_rev_module_access', { target_workspace_id: workspaceId, target_user_id: userId, target_module: 'growth' });
    return !error && data === true;
  },
  save: async (input: Record<string, unknown>) => {
    const { data, error } = await service().rpc('save_rev_lead_finder_results', input);
    if (error) throw new Error(['Search limit reached', 'Too many searches'].includes(error.message) ? error.message : 'Save failed');
    return data;
  },
}));
