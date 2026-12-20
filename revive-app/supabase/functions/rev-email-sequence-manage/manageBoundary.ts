import { handleSequenceRequest, validId, validText, type SequenceBoundaryDependencies } from '../_shared/emailSequenceBoundary.ts';

export type ManageInput =
  | { rpc: 'save_rev_email_sending_settings'; args: Record<string, unknown> }
  | { rpc: 'save_rev_email_sequence'; args: Record<string, unknown> }
  | { rpc: 'stop_rev_email_enrolment'; args: Record<string, unknown> }
  | { rpc: 'set_rev_email_sender'; args: Record<string, unknown> }
  | { rpc: 'save_rev_email_signature'; args: Record<string, unknown> };
const keys = (b: Record<string, unknown>) => Object.keys(b).sort().join(',');
const int = (v: unknown, lo: number, hi: number) => Number.isSafeInteger(v) && (v as number) >= lo && (v as number) <= hi;

export const handleManage = (request: Request, deps: SequenceBoundaryDependencies<ManageInput>) => handleSequenceRequest(request, deps, (b, userId): ManageInput | null => {
  if (b.action === 'settings') {
    if (keys(b) !== 'action,businessAddress,dailyLimit,enabled,expectedVersion,requestId,sendFromHour,sendUntilHour,senderName,workspaceId') return null;
    if (!validId(b.requestId) || typeof b.enabled !== 'boolean' || !int(b.dailyLimit, 1, 200) || !int(b.sendFromHour, 0, 23) || !int(b.sendUntilHour, 1, 24) || (b.sendUntilHour as number) <= (b.sendFromHour as number) || !int(b.expectedVersion, 0, Number.MAX_SAFE_INTEGER - 1)) return null;
    if (!(b.senderName === null || validText(b.senderName, 80)) || !(b.businessAddress === null || validText(b.businessAddress, 300))) return null;
    return { rpc: 'save_rev_email_sending_settings', args: { target_workspace_id: b.workspaceId, initiating_user_id: userId, target_request_id: b.requestId, target_enabled: b.enabled, target_daily_limit: b.dailyLimit, target_send_from_hour: b.sendFromHour, target_send_until_hour: b.sendUntilHour, target_sender_name: b.senderName, target_business_address: b.businessAddress, expected_version: b.expectedVersion } };
  }
  if (b.action === 'save') {
    if (keys(b) !== 'action,active,expectedVersion,name,requestId,sequenceId,steps,workspaceId') return null;
    if (!validId(b.requestId) || !(b.sequenceId === null || validId(b.sequenceId)) || !validText(b.name, 80) || typeof b.active !== 'boolean' || !int(b.expectedVersion, 0, Number.MAX_SAFE_INTEGER - 1)) return null;
    if (!Array.isArray(b.steps) || b.steps.length < 1 || b.steps.length > 10) return null;
    // attachmentIds is optional: up to 3 files per email, uploaded first with rev-email-attachment-upload.
    const files = (v: unknown) => v === undefined || (Array.isArray(v) && v.length <= 3 && v.every(validId) && new Set(v).size === v.length);
    const steps = b.steps.map((s) => s && typeof s === 'object' && !Array.isArray(s) && ['body,delayDays,subject', 'attachmentIds,body,delayDays,subject'].includes(keys(s as Record<string, unknown>)) && files((s as Record<string, unknown>).attachmentIds) && int((s as Record<string, unknown>).delayDays, 0, 90) && validText((s as Record<string, unknown>).subject, 150) && typeof (s as Record<string, unknown>).body === 'string' && ((s as Record<string, unknown>).body as string).trim().length >= 1 && ((s as Record<string, unknown>).body as string).length <= 5000 ? { delay_days: (s as Record<string, unknown>).delayDays, subject: (s as Record<string, unknown>).subject, body: (s as Record<string, unknown>).body, attachment_ids: (s as Record<string, unknown>).attachmentIds ?? [] } : null);
    // Each email at least a day after the one before, so a lead never gets two back to back.
    if (steps.some((s) => s === null) || steps[0]!.delay_days !== 0 || steps.some((s, i) => i > 0 && (s!.delay_days as number) <= (steps[i - 1]!.delay_days as number))) return null;
    return { rpc: 'save_rev_email_sequence', args: { target_workspace_id: b.workspaceId, initiating_user_id: userId, target_request_id: b.requestId, target_sequence_id: b.sequenceId, target_name: b.name, target_active: b.active, target_steps: steps, expected_version: b.expectedVersion } };
  }
  if (b.action === 'sender') {
    if (keys(b) !== 'action,connectionId,workspaceId' || !validId(b.connectionId)) return null;
    return { rpc: 'set_rev_email_sender', args: { target_workspace_id: b.workspaceId, initiating_user_id: userId, target_connection_id: b.connectionId } };
  }
  if (b.action === 'signature') {
    if (keys(b) !== 'action,signature,workspaceId') return null;
    if (!(b.signature === null || (typeof b.signature === 'string' && b.signature.trim().length >= 1 && b.signature.length <= 1000))) return null;
    return { rpc: 'save_rev_email_signature', args: { target_workspace_id: b.workspaceId, initiating_user_id: userId, target_signature: b.signature === null ? null : (b.signature as string).trim() } };
  }
  if (b.action === 'stop') {
    if (keys(b) !== 'action,enrolmentId,workspaceId' || !validId(b.enrolmentId)) return null;
    return { rpc: 'stop_rev_email_enrolment', args: { target_workspace_id: b.workspaceId, initiating_user_id: userId, target_enrolment_id: b.enrolmentId } };
  }
  return null;
});
