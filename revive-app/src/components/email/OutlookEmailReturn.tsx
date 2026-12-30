import { useEffect, useState } from 'react';
import { supabaseClient } from '@/data/supabaseClient';
import type { OAuthReturn } from '@/services/calendarOAuthBrowser';
import { CalendarAccountAlreadyConnectedError, isDuplicateCalendarAccountResponse, loadCalendarConnectionMetadata } from '@/services/calendarConnectionMetadata';
import { continueEmailSetup, type EmailSetup } from '@/services/outlookEmailSetup';
import '@/styles/rev-brand.css';

const EMAILS = '/#growth/emails';
const invoke = async (name: string, body: Record<string, unknown>) => {
  if (!supabaseClient) throw new Error('Not connected');
  const { data, error } = await supabaseClient.functions.invoke(name, { body });
  if (error && name === 'rev-calendar-discover' && await isDuplicateCalendarAccountResponse(error)) throw new CalendarAccountAlreadyConnectedError();
  if (error) throw new Error('Outlook unavailable');
  return data;
};
const calendars = async (workspaceId: string) => (await loadCalendarConnectionMetadata(workspaceId, async (table, columns, workspace) => {
  if (!supabaseClient) throw new Error('Not connected');
  const { data, error } = await supabaseClient.from(table).select(columns).eq('workspace_id', workspace);
  if (error) throw new Error('Not available');
  return data;
})).calendars;

// A Microsoft code works once, so each return is handled once even if this screen is drawn again.
let handled: { state: string; result: Promise<string | null> } | null = null;

/** Shown for a moment after Microsoft sends the owner back while they connect Outlook for email. */
export function OutlookEmailReturn({ setup, returned, userId, go = url => window.location.assign(url) }: { setup: EmailSetup; returned: OAuthReturn; userId: string; go?: (url: string) => void }) {
  const [problem, setProblem] = useState('');
  useEffect(() => {
    let mounted = true;
    if (handled?.state !== setup.state) handled = { state: setup.state, result: continueEmailSetup(setup, returned, userId, window.sessionStorage, invoke, calendars, Intl.DateTimeFormat().resolvedOptions().timeZone || 'Europe/London') };
    handled.result.then(next => { if (mounted) go(next ?? EMAILS); }, error => {
      if (mounted) setProblem(error instanceof CalendarAccountAlreadyConnectedError ? 'This Outlook account is already connected to this business. Choose it on the emails page.'
        : returned.failed ? 'Microsoft did not give permission. If it said "Need admin approval", ask the person who manages your Microsoft 365 to connect it.'
          : 'Outlook was not fully connected. Go back to your emails and try again.');
    });
    return () => { mounted = false; };
  }, [setup, returned, userId, go]);
  return <main className="p-6"><section className="rev-hub-surface p-6 max-w-xl mx-auto">
    <h1 className="text-xl font-semibold">{problem ? 'Outlook is not connected yet' : 'Connecting your Outlook'}</h1>
    {problem ? <><p role="alert" className="my-3">{problem}</p><a className="btn-primary inline-block" href={EMAILS}>Back to your emails</a></>
      : <p role="status" className="my-3">Please wait. Microsoft may ask you once more, to allow sending.</p>}
  </section></main>;
}
