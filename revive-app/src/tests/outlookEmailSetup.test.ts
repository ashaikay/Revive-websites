// @vitest-environment jsdom
import { describe, expect, it, vi } from 'vitest';
import { connectOutlookForCalendar, connectOutlookForEmail, continueEmailSetup, emailSetupFor, unfinishedOutlookStep } from '@/services/outlookEmailSetup';
const ws = 'fdce6c53-d1cb-48bc-b35a-7f57674d80f6', user = 'baf67b40-2fdf-4496-9c1d-1ac1aa5e9892', calendarId = '44444444-4444-4444-8444-444444444444';
const store = () => { const m = new Map<string, string>(); return { getItem: (k: string) => m.get(k) ?? null, setItem: (k: string, v: string) => { m.set(k, v); }, removeItem: (k: string) => { m.delete(k); } }; };
function outlook(broken?: string) {
  const calls: string[] = []; let visit = 0, write = false;
  const invoke = async (name: string, body: Record<string, unknown>): Promise<unknown> => {
    calls.push(name + (body.accessMode ? `:${body.accessMode}` : '') + (body.action ? `:${body.action}` : ''));
    if (name === broken) throw new Error('down');
    if (name === 'rev-calendar-connection-create') return { connectionId: body.requestId, connectionStatus: 'disconnected' };
    if (name === 'rev-calendar-oauth-start') {
      write = body.accessMode === 'send'; visit++;
      const g = 'https://graph.microsoft.com/', u = new URL('https://login.microsoftonline.com/common/oauth2/v2.0/authorize');
      u.search = new URLSearchParams({ client_id: user, state: String(visit).repeat(43), response_type: 'code', code_challenge_method: 'S256', code_challenge: 'c'.repeat(43), redirect_uri: `${window.location.origin}/calendar/outlook/callback`, scope: write ? `offline_access ${g}Calendars.ReadWrite ${g}Mail.Send ${g}Mail.Read` : `offline_access ${g}Calendars.Read` }).toString();
      return { authorizationUrl: u.href };
    }
    if (name === 'rev-calendar-oauth-complete') return { status: 'authorization_saved', connectionId: body.connectionId, connectionStatus: write ? 'connected' : 'disconnected', ...(write ? { calendarWriteConsentGranted: true } : {}) };
    if (name === 'rev-calendar-discover') return { connectionId: body.connectionId, connectionStatus: 'connected', calendarCount: 2 };
    if (name === 'rev-calendar-select') { expect(body.calendarId).toBe(calendarId); return { calendarId, connectionId: connection(), selected: true }; }
    return {};
  };
  let connection = () => '';
  return { calls, invoke, bind: (f: () => string) => { connection = f; } };
}
const none = async () => [];
const back = (url: string) => ({ code: 'code', state: new URL(url).searchParams.get('state')!, failed: false });

describe('Connect Outlook for email', () => {
  it('does every step between the two Microsoft visits, and finishes ready to send', async () => {
    const s = store(), o = outlook();
    const first = back(await connectOutlookForEmail(ws, user, s, o.invoke, none));
    const setup = emailSetupFor(first, s)!; o.bind(() => setup.connectionId);
    const calendars = async () => [{ id: '55555555-5555-4555-8555-555555555555', name: 'Birthdays' }, { id: calendarId, name: 'Calendar' }].map(c => ({ id: c.id, connectionId: setup.connectionId, displayName: c.name, timezone: 'Europe/London', selected: false, active: true }));
    const next = await continueEmailSetup(setup, first, user, s, o.invoke, calendars, 'Europe/London');
    const second = back(next!);
    expect(await continueEmailSetup(emailSetupFor(second, s)!, second, user, s, o.invoke, calendars, 'Europe/London')).toBeNull();
    expect(o.calls).toEqual(['rev-calendar-connection-create', 'rev-calendar-oauth-start', 'rev-calendar-oauth-complete', 'rev-calendar-discover', 'rev-calendar-select', 'rev-email-sequence-manage:sender', 'rev-calendar-oauth-start:send', 'rev-calendar-oauth-complete']);
    expect(emailSetupFor(second, s)).toBeNull();
  });
  it('ignores a return that belongs to Outlook settings', async () => {
    const s = store(), o = outlook(); await connectOutlookForEmail(ws, user, s, o.invoke, none);
    expect(emailSetupFor({ code: 'x', state: 'z'.repeat(43), failed: false }, s)).toBeNull();
    expect(emailSetupFor(null, s)).toBeNull();
  });
  it('stops, without asking Microsoft again, when a step fails', async () => {
    const s = store(), o = outlook('rev-calendar-discover'), first = back(await connectOutlookForEmail(ws, user, s, o.invoke, none));
    await expect(continueEmailSetup(emailSetupFor(first, s)!, first, user, s, o.invoke, async () => [], 'Europe/London')).rejects.toThrow();
    expect(o.calls.filter(c => c.startsWith('rev-calendar-oauth-start'))).toHaveLength(1);
  });
  it('sends nothing when Microsoft refused', async () => {
    const s = store(), o = outlook(), first = { ...back(await connectOutlookForEmail(ws, user, s, o.invoke, none)), failed: true };
    const before = o.calls.length;
    await expect(continueEmailSetup(emailSetupFor(first, s)!, first, user, s, o.invoke, async () => [], 'Europe/London')).rejects.toThrow();
    expect(o.calls).toHaveLength(before);
  });
  it('knows which step was left, for this business and screen only, and forgets after ten minutes', async () => {
    const s = store(), o = outlook(), first = back(await connectOutlookForEmail(ws, user, s, o.invoke, none));
    expect(unfinishedOutlookStep(ws, 'email', s)).toBe('connect');
    expect(unfinishedOutlookStep(ws, 'calendar', s)).toBeNull();
    expect(unfinishedOutlookStep(user, 'email', s)).toBeNull();
    expect(emailSetupFor(first, s)).not.toBeNull(); // only looked, so going forward again still works
    const now = Date.now(); vi.spyOn(Date, 'now').mockReturnValue(now + 600001);
    expect(unfinishedOutlookStep(ws, 'email', s)).toBeNull();
    vi.restoreAllMocks();
  });
  it('never uses a connected or previously used account as the unfinished one', async () => {
    const s = store(), o = outlook(), row = { id: calendarId, authorizedBy: null, writeConsentGranted: false };
    await connectOutlookForEmail(ws, user, s, o.invoke, async () => [{ ...row, status: 'connected', account: null }, { ...row, status: 'disconnected', account: 'a@example.test' }, { ...row, status: 'revoked', account: null }]);
    expect(o.calls[0]).toBe('rev-calendar-connection-create');
  });
  it('leaves the chosen calendar alone when Outlook settings adds another account', async () => {
    const s = store(), o = outlook(), first = back(await connectOutlookForCalendar(ws, user, '/#business/outlook', s, o.invoke, none));
    const chosen = async () => [{ id: calendarId, connectionId: user, displayName: 'Calendar', timezone: 'Europe/London', selected: true, active: true }];
    expect(await continueEmailSetup(emailSetupFor(first, s)!, first, user, s, o.invoke, chosen, 'Europe/London')).toBeNull();
    expect(o.calls.at(-1)).toBe('rev-calendar-discover');
  });
});
