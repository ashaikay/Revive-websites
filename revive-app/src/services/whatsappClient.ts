import { supabaseClient } from '@/data/supabaseClient';

export interface WhatsAppSettings { phoneNumberId: string; displayNumber: string | null; enabled: boolean; monthlyLimit: number; version: number; }
export interface WhatsAppConversation { id: string; waId: string; name: string | null; lastInboundAt: string | null; lastMessageAt: string; unread: number; }
export interface WhatsAppMessage { id: string; direction: 'inbound' | 'outbound'; body: string | null; status: string; createdAt: string; }
export interface WhatsAppState { settings: WhatsAppSettings | null; conversations: WhatsAppConversation[]; }
export type WhatsAppResult = { ok: true } | { ok: false; code: string };
export interface WhatsAppApi {
  load(workspaceId: string): Promise<WhatsAppState>;
  messages(workspaceId: string, conversationId: string): Promise<WhatsAppMessage[]>;
  call(body: Record<string, unknown>): Promise<WhatsAppResult>;
}
const db = () => { if (!supabaseClient) throw new Error('Not connected'); return supabaseClient; };

export const whatsappApi: WhatsAppApi = {
  async load(workspaceId) {
    const [s, c] = await Promise.all([
      db().from('whatsapp_settings').select('phone_number_id,display_number,enabled,monthly_limit,version').eq('workspace_id', workspaceId).maybeSingle(),
      db().from('whatsapp_conversations').select('id,wa_id,profile_name,last_inbound_at,last_message_at,unread').eq('workspace_id', workspaceId).order('last_message_at', { ascending: false }).limit(50),
    ]);
    if (s.error || c.error) throw new Error('Could not load');
    return {
      settings: s.data ? { phoneNumberId: s.data.phone_number_id, displayNumber: s.data.display_number, enabled: s.data.enabled, monthlyLimit: s.data.monthly_limit, version: Number(s.data.version) } : null,
      conversations: (c.data ?? []).map((r) => ({ id: r.id, waId: r.wa_id, name: r.profile_name, lastInboundAt: r.last_inbound_at, lastMessageAt: r.last_message_at, unread: r.unread })),
    };
  },
  async messages(workspaceId, conversationId) {
    const { data, error } = await db().from('whatsapp_messages').select('id,direction,body,status,created_at').eq('workspace_id', workspaceId).eq('conversation_id', conversationId).order('created_at').limit(200);
    if (error) throw new Error('Could not load');
    return (data ?? []).map((m) => ({ id: m.id, direction: m.direction, body: m.body, status: m.status, createdAt: m.created_at }));
  },
  async call(body) {
    const { error } = await db().functions.invoke('rev-whatsapp-send', { body });
    if (!error) return { ok: true };
    const context = (error as { context?: Response }).context;
    try { const json = context ? await context.json() : null; if (json?.status === 'refused' && typeof json.code === 'string') return { ok: false, code: json.code }; } catch { /* fall through */ }
    return { ok: false, code: 'unavailable' };
  },
};
