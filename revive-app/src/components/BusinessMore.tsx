import { OutlookConnectionPanel } from '@/components/OutlookConnectionPanel';
import { underBusiness } from '@/domain/workspaceNavigation';

/** Settings and less-used pages, tucked away under Business. Shows only what this business has. */
export function BusinessMore({ workspaceId, userId, pages }: { workspaceId: string; userId: string; pages: string[] }) {
  const outcomes = underBusiness('programme', pages), rev = underBusiness('rev', pages);
  const outlook = pages.includes('growth');
  if (!outcomes && !rev && !outlook) return null;
  return (
    <div className="max-w-4xl mx-auto px-4 sm:px-6 pb-8 flex flex-col gap-3">
      <h2 className="text-lg font-semibold">More</h2>
      {outlook && <details className="rev-more">
        <summary>Outlook settings</summary>
        <OutlookConnectionPanel workspaceId={workspaceId} userId={userId} returnHref={pages.includes('business') ? '/#business' : '/#growth'} />
      </details>}
      {rev && <a className="rev-more" href="#rev">Meetings and approvals</a>}
      {outcomes && <a className="rev-more" href="#programme">Outcomes</a>}
    </div>
  );
}
