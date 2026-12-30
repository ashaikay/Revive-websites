import { useState } from 'react';
import { OutlookConnectionPanel } from '@/components/OutlookConnectionPanel';
import { underBusiness } from '@/domain/workspaceNavigation';
import { unfinishedOutlookStep } from '@/services/outlookEmailSetup';

/** Settings and less-used pages, tucked away under Business. Shows only what this business has. */
export function BusinessMore({ workspaceId, userId, pages }: { workspaceId: string; userId: string; pages: string[] }) {
  const rev = underBusiness('rev', pages);
  const outlook = pages.includes('growth');
  // Back from Microsoft, or sent here by a link: show the settings straight away.
  const [open] = useState(() => window.location.hash.endsWith('/outlook') || Boolean(unfinishedOutlookStep(workspaceId, 'calendar', window.sessionStorage)));
  if (!rev && !outlook) return null;
  return (
    <div className="max-w-4xl mx-auto px-4 sm:px-6 pb-8 flex flex-col gap-3">
      <h2 className="text-lg font-semibold">More</h2>
      {outlook && <details className="rev-more" open={open || undefined}>
        <summary>Outlook settings</summary>
        <OutlookConnectionPanel workspaceId={workspaceId} userId={userId} returnHref={pages.includes('business') ? '/#business/outlook' : '/#growth'} />
      </details>}
      {rev && <a className="rev-more" href="#rev">Meetings and approvals</a>}
    </div>
  );
}
