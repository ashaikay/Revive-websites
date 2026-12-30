import { supabaseClient } from '@/data/supabaseClient';
import type { OAuthInvoke } from './calendarOAuthBrowser';
import { CalendarAccountAlreadyConnectedError, isDuplicateCalendarAccountResponse, loadCalendarConnectionMetadata } from './calendarConnectionMetadata';

export const outlookInvoke: OAuthInvoke = async (name, body) => {
  if (!supabaseClient) throw new Error('Calendar service unavailable');
  const { data, error } = await supabaseClient.functions.invoke(name, { body });
  if (error && name === 'rev-calendar-discover' && await isDuplicateCalendarAccountResponse(error)) throw new CalendarAccountAlreadyConnectedError();
  if (error) throw new Error('Calendar service unavailable');
  return data;
};
export const loadOutlook = (workspaceId: string) => loadCalendarConnectionMetadata(workspaceId, async (table, columns, workspace) => {
  if (!supabaseClient) throw new Error('Calendar service unavailable');
  const { data, error } = await supabaseClient.from(table).select(columns).eq('workspace_id', workspace);
  if (error) throw new Error('Calendar metadata unavailable');
  return data;
});
