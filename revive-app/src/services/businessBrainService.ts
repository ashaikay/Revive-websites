import { BusinessProfileRecord, BusinessServiceRecord } from '@/domain/models';
import { supabaseReadProvider } from '@/data/supabaseProvider';
import { supabaseClient } from '@/data/supabaseClient';

export interface BusinessBrainRead {
  profile?: BusinessProfileRecord;
  services: BusinessServiceRecord[];
}

/** Older read used by REV drafts and Growth hints: profile + active services. */
export async function loadBusinessBrain(workspaceId: string): Promise<BusinessBrainRead> {
  if (!workspaceId) return { services: [] };
  const [profile, services] = await Promise.all([
    supabaseReadProvider.getBusinessProfile(workspaceId),
    supabaseReadProvider.listBusinessServices(workspaceId),
  ]);
  return { profile, services };
}

// ---- "Your business": the editable Business Brain every module reads.

export type Tone = 'friendly' | 'professional' | 'warm' | 'direct';
export const TONES: { id: Tone; label: string; sample: string }[] = [
  { id: 'friendly', label: 'Friendly', sample: 'Hi Sam, hope you’re well! Just checking in…' },
  { id: 'professional', label: 'Professional', sample: 'Dear Sam, I am writing to follow up on…' },
  { id: 'warm', label: 'Warm and caring', sample: 'Hi Sam, I hope you and the team are keeping well…' },
  { id: 'direct', label: 'Straight to the point', sample: 'Hi Sam, quick one: are you free on Tuesday?' },
];
export const DAYS = [['mon', 'Mon'], ['tue', 'Tue'], ['wed', 'Wed'], ['thu', 'Thu'], ['fri', 'Fri'], ['sat', 'Sat'], ['sun', 'Sun']] as const;
export type Day = typeof DAYS[number][0];

export interface BrainService { id?: string; name: string; description: string; priceInformation: string }
export interface BrainFaq { q: string; a: string }
export interface Brain {
  businessName: string; description: string; website: string; industry: string;
  phone: string; contactEmail: string; address: string;
  targetCustomers: string; serviceAreas: string[]; leadSector: string; leadKeywords: string;
  tone: Tone | ''; brandVoice: string; emailSignature: string; differentiators: string[]; neverSay: string[];
  faqs: BrainFaq[]; openingHours: Partial<Record<Day, string>>;
  services: BrainService[];
}
export interface BrainState { brain: Brain; canEdit: boolean; version: number | null; updatedAt: string | null }

export const EMPTY_BRAIN: Brain = {
  businessName: '', description: '', website: '', industry: '', phone: '', contactEmail: '', address: '',
  targetCustomers: '', serviceAreas: [], leadSector: '', leadKeywords: '',
  tone: '', brandVoice: '', emailSignature: '', differentiators: [], neverSay: [], faqs: [], openingHours: {}, services: [],
};

const str = (v: unknown) => (typeof v === 'string' ? v : '');
const strList = (v: unknown) => (Array.isArray(v) ? v.filter((x): x is string => typeof x === 'string') : []);
const isTone = (v: unknown): v is Tone => TONES.some(t => t.id === v);

/** Turns the database answer into a Brain, dropping anything malformed. */
export function parseBrain(data: unknown): BrainState {
  const root = (data && typeof data === 'object' ? data : {}) as Record<string, unknown>;
  const p = (root.profile && typeof root.profile === 'object' ? root.profile : null) as Record<string, unknown> | null;
  const hours: Partial<Record<Day, string>> = {};
  const rawHours = p?.openingHours && typeof p.openingHours === 'object' ? p.openingHours as Record<string, unknown> : {};
  for (const [d] of DAYS) if (typeof rawHours[d] === 'string') hours[d] = rawHours[d] as string;
  const services = (Array.isArray(root.services) ? root.services : []).flatMap((s): BrainService[] => {
    if (!s || typeof s !== 'object' || typeof (s as Record<string, unknown>).name !== 'string') return [];
    const r = s as Record<string, unknown>;
    return [{ id: typeof r.id === 'string' ? r.id : undefined, name: str(r.name), description: str(r.description), priceInformation: str(r.priceInformation) }];
  });
  const faqs = (Array.isArray(p?.faqs) ? p!.faqs as unknown[] : []).flatMap((f): BrainFaq[] => {
    const r = (f && typeof f === 'object' ? f : {}) as Record<string, unknown>;
    return typeof r.q === 'string' && typeof r.a === 'string' ? [{ q: r.q, a: r.a }] : [];
  });
  return {
    canEdit: root.canEdit === true,
    version: typeof p?.version === 'number' ? p.version : null,
    updatedAt: typeof p?.updatedAt === 'string' ? p.updatedAt : null,
    brain: p ? {
      businessName: str(p.businessName), description: str(p.description), website: str(p.website), industry: str(p.industry),
      phone: str(p.phone), contactEmail: str(p.contactEmail), address: str(p.address),
      targetCustomers: str(p.targetCustomers), serviceAreas: strList(p.serviceAreas), leadSector: str(p.leadSector), leadKeywords: str(p.leadKeywords),
      tone: isTone(p.tone) ? p.tone : '', brandVoice: str(p.brandVoice), emailSignature: str(p.emailSignature),
      differentiators: strList(p.differentiators), neverSay: strList(p.neverSay), faqs, openingHours: hours, services,
    } : { ...EMPTY_BRAIN, services },
  };
}

/** What REV still needs, in order of how much it helps. Each item says which modules use it. */
export const BRAIN_CHECKS: { key: string; label: string; usedIn: string; done(b: Brain): boolean }[] = [
  { key: 'name', label: 'Business name', usedIn: 'Emails, REV', done: b => b.businessName.trim().length > 0 },
  { key: 'what', label: 'What you do', usedIn: 'Emails, REV', done: b => b.description.trim().length >= 20 },
  { key: 'services', label: 'At least one service', usedIn: 'Leads, Emails, REV', done: b => b.services.some(s => s.name.trim()) },
  { key: 'customers', label: 'Who you sell to', usedIn: 'Leads, REV', done: b => b.targetCustomers.trim().length > 0 },
  { key: 'areas', label: 'Areas you cover', usedIn: 'Leads', done: b => b.serviceAreas.length > 0 },
  { key: 'leadType', label: 'Type of business to find', usedIn: 'Leads', done: b => b.leadSector.trim().length > 0 },
  { key: 'tone', label: 'How you sound', usedIn: 'Emails, Inbox, REV', done: b => b.tone !== '' },
  { key: 'signature', label: 'Email sign-off', usedIn: 'Emails, Inbox', done: b => b.emailSignature.trim().length > 0 },
  { key: 'address', label: 'Business address', usedIn: 'Emails (the law needs it)', done: b => b.address.trim().length > 0 },
  { key: 'faqs', label: 'Two or more FAQs', usedIn: 'Inbox, REV', done: b => b.faqs.filter(f => f.q.trim() && f.a.trim()).length >= 2 },
];
export function brainScore(b: Brain): { percent: number; missing: typeof BRAIN_CHECKS } {
  const missing = BRAIN_CHECKS.filter(c => !c.done(b));
  return { percent: Math.round(((BRAIN_CHECKS.length - missing.length) / BRAIN_CHECKS.length) * 100), missing };
}

/** Clean copy for saving: trimmed text, no blank list items, no empty services or FAQs. */
export function cleanBrain(b: Brain): Brain {
  const t = (s: string) => s.trim();
  const list = (l: string[]) => [...new Set(l.map(t).filter(Boolean))];
  const hours: Partial<Record<Day, string>> = {};
  for (const [d] of DAYS) { const v = t(b.openingHours[d] ?? ''); if (v) hours[d] = v; }
  return {
    ...b,
    businessName: t(b.businessName), description: t(b.description), website: t(b.website), industry: t(b.industry),
    phone: t(b.phone), contactEmail: t(b.contactEmail).toLowerCase(), address: t(b.address),
    targetCustomers: t(b.targetCustomers), serviceAreas: list(b.serviceAreas), leadSector: t(b.leadSector), leadKeywords: t(b.leadKeywords),
    brandVoice: t(b.brandVoice), emailSignature: b.emailSignature.trim(), differentiators: list(b.differentiators), neverSay: list(b.neverSay),
    faqs: b.faqs.map(f => ({ q: t(f.q), a: t(f.a) })).filter(f => f.q && f.a),
    openingHours: hours,
    services: b.services.map(s => ({ ...s, name: t(s.name), description: t(s.description), priceInformation: t(s.priceInformation) })).filter(s => s.name),
  };
}

/** Website suggestions fill only the boxes that are still empty, so nothing you typed is lost. */
export function mergeSuggestions(b: Brain, s: Partial<Brain>): { brain: Brain; filled: string[] } {
  const next = { ...b }; const filled: string[] = [];
  const text: (keyof Brain)[] = ['businessName', 'description', 'website', 'phone', 'contactEmail', 'address'];
  for (const k of text) {
    const v = s[k];
    if (typeof v === 'string' && v.trim() && !String(b[k] ?? '').trim()) { (next as Record<string, unknown>)[k] = v.trim(); filled.push(k); }
  }
  if (Array.isArray(s.serviceAreas) && s.serviceAreas.length && !b.serviceAreas.length) { next.serviceAreas = s.serviceAreas.slice(0, 10); filled.push('serviceAreas'); }
  if (s.openingHours && Object.keys(s.openingHours).length && !Object.values(b.openingHours).some(Boolean)) { next.openingHours = { ...s.openingHours }; filled.push('openingHours'); }
  if (Array.isArray(s.services) && s.services.length) {
    const have = new Set(b.services.map(x => x.name.trim().toLowerCase()));
    const add = s.services.filter(x => typeof x?.name === 'string' && x.name.trim() && !have.has(x.name.trim().toLowerCase()))
      .map(x => ({ name: x.name.trim(), description: '', priceInformation: '' }));
    if (add.length) { next.services = [...b.services, ...add].slice(0, 30); filled.push('services'); }
  }
  return { brain: next, filled };
}

export async function loadBrain(workspaceId: string): Promise<BrainState> {
  if (!supabaseClient) throw new Error('Unavailable');
  const { data, error } = await supabaseClient.rpc('get_rev_business_brain', { target_workspace_id: workspaceId });
  if (error) throw new Error('Unavailable');
  return parseBrain(data);
}

export class BrainRefused extends Error {}
const SAVE_REFUSALS: [RegExp, string][] = [
  [/Business name required/, 'Add your business name.'],
  [/Changed by someone else/, 'Someone else just changed this page. Refresh and try again.'],
  [/Only owners and admins/, 'Only owners and admins can change this page.'],
  [/Too long|Too many|Invalid/, 'One of the boxes is too long. Shorten it and save again.'],
  [/check constraint/, 'Check the phone, email and address, then save again.'],
];

export async function saveBrain(workspaceId: string, brain: Brain, version: number | null, applyToEmail: boolean): Promise<number> {
  if (!supabaseClient) throw new Error('Unavailable');
  const b = cleanBrain(brain);
  const { services, ...profile } = b;
  const { data, error } = await supabaseClient.rpc('save_rev_business_brain', {
    target_workspace_id: workspaceId,
    new_profile: { ...profile, tone: profile.tone || null },
    new_services: services.map(s => ({ ...(s.id ? { id: s.id } : {}), name: s.name, description: s.description, priceInformation: s.priceInformation })),
    apply_to_email: applyToEmail,
    expected_version: version,
  });
  if (error) {
    const hit = SAVE_REFUSALS.find(([re]) => re.test(error.message ?? ''));
    throw new BrainRefused(hit ? hit[1] : 'Your business could not be saved. Try again.');
  }
  return typeof data?.version === 'number' ? data.version : (version ?? 0) + 1;
}

/** Reads the business's own website and suggests details. Nothing is saved until you press Save. */
export async function suggestFromWebsite(workspaceId: string, website: string): Promise<Partial<Brain>> {
  if (!supabaseClient) throw new Error('Unavailable');
  const { data, error } = await supabaseClient.functions.invoke('rev-business-brain-fill', { body: { workspaceId, website } });
  if (error) throw new BrainRefused('Could not read that website. Check the address and try again.');
  const s = (data?.suggestions && typeof data.suggestions === 'object' ? data.suggestions : {}) as Record<string, unknown>;
  const out: Partial<Brain> = {};
  for (const k of ['businessName', 'description', 'website', 'phone', 'contactEmail', 'address'] as const) if (typeof s[k] === 'string') out[k] = s[k] as string;
  if (Array.isArray(s.serviceAreas)) out.serviceAreas = strList(s.serviceAreas);
  if (s.openingHours && typeof s.openingHours === 'object') {
    const h: Partial<Record<Day, string>> = {};
    for (const [d] of DAYS) { const v = (s.openingHours as Record<string, unknown>)[d]; if (typeof v === 'string') h[d] = v; }
    out.openingHours = h;
  }
  if (Array.isArray(s.services)) out.services = s.services.flatMap((x): BrainService[] => (x && typeof x === 'object' && typeof (x as { name?: unknown }).name === 'string' ? [{ name: (x as { name: string }).name, description: '', priceInformation: '' }] : []));
  return out;
}
