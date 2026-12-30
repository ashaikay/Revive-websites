import { completeCalendarOAuth, reconnectCalendarOAuth, startCalendarOAuth, startCalendarWriteConsent, startEmailSendConsent, type OAuthInvoke, type OAuthReturn, type OAuthStorage } from './calendarOAuthBrowser';
import { requestCalendarDiscovery, requestCalendarSelection, type CalendarConnectionMetadata, type CalendarMetadata } from './calendarConnectionMetadata';

// One "Connect Outlook" button, on the emails screen and in Outlook settings. It runs the existing Outlook steps
// in order (connect, find the calendar, choose it, and for email: choose the mailbox, allow sending),
// so the owner only answers Microsoft.
const KEY = 'rev-outlook-email-setup';
const TEN_MINUTES = 600000; // Microsoft's answer is only accepted for this long.
export type OutlookPurpose = 'email' | 'calendar';
export type OutlookStep = 'connect' | 'allow';
export interface EmailSetup { state: string; workspaceId: string; connectionId: string; purpose: OutlookPurpose; step: OutlookStep; back: string; createdAt: number; }
type Visit = Pick<EmailSetup, 'purpose' | 'step' | 'back'>;
const EMAILS = '/#growth/emails';

// Tied to this one Microsoft visit, so one screen's return is never mistaken for another's.
function remember(url: string, workspaceId: string, visit: Visit, storage: OAuthStorage): string {
  const pending = JSON.parse(storage.getItem('rev-calendar-oauth-pending') ?? '{}');
  storage.setItem(KEY, JSON.stringify({ state: new URL(url).searchParams.get('state'), workspaceId, connectionId: pending.connectionId, ...visit, createdAt: Date.now() }));
  return url;
}
function savedVisit(storage: OAuthStorage): EmailSetup | null {
  try {
    const saved = JSON.parse(storage.getItem(KEY) ?? 'null') as EmailSetup | null;
    const age = Date.now() - (saved?.createdAt ?? 0);
    return saved && age >= 0 && age < TEN_MINUTES ? saved : null;
  } catch { return null; }
}
/** The visit this return belongs to. A callback page opened again with the Back button has no state of its own. */
export function emailSetupFor(returned: OAuthReturn | null, storage: OAuthStorage): EmailSetup | null {
  if (!returned) return null;
  const saved = savedVisit(storage);
  return saved && (!returned.state || saved.state === returned.state) ? saved : null;
}
/** The step the owner left at Microsoft without finishing, or null. Only looks, so going forward again still works. */
export function unfinishedOutlookStep(workspaceId: string, purpose: OutlookPurpose, storage: OAuthStorage): OutlookStep | null {
  const saved = savedVisit(storage);
  return saved?.workspaceId === workspaceId && saved.purpose === purpose ? saved.step : null;
}
/** Started but never signed in, so there is no account on it. Nothing to show; the next try uses it again. */
export const neverFinished = (c: CalendarConnectionMetadata) => !c.account && c.status !== 'connected';

type Connections = (workspaceId: string) => Promise<CalendarConnectionMetadata[]>;
async function connectOutlook(workspaceId: string, userId: string, visit: Visit, storage: OAuthStorage, invoke: OAuthInvoke, connections: Connections) {
  const unfinished = (await connections(workspaceId)).find(c => neverFinished(c) && c.status === 'disconnected');
  return remember(await (unfinished ? reconnectCalendarOAuth(workspaceId, userId, unfinished.id, storage, invoke) : startCalendarOAuth(workspaceId, userId, storage, invoke)), workspaceId, visit, storage);
}
export const connectOutlookForEmail = (workspaceId: string, userId: string, storage: OAuthStorage, invoke: OAuthInvoke, connections: Connections) =>
  connectOutlook(workspaceId, userId, { purpose: 'email', step: 'connect', back: EMAILS }, storage, invoke, connections);
export const connectOutlookForCalendar = (workspaceId: string, userId: string, back: string, storage: OAuthStorage, invoke: OAuthInvoke, connections: Connections) =>
  connectOutlook(workspaceId, userId, { purpose: 'calendar', step: 'connect', back }, storage, invoke, connections);
export const reconnectOutlookForCalendar = async (workspaceId: string, userId: string, connectionId: string, back: string, storage: OAuthStorage, invoke: OAuthInvoke) =>
  remember(await reconnectCalendarOAuth(workspaceId, userId, connectionId, storage, invoke), workspaceId, { purpose: 'calendar', step: 'connect', back }, storage);
export const allowOutlookSending = async (workspaceId: string, userId: string, connectionId: string, storage: OAuthStorage, invoke: OAuthInvoke) =>
  remember(await startEmailSendConsent(workspaceId, userId, connectionId, storage, invoke), workspaceId, { purpose: 'email', step: 'allow', back: EMAILS }, storage);
export const allowCalendarChanges = async (workspaceId: string, userId: string, connectionId: string, back: string, storage: OAuthStorage, invoke: OAuthInvoke) =>
  remember(await startCalendarWriteConsent(workspaceId, userId, connectionId, storage, invoke), workspaceId, { purpose: 'calendar', step: 'allow', back }, storage);

/** Back from Microsoft. Returns the next Microsoft address, or null when there is nothing more to ask. */
export async function continueEmailSetup(setup: EmailSetup, returned: OAuthReturn, userId: string, storage: OAuthStorage, invoke: OAuthInvoke, calendars: (workspaceId: string) => Promise<CalendarMetadata[]>, timezone: string): Promise<string | null> {
  const { workspaceId, connectionId } = setup;
  storage.removeItem(KEY);
  if (await completeCalendarOAuth(returned, userId, storage, invoke) === 'write') return null;
  await requestCalendarDiscovery(workspaceId, connectionId, timezone, invoke);
  const all = (await calendars(workspaceId)).filter(c => c.active);
  // Outlook settings never swaps a calendar the owner already chose on another account.
  if (setup.purpose === 'calendar' && all.some(c => c.selected)) return null;
  const mine = all.filter(c => c.connectionId === connectionId);
  const calendar = mine.find(c => c.selected) ?? mine.find(c => c.displayName.trim().toLowerCase() === 'calendar') ?? mine[0];
  if (!calendar) throw new Error('No calendar found');
  if (!calendar.selected) await requestCalendarSelection(workspaceId, calendar.id, connectionId, invoke);
  if (setup.purpose === 'calendar') return null;
  await invoke('rev-email-sequence-manage', { workspaceId, action: 'sender', connectionId });
  return allowOutlookSending(workspaceId, userId, connectionId, storage, invoke);
}
