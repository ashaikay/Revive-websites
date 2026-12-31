import { callSales, type SalesLead } from '@/services/sales';

/** Autopilot for the Sales page: REV checks, writes and schedules; a person can stop it. */
export type AutoMode = 'off' | 'practice' | 'on';
export interface AutoLead { opportunityId: string; business: string; email: string | null; status: 'scheduled' | 'practice' | 'needs_you' | 'stopped' | 'sent'; reason: string | null; subject: string | null; body: string | null; at: string }
export interface SalesAuto {
  canChange: boolean; mode: AutoMode; dailyNew: number; closing: string | null; version: number; pausedReason: 'bounces' | 'opt_outs' | null; sendingReady: boolean;
  followUps: number; nextMorning: string | null; waiting: number; leads: AutoLead[];
}
const WHY: Record<string, string> = {
  no_company: 'Couldn’t prove it’s a limited company.', company_closed: 'Companies House says it’s closed or in trouble.', no_website: 'No website to check.', site_down: 'Their website couldn’t be read.',
  no_finding: 'Nothing wrong found on their website.', no_email: 'No email address found.', email_unsure: 'The email address isn’t on their website.', own_draft: 'Someone wrote this email. Send it when you’re ready.',
  in_touch: 'You’ve already been in touch.', check_failed: 'The check didn’t finish.', companies_house_down: 'Companies House didn’t answer.',
};
export const whyText = (reason: string | null) => reason ? WHY[reason] ?? `${reason}.` : '';

const NEXT: Record<string, string> = {
  no_company: 'look them up on Companies House, then answer “Limited company?” in their details. If they’re a sole trader, ring instead.', company_closed: 'leave them, unless you know they’re still trading.',
  no_website: 'ring them, or add their website.', site_down: 'try their website yourself, then press Check again.', no_finding: 'skip them, or add something you noticed yourself.', no_email: 'ring them, or add an email address.',
  email_unsure: 'check the address with them before using it.', check_failed: 'press Check again.', companies_house_down: 'press Check again later.',
};
/** What the person can do about it, in one line. */
export const nextText = (reason: string | null) => reason ? NEXT[reason] ?? '' : '';
export const companiesHouse = (business: string) => `https://find-and-update.company-information.service.gov.uk/search/companies?q=${encodeURIComponent(business)}`;

/** Null when this business doesn't have autopilot, or its database update hasn't been run. */
export async function loadAuto(workspaceId: string): Promise<SalesAuto | null> {
  try {
    const d = await callSales<(SalesAuto & { enabled: boolean }) | null>('get_rev_sales_auto', { target_workspace_id: workspaceId });
    return d && d.enabled === true && Array.isArray(d.leads) ? d : null;
  } catch { return null; }
}
export const setAuto = (workspaceId: string, a: SalesAuto, mode: AutoMode, dailyNew: number, closing: string) =>
  callSales<{ version: number; stopped: number }>('set_rev_sales_auto', { target_workspace_id: workspaceId, expected_version: a.version, new_mode: mode, new_daily: dailyNew, new_closing: closing });
export const stopAuto = (workspaceId: string, id: string) => callSales<{ alreadySent: boolean }>('stop_rev_sales_auto', { target_workspace_id: workspaceId, target_opportunity_id: id });
export const recheckAuto = (workspaceId: string, id: string) => callSales('recheck_rev_sales_auto', { target_workspace_id: workspaceId, target_opportunity_id: id });
export const sendSales = (workspaceId: string, lead: SalesLead) => callSales<{ sendAt: string }>('send_rev_sales_email', { target_workspace_id: workspaceId, target_opportunity_id: lead.opportunityId, expected_version: lead.version });
export const sendDay = (iso: string) => new Date(iso).toLocaleString('en-GB', { weekday: 'short', day: 'numeric', month: 'short', timeZone: 'Europe/London' }).replace(',', '');
/** "Tue 29 Dec from 9am" */
export const sendWhen = (iso: string) => `${sendDay(iso)} from ${new Date(iso).toLocaleTimeString('en-GB', { hour: 'numeric', minute: '2-digit', hour12: true, timeZone: 'Europe/London' }).replace(':00', '').replace(' ', '')}`;
