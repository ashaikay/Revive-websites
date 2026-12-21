import { createClient } from 'https://esm.sh/@supabase/supabase-js@2';
// @ts-ignore Deno resolves the .mjs module directly.
import { handleFill } from './fillFromWebsite.mjs';

// Reads the business's own website and suggests "Your business" details. Nothing is saved here.
// Uses the same allowed origins as Leads (falls back to Scheduling's).
const url = Deno.env.get('SUPABASE_URL')!;
const anonKey = Deno.env.get('SUPABASE_ANON_KEY') ?? Deno.env.get('SUPABASE_PUBLISHABLE_KEY')!;
const caller = (authorization: string) => createClient(url, anonKey, { global: { headers: { Authorization: authorization } }, auth: { persistSession: false, autoRefreshToken: false } });
Deno.serve((request) => handleFill(request, {
  allowedOrigins: (Deno.env.get('REV_LEAD_FINDER_ALLOWED_ORIGINS') ?? Deno.env.get('REV_SCHEDULING_ALLOWED_ORIGINS') ?? '')
    .split(',').map((v) => v.trim()).filter(Boolean),
  fetcher: fetch,
  getUserId: async (authorization: string) => {
    const { data, error } = await caller(authorization).auth.getUser();
    return error ? null : data.user?.id ?? null;
  },
  // get_rev_business_brain checks membership and module access, and says whether this person can edit.
  canEdit: async (authorization: string, workspaceId: string) => {
    const { data, error } = await caller(authorization).rpc('get_rev_business_brain', { target_workspace_id: workspaceId });
    return !error && data?.canEdit === true;
  },
}));
