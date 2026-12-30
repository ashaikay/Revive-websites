import { PlanChoices } from '@/components/PlanChoices';
import { UNLOCKS } from '@/domain/planUnlocks';
import '@/styles/rev-business-hub.css';

/** A section the owner's plan doesn't include: what it does, and how to add it. */
export function LockedPage({ page, workspaceId }: { page: string; workspaceId: string }) {
  const u = UNLOCKS[page];
  return <div className="rev-dashboard rev-home rev-locked">
    <section className="rev-hub-surface">
      <p className="rev-locked-tag">Not in your plan yet</p>
      <h1>{u.title}</h1>
      <p className="text-neutral-600">{u.does}</p>
      <ul className="rev-locked-points">{u.points.map(p => <li key={p}>{p}</li>)}</ul>
      <PlanChoices workspaceId={workspaceId} page={page} />
    </section>
  </div>;
}
