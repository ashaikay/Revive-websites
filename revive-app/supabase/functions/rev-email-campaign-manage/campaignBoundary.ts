import { handleSequenceRequest, validId, validText, type SequenceBoundaryDependencies } from '../_shared/emailSequenceBoundary.ts';

// Email campaigns: one email to many leads/customers, each sent on its own. Owner/admin only (checked in the database).
// The actor always comes from the verified session, never from the request body.
export type CampaignInput = { rpc: 'save_rev_email_campaign' | 'preview_rev_email_campaign_audience' | 'list_rev_email_campaign_people' | 'start_rev_email_campaign' | 'set_rev_email_campaign_status' | 'queue_rev_email_campaign_test' | 'save_rev_email_campaign_limit'; args: Record<string, unknown> };
const keys = (b: Record<string, unknown>) => Object.keys(b).sort().join(',');
const int = (v: unknown, lo: number, hi: number) => Number.isSafeInteger(v) && (v as number) >= lo && (v as number) <= hi;
const STAGES = new Set(['new', 'qualified', 'contacted', 'conversation', 'appointment', 'quote', 'follow_up', 'won', 'lost', 'dormant']);

const LISTS = new Set(['all', 'top', 'new', 'in_sequence', 'picked']), KINDS = new Set(['any', 'business', 'person']);
// Who gets it: leads and/or customers, a ready-made list (top, new, in follow-up, or picked by hand), businesses or individuals,
// optionally only leads at some stages, and (by default) not people already in a follow-up sequence.
export function parseAudience(v: unknown): { groups: string[]; stages: string[]; skip_in_sequence: boolean; list?: string; kind?: string; contact_ids?: string[] } | null {
  if (!v || typeof v !== 'object' || Array.isArray(v)) return null;
  const a = v as Record<string, unknown>;
  const k = keys(a);
  if (k === 'contactIds,groups,kind,list,skipInSequence,stages') {
    if (typeof a.list !== 'string' || !LISTS.has(a.list) || typeof a.kind !== 'string' || !KINDS.has(a.kind)) return null;
    if (!Array.isArray(a.contactIds) || a.contactIds.length > 2000 || !a.contactIds.every(validId) || new Set(a.contactIds).size !== a.contactIds.length) return null;
    if ((a.list === 'picked') !== (a.contactIds.length > 0)) return null;
    const base = parseAudience({ groups: a.groups, stages: a.stages, skipInSequence: a.skipInSequence });
    return base && { ...base, list: a.list, kind: a.kind, contact_ids: a.contactIds as string[] };
  }
  if (k !== 'groups,skipInSequence,stages') return null;
  if (!Array.isArray(a.groups) || a.groups.length < 1 || a.groups.length > 2 || !a.groups.every((g) => g === 'leads' || g === 'customers') || new Set(a.groups).size !== a.groups.length) return null;
  if (!Array.isArray(a.stages) || a.stages.length > 10 || !a.stages.every((s) => typeof s === 'string' && STAGES.has(s)) || new Set(a.stages).size !== a.stages.length) return null;
  if (typeof a.skipInSequence !== 'boolean') return null;
  return { groups: a.groups as string[], stages: a.stages as string[], skip_in_sequence: a.skipInSequence };
}

export const handleCampaign = (request: Request, deps: SequenceBoundaryDependencies<CampaignInput>) => handleSequenceRequest(request, deps, (b, userId): CampaignInput | null => {
  const ws = b.workspaceId;
  if (b.action === 'save') {
    if (keys(b) !== 'action,attachmentIds,audience,body,campaignId,expectedVersion,name,requestId,subject,workspaceId') return null;
    const audience = parseAudience(b.audience);
    if (!audience || !validId(b.requestId) || !(b.campaignId === null || validId(b.campaignId)) || !validText(b.name, 80) || !validText(b.subject, 150)
      || typeof b.body !== 'string' || !b.body.trim() || b.body.length > 10000 || !int(b.expectedVersion, 0, Number.MAX_SAFE_INTEGER - 1)) return null;
    if (!Array.isArray(b.attachmentIds) || b.attachmentIds.length > 3 || !b.attachmentIds.every(validId) || new Set(b.attachmentIds).size !== b.attachmentIds.length) return null;
    return { rpc: 'save_rev_email_campaign', args: { target_workspace_id: ws, initiating_user_id: userId, target_request_id: b.requestId, target_campaign_id: b.campaignId,
      target_name: b.name, target_subject: b.subject, target_body: b.body, target_attachment_ids: b.attachmentIds, target_audience: audience, expected_version: b.expectedVersion } };
  }
  if (b.action === 'preview') {
    if (keys(b) !== 'action,audience,workspaceId') return null;
    const audience = parseAudience(b.audience); if (!audience) return null;
    return { rpc: 'preview_rev_email_campaign_audience', args: { target_workspace_id: ws, initiating_user_id: userId, target_audience: audience } };
  }
  if (b.action === 'people') {
    if (keys(b) !== 'action,audience,workspaceId') return null;
    const audience = parseAudience(b.audience); if (!audience) return null;
    return { rpc: 'list_rev_email_campaign_people', args: { target_workspace_id: ws, initiating_user_id: userId, target_audience: audience } };
  }
  if (b.action === 'start') {
    if (keys(b) !== 'action,campaignId,expectedVersion,requestId,sendAfter,workspaceId') return null;
    if (!validId(b.requestId) || !validId(b.campaignId) || !int(b.expectedVersion, 1, Number.MAX_SAFE_INTEGER - 1)) return null;
    if (b.sendAfter !== null && (typeof b.sendAfter !== 'string' || !/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}(:\d{2}(\.\d{1,3})?)?(Z|[+-]\d{2}:\d{2})$/.test(b.sendAfter) || !Number.isFinite(Date.parse(b.sendAfter)))) return null;
    return { rpc: 'start_rev_email_campaign', args: { target_workspace_id: ws, initiating_user_id: userId, target_request_id: b.requestId, target_campaign_id: b.campaignId, target_send_after: b.sendAfter, expected_version: b.expectedVersion } };
  }
  if (b.action === 'pause' || b.action === 'resume' || b.action === 'cancel') {
    if (keys(b) !== 'action,campaignId,workspaceId' || !validId(b.campaignId)) return null;
    return { rpc: 'set_rev_email_campaign_status', args: { target_workspace_id: ws, initiating_user_id: userId, target_campaign_id: b.campaignId, target_action: b.action } };
  }
  if (b.action === 'test') {
    if (keys(b) !== 'action,campaignId,workspaceId' || !validId(b.campaignId)) return null;
    return { rpc: 'queue_rev_email_campaign_test', args: { target_workspace_id: ws, initiating_user_id: userId, target_campaign_id: b.campaignId } };
  }
  if (b.action === 'limit') {
    if (keys(b) !== 'action,dailyLimit,workspaceId' || !int(b.dailyLimit, 1, 500)) return null;
    return { rpc: 'save_rev_email_campaign_limit', args: { target_workspace_id: ws, initiating_user_id: userId, target_limit: b.dailyLimit } };
  }
  return null;
});
