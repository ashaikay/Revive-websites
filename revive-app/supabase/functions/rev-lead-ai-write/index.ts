import { createClient } from 'https://esm.sh/@supabase/supabase-js@2';
// @ts-ignore Deno resolves the .mjs module directly.
import { handleLeadAiWrite } from './leadAiWrite.mjs';

// verify_jwt on. Off until REV_LEAD_AI_ENABLED is 'true' and OPENAI_API_KEY is set. Uses the Leads allowed origins.
const url = Deno.env.get('SUPABASE_URL')!;
const anonKey = Deno.env.get('SUPABASE_ANON_KEY') ?? Deno.env.get('SUPABASE_PUBLISHABLE_KEY')!;
const plain = { auth: { persistSession: false, autoRefreshToken: false } };
const apiKey = Deno.env.get('OPENAI_API_KEY')?.trim() ?? '';
Deno.serve((request) => handleLeadAiWrite(request, {
  allowedOrigins: (Deno.env.get('REV_LEAD_FINDER_ALLOWED_ORIGINS') ?? Deno.env.get('REV_SCHEDULING_ALLOWED_ORIGINS') ?? '').split(',').map((v) => v.trim()).filter(Boolean),
  ready: Deno.env.get('REV_LEAD_AI_ENABLED')?.trim().toLowerCase() === 'true' && Boolean(apiKey),
  apiKey, fetcher: fetch, year: new Date().getFullYear(),
  log: (why: string) => console.log(JSON.stringify({ event: 'lead_ai_failed', why })),
  getUserId: async (authorization: string) => {
    const { data, error } = await createClient(url, anonKey, { global: { headers: { Authorization: authorization } }, ...plain }).auth.getUser();
    return error ? null : data.user?.id ?? null;
  },
  claim: async (workspaceId: string, userId: string, opportunityId: string) => {
    const { data, error } = await createClient(url, Deno.env.get('SUPABASE_SERVICE_ROLE_KEY')!, plain)
      .rpc('claim_rev_lead_ai_write', { target_workspace_id: workspaceId, initiating_user_id: userId, target_opportunity_id: opportunityId });
    if (error || !data) throw new Error(error?.message ?? 'claim failed');
    return data;
  },
}));
