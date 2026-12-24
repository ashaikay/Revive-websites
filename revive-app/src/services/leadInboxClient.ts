import { supabaseClient } from '@/data/supabaseClient';
import { addDoNotContact } from '@/services/doNotContact';
import { requestCalendarAvailability, DEFAULT_AVAILABILITY_TIMEZONE, type CalendarAvailabilitySlot } from '@/services/calendarAvailabilityClient';

// Leads Inbox: messages from your leads and customers, read from your Outlook every 15 minutes.
export interface InboxMessage { id: string; direction: 'in' | 'out'; subject: string | null; body: string; at: string; status: 'new' | 'done' | 'sending' | 'sent' | 'failed'; from?: string; }
export interface Conversation { contactId: string; name: string; company: string | null; email: string; opportunityId: string | null; messages: InboxMessage[]; unread: number; lastAt: string; blocked?: boolean; }
export interface InboxState { mailbox: string | null; status: 'on' | 'needs_permission' | null; checkedAt: string | null; conversations: Conversation[];
  // null = the assistant isn't installed in this REV yet, so nothing about it is shown.
  assistant?: { enabled: boolean } | null; drafts?: Record<string, AssistantDraft>; }
export interface AssistantDraft { kind: 'sales' | 'service' | 'needs_you'; urgent: boolean; reason: string; nextStep: string; reply: string; }
export type PrepareResult = { ok: true; draft: AssistantDraft } | { ok: false; code: string };
export type ReplyResult = { ok: true } | { ok: false; code: string };

export interface LeadInboxApi {
  load(workspaceId: string): Promise<InboxState>;
  reply(workspaceId: string, messageId: string, body: string, requestId: string): Promise<ReplyResult>;
  setStatus(workspaceId: string, messageId: string, status: 'new' | 'done'): Promise<boolean>;
  freeTimes(workspaceId: string): Promise<CalendarAvailabilitySlot[]>;
  prepare(workspaceId: string, messageId: string): Promise<PrepareResult>;
  setAssistant(workspaceId: string, enabled: boolean): Promise<boolean>;
  doNotContact(workspaceId: string, contactId: string): Promise<boolean>;
}

const db = () => { if (!supabaseClient) throw new Error('Not connected'); return supabaseClient; };
type Row = { id: string; contact_id: string; opportunity_id: string | null; direction: 'in' | 'out'; subject: string | null; body: string; received_at: string; status: InboxMessage['status']; from_email: string; from_name: string | null };
type ContactRow = { id: string; name: string; company: string | null; email: string | null };

// One conversation per person, newest first; messages inside oldest first.
export function groupConversations(rows: Row[], contacts: ContactRow[]): Conversation[] {
  const people = new Map(contacts.map((c) => [c.id, c]));
  const byContact = new Map<string, Conversation>();
  for (const r of [...rows].sort((a, b) => a.received_at.localeCompare(b.received_at))) {
    const c = people.get(r.contact_id);
    let conv = byContact.get(r.contact_id);
    if (!conv) {
      const fromIn = r.direction === 'in' ? r : null;
      conv = { contactId: r.contact_id, name: c?.name || fromIn?.from_name || fromIn?.from_email || 'Lead', company: c?.company ?? null, email: c?.email ?? fromIn?.from_email ?? '', opportunityId: r.opportunity_id, messages: [], unread: 0, lastAt: r.received_at };
      byContact.set(r.contact_id, conv);
    }
    // Someone else at the company replied: say who.
    const from = r.direction === 'in' && c?.email && r.from_email.toLowerCase() !== c.email.trim().toLowerCase() ? (r.from_name ? `${r.from_name} (${r.from_email})` : r.from_email) : undefined;
    conv.messages.push({ id: r.id, direction: r.direction, subject: r.subject, body: r.body, at: r.received_at, status: r.status, ...(from ? { from } : {}) });
    if (r.direction === 'in' && r.status === 'new') conv.unread++;
    conv.lastAt = r.received_at;
    conv.opportunityId = r.opportunity_id ?? conv.opportunityId;
  }
  return [...byContact.values()].sort((a, b) => (b.unread > 0 ? 1 : 0) - (a.unread > 0 ? 1 : 0) || b.lastAt.localeCompare(a.lastAt));
}

// Three free half-hour slots on different days in the next week, from the connected Outlook calendar.
export function pickFreeTimes(slots: CalendarAvailabilitySlot[], timezone = DEFAULT_AVAILABILITY_TIMEZONE, max = 3): CalendarAvailabilitySlot[] {
  const day = (iso: string) => new Intl.DateTimeFormat('en-GB', { timeZone: timezone, year: 'numeric', month: '2-digit', day: '2-digit' }).format(new Date(iso));
  const seen = new Set<string>(); const out: CalendarAvailabilitySlot[] = [];
  for (const s of [...slots].sort((a, b) => a.startAt.localeCompare(b.startAt))) {
    if (Date.parse(s.startAt) < Date.now() + 2 * 3600_000 || seen.has(day(s.startAt))) continue;
    seen.add(day(s.startAt)); out.push(s);
    if (out.length === max) break;
  }
  return out;
}
export const formatTime = (iso: string, timezone = DEFAULT_AVAILABILITY_TIMEZONE) =>
  new Intl.DateTimeFormat('en-GB', { timeZone: timezone, weekday: 'short', day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit' }).format(new Date(iso));
export const timesText = (slots: CalendarAvailabilitySlot[]) =>
  slots.length ? `Would any of these times suit you for a quick call?\n${slots.map((s) => `- ${formatTime(s.startAt)}`).join('\n')}` : '';

// Urgent messages that still need an answer go to the top.
export const urgentFirst = (conversations: Conversation[], drafts: Record<string, AssistantDraft>) => {
  const urgent = (c: Conversation) => (c.messages.some((m) => m.status === 'new' && drafts[m.id]?.urgent) ? 1 : 0);
  return [...conversations].sort((a, b) => urgent(b) - urgent(a));
};
type DraftRow = { message_id: string; kind: AssistantDraft['kind']; urgent: boolean; reason: string; next_step: string | null; reply: string };
async function loadAssistant(client: ReturnType<typeof db>, workspaceId: string): Promise<Required<Pick<InboxState, 'assistant' | 'drafts'>>> {
  const [settings, rows] = await Promise.all([
    client.from('inbox_assistant_settings').select('enabled').eq('workspace_id', workspaceId).maybeSingle(),
    client.from('inbox_assistant_drafts').select('message_id,kind,urgent,reason,next_step,reply').eq('workspace_id', workspaceId).eq('status', 'ready').order('created_at', { ascending: false }).limit(500),
  ]);
  if (settings.error || rows.error) return { assistant: null, drafts: {} };
  const drafts: Record<string, AssistantDraft> = {};
  for (const d of (rows.data ?? []) as DraftRow[]) drafts[d.message_id] ??= { kind: d.kind, urgent: d.urgent, reason: d.reason, nextStep: d.next_step ?? '', reply: d.reply };
  return { assistant: { enabled: settings.data?.enabled === true }, drafts };
}

export const leadInboxApi: LeadInboxApi = {
  async load(workspaceId) {
    const client = db();
    const [settings, rows, assistant] = await Promise.all([
      client.from('email_sending_settings').select('sender_email,inbox_status,inbox_checked_at').eq('workspace_id', workspaceId).maybeSingle(),
      client.from('lead_inbox_messages').select('id,contact_id,opportunity_id,direction,subject,body,received_at,status,from_email,from_name').eq('workspace_id', workspaceId).order('received_at', { ascending: false }).limit(300),
      loadAssistant(client, workspaceId),
    ]);
    if (settings.error || rows.error) throw new Error('Could not load');
    const list = (rows.data ?? []) as Row[];
    const ids = [...new Set(list.map((r) => r.contact_id))];
    const none = { data: [], error: null };
    const [contacts, optOuts] = ids.length ? await Promise.all([
      client.from('contacts').select('id,name,company,email').eq('workspace_id', workspaceId).in('id', ids),
      client.from('contact_suppressions').select('contact_id').eq('workspace_id', workspaceId).in('contact_id', ids),
    ]) : [none, none];
    const blocked = new Set((optOuts.data ?? []).map((r) => String(r.contact_id)));
    return {
      mailbox: settings.data?.sender_email ?? null,
      status: settings.data?.inbox_status ?? null,
      checkedAt: settings.data?.inbox_checked_at ?? null,
      conversations: urgentFirst(groupConversations(list, (contacts.error ? [] : contacts.data ?? []) as ContactRow[]).map((c) => ({ ...c, blocked: blocked.has(c.contactId) })), assistant.drafts),
      ...assistant,
    };
  },
  async reply(workspaceId, messageId, body, requestId) {
    const { error } = await db().functions.invoke('rev-lead-inbox', { body: { action: 'reply', workspaceId, messageId, requestId, body } });
    if (!error) return { ok: true };
    const context = (error as { context?: Response }).context;
    try { const json = context ? await context.json() : null; if (json?.status === 'refused' && typeof json.code === 'string') return { ok: false, code: json.code }; } catch { /* fall through */ }
    return { ok: false, code: 'unavailable' };
  },
  async prepare(workspaceId, messageId) {
    const { data, error } = await db().functions.invoke('rev-inbox-assist', { body: { action: 'prepare', workspaceId, messageId } });
    if (!error && data?.status === 'ready') return { ok: true, draft: data as AssistantDraft };
    const context = (error as { context?: Response } | null)?.context;
    try { const json = context ? await context.json() : null; if (json?.status === 'refused' && typeof json.code === 'string') return { ok: false, code: json.code }; } catch { /* fall through */ }
    return { ok: false, code: 'failed' };
  },
  async setAssistant(workspaceId, enabled) {
    const { error } = await db().rpc('set_rev_inbox_assistant', { target_workspace_id: workspaceId, target_enabled: enabled });
    return !error;
  },
  async setStatus(workspaceId, messageId, status) {
    const { error } = await db().rpc('set_rev_lead_inbox_status', { target_workspace_id: workspaceId, target_message_id: messageId, target_status: status });
    return !error;
  },
  async doNotContact(workspaceId, contactId) {
    try { await addDoNotContact(workspaceId, { contactId }); return true; } catch { return false; }
  },
  async freeTimes(workspaceId) {
    const start = new Date(Date.now() + 3600_000); start.setUTCMinutes(0, 0, 0);
    const end = new Date(start.getTime() + 7 * 24 * 3600_000 - 60_000);
    const result = await requestCalendarAvailability({ workspaceId, searchStartAt: start.toISOString(), searchEndAt: end.toISOString(), requestedDurationMinutes: 30, timezone: DEFAULT_AVAILABILITY_TIMEZONE });
    return pickFreeTimes(result.slots);
  },
};
