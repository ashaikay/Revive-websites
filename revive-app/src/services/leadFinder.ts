import { supabaseClient } from '@/data/supabaseClient';

/** REV Lead Generation: manual Find leads. Search, review queue, keep / skip. Never sends anything. */
export const LEAD_SECTORS: { id: string; label: string }[] = [
  { id: 'roofing', label: 'Roofers' },
  { id: 'builders', label: 'Builders' },
  { id: 'plumbing_heating', label: 'Plumbers and heating' },
  { id: 'electricians', label: 'Electricians' },
  { id: 'garages', label: 'Garages and car repairs' },
  { id: 'dental', label: 'Dentists' },
  { id: 'aesthetics_beauty', label: 'Beauty and aesthetics' },
  { id: 'home_care', label: 'Home care' },
  { id: 'cleaning', label: 'Cleaning' },
  { id: 'restaurants_cafes', label: 'Restaurants and cafés' },
  { id: 'accountants', label: 'Accountants' },
  { id: 'estate_agents', label: 'Estate agents' },
];

export type LeadStatus = 'new' | 'held' | 'kept' | 'skipped';
export type HoldReason = 'already_in_leads' | 'opted_out' | 'not_active';
export interface FoundLead {
  id: string; source: 'companies_house' | 'sample'; companyNumber: string; companyName: string; companyStatus: string;
  address: string | null; postcode: string | null; sourceUrl: string; sector: string; location: string;
  status: LeadStatus; holdReason: HoldReason | null; foundAt: string;
}
export interface LeadAllowance { used: number; limit: number; left: number; searchesToday: number; searchLimit: number; resetsOn?: string }

export const HOLD_LABEL: Record<HoldReason, string> = {
  already_in_leads: 'Already in your leads',
  opted_out: 'Asked not to be contacted',
  not_active: 'Company closed',
};

const REFUSALS: Record<string, string> = {
  'Monthly limit reached': 'You have used this month’s leads. More on the 1st, or ask us about a bigger plan.',
  'Already in leads': 'This company is already in your leads.',
  'Opted out': 'This company asked not to be contacted.',
  'Company not active': 'This company is closed.',
  'Lead skipped': 'Bring this company back before keeping it.',
  'Lead already kept': 'This company is already in your leads.',
};
export class LeadFinderRefused extends Error {}

const uuid = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const sectorLabel = new Map(LEAD_SECTORS.map(s => [s.id, s.label]));
export const labelForSector = (id: string) => sectorLabel.get(id) ?? id;

function parse(row: Record<string, unknown>): FoundLead | null {
  if (typeof row.id !== 'string' || !uuid.test(row.id) || typeof row.company_name !== 'string' || typeof row.source_url !== 'string') return null;
  return {
    id: row.id, source: row.source as FoundLead['source'], companyNumber: String(row.company_number), companyName: row.company_name,
    companyStatus: String(row.company_status), address: (row.address as string | null) ?? null, postcode: (row.postcode as string | null) ?? null,
    sourceUrl: row.source_url, sector: String(row.sector), location: String(row.search_location), status: row.status as LeadStatus,
    holdReason: (row.hold_reason as HoldReason | null) ?? null, foundAt: String(row.found_at),
  };
}

export async function loadFoundLeads(workspaceId: string): Promise<FoundLead[]> {
  if (!supabaseClient || !uuid.test(workspaceId)) return [];
  const { data, error } = await supabaseClient.from('lead_finder_results')
    .select('id,source,company_number,company_name,company_status,address,postcode,source_url,sector,search_location,status,hold_reason,found_at')
    .eq('workspace_id', workspaceId).order('found_at', { ascending: false }).range(0, 299);
  if (error || !Array.isArray(data)) throw new Error('Leads unavailable');
  return data.map(r => parse(r as Record<string, unknown>)).filter((r): r is FoundLead => r !== null);
}

export async function loadAllowance(workspaceId: string): Promise<LeadAllowance> {
  if (!supabaseClient) throw new Error('Unavailable');
  const { data, error } = await supabaseClient.rpc('get_rev_lead_finder_allowance', { target_workspace_id: workspaceId });
  if (error || !data || typeof data !== 'object') throw new Error('Unavailable');
  return data as LeadAllowance;
}

export interface SearchOutcome { source: string; found: number; added: number; held: number; alreadyInQueue: number }
export async function searchLeads(workspaceId: string, sector: string, location: string): Promise<SearchOutcome> {
  if (!supabaseClient) throw new Error('Unavailable');
  const { data, error } = await supabaseClient.functions.invoke('rev-lead-finder-search', { body: { workspaceId, sector, location } });
  if (error) {
    const context = (error as { context?: unknown }).context;
    if (context instanceof Response) {
      const body = await context.clone().json().catch(() => null) as { error?: string } | null;
      if (body?.error) throw new LeadFinderRefused(body.error);
    }
    throw new Error('Search could not be finished. Try again.');
  }
  return data as SearchOutcome;
}

export async function decideLead(workspaceId: string, resultId: string, decision: 'keep' | 'skip' | 'restore'): Promise<{ status: LeadStatus; holdReason?: HoldReason | null }> {
  if (!supabaseClient) throw new Error('Unavailable');
  const { data, error } = await supabaseClient.rpc('decide_rev_lead_finder_result', { target_workspace_id: workspaceId, target_result_id: resultId, decision });
  if (error) {
    const known = REFUSALS[error.message];
    if (known) throw new LeadFinderRefused(known);
    throw new Error('That could not be saved. Refresh and try again.');
  }
  return data as { status: LeadStatus; holdReason?: HoldReason | null };
}

export type LeadStage = 'new' | 'contacted' | 'quote' | 'won' | 'lost';
export const STAGE_LABEL: Record<LeadStage, string> = { new: 'New', contacted: 'Contacted', quote: 'Quote sent', won: 'Won', lost: 'Lost' };
export const SOURCE_LABEL: Record<string, string> = {
  website_enquiry: 'Website', rev_prospect_discovery: 'Found', manual_lead: 'Added by you', referral: 'Referral',
};
export interface Lead {
  opportunityId: string; title: string; stage: string; source: string; createdAt: string; nextActionAt: string | null;
  name: string; company: string | null; email: string | null; phone: string | null; sourceUrl: string | null; kind: 'person' | 'business';
}

export async function loadLeads(workspaceId: string): Promise<Lead[]> {
  if (!supabaseClient) throw new Error('Unavailable');
  const { data, error } = await supabaseClient.rpc('list_rev_leads', { target_workspace_id: workspaceId });
  if (error || !Array.isArray(data)) throw new Error('Leads unavailable');
  return (data as Lead[]).filter(l => typeof l.opportunityId === 'string' && uuid.test(l.opportunityId));
}

const ADD_REFUSALS: Record<string, string> = {
  'Already in leads': 'This person or business is already in your leads.',
  'Opted out': 'They asked not to be contacted.',
  'Email or phone needed': 'Add a phone number or email.',
  'Business name needed': 'Add the business name.',
  'Name needed': 'Add their name.',
  'Invalid lead': 'Check the phone number and email.',
  'Daily add limit reached': 'That is the most leads you can add in one day. Try again tomorrow.',
};
export interface NewLead { kind: 'person' | 'business'; name: string; business: string; email: string; phone: string; note: string }
export async function addLead(workspaceId: string, lead: NewLead): Promise<void> {
  if (!supabaseClient) throw new Error('Unavailable');
  const { error } = await supabaseClient.rpc('add_rev_lead', {
    target_workspace_id: workspaceId, lead_kind: lead.kind, person_name: lead.name || null,
    business_name: lead.kind === 'business' ? lead.business || null : null, lead_email: lead.email || null, lead_phone: lead.phone || null, lead_note: lead.note || null,
  });
  if (error) { const known = ADD_REFUSALS[error.message]; if (known) throw new LeadFinderRefused(known); throw new Error('That could not be saved. Try again.'); }
}

export async function setLeadStage(workspaceId: string, opportunityId: string, stage: LeadStage): Promise<void> {
  if (!supabaseClient) throw new Error('Unavailable');
  const { error } = await supabaseClient.rpc('set_rev_lead_stage', { target_workspace_id: workspaceId, target_opportunity_id: opportunityId, new_stage: stage, next_step_on: null });
  if (error) throw new Error('That could not be saved. Refresh and try again.');
}
