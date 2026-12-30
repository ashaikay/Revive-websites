import { useEffect, useRef, useState } from 'react';
import { unfinishedOutlookStep, type OutlookPurpose } from '@/services/outlookEmailSetup';

/** Opens Microsoft's page, and notices when the owner comes back without finishing. */
export function useOutlookVisit(workspaceId: string, purpose: OutlookPurpose) {
  const look = () => unfinishedOutlookStep(workspaceId, purpose, window.sessionStorage);
  const [opening, setOpening] = useState(false);
  const [unfinished, setUnfinished] = useState(look);
  const timer = useRef<ReturnType<typeof setTimeout>>();
  const reset = () => { clearTimeout(timer.current); setOpening(false); setUnfinished(look()); };
  const latest = useRef(reset); latest.current = reset;
  useEffect(() => {
    // Back often restores this page exactly as it was left, with the button still pressed.
    const back = (event: PageTransitionEvent) => { if (event.persisted) latest.current(); };
    window.addEventListener('pageshow', back);
    return () => { window.removeEventListener('pageshow', back); clearTimeout(timer.current); };
  }, []);
  /** False when Microsoft's page could not be opened. */
  const open = async (address: () => Promise<string>) => {
    clearTimeout(timer.current); setOpening(true); setUnfinished(null);
    try { window.location.assign(await address()); } catch { setOpening(false); return false; }
    // Still here after a while: the page was stopped before it opened, so let them press again.
    timer.current = setTimeout(() => latest.current(), 15000);
    return true;
  };
  return { opening, unfinished, open };
}
