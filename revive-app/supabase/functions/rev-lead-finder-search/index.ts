import { createClient } from 'https://esm.sh/@supabase/supabase-js@2';
// @ts-ignore Deno resolves the .mjs module directly.
import { DB_PASS_THROUGH, handleLeadFinderSearch } from './leadFinder.mjs';

const url = Deno.env.get('SUPABASE_URL')!;
const anonKey = Deno.env.get('SUPABASE_ANON_KEY') ?? Deno.env.get('SUPABASE_PUBLISHABLE_KEY')!;
const caller = (authorization: string) => createClient(url, anonKey, { global: { headers: { Authorization: authorization } }, auth: { persistSession: false, autoRefreshToken: false } });

// REV_LEAD_FINDER_PROVIDERS: comma list of switched-on sources. Unset = off.
//   sample          made-up businesses for testing (any country)
//   companies_house UK register (free key: COMPANIES_HOUSE_API_KEY)
//   google_places   worldwide (GOOGLE_PLACES_API_KEY; capped in rev_leads_private.provider_caps)
const service = () => createClient(url, Deno.env.get('SUPABASE_SERVICE_ROLE_KEY')!, { auth: { persistSession: false, autoRefreshToken: false } });
const rpc = async (name: string, input: Record<string, unknown>) => {
  const { data, error } = await service().rpc(name, input);
  if (error) throw new Error((DB_PASS_THROUGH as string[]).includes(error.message) ? error.message : 'Database refused');
  return data;
};
Deno.serve((request) => handleLeadFinderSearch(request, {
  allowedOrigins: (Deno.env.get('REV_LEAD_FINDER_ALLOWED_ORIGINS') ?? Deno.env.get('REV_SCHEDULING_ALLOWED_ORIGINS') ?? '')
    .split(',').map((v) => v.trim()).filter(Boolean),
  providers: (Deno.env.get('REV_LEAD_FINDER_PROVIDERS') ?? Deno.env.get('REV_LEAD_FINDER_PROVIDER') ?? '')
    .split(',').map((v) => v.trim()).filter(Boolean),
  keys: {
    google: (Deno.env.get('GOOGLE_PLACES_API_KEY') ?? '').trim(),
    companiesHouse: (Deno.env.get('COMPANIES_HOUSE_API_KEY') ?? '').trim(),
  },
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
  begin: (input: Record<string, unknown>) => rpc('begin_rev_lead_search', input),
  save: (input: Record<string, unknown>) => rpc('save_rev_lead_finder_results', input),
  fail: (input: Record<string, unknown>) => rpc('fail_rev_lead_search', input),
  beginDetails: (input: Record<string, unknown>) => rpc('begin_rev_lead_details', input),
  finishDetails: (input: Record<string, unknown>) => rpc('finish_rev_lead_details', input),
  // Weekly auto-find: the scheduler calls with x-rev-autofind-secret (32+ characters).
  autofindSecret: (Deno.env.get('REV_LEAD_AUTOFIND_SECRET') ?? '').trim(),
  // Or the secret kept in the database vault ('rev_lead_autofind_secret'), which the scheduler sends.
  checkAutofindSecret: async (given: string) => (await service().rpc('verify_rev_lead_autofind_secret', { candidate: given })).data === true,
  claimAutofind: () => rpc('claim_rev_lead_autofind', { max_rows: 20 }),
  finishAutofind: (input: Record<string, unknown>) => rpc('finish_rev_lead_autofind', input),
}));
