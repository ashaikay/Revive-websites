import { supabaseClient } from '@/data/supabaseClient';
import { allowOutlookSending, connectOutlookForEmail } from '@/services/outlookEmailSetup';
import { loadOutlook } from '@/services/outlookBrowser';

export interface SendingSettings { enabled: boolean; dailyLimit: number; sendFromHour: number; sendUntilHour: number; senderName: string | null; businessAddress: string | null; version: number; senderConnectionId: string | null; senderEmail: string | null; senderStatus: 'ok' | 'needs_permission' | null; signature: string | null; replyCheck?: 'on' | 'needs_permission' | null; }
export interface Attachment { id: string; name: string; mimeType: string; sizeBytes: number; }
export interface SequenceStep { delayDays: number; subject: string; body: string; attachments?: Attachment[]; }
export type UploadResult = { ok: true; attachment: Attachment } | { ok: false; code: string };
// Files you can attach: images, PDFs and Office documents, up to 2.5 MB in total per email.
export const ATTACHMENT_ACCEPT = '.pdf,.png,.jpg,.jpeg,.gif,.docx,.xlsx,.pptx,.txt,.csv';
export const MAX_ATTACHMENT_BYTES = 2621440;
const TYPES: Record<string, string> = { pdf: 'application/pdf', png: 'image/png', jpg: 'image/jpeg', jpeg: 'image/jpeg', gif: 'image/gif', txt: 'text/plain', csv: 'text/csv',
  docx: 'application/vnd.openxmlformats-officedocument.wordprocessingml.document', xlsx: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet', pptx: 'application/vnd.openxmlformats-officedocument.presentationml.presentation' };
export const attachmentType = (name: string) => TYPES[name.toLowerCase().split('.').pop() ?? ''] ?? null;
export interface Sequence { id: string; name: string; active: boolean; version: number; steps: SequenceStep[]; }
export interface Enrolment { id: string; sequenceId: string; email: string; status: string; nextPosition: number; nextSendAt: string | null; }
export interface Mailbox { connectionId: string; email: string; allowed?: boolean; } // allowed: Outlook has given permission since it was connected
export interface EmailSequencesState { settings: SendingSettings; sequences: Sequence[]; enrolments: Enrolment[]; mailboxes: Mailbox[]; titan?: Mailbox | null; } // titan: null = none connected, undefined = not available yet
export type SaveResult = { ok: true } | { ok: false; code: string };

export const DEFAULT_SETTINGS: SendingSettings = { enabled: false, dailyLimit: 30, sendFromHour: 9, sendUntilHour: 17, senderName: null, businessAddress: null, version: 0, senderConnectionId: null, senderEmail: null, senderStatus: null, signature: null };

export interface EmailSequencesApi {
  load(workspaceId: string): Promise<EmailSequencesState>;
  call(fn: 'rev-email-sequence-manage' | 'rev-email-titan-connect', body: Record<string, unknown>): Promise<SaveResult>;
  allowSending(workspaceId: string, connectionId: string): Promise<string>; // returns the Microsoft sign-in address
  connectOutlook(workspaceId: string): Promise<string>; // the same, for a mailbox that isn't connected yet
  upload(workspaceId: string, file: File): Promise<UploadResult>;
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
    const [settings, sequences, steps, enrolments, connections, files, titan] = await Promise.all([
      client.from('email_sending_settings').select('enabled,daily_limit,send_from_hour,send_until_hour,sender_name,business_address,version,sender_connection_id,sender_email,sender_status,signature,reply_check_status').eq('workspace_id', workspaceId).maybeSingle(),
      client.from('email_sequences').select('id,name,active,version').eq('workspace_id', workspaceId).order('created_at'),
      client.from('email_sequence_steps').select('sequence_id,position,delay_days,subject,body,attachment_ids').eq('workspace_id', workspaceId).order('position'),
      client.from('email_sequence_enrolments').select('id,sequence_id,email,status,next_position,next_send_at').eq('workspace_id', workspaceId).order('enrolled_at', { ascending: false }).limit(100),
      client.from('workspace_calendar_connections').select('id,provider_account_reference,calendar_write_consent_at').eq('workspace_id', workspaceId).eq('connection_status', 'connected').is('revoked_at', null),
      client.from('email_attachments').select('id,original_name,mime_type,size_bytes').eq('workspace_id', workspaceId),
      client.from('email_titan_mailboxes').select('id,email').eq('workspace_id', workspaceId).maybeSingle(),
    ]);
    const library = new Map<string, Attachment>((files.error ? [] : files.data ?? []).map((a) => [a.id, { id: a.id, name: a.original_name, mimeType: a.mime_type, sizeBytes: a.size_bytes }]));
    if (settings.error || sequences.error || steps.error || enrolments.error) throw new Error('Could not load');
    const s = settings.data;
    return {
      settings: s ? { enabled: s.enabled, dailyLimit: s.daily_limit, sendFromHour: s.send_from_hour, sendUntilHour: s.send_until_hour, senderName: s.sender_name, businessAddress: s.business_address, version: Number(s.version), senderConnectionId: s.sender_connection_id, senderEmail: s.sender_email, senderStatus: s.sender_status, signature: s.signature ?? null, replyCheck: s.reply_check_status ?? null } : DEFAULT_SETTINGS,
      sequences: (sequences.data ?? []).map((q) => ({ id: q.id, name: q.name, active: q.active, version: Number(q.version), steps: (steps.data ?? []).filter((t) => t.sequence_id === q.id).map((t) => ({ delayDays: t.delay_days, subject: t.subject, body: t.body, attachments: ((t.attachment_ids ?? []) as string[]).map((id) => library.get(id)).filter((a): a is Attachment => Boolean(a)) })) })),
      mailboxes: connections.error ? [] : (connections.data ?? []).filter((c) => c.provider_account_reference).map((c) => ({ connectionId: c.id, email: c.provider_account_reference as string, allowed: Boolean(c.calendar_write_consent_at) })),
      titan: titan.error ? undefined : titan.data ? { connectionId: titan.data.id, email: titan.data.email } : null,
      enrolments: (enrolments.data ?? []).map((e) => ({ id: e.id, sequenceId: e.sequence_id, email: e.email, status: e.status, nextPosition: e.next_position, nextSendAt: e.next_send_at })),
    };
  },
  call: (fn, body) => invoke(fn, body),
  async upload(workspaceId, file) {
    const mimeType = attachmentType(file.name);
    if (!mimeType) return { ok: false, code: 'wrong_type' };
    if (file.size < 1 || file.size > MAX_ATTACHMENT_BYTES) return { ok: false, code: 'too_large' };
    const bytes = new Uint8Array(await file.arrayBuffer());
    const sha256 = [...new Uint8Array(await crypto.subtle.digest('SHA-256', bytes))].map((b) => b.toString(16).padStart(2, '0')).join('');
    let binary = ''; for (let i = 0; i < bytes.length; i += 0x8000) binary += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
    const attachmentId = crypto.randomUUID();
    const { data, error } = await db().functions.invoke('rev-email-attachment-upload', { body: { workspaceId, attachmentId, originalName: file.name.trim(), mimeType, sizeBytes: bytes.length, sha256, base64: btoa(binary) } });
    if (!error && data?.attachmentId === attachmentId) return { ok: true, attachment: { id: attachmentId, name: data.name, mimeType: data.mimeType, sizeBytes: data.sizeBytes } };
    const context = (error as { context?: Response } | null)?.context;
    try { const json = context ? await context.json() : null; if (typeof json?.code === 'string') return { ok: false, code: json.code }; } catch { /* fall through */ }
    return { ok: false, code: 'unavailable' };
  },
  allowSending: (workspaceId, connectionId) => withOutlook((userId, call) => allowOutlookSending(workspaceId, userId, connectionId, window.sessionStorage, call)),
  connectOutlook: (workspaceId) => withOutlook((userId, call) => connectOutlookForEmail(workspaceId, userId, window.sessionStorage, call, async (workspace) => (await loadOutlook(workspace)).connections)),
};

async function withOutlook(open: (userId: string, call: (name: string, body: Record<string, unknown>) => Promise<unknown>) => Promise<string>) {
  const client = db();
  const { data } = await client.auth.getUser();
  if (!data.user) throw new Error('Sign in again');
  return open(data.user.id, async (name, body) => {
    const { data: result, error } = await client.functions.invoke(name, { body });
    if (error) throw new Error('Outlook unavailable');
    return result;
  });
}
