import { completeCalendarOAuth, startCalendarOAuth, startEmailSendConsent, type OAuthInvoke, type OAuthReturn, type OAuthStorage } from './calendarOAuthBrowser';
import { requestCalendarDiscovery, requestCalendarSelection, type CalendarMetadata } from './calendarConnectionMetadata';

// One "Connect Outlook" button on the emails screen. It runs the existing Outlook steps in order
// (connect, find the calendar, choose it, choose the mailbox, allow sending), so the owner only answers Microsoft.
const KEY = 'rev-outlook-email-setup';
export interface EmailSetup { state: string; workspaceId: string; connectionId: string; }

// Tied to this one Microsoft visit, so a return from Outlook settings is never mistaken for it.
function remember(url: string, workspaceId: string, storage: OAuthStorage): string {
  const pending = JSON.parse(storage.getItem('rev-calendar-oauth-pending') ?? '{}');
  storage.setItem(KEY, JSON.stringify({ state: new URL(url).searchParams.get('state'), workspaceId, connectionId: pending.connectionId }));
  return url;
}
export function emailSetupFor(returned: OAuthReturn | null, storage: OAuthStorage): EmailSetup | null {
  if (!returned?.state) return null;
  try { const saved = JSON.parse(storage.getItem(KEY) ?? 'null') as EmailSetup | null; return saved?.state === returned.state ? saved : null; } catch { return null; }
}
export const connectOutlookForEmail = async (workspaceId: string, userId: string, storage: OAuthStorage, invoke: OAuthInvoke) =>
  remember(await startCalendarOAuth(workspaceId, userId, storage, invoke), workspaceId, storage);
export const allowOutlookSending = async (workspaceId: string, userId: string, connectionId: string, storage: OAuthStorage, invoke: OAuthInvoke) =>
  remember(await startEmailSendConsent(workspaceId, userId, connectionId, storage, invoke), workspaceId, storage);

/** Back from Microsoft. Returns the next Microsoft address, or null when the mailbox is ready. */
export async function continueEmailSetup(setup: EmailSetup, returned: OAuthReturn, userId: string, storage: OAuthStorage, invoke: OAuthInvoke, calendars: (workspaceId: string) => Promise<CalendarMetadata[]>, timezone: string): Promise<string | null> {
  const { workspaceId, connectionId } = setup;
  storage.removeItem(KEY);
  if (await completeCalendarOAuth(returned, userId, storage, invoke) === 'write') return null;
  await requestCalendarDiscovery(workspaceId, connectionId, timezone, invoke);
  const mine = (await calendars(workspaceId)).filter(c => c.connectionId === connectionId && c.active);
  const calendar = mine.find(c => c.selected) ?? mine.find(c => c.displayName.trim().toLowerCase() === 'calendar') ?? mine[0];
  if (!calendar) throw new Error('No calendar found');
  if (!calendar.selected) await requestCalendarSelection(workspaceId, calendar.id, connectionId, invoke);
  await invoke('rev-email-sequence-manage', { workspaceId, action: 'sender', connectionId });
  return allowOutlookSending(workspaceId, userId, connectionId, storage, invoke);
}
