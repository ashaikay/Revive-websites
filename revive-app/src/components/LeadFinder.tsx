import { useEffect, useState } from 'react';
import {
  addLead, decideLead, HOLD_LABEL, labelForSector, LEAD_SECTORS, LeadFinderRefused, loadAllowance, loadFoundLeads, loadLeads,
  searchLeads, setLeadStage, SOURCE_LABEL, STAGE_LABEL,
  type FoundLead, type Lead, type LeadAllowance, type LeadStage, type NewLead,
} from '@/services/leadFinder';
import '@/styles/rev-business-hub.css';

type Tab = 'leads' | 'find' | 'add';
const EMPTY: NewLead = { kind: 'person', name: '', business: '', email: '', phone: '', note: '' };
const STAGES: LeadStage[] = ['new', 'contacted', 'quote', 'won', 'lost'];

const dayLabel = (iso: string) => new Date(iso).toLocaleDateString('en-GB', { weekday: 'short', day: 'numeric', month: 'short', timeZone: 'Europe/London' });
const isDue = (iso: string | null) => iso !== null && new Date(iso).getTime() <= Date.now() + 12 * 3600 * 1000;
const byNextStep = (a: Lead, b: Lead) => (a.nextActionAt ?? '9999').localeCompare(b.nextActionAt ?? '9999');

function Meter({ label, used, limit }: { label: string; used: number; limit: number }) {
  const pct = limit > 0 ? Math.min(100, Math.round((used / limit) * 100)) : 100;
  return <div className="text-sm">
    <div className="flex justify-between"><span>{label}</span><span className="font-semibold">{used} of {limit}</span></div>
    <div className="h-2 rounded bg-neutral-200 overflow-hidden" role="progressbar" aria-label={label} aria-valuemin={0} aria-valuemax={limit} aria-valuenow={used}>
      <div className={`h-2 ${pct >= 100 ? 'bg-red-600' : pct >= 80 ? 'bg-amber-500' : 'bg-sky-600'}`} style={{ width: `${pct}%` }} />
    </div>
  </div>;
}

/** REV Lead Generation. Your leads (all sources), Find businesses (Companies House), Add a lead (person or business). */
export function LeadFinder({ workspaceId }: { workspaceId: string }) {
  const [tab, setTab] = useState<Tab>('leads');
  const [leads, setLeads] = useState<Lead[]>([]);
  const [found, setFound] = useState<FoundLead[]>([]);
  const [allowance, setAllowance] = useState<LeadAllowance | null>(null);
  const [showSkipped, setShowSkipped] = useState(false);
  const [sector, setSector] = useState('');
  const [town, setTown] = useState('');
  const [draft, setDraft] = useState<NewLead>(EMPTY);
  const [busy, setBusy] = useState<string | null>(null);
  const [message, setMessage] = useState('');
  const [loadFailed, setLoadFailed] = useState(false);

  const refresh = async () => {
    try {
      const [l, f, a] = await Promise.all([loadLeads(workspaceId), loadFoundLeads(workspaceId), loadAllowance(workspaceId)]);
      setLeads([...l].sort(byNextStep)); setFound(f); setAllowance(a); setLoadFailed(false);
    } catch { setLoadFailed(true); }
  };
  useEffect(() => { void refresh(); }, [workspaceId]);
  const go = (t: Tab) => { setTab(t); setMessage(''); };

  const run = async (key: string, work: () => Promise<string>, fallback: string) => {
    setBusy(key); setMessage('');
    try { setMessage(await work()); }
    catch (e) { setMessage(e instanceof LeadFinderRefused ? e.message : fallback); }
    finally { setBusy(null); await refresh(); }
  };

  const search = (event: React.FormEvent) => {
    event.preventDefault();
    if (!sector || town.trim().length < 2) { setMessage('Pick a type of business and type a town.'); return; }
    void run('search', async () => {
      const r = await searchLeads(workspaceId, sector, town.trim());
      setShowSkipped(false);
      if (r.found === 0) return 'No companies found. Try a nearby town.';
      return `${r.added} new to review.${r.alreadyInQueue > 0 ? ` ${r.alreadyInQueue} you had already seen.` : ''}`;
    }, 'Search could not be finished. Try again.');
  };

  const decide = (lead: FoundLead, decision: 'keep' | 'skip' | 'restore') => void run(lead.id, async () => {
    await decideLead(workspaceId, lead.id, decision);
    return decision === 'keep' ? `${lead.companyName} added to your leads.` : decision === 'skip' ? 'Skipped.' : 'Back in your list.';
  }, 'That could not be saved. Refresh and try again.');

  const submitLead = (event: React.FormEvent) => {
    event.preventDefault();
    void run('add', async () => {
      await addLead(workspaceId, draft);
      const label = draft.kind === 'business' ? draft.business : draft.name;
      setDraft(EMPTY); setTab('leads');
      return `${label} added to your leads.`;
    }, 'That could not be saved. Try again.');
  };

  const moveStage = (lead: Lead, stage: LeadStage) => void run(lead.opportunityId, async () => {
    await setLeadStage(workspaceId, lead.opportunityId, stage);
    return stage === 'won' ? 'Marked as won. Well done.' : stage === 'lost' ? 'Marked as lost.' : `Moved to ${STAGE_LABEL[stage]}.`;
  }, 'That could not be saved. Refresh and try again.');

  const toReview = found.filter(l => l.status === 'new' || l.status === 'held');
  const skipped = found.filter(l => l.status === 'skipped');
  const dueCount = leads.filter(l => isDue(l.nextActionAt)).length;
  const noneLeft = allowance !== null && allowance.left <= 0;
  const searchesLeft = allowance ? Math.max(0, allowance.searchLimit - allowance.searchesToday) : 1;
  const set = (k: keyof NewLead) => (e: React.ChangeEvent<HTMLInputElement | HTMLTextAreaElement>) => setDraft(d => ({ ...d, [k]: e.target.value }));
  const shownFound = showSkipped ? skipped : toReview;

  return (
    <div className="max-w-4xl mx-auto px-4 sm:px-6 py-8 flex flex-col gap-5 rev-leads">
      <header>
        <h1 className="text-3xl font-bold text-neutral-900">Leads</h1>
        <p className="text-neutral-600">{leads.length} open{dueCount > 0 ? ` · ${dueCount} to follow up today` : ''}</p>
      </header>

      <nav className="flex flex-wrap gap-2" role="tablist" aria-label="Leads">
        <button type="button" role="tab" aria-selected={tab === 'leads'} className={tab === 'leads' ? 'btn-primary' : 'btn-secondary'} onClick={() => go('leads')}>YOUR LEADS</button>
        <button type="button" role="tab" aria-selected={tab === 'find'} className={tab === 'find' ? 'btn-primary' : 'btn-secondary'} onClick={() => go('find')}>FIND{toReview.length > 0 ? ` (${toReview.length})` : ''}</button>
        <button type="button" role="tab" aria-selected={tab === 'add'} className={tab === 'add' ? 'btn-primary' : 'btn-secondary'} onClick={() => go('add')}>+ ADD</button>
      </nav>

      {message && <p role="status" className="text-sm font-medium">{message}</p>}
      {loadFailed && <p role="alert" className="text-sm">Your leads could not be loaded. Refresh the page.</p>}

      {tab === 'leads' && (
        <section aria-label="Your leads" className="flex flex-col gap-3">
          {leads.length === 0 && <div className="rev-hub-surface text-center text-neutral-600">No leads yet. Find businesses or add someone you have spoken to.</div>}
          {leads.map(lead => (
            <article key={lead.opportunityId} className="rev-hub-surface flex flex-wrap gap-3 items-center justify-between">
              <div className="min-w-0">
                <p className="font-semibold text-neutral-900">{lead.kind === 'business' && lead.company ? lead.company : lead.name}
                  <span className="ml-2 text-xs rounded px-2 py-0.5 bg-neutral-100 text-neutral-700">{lead.kind === 'business' ? 'Business' : 'Person'}</span>
                  <span className="ml-1 text-xs rounded px-2 py-0.5 bg-neutral-100 text-neutral-700">{SOURCE_LABEL[lead.source] ?? 'Other'}</span>
                </p>
                {lead.kind === 'business' && lead.company && lead.name !== lead.company && <p className="text-sm text-neutral-600">{lead.name}</p>}
                <p className="text-sm flex flex-wrap gap-3">
                  {lead.phone && <a className="underline" href={`tel:${lead.phone.replace(/[^+0-9]/g, '')}`}>{lead.phone}</a>}
                  {lead.email && <a className="underline" href={`mailto:${lead.email}`}>{lead.email}</a>}
                  {!lead.phone && !lead.email && lead.sourceUrl && <a className="underline" href={lead.sourceUrl} target="_blank" rel="noreferrer noopener">Companies House record</a>}
                  {!lead.phone && !lead.email && <span className="text-neutral-600">Find a phone number or email</span>}
                </p>
                {lead.nextActionAt && <p className={`text-sm ${isDue(lead.nextActionAt) ? 'font-semibold text-red-700' : 'text-neutral-600'}`}>Follow up {dayLabel(lead.nextActionAt)}</p>}
              </div>
              <label className="text-sm flex flex-col">Stage
                <select value={STAGES.includes(lead.stage as LeadStage) ? lead.stage : 'new'} disabled={busy !== null} onChange={e => moveStage(lead, e.target.value as LeadStage)}>
                  {STAGES.map(s => <option key={s} value={s}>{STAGE_LABEL[s]}</option>)}
                </select>
              </label>
            </article>
          ))}
        </section>
      )}

      {tab === 'find' && (
        <section aria-label="Find businesses" className="flex flex-col gap-3">
          <form className="rev-hub-surface flex flex-wrap gap-3 items-end" onSubmit={search} aria-label="Search for businesses">
            <label className="flex flex-col text-sm grow min-w-[180px]">Type of business
              <select value={sector} onChange={e => setSector(e.target.value)} required>
                <option value="">Choose…</option>
                {LEAD_SECTORS.map(s => <option key={s.id} value={s.id}>{s.label}</option>)}
              </select>
            </label>
            <label className="flex flex-col text-sm grow min-w-[160px]">Town or city
              <input type="text" value={town} maxLength={60} placeholder="e.g. Leeds" onChange={e => setTown(e.target.value)} required />
            </label>
            <button type="submit" className="btn-primary" disabled={busy !== null || searchesLeft === 0 || noneLeft}>{busy === 'search' ? 'FINDING…' : 'FIND'}</button>
          </form>
          {allowance && <div className="rev-hub-surface flex flex-col gap-2" aria-label="Your usage">
            <Meter label="Leads this month" used={allowance.used} limit={allowance.limit} />
            <Meter label="Searches today" used={allowance.searchesToday} limit={allowance.searchLimit} />
            {noneLeft && <p className="text-sm font-semibold">All {allowance.limit} leads used. More on {allowance.resetsOn ? dayLabel(allowance.resetsOn) : 'the 1st'}, or ask us about a bigger plan.</p>}
            {!noneLeft && searchesLeft === 0 && <p className="text-sm font-semibold">All searches used today. More tomorrow.</p>}
          </div>}
          {shownFound.length === 0 && <div className="rev-hub-surface text-center text-neutral-600">{showSkipped ? 'Nothing skipped.' : 'Nothing to review. Search above.'}</div>}
          <ul className="flex flex-col gap-3">
            {shownFound.map(lead => (
              <li key={lead.id} className="rev-hub-surface flex flex-wrap gap-3 items-center justify-between">
                <div className="min-w-0">
                  <p className="font-semibold text-neutral-900">{lead.companyName}
                    {lead.source === 'sample' && <span className="ml-2 text-xs rounded px-2 py-0.5 bg-amber-100 text-amber-900">Sample</span>}
                  </p>
                  <p className="text-sm text-neutral-600">{[lead.address, lead.postcode].filter(Boolean).join(' ') || lead.location} · {labelForSector(lead.sector)}</p>
                  <a className="text-sm underline" href={lead.sourceUrl} target="_blank" rel="noreferrer noopener">Companies House record</a>
                  {lead.status === 'held' && lead.holdReason && <p className="text-sm font-semibold text-neutral-700 mt-1">{HOLD_LABEL[lead.holdReason]}</p>}
                </div>
                <div className="flex gap-2">
                  {lead.status === 'new' && <button type="button" className="btn-primary" disabled={busy !== null || noneLeft} onClick={() => decide(lead, 'keep')}>{busy === lead.id ? 'ADDING…' : 'KEEP'}</button>}
                  {lead.status !== 'skipped' && <button type="button" className="btn-secondary" disabled={busy !== null} onClick={() => decide(lead, 'skip')}>SKIP</button>}
                  {lead.status === 'skipped' && <button type="button" className="btn-secondary" disabled={busy !== null} onClick={() => decide(lead, 'restore')}>BRING BACK</button>}
                </div>
              </li>
            ))}
          </ul>
          {(skipped.length > 0 || showSkipped) && <button type="button" className="text-sm underline self-start" onClick={() => setShowSkipped(v => !v)}>{showSkipped ? 'Back to review' : `Show skipped (${skipped.length})`}</button>}
        </section>
      )}

      {tab === 'add' && (
        <form className="rev-hub-surface flex flex-col gap-3 max-w-lg" onSubmit={submitLead} aria-label="Add a lead">
          <fieldset className="flex gap-4 text-sm"><legend className="sr-only">Who is it?</legend>
            <label className="flex gap-2 items-center"><input type="radio" name="kind" checked={draft.kind === 'person'} onChange={() => setDraft(d => ({ ...d, kind: 'person' }))} />A person</label>
            <label className="flex gap-2 items-center"><input type="radio" name="kind" checked={draft.kind === 'business'} onChange={() => setDraft(d => ({ ...d, kind: 'business' }))} />A business</label>
          </fieldset>
          {draft.kind === 'business' && <label className="flex flex-col text-sm">Business name<input type="text" maxLength={160} value={draft.business} onChange={set('business')} required /></label>}
          <label className="flex flex-col text-sm">{draft.kind === 'business' ? 'Contact name (optional)' : 'Name'}<input type="text" maxLength={120} value={draft.name} onChange={set('name')} required={draft.kind === 'person'} /></label>
          <label className="flex flex-col text-sm">Phone<input type="tel" maxLength={20} value={draft.phone} onChange={set('phone')} /></label>
          <label className="flex flex-col text-sm">Email<input type="email" maxLength={254} value={draft.email} onChange={set('email')} /></label>
          <label className="flex flex-col text-sm">What do they need? (optional)<textarea maxLength={500} rows={2} value={draft.note} onChange={set('note')} /></label>
          <button type="submit" className="btn-primary self-start" disabled={busy !== null || (!draft.phone.trim() && !draft.email.trim())}>{busy === 'add' ? 'ADDING…' : 'ADD LEAD'}</button>
        </form>
      )}

      <p className="text-xs text-neutral-500">REV never contacts anyone for you.</p>
    </div>
  );
}
