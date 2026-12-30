import { useEffect, useState } from 'react';
import type { OAuthReturn } from '@/services/calendarOAuthBrowser';
import { CalendarAccountAlreadyConnectedError } from '@/services/calendarConnectionMetadata';
import { loadOutlook, outlookInvoke } from '@/services/outlookBrowser';
import { continueEmailSetup, type EmailSetup } from '@/services/outlookEmailSetup';
import '@/styles/rev-brand.css';

const calendars = async (workspaceId: string) => (await loadOutlook(workspaceId)).calendars;

// A Microsoft code works once, so each return is handled once even if this screen is drawn again.
// Its next Microsoft page also opens once, so Back never throws the owner forward again.
let handled: { state: string; result: Promise<string | null>; opened: boolean } | null = null;
const goTo = (url: string) => window.location.assign(url);
const replaceWith = (url: string) => window.location.replace(url);

/** Shown for a moment after Microsoft sends the owner back while they connect Outlook. */
export function OutlookEmailReturn({ setup, returned, userId, go = goTo, leave = replaceWith }: { setup: EmailSetup; returned: OAuthReturn; userId: string; go?: (url: string) => void; leave?: (url: string) => void }) {
  const [problem, setProblem] = useState('');
  const { back, purpose } = setup;
  useEffect(() => {
    // The Back button brought this page up again: there is nothing to finish here, so go to the screen they started from.
    if (!returned.state) { leave(back); return; }
    const restored = (event: PageTransitionEvent) => { if (event.persisted) leave(back); };
    window.addEventListener('pageshow', restored);
    let mounted = true;
    if (handled?.state !== setup.state) handled = { state: setup.state, result: continueEmailSetup(setup, returned, userId, window.sessionStorage, outlookInvoke, calendars, Intl.DateTimeFormat().resolvedOptions().timeZone || 'Europe/London'), opened: false };
    const visit = handled;
    visit.result.then(next => {
      if (!mounted) return;
      if (!next || visit.opened) { leave(back); return; }
      visit.opened = true; go(next);
    }, error => {
      if (mounted) setProblem(error instanceof CalendarAccountAlreadyConnectedError ? `This Outlook account is already connected to this business. Choose it ${purpose === 'email' ? 'on the emails page' : 'in Outlook settings'}.`
        : returned.failed ? 'Microsoft did not give permission. If it said "Need admin approval", ask the person who manages your Microsoft 365 to connect it.'
          : 'Outlook was not fully connected. Go back and try again.');
    });
    return () => { mounted = false; window.removeEventListener('pageshow', restored); };
  }, [setup, back, purpose, returned, userId, go, leave]);
  return <main className="p-6"><section className="rev-hub-surface p-6 max-w-xl mx-auto">
    <h1 className="text-xl font-semibold">{problem ? 'Outlook is not connected yet' : 'Connecting your Outlook'}</h1>
    {problem ? <><p role="alert" className="my-3">{problem}</p><a className="btn-primary inline-block" href={back}>{purpose === 'email' ? 'Back to your emails' : 'Back to Outlook settings'}</a></>
      : <p role="status" className="my-3">Please wait.{purpose === 'email' && ' Microsoft may ask you once more, to allow sending.'}</p>}
  </section></main>;
}
