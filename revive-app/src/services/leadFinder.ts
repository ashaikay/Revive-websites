import type { OptOutSource, SameCompany } from '@/services/doNotContact';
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
  { id: 'gyms_fitness', label: 'Gyms and fitness' },
  { id: 'solicitors', label: 'Solicitors and lawyers' },
  { id: 'manufacturing', label: 'Manufacturers and factories' },
  { id: 'bakeries', label: 'Bakeries' },
  { id: 'transport', label: 'Transport and haulage' },
  { id: 'engineering', label: 'Engineering firms' },
  { id: 'universities', label: 'Universities and colleges' },
  { id: 'airports', label: 'Airports' },
  { id: 'legionella_sites', label: 'Sites that need Legionella checks' },
  { id: 'dsear_sites', label: 'Sites that may need DSEAR checks' },
  { id: 'dsear_new_builds', label: 'New builds: contractors and gas installers' },
  { id: 'custom', label: 'Something else (type it)' },
];

export const COUNTRIES: { code: string; name: string }[] = [
  ['GB', 'United Kingdom'], ['IE', 'Ireland'], ['US', 'United States'], ['CA', 'Canada'], ['AU', 'Australia'], ['NZ', 'New Zealand'],
  ['AE', 'United Arab Emirates'], ['SA', 'Saudi Arabia'], ['QA', 'Qatar'], ['DE', 'Germany'], ['FR', 'France'], ['ES', 'Spain'],
  ['IT', 'Italy'], ['NL', 'Netherlands'], ['BE', 'Belgium'], ['SE', 'Sweden'], ['NO', 'Norway'], ['DK', 'Denmark'], ['PL', 'Poland'],
  ['PT', 'Portugal'], ['CH', 'Switzerland'], ['AT', 'Austria'], ['IN', 'India'], ['PK', 'Pakistan'], ['NG', 'Nigeria'], ['KE', 'Kenya'],
  ['ZA', 'South Africa'], ['SG', 'Singapore'], ['MY', 'Malaysia'], ['HK', 'Hong Kong'],
].map(([code, name]) => ({ code, name }));
export const countryName = (code: string) => COUNTRIES.find(c => c.code === code)?.name ?? code;

export type Buyer = 'business' | 'people' | 'both';
export type MustHave = 'phone' | 'website' | 'rating4';
export interface LeadBrief {
  buyer: Buyer; sector: string; keywords: string; country: string; area: string; radiusKm: 0 | 5 | 10 | 25 | 50 | 100; // 0 = whole country
  mustHave: MustHave[]; exclude: string; minScore: 0 | 40 | 60 | 80;
}
export const DEFAULT_BRIEF: LeadBrief = { buyer: 'business', sector: '', keywords: '', country: 'GB', area: '', radiusKm: 10, mustHave: ['phone'], exclude: '', minScore: 40 };
export const MUST_HAVE_LABEL: Record<MustHave, string> = { phone: 'Phone number', website: 'Website', rating4: '4★ or better' };

export type LeadStatus = 'new' | 'held' | 'kept' | 'skipped';
export type HoldReason = 'already_in_leads' | 'opted_out' | 'not_active';
export type LeadSource = 'companies_house' | 'google_places' | 'sample';
export const SOURCE_NAME: Record<LeadSource, string> = { companies_house: 'Companies House', google_places: 'Google Maps', sample: 'Sample' };
// Google's terms: for Google leads only the place ID is stored. Name, phone, website and rating
// arrive "live" (with the search, or from Show details) and live only in memory on screen.
export interface LiveDetails { name: string; phone: string; website: string; address: string; rating?: number; reviewCount?: number; mapsUrl: string }
export interface FoundLead {
  id: string; source: LeadSource; sourceRef: string; companyName: string | null; companyStatus: string;
  address: string | null; postcode: string | null; country: string; phone: string | null; website: string | null;
  rating: number | null; reviewCount: number | null; sourceUrl: string; sector: string; location: string;
  qualityScore: number; qualityReasons: string[]; checkedAt: string;
  status: LeadStatus; holdReason: HoldReason | null; foundAt: string;
}
/** What the business's lead plan covers, and what this month's searches have used of it. */
export interface LeadPlan { maxCountries: number; townOnly: boolean; autoFind: boolean; countriesUsed: string[]; townUsed: string | null }
export const FULL_PLAN: LeadPlan = { maxCountries: 5, townOnly: false, autoFind: true, countriesUsed: [], townUsed: null };
/** The one-town plan searches up to this far around the town. */
export const TOWN_RADIUS_KM = 25;
export interface LeadAllowance { plan?: LeadPlan; used: number; limit: number; left: number; searchesToday: number; searchLimit: number; resetsOn?: string; callsUsed?: number; callsLimit?: number }

export const HOLD_LABEL: Record<HoldReason, string> = {
  already_in_leads: 'Already in your leads',
  opted_out: 'Asked not to be contacted',
  not_active: 'Company closed',
};

const REFUSALS: Record<string, string> = {
  'Monthly limit reached': 'You have used this month’s leads. More on the 1st, or ask us about a bigger plan.',
  'Already in leads': 'This company is already in your leads.',
  'Opted out': 'This company is on your do-not-contact list.',
  'Company not active': 'This company is closed.',
  'Lead skipped': 'Bring this company back before keeping it.',
  'Lead already kept': 'This company is already in your leads.',
  'Business name needed': 'Type the business name.',
  'Invalid lead': 'Check the phone number and email.',
  'Lead not found': 'This lead has expired. Search again.',
};
export class LeadFinderRefused extends Error {}

const uuid = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const sectorLabel = new Map(LEAD_SECTORS.map(s => [s.id, s.label]));
export const labelForSector = (id: string) => sectorLabel.get(id) ?? id;

function parse(row: Record<string, unknown>): FoundLead | null {
  if (typeof row.id !== 'string' || !uuid.test(row.id) || typeof row.source_url !== 'string' || typeof row.source_ref !== 'string') return null;
  if (typeof row.company_name !== 'string' && row.source !== 'google_places') return null;
  return {
    id: row.id, source: row.source as LeadSource, sourceRef: row.source_ref, companyName: typeof row.company_name === 'string' ? row.company_name : null,
    companyStatus: String(row.company_status), address: (row.address as string | null) ?? null, postcode: (row.postcode as string | null) ?? null,
    country: String(row.country ?? ''), phone: (row.phone as string | null) ?? null, website: (row.website as string | null) ?? null,
    rating: row.rating === null || row.rating === undefined ? null : Number(row.rating), reviewCount: (row.review_count as number | null) ?? null,
    sourceUrl: row.source_url, sector: String(row.sector), location: String(row.search_location),
    qualityScore: Number(row.quality_score ?? 0), qualityReasons: Array.isArray(row.quality_reasons) ? row.quality_reasons as string[] : [],
    checkedAt: String(row.checked_at ?? row.found_at), status: row.status as LeadStatus,
    holdReason: (row.hold_reason as HoldReason | null) ?? null, foundAt: String(row.found_at),
  };
}

export async function loadFoundLeads(workspaceId: string): Promise<FoundLead[]> {
  if (!supabaseClient || !uuid.test(workspaceId)) return [];
  const { data, error } = await supabaseClient.from('lead_finder_results')
    .select('id,source,source_ref,company_name,company_status,address,postcode,country,phone,website,rating,review_count,source_url,sector,search_location,quality_score,quality_reasons,checked_at,status,hold_reason,found_at')
    .eq('workspace_id', workspaceId).order('quality_score', { ascending: false }).range(0, 299);
  if (error || !Array.isArray(data)) throw new Error('Leads unavailable');
  return data.map(r => parse(r as Record<string, unknown>)).filter((r): r is FoundLead => r !== null);
}

export async function loadAllowance(workspaceId: string): Promise<LeadAllowance> {
  if (!supabaseClient) throw new Error('Unavailable');
  const { data, error } = await supabaseClient.rpc('get_rev_lead_finder_allowance', { target_workspace_id: workspaceId });
  if (error || !data || typeof data !== 'object') throw new Error('Unavailable');
  return data as LeadAllowance;
}

export interface SearchOutcome { source: LeadSource; wanted: number; checked: number; matched: number; added: number; held: number; live?: Record<string, LiveDetails> }
async function callFinder<T>(body: Record<string, unknown>, failure: string): Promise<T> {
  if (!supabaseClient) throw new Error('Unavailable');
  const { data, error } = await supabaseClient.functions.invoke('rev-lead-finder-search', { body });
  if (error) {
    const context = (error as { context?: unknown }).context;
    if (context instanceof Response) {
      const reply = await context.clone().json().catch(() => null) as { error?: string } | null;
      if (reply?.error) throw new LeadFinderRefused(reply.error);
    }
    throw new Error(failure);
  }
  return data as T;
}
export const searchLeads = (workspaceId: string, brief: LeadBrief, count: number) =>
  callFinder<SearchOutcome>({ workspaceId, brief, count }, 'Search could not be finished. Try again.');

/** Fresh Google details for up to 10 leads (one paid call each). Shown, never saved. */
export async function loadLiveDetails(workspaceId: string, resultIds: string[]): Promise<Record<string, LiveDetails>> {
  const out = await callFinder<{ details?: Record<string, LiveDetails> }>({ workspaceId, action: 'details', resultIds: resultIds.slice(0, 10) },
    'Details could not be loaded. Try again.');
  return out.details ?? {};
}

export async function loadBrief(workspaceId: string): Promise<LeadBrief | null> {
  if (!supabaseClient) return null;
  const { data, error } = await supabaseClient.from('lead_briefs').select('brief').eq('workspace_id', workspaceId).range(0, 0);
  if (error || !Array.isArray(data) || data.length === 0) return null;
  return { ...DEFAULT_BRIEF, ...(data[0] as { brief: Partial<LeadBrief> }).brief };
}

export async function saveBrief(workspaceId: string, brief: LeadBrief): Promise<void> {
  if (!supabaseClient) throw new Error('Unavailable');
  const { error } = await supabaseClient.rpc('save_rev_lead_brief', { target_workspace_id: workspaceId, new_brief: brief });
  if (error) throw new Error('Your brief could not be saved. Try again.');
}

export interface ActivityRow { id: number; at: string; by: string; source: LeadSource; wanted: number; found: number | null; added: number | null; status: 'running' | 'done' | 'failed'; error: string | null; what: string }
export async function loadActivity(workspaceId: string): Promise<ActivityRow[]> {
  if (!supabaseClient) return [];
  const { data, error } = await supabaseClient.rpc('list_rev_lead_activity', { target_workspace_id: workspaceId });
  if (error || !Array.isArray(data)) throw new Error('Activity unavailable');
  return data as ActivityRow[];
}

/** What the business types in on Keep. Needed for Google leads, whose details can't be copied. */
export interface KeepDetails { name: string; phone: string; email: string; note: string; isCompany?: boolean }
export async function decideLead(workspaceId: string, resultId: string, decision: 'keep' | 'skip' | 'restore', details?: KeepDetails): Promise<{ status: LeadStatus; holdReason?: HoldReason | null; opportunityId?: string }> {
  if (!supabaseClient) throw new Error('Unavailable');
  const { data, error } = await supabaseClient.rpc('decide_rev_lead_finder_result', {
    target_workspace_id: workspaceId, target_result_id: resultId, decision,
    lead_details: details ? { name: details.name, phone: details.phone, email: details.email, note: details.note } : null,
  });
  if (error) {
    const known = REFUSALS[error.message];
    if (known) throw new LeadFinderRefused(known);
    throw new Error('That could not be saved. Refresh and try again.');
  }
  const out = data as { status: LeadStatus; holdReason?: HoldReason | null; opportunityId?: string };
  if (decision === 'keep' && details?.isCompany && out?.opportunityId) await setLeadCompany(workspaceId, out.opportunityId, true).catch(() => undefined);
  return out;
}

export type LeadStage = 'new' | 'contacted' | 'quote' | 'won' | 'lost';
export const STAGE_LABEL: Record<LeadStage, string> = { new: 'New', contacted: 'Contacted', quote: 'Quote sent', won: 'Won', lost: 'Lost' };
export const SOURCE_LABEL: Record<string, string> = {
  website_enquiry: 'Website', rev_prospect_discovery: 'Found', manual_lead: 'Added by you', referral: 'Referral',
};
export interface Lead {
  opportunityId: string; title: string; stage: string; source: string; createdAt: string; nextActionAt: string | null;
  name: string; company: string | null; email: string | null; phone: string | null; sourceUrl: string | null; kind: 'person' | 'business';
  website?: string | null; qualityScore?: number | null;
  blocked?: { source: OptOutSource; match: SameCompany | null } | null;
  /** On the Sales page and still waiting for the owner's yes. */
  needsApproval?: boolean;
  note?: string | null; wonAt?: string | null; isCompany?: boolean; companyNumber?: string | null; lastOutcome?: Outcome | null; lastOutcomeAt?: string | null; attempts?: number; opener?: string | null;
}

/** One-tap call outcomes. The database sets the next follow-up date from these. */
export type Outcome = 'no_answer' | 'call_back' | 'interested' | 'not_for_us';
export const OUTCOME_LABEL: Record<Outcome, string> = { no_answer: 'No answer', call_back: 'Call back', interested: 'Interested', not_for_us: 'Not for us' };
export async function logOutcome(workspaceId: string, opportunityId: string, outcome: Outcome, callBackOn?: string): Promise<{ nextActionAt: string | null; stage: string }> {
  if (!supabaseClient) throw new Error('Unavailable');
  const { data, error } = await supabaseClient.rpc('log_rev_lead_outcome', {
    target_workspace_id: workspaceId, target_opportunity_id: opportunityId, outcome, call_back_on: callBackOn ?? null, outcome_note: null,
  });
  if (error) throw new LeadFinderRefused(error.message === 'Invalid date' ? 'Choose today or a later date.' : 'That could not be saved. Refresh and try again.');
  return data as { nextActionAt: string | null; stage: string };
}

/** Weekly auto-find: the saved brief runs by itself once a week. weekday 1 = Monday. */
export interface AutoFind { enabled: boolean; weekday: number; count: 5 | 10 | 20; extraCountries?: string[]; lastRunOn: string | null; lastStatus: string | null; lastAdded: number | null }
export const WEEKDAYS = ['Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday', 'Sunday'];
export async function loadAutoFind(workspaceId: string): Promise<AutoFind | null> {
  if (!supabaseClient) return null;
  const { data, error } = await supabaseClient.from('lead_autofind').select('enabled,weekday,lead_count,extra_countries,last_run_on,last_status,last_added').eq('workspace_id', workspaceId).range(0, 0);
  if (error || !Array.isArray(data) || data.length === 0) return null;
  const r = data[0] as Record<string, unknown>;
  return { enabled: r.enabled === true, weekday: Number(r.weekday), count: Number(r.lead_count) as 5 | 10 | 20,
    extraCountries: Array.isArray(r.extra_countries) ? r.extra_countries.filter((c): c is string => typeof c === 'string') : [],
    lastRunOn: (r.last_run_on as string | null) ?? null, lastStatus: (r.last_status as string | null) ?? null, lastAdded: (r.last_added as number | null) ?? null };
}
export async function saveAutoFind(workspaceId: string, enabled: boolean, weekday: number, count: 5 | 10 | 20, extras: string[] = []): Promise<void> {
  if (!supabaseClient) throw new Error('Unavailable');
  const { error } = await supabaseClient.rpc('set_rev_lead_autofind', { target_workspace_id: workspaceId, turn_on: enabled, run_weekday: weekday, run_count: count, extras });
  if (error) throw new LeadFinderRefused(error.message === 'Brief needed' ? 'Save your brief first.' : error.message === 'Plan has no weekly search' ? 'Weekly search comes with Pro and Complete Suite.' : 'Auto-find could not be saved. Try again.');
}

export async function loadLeads(workspaceId: string, which: 'open' | 'won' = 'open'): Promise<Lead[]> {
  if (!supabaseClient) throw new Error('Unavailable');
  const { data, error } = await supabaseClient.rpc('list_rev_leads', { target_workspace_id: workspaceId, which });
  if (error || !Array.isArray(data)) throw new Error('Leads unavailable');
  return (data as Lead[]).filter(l => typeof l.opportunityId === 'string' && uuid.test(l.opportunityId));
}

const ADD_REFUSALS: Record<string, string> = {
  'Already in leads': 'This person or business is already in your leads.',
  'Opted out': 'They are on your do-not-contact list.',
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

/** Limited company tick: email sequences only email companies (UK PECR). */
export async function setLeadCompany(workspaceId: string, opportunityId: string, isCompany: boolean): Promise<void> {
  if (!supabaseClient) throw new Error('Unavailable');
  const { error } = await supabaseClient.rpc('set_rev_lead_company', { target_workspace_id: workspaceId, target_opportunity_id: opportunityId, is_company: isCompany });
  if (error) throw new Error('That could not be saved. Refresh and try again.');
}

export async function setLeadStage(workspaceId: string, opportunityId: string, stage: LeadStage): Promise<void> {
  if (!supabaseClient) throw new Error('Unavailable');
  const { error } = await supabaseClient.rpc('set_rev_lead_stage', { target_workspace_id: workspaceId, target_opportunity_id: opportunityId, new_stage: stage, next_step_on: null });
  if (error) throw new Error('That could not be saved. Refresh and try again.');
}

/** Follow-up email sequences a lead can be put on, and which leads are on one now. */
export interface SequenceChoice { id: string; name: string }
export async function loadSequenceChoices(workspaceId: string): Promise<{ sequences: SequenceChoice[]; onSequence: Record<string, string> }> {
  if (!supabaseClient || !uuid.test(workspaceId)) return { sequences: [], onSequence: {} };
  const [s, e] = await Promise.all([
    supabaseClient.from('email_sequences').select('id,name').eq('workspace_id', workspaceId).eq('active', true).order('name'),
    supabaseClient.from('email_sequence_enrolments').select('opportunity_id,sequence_id').eq('workspace_id', workspaceId).eq('status', 'active').limit(1000),
  ]);
  if (s.error || e.error) return { sequences: [], onSequence: {} };
  const sequences = (s.data ?? []).map(r => ({ id: String(r.id), name: String(r.name) }));
  const names = Object.fromEntries(sequences.map(x => [x.id, x.name]));
  const onSequence: Record<string, string> = {};
  for (const r of e.data ?? []) if (r.opportunity_id) onSequence[String(r.opportunity_id)] = names[String(r.sequence_id)] ?? 'a sequence';
  return { sequences, onSequence };
}

export type SkipReason = 'no_email' | 'suppressed' | 'not_company' | 'already_enrolled' | 'not_found' | 'not_approved' | 'already_emailed';
export const SKIP_LABEL: Record<SkipReason, string> = {
  no_email: 'no email', suppressed: 'on your do-not-contact list', not_company: 'not marked as a limited company', already_enrolled: 'already on a sequence', not_found: 'not found', not_approved: 'not approved in Sales yet', already_emailed: 'already had a first email from you',
};
/** Put leads on a follow-up email sequence. The server checks email, opt-outs and company status again. */
export async function enrolLeads(workspaceId: string, sequenceId: string, opportunityIds: string[]): Promise<{ enrolled: number; skipped: SkipReason[] }> {
  if (!supabaseClient) throw new Error('Unavailable');
  const requestId = crypto.randomUUID();
  const { data, error } = await supabaseClient.functions.invoke('rev-email-sequence-enrol', { body: { workspaceId, requestId, sequenceId, opportunityIds } });
  if (error) {
    const context = (error as { context?: Response }).context;
    let code = '';
    try { const j = context ? await context.json() : null; code = typeof j?.code === 'string' ? j.code : ''; } catch { /* keep blank */ }
    throw new LeadFinderRefused(code === 'sequence_unavailable' ? 'That sequence is switched off. Turn it on in Follow-up emails.'
      : code === 'not_allowed' ? 'You need the Leads module to start emails.' : 'Could not start the emails. Try again.');
  }
  const enrolled = Number(data?.enrolled ?? 0);
  const skipped = Array.isArray(data?.skipped) ? data.skipped.map((x: { reason?: string }) => x.reason as SkipReason) : [];
  return { enrolled, skipped };
}

/** Change a kept lead. Website and email are typed by the business or read from the lead's own site. */
export interface LeadEdit { name: string; company: string; email: string; phone: string; website: string; note: string; opener: string }
export async function updateLead(workspaceId: string, opportunityId: string, e: LeadEdit): Promise<void> {
  if (!supabaseClient) throw new Error('Unavailable');
  const { error } = await supabaseClient.rpc('update_rev_lead', {
    target_workspace_id: workspaceId, target_opportunity_id: opportunityId, person_name: e.name, business_name: e.company,
    lead_email: e.email, lead_phone: e.phone, lead_website: e.website, lead_note: e.note, lead_opener: e.opener,
  });
  if (error) {
    const known: Record<string, string> = {
      'Email already on another lead': 'That email is already on another lead.', 'Email or phone needed': 'Add an email or a phone number.',
      'Name needed': 'Add a name or a business name.', 'Invalid lead': 'Check the email, phone and website.',
    };
    throw new LeadFinderRefused(known[error.message] ?? 'That could not be saved. Refresh and try again.');
  }
}

/** Public emails on a business's own website (homepage and contact pages). Nothing is stored. */
export async function findEmail(workspaceId: string, website: string): Promise<string[]> {
  if (!supabaseClient) throw new Error('Unavailable');
  const { data, error } = await supabaseClient.functions.invoke('rev-lead-find-email', { body: { workspaceId, website } });
  if (error) throw new LeadFinderRefused('Could not check that website. Try again.');
  return Array.isArray(data?.emails) ? data.emails.filter((x: unknown): x is string => typeof x === 'string') : [];
}

/** One lead's history, newest first: added, calls, edits, emails and replies, won or lost. Read-only. */
export type TimelineKind = 'added' | 'call' | 'edited' | 'emails_started' | 'emails_ended' | 'email_sent' | 'won' | 'lost' | 'sales' | 'message_in' | 'message_out';
export interface TimelineEvent { at: string; kind: TimelineKind; outcome?: Outcome; note?: string; by?: string; sequence?: string; status?: string; subject?: string; step?: number; event?: string; stage?: string }
const TIMELINE_KINDS: TimelineKind[] = ['added', 'call', 'edited', 'emails_started', 'emails_ended', 'email_sent', 'won', 'lost', 'sales', 'message_in', 'message_out'];
export async function loadTimeline(workspaceId: string, opportunityId: string): Promise<TimelineEvent[]> {
  if (!supabaseClient || !uuid.test(workspaceId) || !uuid.test(opportunityId)) throw new Error('Unavailable');
  const { data, error } = await supabaseClient.rpc('get_rev_lead_timeline', { target_workspace_id: workspaceId, target_opportunity_id: opportunityId });
  if (error || !Array.isArray(data)) throw new Error('Unavailable');
  return data.filter((e): e is TimelineEvent => !!e && typeof e === 'object' && typeof e.at === 'string' && TIMELINE_KINDS.includes(e.kind));
}
const ENDED_LABEL: Record<string, string> = { replied: 'They replied. Emails stopped', unsubscribed: 'They unsubscribed', stopped: 'Emails stopped', completed: 'All emails sent', failed: 'Emails stopped: sending failed' };
/** Plain words for one timeline event. */
export function timelineText(e: TimelineEvent): string {
  switch (e.kind) {
    case 'added': return 'Lead added';
    case 'call': return `Call: ${e.outcome ? OUTCOME_LABEL[e.outcome] ?? 'logged' : 'logged'}${e.note ? `. “${e.note}”` : ''}`;
    case 'edited': return 'Details changed';
    case 'emails_started': return `Put on emails: ${e.sequence ?? 'a sequence'}`;
    case 'emails_ended': return ENDED_LABEL[e.status ?? ''] ?? 'Emails ended';
    case 'email_sent': return `${e.step ? `Email ${e.step}` : 'Email'} sent${e.subject ? `: “${e.subject}”` : ''}`;
    case 'won': return 'Won. Now a customer';
    case 'lost': return 'Closed';
    case 'message_in': return `They wrote${e.subject ? `: “${e.subject}”` : ''}`;
    case 'message_out': return `You replied${e.subject ? `: “${e.subject}”` : ''}`;
    case 'sales': return e.event === 'stage' ? `Moved to ${(e.stage ?? '').replace(/_/g, ' ')}` : e.event === 'approved' ? 'Email approved' : e.event === 'approval_removed' ? 'Approval taken back' : e.event === 'scheduled' ? 'Email scheduled' : e.event === 'unscheduled' ? 'Scheduled email stopped' : e.event === 'imported' ? 'Imported from research' : 'Sales details changed';
  }
}

/** This month and last month (UK time), for the results strip. */
export interface LeadResultCounts { searches: number; found: number; added: number; calls: number; interested: number; emailsSent: number; replies: number; won: number; lost: number }
export interface LeadResults { current: LeadResultCounts; previous: LeadResultCounts }
const RESULT_KEYS: (keyof LeadResultCounts)[] = ['searches', 'found', 'added', 'calls', 'interested', 'emailsSent', 'replies', 'won', 'lost'];
const counts = (v: unknown): LeadResultCounts | null => {
  if (!v || typeof v !== 'object') return null;
  const r = v as Record<string, unknown>;
  return RESULT_KEYS.every(k => Number.isSafeInteger(r[k]) && (r[k] as number) >= 0) ? r as unknown as LeadResultCounts : null;
};
export async function loadResults(workspaceId: string): Promise<LeadResults> {
  if (!supabaseClient || !uuid.test(workspaceId)) throw new Error('Unavailable');
  const { data, error } = await supabaseClient.rpc('get_rev_lead_results', { target_workspace_id: workspaceId });
  const current = counts(data?.current), previous = counts(data?.previous);
  if (error || !current || !previous) throw new Error('Unavailable');
  return { current, previous };
}
