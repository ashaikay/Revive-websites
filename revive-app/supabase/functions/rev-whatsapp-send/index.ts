import { createClient } from 'https://esm.sh/@supabase/supabase-js@2';
import { handleWhatsApp, sendWhatsAppText } from './sendBoundary.ts';
import { SequenceRefusal } from '../_shared/emailSequenceBoundary.ts';

const url = Deno.env.get('SUPABASE_URL')!;
const anonKey = Deno.env.get('SUPABASE_ANON_KEY') ?? Deno.env.get('SUPABASE_PUBLISHABLE_KEY')!;
const caller = (authorization: string) => createClient(url, anonKey, { global: { headers: { Authorization: authorization } }, auth: { persistSession: false, autoRefreshToken: false } });
const service = createClient(url, Deno.env.get('SUPABASE_SERVICE_ROLE_KEY')!, { auth: { persistSession: false, autoRefreshToken: false } });
const refusals: Record<string, string> = { 'Owner or admin required': 'not_allowed', 'Growth access required': 'not_allowed', 'Settings changed': 'stale', 'Number in use': 'number_in_use', 'WhatsApp off': 'whatsapp_off', 'Conversation unavailable': 'stale', 'Window closed': 'window_closed', 'Monthly limit reached': 'limit_reached', 'Valid settings required': 'invalid', 'Valid message required': 'invalid' };
const rpc = async (name: string, args: Record<string, unknown>) => { const { data, error } = await service.rpc(name, args); if (error) { const code = refusals[error.message]; throw code ? new SequenceRefusal(code) : new Error('Unavailable'); } return data; };

Deno.serve((request) => handleWhatsApp(request, {
  allowedOrigin: Deno.env.get('REV_EMAIL_ALLOWED_ORIGINS') ?? Deno.env.get('REV_SCHEDULING_ALLOWED_ORIGINS'),
  getUserId: async (authorization) => { const { data, error } = await caller(authorization).auth.getUser(); return error ? null : data.user?.id ?? null; },
  save: async (input) => {
    if (input.action === 'settings') return rpc('save_rev_whatsapp_settings', input.args);
    if (input.action === 'read') { await rpc('mark_rev_whatsapp_read', input.args); return { ok: true }; }
    const token = Deno.env.get('REV_WHATSAPP_TOKEN') ?? '';
    if (Deno.env.get('REV_WHATSAPP_PROVIDER') !== 'meta_cloud' || !token) throw new SequenceRefusal('whatsapp_off');
    const begun = await rpc('begin_rev_whatsapp_send', input.args) as { message_id: string; to?: string; phone_number_id?: string; replay: boolean; status: string };
    if (begun.replay) return { messageId: begun.message_id, status: begun.status };
    let waId: string | null = null;
    try { waId = await sendWhatsAppText({ token, version: Deno.env.get('REV_WHATSAPP_API_VERSION') ?? 'v23.0' }, begun.phone_number_id!, begun.to!, input.args.target_body); }
    catch { await rpc('finish_rev_whatsapp_send', { target_message_id: begun.message_id, target_wa_message_id: null, target_ok: false }); throw new SequenceRefusal('send_failed'); }
    await rpc('finish_rev_whatsapp_send', { target_message_id: begun.message_id, target_wa_message_id: waId, target_ok: true });
    return { messageId: begun.message_id, status: 'sent' };
  },
}));
