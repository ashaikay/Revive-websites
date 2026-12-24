import { supabaseClient } from '@/data/supabaseClient';

/** The business's do-not-contact list. REV never emails anyone on it. */
export type OptOutSource = 'link' | 'reply' | 'button' | 'bounce' | null;
export interface OptOut { contactId: string; name: string; company: string | null; email: string | null; phone: string | null; source: OptOutSource; at: string; said: string | null }

const db = () => { if (!supabaseClient) throw new Error('Not connected'); return supabaseClient; };

export async function loadDoNotContact(workspaceId: string): Promise<OptOut[]> {
  const { data, error } = await db().rpc('list_rev_do_not_contact', { target_workspace_id: workspaceId });
  if (error || !Array.isArray(data)) throw new Error('Unavailable');
  return data.filter((x): x is OptOut => !!x && typeof x.contactId === 'string' && typeof x.at === 'string');
}

/** Stops follow-ups and campaigns for them, and closes the lead. Give a lead or a contact. */
export async function addDoNotContact(workspaceId: string, who: { opportunityId: string } | { contactId: string }): Promise<void> {
  const { error } = await db().rpc('add_rev_do_not_contact', {
    target_workspace_id: workspaceId,
    target_opportunity_id: 'opportunityId' in who ? who.opportunityId : null,
    target_contact_id: 'contactId' in who ? who.contactId : null,
  });
  if (error) throw new Error('Not saved');
}

/** Undo a slip or a misread reply. The database refuses if they pressed Unsubscribe themselves. */
export async function removeDoNotContact(workspaceId: string, contactId: string): Promise<{ ok: true } | { ok: false; reason: 'opted_out' | 'not_allowed' | 'failed' }> {
  const { error } = await db().rpc('remove_rev_do_not_contact', { target_workspace_id: workspaceId, target_contact_id: contactId });
  if (!error) return { ok: true };
  return { ok: false, reason: error.message === 'They opted out' ? 'opted_out' : error.message === 'Owner or admin required' ? 'not_allowed' : 'failed' };
}
