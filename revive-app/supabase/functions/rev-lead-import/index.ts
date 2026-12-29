import { createClient } from 'https://esm.sh/@supabase/supabase-js@2';
// @ts-ignore Deno resolves the .mjs module directly.
import { handleLeadImport } from './importHandler.mjs';

// ChatGPT (or any trusted tool) sends researched businesses here. The key is a server secret, and the
// database picks the one business it opens. Deploy with verify_jwt off: this function checks its own key.
Deno.serve((request) => handleLeadImport(request, {
  importKey: Deno.env.get('REV_LEAD_IMPORT_KEY') ?? '',
  importLeads: async ({ batchId, leads, preview }: { batchId: string; leads: unknown[]; preview: boolean }) => {
    const db = createClient(Deno.env.get('SUPABASE_URL')!, Deno.env.get('SUPABASE_SERVICE_ROLE_KEY')!, { auth: { persistSession: false, autoRefreshToken: false } });
    return await db.rpc('import_rev_leads_api', { batch_id: batchId, leads, preview });
  },
}));
