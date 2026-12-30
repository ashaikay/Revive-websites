import { createClient } from 'https://esm.sh/@supabase/supabase-js@2';
// @ts-ignore Deno resolves the .mjs module directly.
import { runSalesAuto } from './salesAuto.mjs';

// Called on a schedule by the database with the same vault secret as rev-email-sequence-run. verify_jwt is off.
// It checks and writes only: it can't send. Nothing is claimed until an owner turns autopilot on.
Deno.serve(async (request) => {
  const candidate = request.headers.get('x-rev-run-secret') ?? '';
  if (request.method !== 'POST' || candidate.length < 32 || candidate.length > 200) return new Response(null, { status: 403 });
  const service = createClient(Deno.env.get('SUPABASE_URL')!, Deno.env.get('SUPABASE_SERVICE_ROLE_KEY')!, { auth: { persistSession: false, autoRefreshToken: false } });
  const rpc = async (name: string, args: Record<string, unknown>) => { const { data, error } = await service.rpc(name, args); if (error) throw new Error(name + ' failed'); return data; };
  if ((await service.rpc('verify_rev_email_run_secret', { candidate }).then((r) => r.data, () => false)) !== true) return new Response(null, { status: 403 });
  const reply = (status: number, body: Record<string, unknown>) => { console.log(JSON.stringify({ event: 'sales_auto_run', ...body })); return new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json' } }); };
  const companiesHouseKey = Deno.env.get('COMPANIES_HOUSE_API_KEY')?.trim() ?? '';
  if (!companiesHouseKey) return reply(503, { status: 'companies_house_key_missing' });
  try {
    return reply(200, { status: 'ran', ...await runSalesAuto({
      companiesHouseKey, fetcher: fetch,
      // Same switch as the AI button on a lead. Off or missing: the standard wording is used.
      openAiKey: Deno.env.get('REV_LEAD_AI_ENABLED')?.trim().toLowerCase() === 'true' ? Deno.env.get('OPENAI_API_KEY')?.trim() ?? '' : '',
      neverSay: async (workspaceId: string) => { const { data } = await service.from('business_profiles').select('never_say').eq('workspace_id', workspaceId).maybeSingle(); return Array.isArray(data?.never_say) ? data.never_say : []; }, year: new Date().getFullYear(),
      claim: (limit: number) => rpc('claim_rev_sales_auto', { target_limit: limit }),
      finish: (workspaceId: string, opportunityId: string, result: Record<string, unknown>) => rpc('finish_rev_sales_auto', { target_workspace_id: workspaceId, target_opportunity_id: opportunityId, result }),
    }) });
  } catch (error) { return reply(500, { status: 'failed', errorName: error instanceof Error ? error.name : 'unknown' }); }
});
