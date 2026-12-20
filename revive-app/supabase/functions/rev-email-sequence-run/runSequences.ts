import { composeEmail, type ClaimedAttachment, type ClaimedSend, type ComposedEmail, type EmailAttachment } from './composeEmail.ts';

export interface MailSender { send(email: ComposedEmail): Promise<{ messageId: string | null }>; }
export interface RunDependencies {
  provider: string | undefined;           // unset/'off' = nothing is claimed or sent
  unsubscribePage: string | undefined;
  unsubscribeOneClick: string | undefined;
  listWorkspaces(): Promise<unknown>;
  openSender(workspaceId: string): Promise<MailSender | null>; // null = mailbox can't send yet; nothing is claimed
  claim(limit: number, workspaceId: string): Promise<unknown>;
  record(sendId: string, outcome: 'sent' | 'failed', messageId: string | null): Promise<void>;
  loadAttachment?(storagePath: string): Promise<Uint8Array>; // private file from the rev-email-attachments bucket
}
const uuid = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
const isClaim = (v: unknown, workspaceId: string): v is ClaimedSend => {
  if (!v || typeof v !== 'object' || Array.isArray(v)) return false;
  const r = v as Record<string, unknown>;
  return ['send_id', 'workspace_id', 'enrolment_id', 'unsubscribe_token'].every((k) => typeof r[k] === 'string' && uuid.test(r[k] as string)) && r.workspace_id === workspaceId
    && typeof r.to === 'string' && /^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(r.to) && typeof r.subject === 'string' && typeof r.body === 'string'
    && typeof r.sender_name === 'string' && r.sender_name.length > 0 && typeof r.business_address === 'string' && r.business_address.length > 0
    && (r.attachments === undefined || (Array.isArray(r.attachments) && r.attachments.length <= 3 && r.attachments.every(validFile) && r.attachments.reduce((t, a) => t + a.size_bytes, 0) <= MAX_TOTAL));
};
const MAX_TOTAL = 2621440;
const validFile = (a: unknown): a is ClaimedAttachment => !!a && typeof a === 'object' && typeof (a as ClaimedAttachment).name === 'string' && typeof (a as ClaimedAttachment).mime_type === 'string'
  && Number.isInteger((a as ClaimedAttachment).size_bytes) && typeof (a as ClaimedAttachment).storage_path === 'string' && !(a as ClaimedAttachment).storage_path.includes('..');
const base64 = (bytes: Uint8Array) => { let s = ''; for (let i = 0; i < bytes.length; i += 0x8000) s += String.fromCharCode(...bytes.subarray(i, i + 0x8000)); return btoa(s); };
// Fetch each file fresh for this email; a missing or changed file fails the send rather than sending without it.
async function loadFiles(item: ClaimedSend, deps: RunDependencies): Promise<EmailAttachment[]> {
  const files = item.attachments ?? [];
  if (files.length === 0) return [];
  if (!deps.loadAttachment) throw new Error('Attachments unavailable');
  const out: EmailAttachment[] = [];
  for (const f of files) {
    if (!f.storage_path.startsWith(`${item.workspace_id}/`)) throw new Error('Attachment outside workspace');
    const bytes = await deps.loadAttachment(f.storage_path);
    if (bytes.length !== f.size_bytes) throw new Error('Attachment changed');
    out.push({ name: f.name, contentType: f.mime_type, contentBytes: base64(bytes) });
  }
  return out;
}

// Per business: open its own mailbox first; only then claim that business's due emails.
// So a mailbox without permission never uses up a step, and nothing is marked sent that was not.
export async function runSequences(deps: RunDependencies, limit = 50) {
  const result = { status: 'ran' as 'ran' | 'provider_off', sent: 0, failed: 0, skipped: 0 };
  if (!deps.provider || deps.provider === 'off') return { ...result, status: 'provider_off' as const };
  if (!deps.unsubscribePage || !deps.unsubscribeOneClick) throw new Error('Unsubscribe address not configured');
  const links = { page: deps.unsubscribePage, oneClick: deps.unsubscribeOneClick };
  const workspaces = await deps.listWorkspaces();
  if (!Array.isArray(workspaces)) throw new Error('Invalid workspace list');
  for (const workspaceId of workspaces) {
    if (typeof workspaceId !== 'string' || !uuid.test(workspaceId)) continue;
    let sender: MailSender | null = null;
    try { sender = await deps.openSender(workspaceId); } catch { sender = null; }
    if (!sender) { result.skipped++; continue; }
    let claimed: unknown;
    try { claimed = await deps.claim(limit, workspaceId); } catch { result.skipped++; continue; }
    if (!Array.isArray(claimed)) continue;
    for (const item of claimed) {
      if (!isClaim(item, workspaceId)) continue;
      try {
        const attachments = await loadFiles(item, deps);
        const sent = await sender.send({ ...composeEmail(item, links), attachments });
        await deps.record(item.send_id, 'sent', sent.messageId);
        result.sent++;
      } catch {
        await deps.record(item.send_id, 'failed', null).catch(() => undefined);
        result.failed++;
      }
    }
  }
  return result;
}
