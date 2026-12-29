import type { MicrosoftGraphAvailabilityRequest } from '../_shared/microsoftGraphAvailability.ts';

/** What the browser may see. Private appointments keep their time but not their title or place. */
export interface Appointment { title: string; startAt: string; endAt: string; allDay: boolean; place: string | null }
export type EventsResult = { status: 'not_connected' } | { status: 'ready'; appointments: Appointment[] };
export interface EventsDependencies {
  getUserId(authorization: string): Promise<string | null>;
  /** Read as the caller, so the database decides who may see this calendar. */
  selectedTimezone(authorization: string, workspaceId: string): Promise<string | null>;
  read(input: { workspaceId: string; userId: string; timezone: string; startAt: string; endAt: string }): Promise<Appointment[]>;
  now(): number;
}
const uuid = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
const cors = { 'Access-Control-Allow-Origin': '*', 'Access-Control-Allow-Headers': 'authorization, x-client-info, apikey, content-type', 'Access-Control-Allow-Methods': 'POST, OPTIONS' };
const json = (status: number, body: unknown) => new Response(JSON.stringify(body), { status, headers: { ...cors, 'Content-Type': 'application/json', 'Cache-Control': 'no-store' } });

const utc = (value: unknown): string => {
  const row = value as { dateTime?: unknown; timeZone?: unknown } | null;
  if (!row || row.timeZone !== 'UTC' || typeof row.dateTime !== 'string') throw new Error('Calendar response incomplete');
  const at = Date.parse(row.dateTime.endsWith('Z') ? row.dateTime : `${row.dateTime}Z`);
  if (!Number.isFinite(at)) throw new Error('Calendar response incomplete');
  return new Date(at).toISOString();
};
const text = (value: unknown, max: number) => (typeof value === 'string' && value.trim() ? value.trim().slice(0, max) : null);

/** One GET of the chosen Outlook calendar. Nothing is written to Outlook. */
export async function readAppointments(request: MicrosoftGraphAvailabilityRequest, fetchImpl: typeof fetch = fetch): Promise<Appointment[]> {
  const reference = request.selectedCalendar?.providerCalendarReference;
  if (!reference) throw new Error('Calendar unavailable');
  const url = new URL(`https://graph.microsoft.com/v1.0/me/calendars/${encodeURIComponent(reference)}/calendarView`);
  url.search = new URLSearchParams({ startDateTime: request.searchStartAt, endDateTime: request.searchEndAt, '$select': 'subject,start,end,isAllDay,isCancelled,sensitivity,location', '$orderby': 'start/dateTime', '$top': '50' }).toString();
  const response = await fetchImpl(url.href, { method: 'GET', redirect: 'error', signal: AbortSignal.timeout(15000), headers: { Authorization: `Bearer ${request.accessToken}`, Accept: 'application/json', Prefer: 'outlook.timezone="UTC"' } });
  if (!response.ok) throw new Error('Calendar read refused');
  const { value } = await response.json() as { value?: unknown };
  if (!Array.isArray(value)) throw new Error('Calendar response incomplete');
  return (value as Record<string, unknown>[]).filter(e => e.isCancelled !== true).map(e => {
    const open = e.sensitivity === 'normal';
    return { title: open ? text(e.subject, 200) ?? 'No title' : 'Private appointment', startAt: utc(e.start), endAt: utc(e.end), allDay: e.isAllDay === true,
      place: open ? text((e.location as { displayName?: unknown } | null)?.displayName, 200) : null };
  });
}

export async function handleCalendarEvents(request: Request, deps: EventsDependencies): Promise<Response> {
  if (request.method === 'OPTIONS') return new Response(null, { status: 204, headers: cors });
  if (request.method !== 'POST') return json(405, { error: 'Not allowed' });
  const authorization = request.headers.get('Authorization') ?? '';
  try {
    const userId = authorization.startsWith('Bearer ') ? await deps.getUserId(authorization) : null;
    if (!userId) return json(401, { error: 'Sign in required' });
    const body = await request.json().catch(() => null) as { workspaceId?: unknown } | null;
    if (!body || typeof body.workspaceId !== 'string' || !uuid.test(body.workspaceId)) return json(400, { error: 'Workspace required' });
    const timezone = await deps.selectedTimezone(authorization, body.workspaceId);
    if (!timezone) return json(200, { status: 'not_connected' } satisfies EventsResult);
    const now = deps.now();
    const appointments = await deps.read({ workspaceId: body.workspaceId, userId, timezone, startAt: new Date(now).toISOString(), endAt: new Date(now + 7 * 864e5).toISOString() });
    return json(200, { status: 'ready', appointments } satisfies EventsResult);
  } catch {
    return json(503, { error: 'Calendar unavailable' });
  }
}
