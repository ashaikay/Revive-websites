import { handleSequenceRequest, SequenceRefusal, type SequenceBoundaryDependencies } from '../_shared/emailSequenceBoundary.ts';
import { ADDRESS } from '../rev-email-sequence-run/mimeMessage.ts';
import { MailLoginRefused, type TitanServer } from '../rev-email-sequence-run/titanMailSender.ts';

// Connect or disconnect a business's Titan mailbox. The actor always comes from the verified session.
// The password is tried first and saved only if it works. It is never sent back, logged or put in an error.
export type TitanInput = { action: 'connect'; workspaceId: string; userId: string; email: string; password: string } | { action: 'disconnect'; workspaceId: string; userId: string };
const keys = (b: Record<string, unknown>) => Object.keys(b).sort().join(',');
export const parseTitan = (b: Record<string, unknown>, userId: string): TitanInput | null => {
  const workspaceId = b.workspaceId as string;
  if (b.action === 'disconnect') return keys(b) === 'action,workspaceId' ? { action: 'disconnect', workspaceId, userId } : null;
  if (b.action !== 'connect' || keys(b) !== 'action,email,password,workspaceId' || typeof b.email !== 'string' || typeof b.password !== 'string') return null;
  const email = b.email.trim().toLowerCase();
  if (email.length > 320 || !ADDRESS.test(email) || b.password.length < 1 || b.password.length > 256 || /[\r\n\0]/.test(b.password)) return null;
  return { action: 'connect', workspaceId, userId, email, password: b.password };
};
export const handleTitan = (request: Request, deps: SequenceBoundaryDependencies<TitanInput>) => handleSequenceRequest(request, deps, parseTitan);

export async function saveTitan(input: TitanInput, rpc: (name: string, args: Record<string, unknown>) => Promise<unknown>, find: (email: string, password: string) => Promise<TitanServer>): Promise<unknown> {
  const who = { target_workspace_id: input.workspaceId, initiating_user_id: input.userId };
  if (input.action === 'disconnect') return rpc('disconnect_rev_titan_mailbox', who);
  await rpc('begin_rev_titan_connect', who); // owner or admin only, and not too many tries
  let server: TitanServer;
  try { server = await find(input.email, input.password); }
  catch (error) { throw new SequenceRefusal(error instanceof MailLoginRefused ? 'login_refused' : 'mail_unreachable'); }
  return rpc('save_rev_titan_mailbox', { ...who, target_email: input.email, target_server: server, target_password: input.password });
}
