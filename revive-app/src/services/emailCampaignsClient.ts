import { supabaseClient } from '@/data/supabaseClient';
import { emailSequencesApi, type Attachment, type UploadResult } from '@/services/emailSequencesClient';

// Email campaigns: one email, sent on its own to each lead or customer (only their address in "To").
export type CampaignStatus = 'draft' | 'sending' | 'paused' | 'done' | 'cancelled';
export type AudienceList = 'all' | 'top' | 'new' | 'in_sequence' | 'picked';
export interface Audience { groups: ('leads' | 'customers')[]; stages: string[]; skipInSequence: boolean; list: AudienceList; kind: 'any' | 'business' | 'person'; contactIds: string[]; }
// Someone on the chosen list. reason null = will get it; otherwise why they're left out.
export interface ListPerson { contact_id: string; email: string; contact_name: string | null; company: string | null; reason: 'suppressed' | 'not_company' | 'in_sequence' | null; customer: boolean; score: number | null; business: boolean; }
export interface Campaign {
  id: string; name: string; subject: string; body: string; attachmentIds: string[]; audience: Audience; status: CampaignStatus; version: number;
  sendAfter: string | null; startedAt: string | null; finishedAt: string | null; createdAt: string;
  total: number; waiting: number; sent: number; failed: number; blocked: number; replied: number; unsubscribed: number; testsWaiting: number;
  skipped: { suppressed?: number; not_company?: number; in_sequence?: number };
}
export interface Person { email: string; contact_name: string | null; company: string | null; opener: string | null; }
export interface AudiencePreview { will_send: number; skipped: { suppressed: number; not_company: number; in_sequence: number }; sample: Person[]; }
export interface CampaignSettings {
  ready: boolean; // sending on, mailbox allowed to send, sender name and address set
  // What's still missing before campaigns can send (each shown as a step to tick off).
  steps: { mailbox: boolean; allowed: boolean; details: boolean; on: boolean };
  senderEmail: string | null; senderName: string | null; businessAddress: string | null; signature: string | null;
  campaignDailyLimit: number; sendFromHour: number; sendUntilHour: number;
}
export interface CampaignsState { campaigns: Campaign[]; settings: CampaignSettings; files: Attachment[]; }
export type CallResult<T = Record<string, unknown>> = { ok: true; data: T } | { ok: false; code: string };

export interface EmailCampaignsApi {
  load(workspaceId: string): Promise<CampaignsState>;
  call<T = Record<string, unknown>>(body: Record<string, unknown>): Promise<CallResult<T>>;
  upload(workspaceId: string, file: File): Promise<UploadResult>;
}

const db = () => { if (!supabaseClient) throw new Error('Not connected'); return supabaseClient; };
const n = (v: unknown) => Number(v ?? 0) || 0;

export const emailCampaignsApi: EmailCampaignsApi = {
  async load(workspaceId) {
    const client = db();
    const [list, settings, files] = await Promise.all([
      client.rpc('list_rev_email_campaigns', { target_workspace_id: workspaceId }),
      client.from('email_sending_settings').select('enabled,sender_email,sender_status,sender_name,business_address,signature,campaign_daily_limit,send_from_hour,send_until_hour').eq('workspace_id', workspaceId).maybeSingle(),
      client.from('email_attachments').select('id,original_name,mime_type,size_bytes').eq('workspace_id', workspaceId),
    ]);
    if (list.error || settings.error) throw new Error('Could not load');
    const s = settings.data;
    return {
      campaigns: ((list.data ?? []) as Record<string, unknown>[]).map((c) => ({
        id: String(c.id), name: String(c.name), subject: String(c.subject), body: String(c.body), attachmentIds: (c.attachmentIds as string[]) ?? [],
        audience: audienceFrom(c.audience as Record<string, unknown> | null),
        status: c.status as CampaignStatus, version: n(c.version), sendAfter: (c.sendAfter as string) ?? null, startedAt: (c.startedAt as string) ?? null, finishedAt: (c.finishedAt as string) ?? null, createdAt: String(c.createdAt),
        total: n(c.total), waiting: n(c.waiting), sent: n(c.sent), failed: n(c.failed), blocked: n(c.blocked), replied: n(c.replied), unsubscribed: n(c.unsubscribed), testsWaiting: n(c.testsWaiting),
        skipped: (c.skipped as Campaign['skipped']) ?? {},
      })),
      settings: {
        ready: Boolean(s?.enabled && s.sender_status === 'ok' && s.sender_name && s.business_address),
        steps: { mailbox: Boolean(s?.sender_email), allowed: s?.sender_status === 'ok', details: Boolean(s?.sender_name && s?.business_address), on: Boolean(s?.enabled) },
        senderEmail: s?.sender_email ?? null, senderName: s?.sender_name ?? null, businessAddress: s?.business_address ?? null, signature: s?.signature ?? null,
        campaignDailyLimit: s?.campaign_daily_limit ?? 300, sendFromHour: s?.send_from_hour ?? 9, sendUntilHour: s?.send_until_hour ?? 17,
      },
      files: (files.error ? [] : files.data ?? []).map((a) => ({ id: a.id, name: a.original_name, mimeType: a.mime_type, sizeBytes: a.size_bytes })),
    };
  },
  async call(body) {
    const { data, error } = await db().functions.invoke('rev-email-campaign-manage', { body });
    if (!error) return { ok: true, data };
    const context = (error as { context?: Response }).context;
    try { const json = context ? await context.json() : null; if (json?.status === 'refused' && typeof json.code === 'string') return { ok: false, code: json.code }; } catch { /* fall through */ }
    return { ok: false, code: 'unavailable' };
  },
  upload: (workspaceId, file) => emailSequencesApi.upload(workspaceId, file),
};

const audienceFrom = (a: Record<string, unknown> | null): Audience => ({
  groups: (a?.groups as Audience['groups']) ?? ['leads'], stages: (a?.stages as string[]) ?? [], skipInSequence: a?.skip_in_sequence !== false,
  list: (a?.list as AudienceList) ?? 'all', kind: (a?.kind as Audience['kind']) ?? 'any', contactIds: (a?.contact_ids as string[]) ?? [],
});

// The same wording rules the sender uses (rev-email-sequence-run/composeEmail.ts), so the preview is exact.
const BUSINESS_WORDS = /(^|\s)(ltd|limited|llp|plc|inc|llc|gmbh|co|company|group|services|solutions|&)(\s|\.|$)/i;
export function firstName(name: string, company: string): string {
  const v = name.trim();
  if (!v || (company && v.toLowerCase() === company.trim().toLowerCase()) || BUSINESS_WORDS.test(v)) return 'there';
  return v.split(/\s+/)[0];
}
export function personalise(template: string, p: Pick<Person, 'contact_name' | 'company' | 'opener'>): string {
  const name = (p.contact_name ?? '').trim(), company = (p.company ?? '').trim(), first = firstName(name, company);
  const opener = (p.opener ?? '').replace(/[\r\n]+/g, ' ').trim();
  return template
    .replace(/\{\{\s*opener\s*\}\}[ \t]*(\r?\n[ \t]*\r?\n)?/gi, (_m, gap) => (opener ? opener + (gap ?? '') : ''))
    .replace(/\{\{\s*first_name\s*\}\}/gi, first)
    .replace(/\{\{\s*name\s*\}\}/gi, first === 'there' ? 'there' : name)
    .replace(/\{\{\s*company\s*\}\}/gi, company || 'your business');
}

// Matches the database's even spread: at most limit*15/window minutes (never more than 25) per 15 minutes.
export function sendingDays(people: number, dailyLimit: number, fromHour: number, untilHour: number): number {
  const minutes = Math.max(60, (untilHour - fromHour) * 60);
  const perSlot = Math.min(25, Math.max(1, Math.ceil((dailyLimit * 15) / minutes)));
  const perDay = Math.min(dailyLimit, perSlot * Math.floor(minutes / 15));
  return Math.max(1, Math.ceil(people / Math.max(1, perDay)));
}
