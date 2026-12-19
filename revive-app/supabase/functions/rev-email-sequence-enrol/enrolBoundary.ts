import { handleSequenceRequest, validId, type SequenceBoundaryDependencies } from '../_shared/emailSequenceBoundary.ts';
export interface EnrolInput { target_workspace_id: string; initiating_user_id: string; target_request_id: string; target_sequence_id: string; target_opportunity_ids: string[]; }
export const handleEnrol = (request: Request, deps: SequenceBoundaryDependencies<EnrolInput>) => handleSequenceRequest(request, deps, (b, userId) => {
  if (Object.keys(b).sort().join(',') !== 'opportunityIds,requestId,sequenceId,workspaceId') return null;
  if (!validId(b.requestId) || !validId(b.sequenceId) || !Array.isArray(b.opportunityIds) || b.opportunityIds.length < 1 || b.opportunityIds.length > 100 || !b.opportunityIds.every(validId) || new Set(b.opportunityIds).size !== b.opportunityIds.length) return null;
  return { target_workspace_id: b.workspaceId as string, initiating_user_id: userId, target_request_id: b.requestId, target_sequence_id: b.sequenceId, target_opportunity_ids: b.opportunityIds as string[] };
});
