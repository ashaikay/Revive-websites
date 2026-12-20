import { createClient } from 'https://esm.sh/@supabase/supabase-js@2';
import { handleWebhook } from './webhookBoundary.ts';

const service = createClient(Deno.env.get('SUPABASE_URL')!, Deno.env.get('SUPABASE_SERVICE_ROLE_KEY')!, { auth: { persistSession: false, autoRefreshToken: false } });
const rpc = async (name: string, args: Record<string, unknown>) => { const { error } = await service.rpc(name, args); if (error) throw new Error(name + ' failed'); };

Deno.serve((request) => handleWebhook(request, {
  appSecret: Deno.env.get('REV_WHATSAPP_APP_SECRET'),
  verifyToken: Deno.env.get('REV_WHATSAPP_VERIFY_TOKEN'),
  recordInbound: (m) => rpc('record_rev_whatsapp_inbound', { target_phone_number_id: m.phoneNumberId, target_wa_id: m.waId, target_profile_name: m.profileName, target_wa_message_id: m.waMessageId, target_kind: m.kind, target_body: m.body, target_sent_at: m.sentAt }),
  recordStatus: (s) => rpc('record_rev_whatsapp_status', { target_phone_number_id: s.phoneNumberId, target_wa_message_id: s.waMessageId, target_status: s.status }),
}));
