import { handleSequenceRequest, validId, type SequenceBoundaryDependencies } from '../_shared/emailSequenceBoundary.ts';

// Leads Inbox: answer a lead's message from the business's own Outlook. The actor always comes from the verified session.
export interface ReplyInput { workspaceId: string; userId: string; messageId: string; requestId: string; body: string; }
const keys = (b: Record<string, unknown>) => Object.keys(b).sort().join(',');

export const handleLeadInbox = (request: Request, deps: SequenceBoundaryDependencies<ReplyInput>) => handleSequenceRequest(request, deps, (b, userId): ReplyInput | null => {
  if (b.action !== 'reply' || keys(b) !== 'action,body,messageId,requestId,workspaceId') return null;
  if (!validId(b.messageId) || !validId(b.requestId) || typeof b.body !== 'string' || !b.body.trim() || b.body.length > 10000) return null;
  return { workspaceId: b.workspaceId as string, userId, messageId: b.messageId, requestId: b.requestId, body: b.body.trim() };
});

// The reply as sent: what they typed, then the business's signature (if it has one).
export const replyText = (body: string, signature: unknown) => typeof signature === 'string' && signature.trim() ? `${body}\n\n${signature.trim()}` : body;
