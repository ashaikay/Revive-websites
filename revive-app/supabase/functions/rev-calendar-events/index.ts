import { createClient } from 'https://esm.sh/@supabase/supabase-js@2';
import { createSelectedCalendarAvailabilityService } from '../rev-calendar-availability/selectedCalendarAvailabilityService.ts';
import { refreshCalendarDiscoveryToken } from '../rev-calendar-discover/calendarDiscoveryWorkflow.ts';
import { handleCalendarEvents, readAppointments, type Appointment } from './calendarEvents.ts';

// verify_jwt on. Read only: lists the next 7 days from the Outlook calendar chosen in Outlook settings.
const url = Deno.env.get('SUPABASE_URL')!;
const anon = Deno.env.get('SUPABASE_ANON_KEY') ?? Deno.env.get('SUPABASE_PUBLISHABLE_KEY')!;
const auth = { persistSession: false, autoRefreshToken: false };
const service = createClient(url, Deno.env.get('SUPABASE_SERVICE_ROLE_KEY')!, { auth });
const caller = (authorization: string) => createClient(url, anon, { global: { headers: { Authorization: authorization } }, auth });
const config = {
  clientId: Deno.env.get('REV_CALENDAR_OAUTH_CLIENT_ID') ?? '', clientSecret: Deno.env.get('REV_CALENDAR_OAUTH_CLIENT_SECRET') ?? '',
  authority: Deno.env.get('REV_CALENDAR_OAUTH_AUTHORITY') ?? '', redirectUri: Deno.env.get('REV_CALENDAR_OAUTH_REDIRECT_URI') ?? '',
};

Deno.serve((request) => handleCalendarEvents(request, {
  getUserId: async (authorization) => { const { data, error } = await caller(authorization).auth.getUser(); return error ? null : data.user?.id ?? null; },
  selectedTimezone: async (authorization, workspaceId) => {
    const { data, error } = await caller(authorization).from('workspace_calendars').select('timezone').eq('workspace_id', workspaceId).eq('is_selected', true).eq('active', true).maybeSingle();
    if (error) throw new Error('Calendar unavailable');
    return data?.timezone ?? null;
  },
  read: async ({ workspaceId, userId, timezone, startAt, endAt }) => {
    let found: Appointment[] = [];
    // The free/busy service already loads, refreshes and re-checks the sign-in. Only the read is different.
    await createSelectedCalendarAvailabilityService({
      client: service,
      refresh: (refreshToken) => refreshCalendarDiscoveryToken(config, refreshToken),
      read: async (input) => { found = await readAppointments(input); return []; },
      businessWindows: () => [{ startAt, endAt }],
    })({ workspaceId, userId, timezone, searchStartAt: startAt, searchEndAt: endAt });
    return found;
  },
  now: () => Date.now(),
}));
