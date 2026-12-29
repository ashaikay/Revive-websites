import assert from 'node:assert/strict';
import test from 'node:test';
import { handleCalendarEvents, readAppointments, type EventsDependencies } from './calendarEvents.ts';

const ws = '11111111-1111-4111-8111-111111111111';
const at = (h: number) => ({ dateTime: `2026-12-29T${String(h).padStart(2, '0')}:00:00.0000000`, timeZone: 'UTC' });
const request = { accessToken: 't', workspaceId: ws, selectedCalendarId: 'c', timezone: 'Europe/London', searchStartAt: '2026-12-28T09:00:00.000Z', searchEndAt: '2027-01-04T09:00:00.000Z', mailboxUserPrincipalName: 'a@example.invalid',
  selectedCalendar: { id: 'c', workspaceId: ws, connectionId: 'x', provider: 'microsoft_graph' as const, providerCalendarReference: 'cal/1', timezone: 'Europe/London' } };
const deps = (over: Partial<EventsDependencies> = {}): EventsDependencies => ({ getUserId: async () => 'u', selectedTimezone: async () => 'Europe/London', read: async () => [], now: () => Date.parse('2026-12-28T09:00:00Z'), ...over });
const post = (body: unknown, headers: Record<string, string> = { Authorization: 'Bearer x' }) => new Request('https://x.invalid', { method: 'POST', headers, body: JSON.stringify(body) });

test('reads the chosen calendar with GET only, hides private details and drops cancelled events', async () => {
  let seen: [string, RequestInit] | null = null;
  const result = await readAppointments(request, (async (url: string, init: RequestInit) => { seen = [url, init]; return Response.json({ value: [
    { subject: 'Site visit', start: at(10), end: at(11), isAllDay: false, isCancelled: false, sensitivity: 'normal', location: { displayName: 'Walsall' } },
    { subject: 'Doctor', start: at(12), end: at(13), isAllDay: false, isCancelled: false, sensitivity: 'private', location: { displayName: 'Clinic' } },
    { subject: 'Gone', start: at(14), end: at(15), isAllDay: false, isCancelled: true, sensitivity: 'normal' },
  ] }); }) as unknown as typeof fetch);
  assert.deepEqual(result, [
    { title: 'Site visit', startAt: '2026-12-29T10:00:00.000Z', endAt: '2026-12-29T11:00:00.000Z', allDay: false, place: 'Walsall' },
    { title: 'Private appointment', startAt: '2026-12-29T12:00:00.000Z', endAt: '2026-12-29T13:00:00.000Z', allDay: false, place: null },
  ]);
  assert.equal(seen![1].method, 'GET');
  assert.ok(seen![0].startsWith('https://graph.microsoft.com/v1.0/me/calendars/cal%2F1/calendarView?'));
});
test('refuses a failed or incomplete Outlook answer', async () => {
  await assert.rejects(readAppointments(request, (async () => new Response('', { status: 403 })) as typeof fetch));
  await assert.rejects(readAppointments(request, (async () => Response.json({ value: [{ sensitivity: 'normal', start: { dateTime: 'x', timeZone: 'UTC' }, end: at(1) }] })) as typeof fetch));
});
test('needs a signed-in user and a workspace, and says when no calendar is chosen', async () => {
  assert.equal((await handleCalendarEvents(post({ workspaceId: ws }, {}), deps())).status, 401);
  assert.equal((await handleCalendarEvents(post({ workspaceId: ws }), deps({ getUserId: async () => null }))).status, 401);
  assert.equal((await handleCalendarEvents(post({ workspaceId: 'x' }), deps())).status, 400);
  let read = false;
  const none = await handleCalendarEvents(post({ workspaceId: ws }), deps({ selectedTimezone: async () => null, read: async () => { read = true; return []; } }));
  assert.deepEqual(await none.json(), { status: 'not_connected' }); assert.equal(read, false);
});
test('asks for the next 7 days and never leaks why a read failed', async () => {
  let input: unknown;
  await handleCalendarEvents(post({ workspaceId: ws }), deps({ read: async i => { input = i; return []; } }));
  assert.deepEqual(input, { workspaceId: ws, userId: 'u', timezone: 'Europe/London', startAt: '2026-12-28T09:00:00.000Z', endAt: '2027-01-04T09:00:00.000Z' });
  const failed = await handleCalendarEvents(post({ workspaceId: ws }), deps({ read: async () => { throw new Error('secret token'); } }));
  assert.equal(failed.status, 503); assert.ok(!(await failed.text()).includes('secret'));
});
