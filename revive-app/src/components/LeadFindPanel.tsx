import { useEffect, useState } from 'react';
import {
  countryName, COUNTRIES, decideLead, DEFAULT_BRIEF, HOLD_LABEL, LEAD_SECTORS, LeadFinderRefused, loadActivity, loadBrief, loadLiveDetails,
  loadAutoFind, FULL_PLAN, TOWN_RADIUS_KM, MUST_HAVE_LABEL, saveAutoFind, saveBrief, searchLeads, SOURCE_NAME, labelForSector, WEEKDAYS, findEmail,
  type ActivityRow, type AutoFind, type FoundLead, type KeepDetails, type LeadAllowance, type LeadBrief, type LiveDetails, type MustHave,
} from '@/services/leadFinder';
import { PlanChoices } from '@/components/PlanChoices';
import { loadBrain, type Brain } from '@/services/businessBrainService';

const AUTO_COUNTS = [5, 10, 20] as const;
const RADII = [5, 10, 25, 50, 100, 0] as const;
const wider = (r: number, townOnly: boolean) => { const next = r === 0 ? null : RADII[RADII.indexOf(r as typeof RADII[number]) + 1] ?? null; return townOnly && (next === 0 || (next ?? 0) > TOWN_RADIUS_KM) ? null : next; };
const radiusLabel = (r: number) => (r === 0 ? 'Whole country' : `${r} km`);
const MIN_SCORES = [0, 40, 60, 80] as const;
const BUYERS: { id: LeadBrief['buyer']; label: string }[] = [{ id: 'business', label: 'Businesses' }, { id: 'people', label: 'People' }, { id: 'both', label: 'Both' }];
const day = (iso: string) => new Date(iso).toLocaleDateString('en-GB', { day: 'numeric', month: 'short', timeZone: 'Europe/London' });
const time = (iso: string) => new Date(iso).toLocaleString('en-GB', { day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit', timeZone: 'Europe/London' });
const isGood = (reason: string) => !/^(No |Not |Low )/.test(reason);
const scoreTone = (s: number) => (s >= 70 ? 'bg-emerald-700 text-white' : s >= 40 ? 'bg-amber-400 text-neutral-900' : 'bg-neutral-300 text-neutral-800');
const ERROR_LABEL: Record<string, string> = { provider_busy: 'service busy', provider_unavailable: 'no answer', provider_authentication: 'set-up problem', area_not_found: 'place not found', unexpected: 'error' };

function Meter({ label, used, limit }: { label: string; used: number; limit: number }) {
  const pct = limit > 0 ? Math.min(100, Math.round((used / limit) * 100)) : 100;
  return <div className="text-sm grow min-w-[140px]">
    <div className="flex justify-between gap-2"><span>{label}</span><span className="font-semibold">{used} of {limit}</span></div>
    <div className="h-2 rounded bg-neutral-200 overflow-hidden" role="progressbar" aria-label={label} aria-valuemin={0} aria-valuemax={limit} aria-valuenow={used}>
      <div className={`h-2 ${pct >= 100 ? 'bg-red-600' : pct >= 80 ? 'bg-amber-500' : 'bg-emerald-700'}`} style={{ width: `${pct}%` }} />
    </div>
  </div>;
}

const EMPTY_KEEP: KeepDetails = { name: '', phone: '', email: '', note: '' };

/** Google leads: you type the contact details in yourself, because Google's terms bar copying them. */
function KeepForm({ busy, onKeep, onCancel, website, workspaceId }: { busy: boolean; onKeep(d: KeepDetails): void; onCancel(): void; website?: string; workspaceId: string }) {
  const [d, setD] = useState<KeepDetails>(EMPTY_KEEP);
  const [look, setLook] = useState<'idle' | 'busy' | string>('idle');
  // Reads the business's own website for a public email. The website itself is not kept.
  const lookForEmail = async () => {
    if (!website) return;
    setLook('busy');
    try {
      const found = await findEmail(workspaceId, website);
      if (found[0]) setD(x => ({ ...x, email: x.email || found[0] }));
      setLook(found.length ? `Found on their website: ${found.join(', ')}` : 'No email on their website.');
    } catch { setLook('Could not check their website. Try again.'); }
  };
  const set = (k: keyof KeepDetails) => (e: React.ChangeEvent<HTMLInputElement>) => setD(x => ({ ...x, [k]: e.target.value }));
  return <form className="flex flex-col gap-2 mt-1 p-3 rounded bg-neutral-50 border" aria-label="Keep this lead"
    onSubmit={e => { e.preventDefault(); if (d.name.trim()) onKeep({ name: d.name.trim(), phone: d.phone.trim(), email: d.email.trim(), note: d.note.trim(), ...(d.isCompany ? { isCompany: true } : {}) }); }}>
    <p className="text-xs text-neutral-600">Type the details in yourself. Google doesn’t allow us to copy them.</p>
    <div className="grid gap-2 sm:grid-cols-2">
      <label className="flex flex-col text-sm">Business name<input type="text" maxLength={160} value={d.name} onChange={set('name')} required /></label>
      <label className="flex flex-col text-sm">Phone (optional)<input type="tel" maxLength={24} value={d.phone} onChange={set('phone')} /></label>
      <label className="flex flex-col text-sm">Email (optional)<input type="email" maxLength={254} value={d.email} onChange={set('email')} />
        {website && <button type="button" className="text-xs underline self-start mt-1" disabled={look === 'busy'} onClick={() => void lookForEmail()}>{look === 'busy' ? 'Looking…' : 'Find email on their website'}</button>}
        {look !== 'idle' && look !== 'busy' && <span className="text-xs text-neutral-600" role="status">{look}</span>}</label>
      <label className="flex flex-col text-sm">Note (optional)<input type="text" maxLength={500} value={d.note} placeholder="e.g. ask for the manager" onChange={set('note')} /></label>
    </div>
    <label className="flex gap-2 items-center text-sm"><input type="checkbox" checked={Boolean(d.isCompany)} onChange={e => setD(x => ({ ...x, isCompany: e.target.checked }))} />
      This is a limited company <span className="text-neutral-500">(needed for follow-up emails)</span></label>
    <div className="flex gap-2">
      <button type="submit" className="btn-primary" disabled={busy || !d.name.trim()}>{busy ? 'ADDING…' : 'ADD TO LEADS'}</button>
      <button type="button" className="btn-secondary" onClick={onCancel}>CANCEL</button>
    </div>
  </form>;
}

// Extra countries (beyond the brief's own) are kept on this device; each one is searched as a whole country.
const MAX_COUNTRIES = 5;
const extrasKey = (ws: string) => `rev-lead-extra-countries:${ws}`;
const readExtras = (ws: string): string[] => {
  try {
    const v = JSON.parse(localStorage.getItem(extrasKey(ws)) ?? '[]');
    return Array.isArray(v) ? v.filter((c): c is string => typeof c === 'string' && COUNTRIES.some(x => x.code === c)).slice(0, MAX_COUNTRIES - 1) : [];
  } catch { return []; }
};
/** Splits the total across countries, e.g. 10 over 3 = 4, 3, 3. */
export const splitCount = (total: number, n: number) => Array.from({ length: n }, (_, i) => Math.floor(total / n) + (i < total % n ? 1 : 0));

/** Starts an empty brief from Your business: its type of business, keywords and first town. Never overwrites what is typed. */
export function briefFromBrain(brief: LeadBrief, bb: Pick<Brain, 'leadSector' | 'leadKeywords' | 'serviceAreas'>): LeadBrief {
  const next = { ...brief };
  if (!next.sector && bb.leadSector && LEAD_SECTORS.some(s => s.id === bb.leadSector)) next.sector = bb.leadSector;
  if (!next.keywords && bb.leadKeywords) next.keywords = bb.leadKeywords.slice(0, 60);
  // A service area like "United Kingdom" is a country, not a town: don't use it as the town.
  const area = bb.serviceAreas.find(a => !COUNTRIES.some(c => c.name.toLowerCase() === a.trim().toLowerCase()) && !/^(uk|nationwide|worldwide|online)$/i.test(a.trim()));
  if (!next.area && area) next.area = area.slice(0, 60);
  return next;
}

export function briefSummary(b: LeadBrief, extras: string[] = []): string {
  const what = b.sector === 'custom' ? b.keywords : [labelForSector(b.sector), b.keywords].filter(Boolean).join(': ');
  const musts = b.mustHave.map(m => MUST_HAVE_LABEL[m].toLowerCase());
  return [what, b.radiusKm === 0 ? `anywhere in ${[b.country, ...extras].map(countryName).join(', ')}` : `${b.area}, ${countryName(b.country)}`, b.radiusKm === 0 ? '' : `within ${b.radiusKm} km`, musts.length ? `must have ${musts.join(' and ')}` : '',
    b.minScore ? `score ${b.minScore}+` : ''].filter(Boolean).join(' · ');
}

/** Find: the lead brief, Find 5/10/20, scored results to keep or skip, and the activity log. */
/** Plain words for a search result, saying why fewer came back than asked. */
export function foundMessage(r: { wanted: number; checked: number; matched: number; added: number; held: number }): string {
  const base = `Found ${r.added} new lead${r.added === 1 ? '' : 's'}${r.added < r.wanted ? ` of the ${r.wanted} you asked for` : ''}.`;
  if (r.added >= r.wanted) return `${base} Review them below.`;
  const why: string[] = [];
  const missed = Math.max(0, r.checked - r.matched);
  const seen = Math.max(0, r.matched - r.added - r.held);
  if (missed) why.push(`${missed} did not meet your must-haves or minimum score`);
  if (seen) why.push(`${seen} you have seen before`);
  if (r.held) why.push(`${r.held} already yours, opted out or closed`);
  const tip = missed ? ' To see more, untick some must-haves, lower the minimum score or widen the area.' : seen ? ' Try other keywords or a new area.' : '';
  return `${base}${why.length ? ` Of ${r.checked} checked, ${why.join(', ')}.` : ''}${tip}`;
}

export function LeadFindPanel({ workspaceId, found, allowance, busy, setBusy, onChanged, say, live, setLive }: {
  workspaceId: string; found: FoundLead[]; allowance: LeadAllowance | null; busy: string | null;
  setBusy(v: string | null): void; onChanged(): Promise<void>; say(m: string): void;
  // Google details by place ID: kept by the Leads page (in memory only, never saved), so switching tabs keeps them.
  live: Record<string, LiveDetails>; setLive: React.Dispatch<React.SetStateAction<Record<string, LiveDetails>>>;
}) {
  const [brief, setBrief] = useState<LeadBrief>(DEFAULT_BRIEF);
  const [editing, setEditing] = useState(true);
  const [count, setCount] = useState(10);
  const [widen, setWiden] = useState<number | null>(null);
  const [savedExtras, setExtras] = useState<string[]>(() => readExtras(workspaceId));
  // The database enforces the plan; the screen only offers what it covers.
  const plan = allowance?.plan ?? FULL_PLAN;
  const [bigger, setBigger] = useState(false);
  const maxExtras = Math.min(MAX_COUNTRIES, plan.maxCountries) - 1;
  const extras = savedExtras.slice(0, maxExtras);
  const radii = plan.townOnly ? RADII.filter(r => r !== 0 && r <= TOWN_RADIUS_KM) : RADII;
  const [view, setView] = useState<'review' | 'skipped' | 'activity'>('review');
  const [activity, setActivity] = useState<ActivityRow[]>([]);
  const [keeping, setKeeping] = useState<string | null>(null);

  const [auto, setAuto] = useState<AutoFind>({ enabled: false, weekday: 1, count: 10, lastRunOn: null, lastStatus: null, lastAdded: null });
  const [brain, setBrain] = useState<{ sells: string; customers: string } | null>(null);

  useEffect(() => {
    let alive = true;
    void (async () => {
      const b = await loadBrief(workspaceId).catch(() => null);
      if (!alive) return;
      if (b) { setBrief(b); setEditing(false); }
      // Your business (Business Brain): show what you sell and who to. A new brief starts with your
      // chosen type of business and your first town, so Find is ready to go.
      const bb = await loadBrain(workspaceId).then(x => x.brain).catch(() => null);
      if (!alive || !bb) return;
      const sells = bb.services.map(x => x.name).slice(0, 4).join(', ');
      const customers = bb.targetCustomers;
      if (sells || customers) setBrain({ sells, customers });
      if (!b) setBrief(x => briefFromBrain(x, bb));
    })();
    void loadAutoFind(workspaceId).then(a => { if (alive && a) { setAuto(a); if (a.enabled && a.extraCountries?.length) setExtras(x => (x.length ? x : a.extraCountries ?? [])); } }).catch(() => undefined);
    return () => { alive = false; };
  }, [workspaceId]);
  useEffect(() => { if (view === 'activity') void loadActivity(workspaceId).then(setActivity).catch(() => say('Activity could not be loaded.')); }, [view, workspaceId]);

  const set = <K extends keyof LeadBrief>(k: K, v: LeadBrief[K]) => setBrief(b => ({ ...b, [k]: v }));
  const toggleMust = (m: MustHave) => set('mustHave', brief.mustHave.includes(m) ? brief.mustHave.filter(x => x !== m) : [...brief.mustHave, m]);
  const many = extras.length > 0;
  const changeExtras = (next: string[]) => {
    const clean = [...new Set(next)].filter(c => c !== brief.country).slice(0, maxExtras);
    setExtras(clean);
    try { localStorage.setItem(extrasKey(workspaceId), JSON.stringify(clean)); } catch { /* private mode */ }
    if (clean.length) set('radiusKm', 0);
  };
  const countries = [brief.country, ...(brief.radiusKm === 0 ? extras : [])];
  useEffect(() => { if (count < countries.length) setCount(countries.length); }, [count, countries.length]);
  const briefReady = Boolean(brief.sector) && (plan.townOnly ? brief.radiusKm > 0 && brief.radiusKm <= TOWN_RADIUS_KM : true) && (brief.radiusKm === 0 || brief.area.trim().length >= 2) && (brief.sector !== 'custom' || brief.keywords.trim().length >= 2);
  const toReview = found.filter(l => l.status === 'new' || l.status === 'held');
  const skipped = found.filter(l => l.status === 'skipped');
  const until = allowance?.resetsOn ? ` until ${day(allowance.resetsOn)}` : '';
  const planNote = plan.townOnly ? (plan.townUsed ? `Your plan covers one town a month. Yours is ${plan.townUsed}${until}.` : `Your plan covers one town a month, up to ${TOWN_RADIUS_KM} km around it.`)
    : plan.maxCountries === 1 ? (plan.countriesUsed[0] ? `Your plan covers one country a month. Yours is ${countryName(plan.countriesUsed[0])}${until}.` : 'Your plan covers one country a month.')
    : '';
  const noneLeft = allowance !== null && allowance.left <= 0;
  const searchesLeft = allowance ? Math.max(0, allowance.searchLimit - allowance.searchesToday) : 1;

  const act = async (key: string, work: () => Promise<string>, fallback: string) => {
    setBusy(key); say('');
    try { say(await work()); } catch (e) { say(e instanceof LeadFinderRefused || (e instanceof Error && key === 'brief') ? (e as Error).message : fallback); }
    finally { setBusy(null); await onChanged(); }
  };
  const save = (e: React.FormEvent) => {
    e.preventDefault();
    if (!briefReady) { say(brief.sector === 'custom' ? 'Type the business you want, and a town (or pick Whole country).' : 'Add the type of business and a town.'); return; }
    const clean = { ...brief, area: brief.area.trim(), keywords: brief.keywords.trim(), exclude: brief.exclude.trim() };
    void act('brief', async () => { await saveBrief(workspaceId, clean); setBrief(clean); setEditing(false);
      // The weekly search keeps its own copy of the extra countries.
      if (auto.enabled && plan.autoFind) await saveAutoFind(workspaceId, true, auto.weekday, auto.count, clean.radiusKm === 0 ? extras : []);
      return 'Brief saved.'; }, 'Your brief could not be saved.');
  };
  const changeAuto = (next: Partial<AutoFind>) => {
    const merged = { ...auto, ...next };
    void act('auto', async () => {
      await saveAutoFind(workspaceId, merged.enabled, merged.weekday, merged.count, brief.radiusKm === 0 ? extras : []);
      setAuto(merged);
      return merged.enabled ? `Auto-find is on: ${merged.count} leads every ${WEEKDAYS[merged.weekday - 1]}.` : 'Auto-find is off.';
    }, 'Auto-find could not be saved. Try again.');
  };
  const find = (b: LeadBrief = brief) => void act('search', async () => {
    const list = b.radiusKm === 0 ? [b.country, ...extras.filter(c => c !== b.country)] : [b.country];
    const counts = splitCount(Math.max(count, list.length), list.length);
    const r = { wanted: 0, checked: 0, matched: 0, added: 0, held: 0 };
    const failed: string[] = [];
    let firstError: unknown = null;
    // One search per country, one after another (each counts as one of today's searches).
    for (const [i, country] of list.entries()) {
      try {
        const one = await searchLeads(workspaceId, { ...b, country }, counts[i]);
        if (one.live) setLive(x => ({ ...x, ...one.live }));
        for (const k of Object.keys(r) as (keyof typeof r)[]) r[k] += one[k];
      } catch (e) { firstError ??= e; failed.push(countryName(country)); }
    }
    if (failed.length === list.length) throw firstError;
    setView('review');
    setWiden(list.length === 1 && r.added + r.held < count ? wider(b.radiusKm, plan.townOnly) : null);
    const missed = failed.length ? ` ${failed.join(', ')} could not be searched: ${firstError instanceof Error ? firstError.message : 'try again'}` : '';
    if (missed) return `${foundMessage(r)}${missed}`;
    if (r.added === 0 && r.held === 0) return r.checked === 0 ? 'Nothing found. Try a wider area or other keywords.' : `Checked ${r.checked}. None new matched your brief. Try lowering the minimum score.`;
    return foundMessage(r);
  }, 'Search could not be finished. Try again.');
  const decide = (lead: FoundLead, d: 'keep' | 'skip' | 'restore', details?: KeepDetails) => void act(lead.id, async () => {
    await decideLead(workspaceId, lead.id, d, details);
    setKeeping(null);
    return d === 'keep' ? `${details?.name ?? lead.companyName} added to your leads.` : d === 'skip' ? 'Skipped.' : 'Back in your list.';
  }, 'That could not be saved. Refresh and try again.');
  const showDetails = (lead: FoundLead) => void act(`d:${lead.id}`, async () => {
    const got = await loadLiveDetails(workspaceId, [lead.id]);
    if (!got[lead.id]) return 'Google has no details for this place now.';
    setLive(x => ({ ...x, [lead.sourceRef]: got[lead.id] }));
    return '';
  }, 'Details could not be loaded. Try again.');
  const showAll = (leads: FoundLead[]) => void act('d:all', async () => {
    const got = await loadLiveDetails(workspaceId, leads.slice(0, 10).map(l => l.id));
    const byRef = Object.fromEntries(leads.filter(l => got[l.id]).map(l => [l.sourceRef, got[l.id]]));
    setLive(x => ({ ...x, ...byRef }));
    return Object.keys(byRef).length ? '' : 'Google has no details for these places now.';
  }, 'Details could not be loaded. Try again.');
  const shown = (lead: FoundLead) => {
    const g = live[lead.sourceRef];
    if (lead.source !== 'google_places') return { name: lead.companyName ?? '', phone: lead.phone, website: lead.website, address: [lead.address, lead.postcode].filter(Boolean).join(' '), rating: lead.rating, reviews: lead.reviewCount, url: lead.sourceUrl, hidden: false };
    return { name: g?.name ?? 'Name hidden until you press Show details', phone: g?.phone || null, website: g?.website || null, address: g?.address ?? '',
      rating: g?.rating ?? null, reviews: g?.reviewCount ?? null, url: g?.mapsUrl || lead.sourceUrl, hidden: !g };
  };

  return <section aria-label="Find leads" className="flex flex-col gap-4">
    {editing ? (
      <form className="rev-hub-surface flex flex-col gap-4" onSubmit={save} aria-label="Lead brief">
        <h2 className="text-lg font-semibold">Your lead brief</h2>
        {brain && <p className="text-sm text-neutral-700 bg-neutral-100 rounded p-2" aria-label="From your Business page">
          {brain.sells && <><b>You sell:</b> {brain.sells}. </>}{brain.customers && <><b>Your customers:</b> {brain.customers}. </>}<span className="text-neutral-500">Change these on the Business page.</span></p>}
        <fieldset className="flex flex-col gap-1 text-sm"><legend className="mb-1">Who do you sell to?</legend>
          <div className="flex gap-2 flex-wrap">{BUYERS.map(b => <label key={b.id} className={`px-3 py-1.5 rounded border cursor-pointer ${brief.buyer === b.id ? 'border-emerald-700 bg-emerald-50 font-semibold' : 'border-neutral-300'}`}>
            <input type="radio" name="buyer" className="sr-only" checked={brief.buyer === b.id} onChange={() => set('buyer', b.id)} />{b.label}</label>)}</div>
        </fieldset>
        {brief.buyer !== 'business' && <p className="text-sm text-neutral-700 bg-neutral-100 rounded p-2">Private people can’t be searched for, because privacy law protects them. They reach you through your website and <b>+ Add</b>. Here you can find businesses.</p>}
        <div className="grid gap-3 sm:grid-cols-2">
          <label className="flex flex-col text-sm">Businesses to find
            <select value={brief.sector} onChange={e => set('sector', e.target.value)} required>
              <option value="">Choose…</option>{LEAD_SECTORS.map(s => <option key={s.id} value={s.id}>{s.label}</option>)}
            </select></label>
          <label className="flex flex-col text-sm">{brief.sector === 'custom' ? 'What business? Be specific' : 'Narrow it down (optional)'}
            <input type="text" maxLength={60} value={brief.keywords} placeholder={brief.sector === 'custom' ? 'e.g. fire risk assessment, IPS specialist' : 'e.g. emergency, commercial'}
              onChange={e => set('keywords', e.target.value)} required={brief.sector === 'custom'} />
            <span className="text-xs text-neutral-500 mt-0.5">Google searches these exact words, e.g. “fire risk assessment in Walsall”.</span></label>
          <label className="flex flex-col text-sm">Country
            <select value={brief.country} onChange={e => { set('country', e.target.value); changeExtras(extras.filter(c => c !== e.target.value)); }}>{COUNTRIES.map(c => <option key={c.code} value={c.code}>{c.name}</option>)}</select>
            <div className="flex flex-wrap gap-1 mt-1" aria-label="More countries">
              {extras.map(c => <span key={c} className="inline-flex items-center gap-1 rounded-full border border-emerald-700 bg-emerald-50 px-2 py-0.5 text-xs">{countryName(c)}
                <button type="button" aria-label={`Remove ${countryName(c)}`} onClick={() => changeExtras(extras.filter(x => x !== c))}>×</button></span>)}
              {extras.length < maxExtras && <select aria-label="Add another country" className="text-xs" value="" onChange={e => e.target.value && changeExtras([...extras, e.target.value])}>
                <option value="">+ Add another country</option>
                {COUNTRIES.filter(c => c.code !== brief.country && !extras.includes(c.code)).map(c => <option key={c.code} value={c.code}>{c.name}</option>)}</select>}
            </div>
            {many && <span className="text-xs text-neutral-500 mt-0.5">With more than one country, each whole country is searched and your leads are shared between them.</span>}</label>
          <div className="flex gap-2">
            {!many && brief.radiusKm !== 0 && <label className="flex flex-col text-sm grow">Town or city<input type="text" maxLength={60} value={brief.area} placeholder="e.g. Walsall" onChange={e => set('area', e.target.value)} required /></label>}
            {!many && <label className="flex flex-col text-sm">Search area<select value={brief.radiusKm} onChange={e => set('radiusKm', Number(e.target.value) as LeadBrief['radiusKm'])}>
              {!radii.some(r => r === brief.radiusKm) && <option value={brief.radiusKm} disabled>Choose…</option>}{radii.map(r => <option key={r} value={r}>{radiusLabel(r)}</option>)}</select></label>}
          </div>
        </div>
        {planNote && <p className="text-sm text-neutral-700 bg-neutral-100 rounded p-2" aria-label="Your plan">{planNote}</p>}
        <fieldset className="text-sm"><legend className="mb-1">Must have</legend>
          <div className="flex gap-4 flex-wrap">{(Object.keys(MUST_HAVE_LABEL) as MustHave[]).map(m => <label key={m} className="flex gap-2 items-center">
            <input type="checkbox" checked={brief.mustHave.includes(m)} onChange={() => toggleMust(m)} />{MUST_HAVE_LABEL[m]}</label>)}</div>
        </fieldset>
        <div className="grid gap-3 sm:grid-cols-2">
          <label className="flex flex-col text-sm">Leave out names with (optional)<input type="text" maxLength={120} value={brief.exclude} placeholder="e.g. franchise, Kwik Fit" onChange={e => set('exclude', e.target.value)} /></label>
          <label className="flex flex-col text-sm">Only show quality score of at least
            <select value={brief.minScore} onChange={e => set('minScore', Number(e.target.value) as LeadBrief['minScore'])}>{MIN_SCORES.map(s => <option key={s} value={s}>{s === 0 ? 'Any' : `${s} out of 100`}</option>)}</select></label>
        </div>
        <button type="submit" className="btn-primary self-start" disabled={busy !== null || !briefReady}>SAVE BRIEF</button>
      </form>
    ) : (
      <div className="rev-hub-surface flex flex-col gap-3">
        <div className="flex justify-between gap-3 items-start">
          <p className="text-sm"><span className="font-semibold">Brief: </span>{briefSummary(brief, brief.radiusKm === 0 ? extras : [])}</p>
          <button type="button" className="text-sm underline shrink-0" onClick={() => setEditing(true)}>Edit</button>
        </div>
        {planNote && <p className="text-sm text-neutral-600" aria-label="Your plan">{planNote}</p>}
        <div className="flex flex-wrap items-center gap-2">
          <label className="text-sm flex items-center gap-2 grow">How many
            <input type="range" min={countries.length} max={20} step={1} value={count} onChange={e => setCount(Number(e.target.value))} className="grow max-w-xs" aria-label="How many leads to find" />
            <span className="font-semibold w-6 text-right">{count}</span></label>
          <button type="button" className="btn-primary ml-auto" disabled={busy !== null || searchesLeft === 0 || noneLeft} onClick={() => find()}>{busy === 'search' ? 'FINDING…' : `FIND ${count} LEAD${count === 1 ? '' : 'S'}`}</button>
        </div>
        {widen !== null && <div className="flex flex-wrap items-center gap-2 text-sm">
          <span>Want more? Search a wider area.</span>
          <button type="button" className="btn-secondary text-sm" disabled={busy !== null || searchesLeft === 0 || noneLeft}
            onClick={() => { const b = { ...brief, radiusKm: widen as LeadBrief['radiusKm'] }; void saveBrief(workspaceId, b).catch(() => undefined); setBrief(b); find(b); }}>
            {`WIDEN TO ${radiusLabel(widen).toUpperCase()} AND SEARCH`}</button>
        </div>}
        {allowance && <div className="flex flex-wrap gap-4" aria-label="Your usage">
          <Meter label="Leads this month" used={allowance.used} limit={allowance.limit} />
          <Meter label="Searches today" used={allowance.searchesToday} limit={allowance.searchLimit} />
          {typeof allowance.callsLimit === 'number' && (allowance.callsUsed ?? 0) > 0 && <Meter label="Search credits this month" used={allowance.callsUsed ?? 0} limit={allowance.callsLimit} />}
        </div>}
        {allowance && typeof allowance.callsLimit === 'number' && (allowance.callsUsed ?? 0) >= allowance.callsLimit && <p className="text-sm font-semibold">This month’s search credits are used. More on the 1st.</p>}
        {plan.maxCountries === 1 && <details><summary className="rev-link text-sm" onClick={() => setBigger(true)}>Need more leads? See bigger plans</summary>{bigger && <PlanChoices workspaceId={workspaceId} page="growth" />}</details>}
        {!plan.autoFind ? <p className="text-sm text-neutral-600 border-t pt-3">Want new leads found for you every week? Weekly search comes with Pro and Complete Suite.</p>
        : <div className="flex flex-wrap items-center gap-2 text-sm border-t pt-3" aria-label="Auto-find">
          <label className="flex gap-2 items-center font-medium"><input type="checkbox" checked={auto.enabled} disabled={busy !== null}
            onChange={e => changeAuto({ enabled: e.target.checked })} />Auto-find every</label>
          <select aria-label="Day" value={auto.weekday} disabled={busy !== null} onChange={e => changeAuto({ weekday: Number(e.target.value) })}>
            {WEEKDAYS.map((d, i) => <option key={d} value={i + 1}>{d}</option>)}</select>
          <select aria-label="How many" value={auto.count} disabled={busy !== null} onChange={e => changeAuto({ count: Number(e.target.value) as 5 | 10 | 20 })}>
            {AUTO_COUNTS.map(c => <option key={c} value={c}>{c} leads</option>)}</select>
          {auto.lastRunOn && <span className="text-neutral-600">Last run {day(auto.lastRunOn)}: {auto.lastStatus === 'done' ? `${auto.lastAdded ?? 0} added` : auto.lastStatus === 'running' ? 'running' : 'not finished (limit or error)'}</span>}
        </div>}
        {noneLeft && allowance && <p className="text-sm font-semibold">All {allowance.limit} leads used. More on {allowance.resetsOn ? day(allowance.resetsOn) : 'the 1st'}, or ask us about a bigger plan.</p>}
        {!noneLeft && searchesLeft === 0 && <p className="text-sm font-semibold">All searches used today. More tomorrow.</p>}
      </div>
    )}

    <div className="flex gap-4 text-sm" role="tablist" aria-label="Found leads">
      {([['review', `To review (${toReview.length})`], ['skipped', `Skipped (${skipped.length})`], ['activity', 'Activity']] as const).map(([id, label]) =>
        <button key={id} type="button" role="tab" aria-selected={view === id} className={view === id ? 'font-semibold underline underline-offset-4' : 'text-neutral-600'} onClick={() => setView(id)}>{label}</button>)}
    </div>

    {view === 'activity' ? (
      <ul className="rev-hub-surface flex flex-col divide-y text-sm" aria-label="Search activity">
        {activity.length === 0 && <li className="py-2 text-neutral-600">No searches yet.</li>}
        {activity.map(a => <li key={a.id} className="py-2 flex flex-wrap justify-between gap-2">
          <span><span className="text-neutral-600">{time(a.at)} · {a.by}</span><br />{a.what} · {SOURCE_NAME[a.source] ?? a.source}</span>
          <span className="font-medium">{a.status === 'failed' ? `Failed (${ERROR_LABEL[a.error ?? ''] ?? a.error})` : a.status === 'running' ? 'Running' : `${a.wanted} asked · ${a.added ?? 0} added`}</span>
        </li>)}
      </ul>
    ) : (
      <ul className="flex flex-col gap-3">
        {(view === 'review' ? toReview : skipped).length === 0 && <li className="rev-hub-surface text-center text-neutral-600">{view === 'review' ? (editing ? 'Save your brief, then find leads.' : 'Nothing to review. Press Find leads.') : 'Nothing skipped.'}</li>}
        {(() => { const hidden = (view === 'review' ? toReview : skipped).filter(l => shown(l).hidden); return hidden.length > 1 &&
          <li className="text-sm flex flex-wrap gap-2 items-center"><span className="text-neutral-600">Google doesn’t let REV store names, so they show only after a search.</span>
            <button type="button" className="btn-secondary text-sm" disabled={busy !== null} onClick={() => showAll(hidden)}>
              {busy === 'd:all' ? 'LOADING…' : `SHOW DETAILS FOR ${Math.min(hidden.length, 10)}`}</button></li>; })()}
        {(view === 'review' ? toReview : skipped).map(lead => { const v = shown(lead); return (
          <li key={lead.id} className="rev-hub-surface flex gap-3">
            <div className={`shrink-0 w-12 h-12 rounded-full flex items-center justify-center font-bold ${scoreTone(lead.qualityScore)}`} aria-label={`Quality score ${lead.qualityScore} out of 100`}>{lead.qualityScore}</div>
            <div className="min-w-0 grow flex flex-col gap-1">
              <p className={`font-semibold ${v.hidden ? 'text-neutral-600' : 'text-neutral-900'}`}>{v.name}
                {lead.source === 'sample' && <span className="ml-2 text-xs rounded px-2 py-0.5 bg-amber-100 text-amber-900">Sample</span>}
                {typeof v.rating === 'number' && <span className="ml-2 text-xs font-normal text-neutral-600">★ {v.rating}{v.reviews ? ` (${v.reviews})` : ''}</span>}</p>
              <p className="text-sm text-neutral-600">{v.address || lead.location}</p>
              <ul className="flex flex-wrap gap-1.5" aria-label="Why this score">{lead.qualityReasons.map(r =>
                <li key={r} className={`text-xs rounded px-2 py-0.5 ${isGood(r) ? 'bg-emerald-50 text-emerald-900' : 'bg-neutral-100 text-neutral-600'}`}>{isGood(r) ? '✓' : '–'} {r}</li>)}</ul>
              {lead.status === 'held' && lead.holdReason && <p className="text-sm font-semibold text-neutral-700">{HOLD_LABEL[lead.holdReason]}</p>}
              <p className="text-xs text-neutral-500 flex flex-wrap gap-3">
                {v.phone && <a className="underline" href={`tel:${v.phone.replace(/[^+0-9]/g, '')}`}>{v.phone}</a>}
                {v.website && <a className="underline" href={v.website} target="_blank" rel="noreferrer noopener">Website</a>}
                <a className="underline" href={v.url} target="_blank" rel="noreferrer noopener">{SOURCE_NAME[lead.source]}</a>
                <span>Checked {day(lead.checkedAt)}</span>
              </p>
              {v.hidden && <button type="button" className="text-sm underline self-start" disabled={busy !== null} onClick={() => showDetails(lead)}>{busy === `d:${lead.id}` ? 'Loading…' : 'Show details'}</button>}
              {keeping === lead.id
                ? <KeepForm busy={busy === lead.id} workspaceId={workspaceId} website={v.website || undefined} onCancel={() => setKeeping(null)} onKeep={d => decide(lead, 'keep', d)} />
                : <div className="flex gap-2 mt-1">
                  {lead.status === 'new' && <button type="button" className="btn-primary" disabled={busy !== null || noneLeft}
                    onClick={() => (lead.source === 'google_places' ? setKeeping(lead.id) : decide(lead, 'keep'))}>{busy === lead.id ? 'ADDING…' : 'KEEP'}</button>}
                  {(lead.status === 'new' || lead.status === 'held') && <button type="button" className="btn-secondary" disabled={busy !== null} onClick={() => decide(lead, 'skip')}>SKIP</button>}
                  {lead.status === 'skipped' && <button type="button" className="btn-secondary" disabled={busy !== null} onClick={() => decide(lead, 'restore')}>BRING BACK</button>}
                </div>}
            </div>
          </li>
        ); })}
      </ul>
    )}
  </section>;
}
