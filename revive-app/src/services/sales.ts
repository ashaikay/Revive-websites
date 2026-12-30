import { supabaseClient } from '@/data/supabaseClient';
import { leadsFromText, ImportError, type ImportLead } from '../../supabase/functions/_shared/leadImport.mjs';

/** Sales stages, checks, proposal drafts, owner approval and lead import. Nothing here sends anything. */
export const SALES_STAGES = [
  ['new_lead', 'New lead'], ['verification_required', 'Verification required'], ['qualified', 'Qualified'], ['proposal_drafted', 'Proposal drafted'],
  ['awaiting_approval', 'Awaiting approval'], ['approved_for_outreach', 'Approved for outreach'], ['contacted', 'Contacted'], ['response_received', 'Response received'],
  ['consultation_booked', 'Consultation booked'], ['quotation_sent', 'Quotation sent'], ['deposit_received', 'Deposit received'], ['customer_won', 'Customer won'],
  ['customer_lost', 'Customer lost'], ['do_not_contact', 'Do not contact'],
] as const;
export type SalesStage = typeof SALES_STAGES[number][0];
/** The 14 stages under the simple pipeline: New, Contacted, Qualified, Meeting, Quote, Won or Lost. */
export const SALES_GROUPS: [string, SalesStage[]][] = [
  ['New', ['new_lead', 'verification_required', 'qualified', 'proposal_drafted', 'awaiting_approval', 'approved_for_outreach']],
  ['Contacted', ['contacted']], ['Qualified', ['response_received']], ['Meeting', ['consultation_booked']], ['Quote', ['quotation_sent', 'deposit_received']],
  ['Won', ['customer_won']], ['Lost', ['customer_lost', 'do_not_contact']],
];
export const SALES_LABEL = Object.fromEntries(SALES_STAGES) as Record<SalesStage, string>;

export interface SalesLead {
  opportunityId: string; version: number; stage: SalesStage; business: string; contactPerson: string | null; email: string | null; phone: string | null; website: string | null;
  industry: string | null; location: string | null; companyNumber: string | null; corporateStatus: 'not_checked' | 'company' | 'not_company'; websiteStatus: 'not_checked' | 'works' | 'needs_work' | 'not_found';
  phoneStatus: 'not_checked' | 'clear' | 'listed'; emailRule: 'not_checked' | 'allowed_with_opt_out' | 'consent_needed'; observation: string | null; improvement: string | null; package: string | null;
  value: number | null; assignedTo: string | null; sourceUrl: string | null; researchDate: string | null; researchReport: string | null; emailSubject: string | null; emailBody: string | null;
  needsApproval: boolean; onHold: boolean; approved: boolean; approvedAt: string | null; followUpOn: string | null; note: string | null; opener: string | null; createdAt: string;
}
export interface SalesPage { canApprove: boolean; total: number; stages: Partial<Record<SalesStage, number>>; industries: string[]; leads: SalesLead[] }
export const PAGE = 25;

export class SalesRefused extends Error {}
const REASONS: Record<string, string> = {
  'Lead changed': 'This lead changed since you opened it. It has been refreshed, so try again.', 'Owner required': 'Only the owner can approve.',
  'Company check needed': 'First check it is a limited company.', 'Website check needed': 'First check their website.', 'Email address needed': 'Add an email address first.',
  'Draft needed': 'Write the email first.', 'Draft has gaps': 'The email still has [gaps] to fill in.', 'Opt-out line needed': 'Add a line saying how to opt out, such as “please let me know and we won’t contact you again”.',
  'On hold': 'This lead is on hold.', 'On do-not-contact list': 'They are on your do-not-contact list.', 'Approval needed': 'The owner needs to approve this first.',
  'Invalid details': 'Check the dates, value, company number and links.', 'Sales unavailable': 'You need owner or admin access.',
  'Email already on another lead': 'That email is already on another lead.', 'Email or phone needed': 'Add an email or a phone number.', 'Invalid lead': 'Check the email, phone and website.',
  'Sending is off': 'Connect your mailbox and turn on sending in Follow-up emails first.', 'Settings changed': 'These settings changed since you opened them. Try again.', 'Already in touch': 'You’ve already been in touch with them.',
  'Batch already used': 'That import was already done with a different list. Start again.', 'Too many imports': 'Too many imports this hour. Try again later.',
};
export async function callSales<T>(name: string, args: Record<string, unknown>): Promise<T> {
  if (!supabaseClient) throw new Error('Unavailable');
  const { data, error } = await supabaseClient.rpc(name, args);
  if (error) { const known = REASONS[error.message]; throw known ? new SalesRefused(known) : new Error('Unavailable'); }
  return data as T;
}

/** Null when this business doesn't use the Sales page (or its database update hasn't been run). */
export async function loadSales(workspaceId: string, f: { stage?: string; industry?: string; search?: string; offset?: number } = {}): Promise<SalesPage | null> {
  const d = await callSales<(SalesPage & { enabled: boolean }) | null>('list_rev_sales', {
    target_workspace_id: workspaceId, stage_filter: f.stage || null, industry_filter: f.industry || null, search: f.search?.trim() || null, page_offset: f.offset ?? 0, target_opportunity_id: null,
  });
  return d && d.enabled === true && Array.isArray(d.leads) ? d : null;
}
export const saveSales = (workspaceId: string, lead: SalesLead, details: Record<string, unknown>) =>
  callSales<{ version: number }>('save_rev_sales', { target_workspace_id: workspaceId, target_opportunity_id: lead.opportunityId, expected_version: lead.version, details });
export const saveContact = (workspaceId: string, lead: SalesLead, c: { contactPerson: string; email: string; phone: string; website: string }) =>
  callSales('update_rev_lead', { target_workspace_id: workspaceId, target_opportunity_id: lead.opportunityId, person_name: c.contactPerson || null, business_name: lead.business,
    lead_email: c.email, lead_phone: c.phone, lead_website: c.website, lead_note: lead.note, lead_opener: lead.opener });
export const moveSales = (workspaceId: string, id: string, stage: SalesStage) => callSales('set_rev_sales_stage', { target_workspace_id: workspaceId, target_opportunity_id: id, new_stage: stage });
export const approveSales = (workspaceId: string, lead: SalesLead, approve: boolean) =>
  callSales('approve_rev_sales', { target_workspace_id: workspaceId, target_opportunity_id: lead.opportunityId, expected_version: lead.version, approve });

/** Mike's approved proposal wording. Only the checked observation and the improvement change. */
export function draftProposal(business: string, observation: string, improvement: string): { subject: string; body: string } {
  const tidy = (s: string) => s.trim().replace(/[.\s]+$/, '');
  return { subject: 'Simplifying enquiries across your business', body: `Hi,

I'm Mike from Revive Websites, a West Midlands business helping companies improve their websites and simplify everyday administration.

I came across ${business.trim()} and noticed ${tidy(observation)}.

We could help streamline your customer enquiries by introducing ${tidy(improvement)}.

We also offer ongoing website support and business mentoring, so you don't have to manage every technical update yourself.

I'd be happy to demonstrate what this could look like for your business and arrange a free, no-obligation consultation.

Mike
Revive Websites
https://revivementors.com

If this isn't relevant to your business, please let me know and we won't contact you again.` };
}

export interface ImportRow { row: number; businessName?: string; result: 'added' | 'would_add' | 'duplicate' | 'do_not_contact' | 'invalid' | 'over_limit'; reason?: string; ignoredFields?: string[] }
export interface ImportResult { batchId: string; preview: boolean; repeat: boolean; received: number; added: number; wouldAdd: number; duplicates: number; doNotContact: number; invalid: number; overLimit: number; rows: ImportRow[] }
export const IMPORT_LABEL: Record<ImportRow['result'], string> = { added: 'Added', would_add: 'Will be added', duplicate: 'Already have it', do_not_contact: 'Do not contact', invalid: 'Not added', over_limit: 'Over the limit' };
export function readLeads(text: string): ImportLead[] {
  try { return leadsFromText(text); } catch (e) { throw new SalesRefused(e instanceof ImportError ? e.message : 'That list could not be read.'); }
}
export const importLeads = (workspaceId: string, batchId: string, leads: ImportLead[], preview: boolean) =>
  callSales<ImportResult>('import_rev_leads', { target_workspace_id: workspaceId, batch_id: batchId, leads, preview });

/** AI help for one lead. It only suggests: nothing is saved until the person presses Save. */
export interface AiHelp { callBrief: string[]; observation: string; improvement: string; subject: string; body: string; websiteRead: boolean }
/** False when AI writing is off, or can't be reached, so the button stays hidden. */
export async function aiReady(workspaceId: string): Promise<boolean> {
  try { const r = await supabaseClient?.functions.invoke('rev-lead-ai-write', { body: { workspaceId } }); return r?.data?.available === true; } catch { return false; }
}
export async function writeWithAi(workspaceId: string, opportunityId: string): Promise<AiHelp> {
  if (!supabaseClient) throw new Error('Unavailable');
  const { data, error } = await supabaseClient.functions.invoke('rev-lead-ai-write', { body: { workspaceId, opportunityId } });
  if (error) {
    const said = await (error as { context?: Response }).context?.json?.().catch(() => null) as { error?: string } | null | undefined;
    throw new SalesRefused(typeof said?.error === 'string' ? said.error : 'The AI draft didn’t work. Try again.');
  }
  return data as AiHelp;
}
