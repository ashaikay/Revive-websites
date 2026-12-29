import { supabaseClient } from '@/data/supabaseClient';

export interface Appointment { title: string; startAt: string; endAt: string; allDay: boolean; place: string | null }

/** The next 7 days from the Outlook calendar chosen in Outlook settings. Null = none chosen. */
export async function loadAppointments(workspaceId: string): Promise<Appointment[] | null> {
  if (!supabaseClient) throw new Error('Unavailable');
  const { data, error } = await supabaseClient.functions.invoke('rev-calendar-events', { body: { workspaceId } });
  if (error) throw new Error('Unavailable');
  if (data?.status === 'not_connected') return null;
  if (data?.status !== 'ready' || !Array.isArray(data.appointments)) throw new Error('Unavailable');
  return data.appointments;
}
