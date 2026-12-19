import { composeEmail, type ClaimedSend, type ComposedEmail } from './composeEmail.ts';

export interface MailSender { send(workspaceId: string, email: ComposedEmail): Promise<{ messageId: string | null }>; }
export interface RunDependencies {
  provider: string | undefined;           // 'off' (default) or a configured sender name
  unsubscribePage: string | undefined;
  unsubscribeOneClick: string | undefined;
  claim(limit: number): Promise<unknown>;
  record(sendId: string, outcome: 'sent' | 'failed', messageId: string | null): Promise<void>;
  sender: MailSender | null;
}
const uuid = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
const isClaim = (v: unknown): v is ClaimedSend => {
  if (!v || typeof v !== 'object' || Array.isArray(v)) return false;
  const r = v as Record<string, unknown>;
  return ['send_id', 'workspace_id', 'enrolment_id', 'unsubscribe_token'].every((k) => typeof r[k] === 'string' && uuid.test(r[k] as string))
    && typeof r.to === 'string' && /^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(r.to) && typeof r.subject === 'string' && typeof r.body === 'string'
    && typeof r.sender_name === 'string' && r.sender_name.length > 0 && typeof r.business_address === 'string' && r.business_address.length > 0;
};

// Never claims anything while sending is off, so nothing is marked as sent that was not.
export async function runSequences(deps: RunDependencies, limit = 50) {
  if (!deps.provider || deps.provider === 'off' || !deps.sender) return { status: 'provider_off', sent: 0, failed: 0 };
  if (!deps.unsubscribePage || !deps.unsubscribeOneClick) throw new Error('Unsubscribe address not configured');
  const links = { page: deps.unsubscribePage, oneClick: deps.unsubscribeOneClick };
  const claimed = await deps.claim(limit);
  if (!Array.isArray(claimed)) throw new Error('Invalid claim');
  let sent = 0, failed = 0;
  for (const item of claimed) {
    if (!isClaim(item)) continue;
    try {
      const email = composeEmail(item, links);
      const result = await deps.sender.send(item.workspace_id, email);
      await deps.record(item.send_id, 'sent', result.messageId);
      sent++;
    } catch {
      await deps.record(item.send_id, 'failed', null).catch(() => undefined);
      failed++;
    }
  }
  return { status: 'ran', sent, failed };
}
