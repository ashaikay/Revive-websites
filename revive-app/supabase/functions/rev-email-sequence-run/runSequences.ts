import { composeEmail, type ClaimedAttachment, type ClaimedSend, type ComposedEmail, type EmailAttachment } from './composeEmail.ts';
import type { EmailStyle } from './emailDesign.ts';

export interface MailSender {
  send(email: ComposedEmail): Promise<{ messageId: string | null }>;
  revBrand?: boolean; // REV WEB's own mailbox: its emails carry the REV WEB logo
  // Present only when the mailbox allowed REV to see who replied (Mail.ReadBasic).
  readReplies?(since: string): Promise<{ replies: { email: string; receivedAt: string }[]; checkedAt: string }>;
  // Present only when the mailbox allowed REV to read messages (Mail.Read), for the Leads Inbox.
  readInbox?(since: string): Promise<{ messages: InboxMessageIn[]; bounces?: BounceIn[]; checkedAt: string }>;
}
export interface InboxMessageIn { id: string; email: string; name: string | null; subject: string | null; body: string; receivedAt: string; }
export interface BounceIn { emails: string[]; permanent: boolean; receivedAt: string; }
export interface RunDependencies {
  provider: string | undefined;           // unset/'off' = nothing is claimed or sent
  unsubscribePage: string | undefined;
  unsubscribeOneClick: string | undefined;
  listWorkspaces(): Promise<unknown>;
  openSender(workspaceId: string): Promise<MailSender | null>; // null = mailbox can't send yet; nothing is claimed
  claim(limit: number, workspaceId: string): Promise<unknown>;
  record(sendId: string, outcome: 'sent' | 'failed', messageId: string | null): Promise<void>;
  // Email campaigns: one email to many people, each sent on its own. The database spreads them out and caps the day.
  claimCampaign?(limit: number, workspaceId: string): Promise<unknown>;
  recordCampaign?(sendId: string, outcome: 'sent' | 'failed', messageId: string | null): Promise<void>;
  pause?(ms: number): Promise<void>; // gap between campaign emails (Microsoft allows 30 a minute; we stay well under)
  loadAttachment?(storagePath: string): Promise<Uint8Array>; // private file from the rev-email-attachments bucket
  watchReplies?(workspaceId: string): Promise<unknown>; // { since, emails } of leads still in a sequence
  recordReplies?(workspaceId: string, replies: { email: string; received_at: string }[], checkedAt: string | null, status: 'on' | 'needs_permission'): Promise<void>;
  inboxSince?(workspaceId: string): Promise<unknown>; // ISO time to read the inbox from
  recordInbox?(workspaceId: string, messages: { id: string; email: string; name: string | null; subject: string | null; body: string; received_at: string }[], checkedAt: string | null, status: 'on' | 'needs_permission'): Promise<void>;
  recordBounces?(workspaceId: string, bounces: { emails: string[]; permanent: boolean; received_at: string }[]): Promise<void>;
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
// Before sending, stop anyone who has replied. If the mailbox can't show replies, say so and carry on as before;
// if the check itself fails, send nothing for that business this run, so a reply is never missed.
async function checkReplies(workspaceId: string, sender: MailSender, deps: RunDependencies): Promise<boolean> {
  if (!deps.watchReplies || !deps.recordReplies) return true;
  try {
    if (!sender.readReplies) { await deps.recordReplies(workspaceId, [], null, 'needs_permission'); return true; }
    const watch = await deps.watchReplies(workspaceId) as { since?: unknown; emails?: unknown } | null;
    const emails = Array.isArray(watch?.emails) ? new Set(watch!.emails.filter((e): e is string => typeof e === 'string').map((e) => e.toLowerCase())) : null;
    if (!emails || typeof watch?.since !== 'string') return false;
    if (emails.size === 0) { await deps.recordReplies(workspaceId, [], new Date().toISOString(), 'on'); return true; }
    const found = await sender.readReplies(watch.since);
    await deps.recordReplies(workspaceId, found.replies.filter((r) => emails.has(r.email)).map((r) => ({ email: r.email, received_at: r.receivedAt })), found.checkedAt, 'on');
    return true;
  } catch { return false; }
}

// Leads Inbox: hand the new inbox messages to the database, which keeps only those from known leads and customers.
// A problem here never stops the emails going out; the next run tries again from the same point.
async function checkInbox(workspaceId: string, sender: MailSender, deps: RunDependencies): Promise<void> {
  if (!deps.inboxSince || !deps.recordInbox) return;
  try {
    if (!sender.readInbox) { await deps.recordInbox(workspaceId, [], null, 'needs_permission'); return; }
    const since = await deps.inboxSince(workspaceId);
    if (typeof since !== 'string' || !Number.isFinite(Date.parse(since))) return;
    const found = await sender.readInbox(since);
    // Bounces first: if saving them fails, the time isn't moved on, so the next run sees them again.
    if (deps.recordBounces && found.bounces?.length) await deps.recordBounces(workspaceId, found.bounces.slice(0, 500).map((b) => ({ emails: b.emails, permanent: b.permanent, received_at: b.receivedAt })));
    await deps.recordInbox(workspaceId, found.messages.slice(0, 500).map((m) => ({ id: m.id, email: m.email, name: m.name, subject: m.subject, body: m.body, received_at: m.receivedAt })), found.checkedAt, 'on');
  } catch { /* try again next run */ }
}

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
    await checkInbox(workspaceId, sender, deps);
    if (!await checkReplies(workspaceId, sender, deps)) { result.skipped++; continue; }
    let claimed: unknown;
    try { claimed = await deps.claim(limit, workspaceId); } catch { result.skipped++; continue; }
    await sendAll(claimed, workspaceId, sender, deps, links, 'letter', deps.record, result);
    // Campaign emails after the follow-ups (which go first and count toward the same daily cap).
    if (deps.claimCampaign && deps.recordCampaign) {
      let batch: unknown = [];
      try { batch = await deps.claimCampaign(CAMPAIGN_BATCH, workspaceId); } catch { batch = []; }
      await sendAll(batch, workspaceId, sender, deps, links, 'campaign', deps.recordCampaign, result, deps.pause ?? wait);
    }
  }
  return result;
}

export const CAMPAIGN_BATCH = 20, CAMPAIGN_GAP_MS = 2500;
const wait = (ms: number) => new Promise<void>((done) => setTimeout(done, ms));
async function sendAll(claimed: unknown, workspaceId: string, sender: MailSender, deps: RunDependencies, links: { page: string; oneClick: string }, style: EmailStyle,
  record: (sendId: string, outcome: 'sent' | 'failed', messageId: string | null) => Promise<void>, result: { sent: number; failed: number }, pause?: (ms: number) => Promise<void>) {
  if (!Array.isArray(claimed)) return;
  let first = true;
  for (const item of claimed) {
    if (!isClaim(item, workspaceId)) continue;
    if (pause && !first) await pause(CAMPAIGN_GAP_MS);
    first = false;
    try {
      const attachments = await loadFiles(item, deps);
      const sent = await sender.send({ ...composeEmail(item, links, { style, revBrand: sender.revBrand === true }), attachments });
      await record(item.send_id, 'sent', sent.messageId);
      result.sent++;
    } catch {
      await record(item.send_id, 'failed', null).catch(() => undefined);
      result.failed++;
    }
  }
}
