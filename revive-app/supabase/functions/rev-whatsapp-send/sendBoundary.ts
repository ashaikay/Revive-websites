import { handleSequenceRequest, validId, type SequenceBoundaryDependencies } from '../_shared/emailSequenceBoundary.ts';

// Browser actions for WhatsApp: reply in a chat, connect the number, mark a chat read.
// SENDING GATE: REV_WHATSAPP_PROVIDER must be 'meta_cloud' and a token must be set; otherwise nothing goes to Meta.
export type WhatsAppInput =
  | { action: 'send'; args: { target_workspace_id: string; initiating_user_id: string; target_conversation_id: string; target_request_id: string; target_body: string } }
  | { action: 'settings'; args: Record<string, unknown> }
  | { action: 'read'; args: { target_workspace_id: string; initiating_user_id: string; target_conversation_id: string } };
const keys = (b: Record<string, unknown>) => Object.keys(b).sort().join(',');
export const handleWhatsApp = (request: Request, deps: SequenceBoundaryDependencies<WhatsAppInput>) => handleSequenceRequest(request, deps, (b, userId): WhatsAppInput | null => {
  if (b.action === 'send') {
    if (keys(b) !== 'action,body,conversationId,requestId,workspaceId' || !validId(b.conversationId) || !validId(b.requestId) || typeof b.body !== 'string' || !b.body.trim() || b.body.length > 4096) return null;
    return { action: 'send', args: { target_workspace_id: b.workspaceId as string, initiating_user_id: userId, target_conversation_id: b.conversationId, target_request_id: b.requestId, target_body: b.body } };
  }
  if (b.action === 'settings') {
    if (keys(b) !== 'action,displayNumber,enabled,expectedVersion,monthlyLimit,phoneNumberId,workspaceId') return null;
    if (typeof b.phoneNumberId !== 'string' || !/^[0-9]{5,30}$/.test(b.phoneNumberId) || typeof b.enabled !== 'boolean' || !Number.isSafeInteger(b.monthlyLimit) || (b.monthlyLimit as number) < 0 || (b.monthlyLimit as number) > 100000 || !Number.isSafeInteger(b.expectedVersion) || (b.expectedVersion as number) < 0) return null;
    if (!(b.displayNumber === null || (typeof b.displayNumber === 'string' && b.displayNumber.trim().length >= 4 && b.displayNumber.length <= 30))) return null;
    return { action: 'settings', args: { target_workspace_id: b.workspaceId, initiating_user_id: userId, target_phone_number_id: b.phoneNumberId, target_display_number: b.displayNumber === null ? null : (b.displayNumber as string).trim(), target_enabled: b.enabled, target_monthly_limit: b.monthlyLimit, expected_version: b.expectedVersion } };
  }
  if (b.action === 'read') {
    if (keys(b) !== 'action,conversationId,workspaceId' || !validId(b.conversationId)) return null;
    return { action: 'read', args: { target_workspace_id: b.workspaceId as string, initiating_user_id: userId, target_conversation_id: b.conversationId } };
  }
  return null;
});

// One text message through Meta's Cloud API. Returns Meta's message id.
export async function sendWhatsAppText(config: { token: string; version: string }, phoneNumberId: string, to: string, body: string, fetchImpl: typeof fetch = fetch): Promise<string> {
  if (!/^[0-9]{5,30}$/.test(phoneNumberId) || !/^[0-9]{6,20}$/.test(to) || !/^v[0-9]{1,2}\.0$/.test(config.version) || !config.token) throw new Error('Invalid send');
  const response = await fetchImpl(`https://graph.facebook.com/${config.version}/${phoneNumberId}/messages`, {
    method: 'POST', redirect: 'error', signal: AbortSignal.timeout(15000),
    headers: { Authorization: `Bearer ${config.token}`, 'Content-Type': 'application/json' },
    body: JSON.stringify({ messaging_product: 'whatsapp', recipient_type: 'individual', to, type: 'text', text: { preview_url: true, body } }),
  });
  const data = await response.json().catch(() => null) as { messages?: { id?: unknown }[] } | null;
  const id = data?.messages?.[0]?.id;
  if (!response.ok || typeof id !== 'string') throw new Error(`Send refused (${response.status})`);
  return id;
}
