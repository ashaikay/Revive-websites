import { supabaseClient } from '@/data/supabaseClient';
import { startEmailSendConsent } from '@/services/calendarOAuthBrowser';

export interface SendingSettings { enabled: boolean; dailyLimit: number; sendFromHour: number; sendUntilHour: number; senderName: string | null; businessAddress: string | null; version: number; senderConnectionId: string | null; senderEmail: string | null; senderStatus: 'ok' | 'needs_permission' | null; signature: string | null; }
export interface SequenceStep { delayDays: number; subject: string; body: string; }
export interface Sequence { id: string; name: string; active: boolean; version: number; steps: SequenceStep[]; }
export interface Enrolment { id: string; sequenceId: string; email: string; status: string; nextPosition: number; nextSendAt: string | null; }
export interface Mailbox { connectionId: string; email: string; }
export interface EmailSequencesState { settings: SendingSettings; sequences: Sequence[]; enrolments: Enrolment[]; mailboxes: Mailbox[]; }
export type SaveResult = { ok: true } | { ok: false; code: string };

export const DEFAULT_SETTINGS: SendingSettings = { enabled: false, dailyLimit: 30, sendFromHour: 9, sendUntilHour: 17, senderName: null, businessAddress: null, version: 0, senderConnectionId: null, senderEmail: null, senderStatus: null, signature: null };

export interface EmailSequencesApi {
  load(workspaceId: string): Promise<EmailSequencesState>;
  call(fn: 'rev-email-sequence-manage', body: Record<string, unknown>): Promise<SaveResult>;
  allowSending(workspaceId: string, connectionId: string): Promise<string>; // returns the Microsoft sign-in address
}

const db = () => { if (!supabaseClient) throw new Error('Not connected'); return supabaseClient; };

async function invoke(fn: string, body: Record<string, unknown>): Promise<SaveResult> {
  const { data, error } = await db().functions.invoke(fn, { body });
  if (!error) return { ok: true };
  const context = (error as { context?: Response }).context;
  try { const json = context ? await context.json() : null; if (json?.status === 'refused' && typeof json.code === 'string') return { ok: false, code: json.code }; } catch { /* fall through */ }
  void data; return { ok: false, code: 'unavailable' };
}

export const emailSequencesApi: EmailSequencesApi = {
  async load(workspaceId) {
    const client = db();
    const [settings, sequences, steps, enrolments, connections] = await Promise.all([
      client.from('email_sending_settings').select('enabled,daily_limit,send_from_hour,send_until_hour,sender_name,business_address,version,sender_connection_id,sender_email,sender_status,signature').eq('workspace_id', workspaceId).maybeSingle(),
      client.from('email_sequences').select('id,name,active,version').eq('workspace_id', workspaceId).order('created_at'),
      client.from('email_sequence_steps').select('sequence_id,position,delay_days,subject,body').eq('workspace_id', workspaceId).order('position'),
      client.from('email_sequence_enrolments').select('id,sequence_id,email,status,next_position,next_send_at').eq('workspace_id', workspaceId).order('enrolled_at', { ascending: false }).limit(100),
      client.from('workspace_calendar_connections').select('id,provider_account_reference').eq('workspace_id', workspaceId).eq('connection_status', 'connected').is('revoked_at', null),
    ]);
    if (settings.error || sequences.error || steps.error || enrolments.error) throw new Error('Could not load');
    const s = settings.data;
    return {
      settings: s ? { enabled: s.enabled, dailyLimit: s.daily_limit, sendFromHour: s.send_from_hour, sendUntilHour: s.send_until_hour, senderName: s.sender_name, businessAddress: s.business_address, version: Number(s.version), senderConnectionId: s.sender_connection_id, senderEmail: s.sender_email, senderStatus: s.sender_status, signature: s.signature ?? null } : DEFAULT_SETTINGS,
      sequences: (sequences.data ?? []).map((q) => ({ id: q.id, name: q.name, active: q.active, version: Number(q.version), steps: (steps.data ?? []).filter((t) => t.sequence_id === q.id).map((t) => ({ delayDays: t.delay_days, subject: t.subject, body: t.body })) })),
      mailboxes: connections.error ? [] : (connections.data ?? []).filter((c) => c.provider_account_reference).map((c) => ({ connectionId: c.id, email: c.provider_account_reference as string })),
      enrolments: (enrolments.data ?? []).map((e) => ({ id: e.id, sequenceId: e.sequence_id, email: e.email, status: e.status, nextPosition: e.next_position, nextSendAt: e.next_send_at })),
    };
  },
  call: (fn, body) => invoke(fn, body),
  async allowSending(workspaceId, connectionId) {
    const client = db();
    const { data } = await client.auth.getUser();
    if (!data.user) throw new Error('Sign in again');
    return startEmailSendConsent(workspaceId, data.user.id, connectionId, window.sessionStorage, async (name, body) => {
      const { data: result, error } = await client.functions.invoke(name, { body });
      if (error) throw new Error('Outlook unavailable');
      return result;
    });
  },
};
