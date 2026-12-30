import { useEffect, useState } from 'react';
import { supabaseClient } from '@/data/supabaseClient';

/** One short line on where someone's action plan is up to, read without opening it. */
export function ActionPlanLine({ workspaceId, programmeId, participantId, prefix = '' }: { workspaceId: string; programmeId: string; participantId: string; prefix?: string }) {
  const [text, setText] = useState('');
  useEffect(() => {
    let live = true;
    setText('');
    void Promise.resolve(supabaseClient?.rpc('rev_action_plan_read', { target_workspace_id: workspaceId, target_programme_id: programmeId, target_participant_id: participantId })).then((result) => {
      const revisions = result?.data?.revisions as { actions?: { status: string }[] }[] | undefined;
      if (!live || result?.error || !Array.isArray(revisions)) return;
      const actions = revisions[0]?.actions ?? [];
      setText(!revisions.length ? 'not started' : actions.length ? `${actions.filter((action) => action.status === 'completed').length} of ${actions.length} actions done` : 'started, no actions yet');
    }).catch(() => { /* The full plan shows its own error when opened. */ });
    return () => { live = false; };
  }, [workspaceId, programmeId, participantId]);
  const line = prefix + text;
  return text ? <p className="text-sm text-neutral-600">{line[0].toUpperCase() + line.slice(1)}</p> : null;
}
