import { supabaseClient } from '@/data/supabaseClient';

export interface SendingSettings { enabled: boolean; dailyLimit: number; sendFromHour: number; sendUntilHour: number; senderName: string | null; businessAddress: string | null; version: number; }
export interface SequenceStep { delayDays: number; subject: string; body: string; }
export interface Sequence { id: string; name: string; active: boolean; version: number; steps: SequenceStep[]; }
export interface Enrolment { id: string; sequenceId: string; email: string; status: string; nextPosition: number; nextSendAt: string | null; }
export interface EmailSequencesState { settings: SendingSettings; sequences: Sequence[]; enrolments: Enrolment[]; }
export type SaveResult = { ok: true } | { ok: false; code: string };

export const DEFAULT_SETTINGS: SendingSettings = { enabled: false, dailyLimit: 30, sendFromHour: 9, sendUntilHour: 17, senderName: null, businessAddress: null, version: 0 };

export interface EmailSequencesApi {
  load(workspaceId: string): Promise<EmailSequencesState>;
  call(fn: 'rev-email-sequence-manage', body: Record<string, unknown>): Promise<SaveResult>;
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
    const [settings, sequences, steps, enrolments] = await Promise.all([
      client.from('email_sending_settings').select('enabled,daily_limit,send_from_hour,send_until_hour,sender_name,business_address,version').eq('workspace_id', workspaceId).maybeSingle(),
      client.from('email_sequences').select('id,name,active,version').eq('workspace_id', workspaceId).order('created_at'),
      client.from('email_sequence_steps').select('sequence_id,position,delay_days,subject,body').eq('workspace_id', workspaceId).order('position'),
      client.from('email_sequence_enrolments').select('id,sequence_id,email,status,next_position,next_send_at').eq('workspace_id', workspaceId).order('enrolled_at', { ascending: false }).limit(100),
    ]);
    if (settings.error || sequences.error || steps.error || enrolments.error) throw new Error('Could not load');
    const s = settings.data;
    return {
      settings: s ? { enabled: s.enabled, dailyLimit: s.daily_limit, sendFromHour: s.send_from_hour, sendUntilHour: s.send_until_hour, senderName: s.sender_name, businessAddress: s.business_address, version: Number(s.version) } : DEFAULT_SETTINGS,
      sequences: (sequences.data ?? []).map((q) => ({ id: q.id, name: q.name, active: q.active, version: Number(q.version), steps: (steps.data ?? []).filter((t) => t.sequence_id === q.id).map((t) => ({ delayDays: t.delay_days, subject: t.subject, body: t.body })) })),
      enrolments: (enrolments.data ?? []).map((e) => ({ id: e.id, sequenceId: e.sequence_id, email: e.email, status: e.status, nextPosition: e.next_position, nextSendAt: e.next_send_at })),
    };
  },
  call: (fn, body) => invoke(fn, body),
};
