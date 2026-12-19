import { useEffect, useState } from 'react';
import {
  countryName, COUNTRIES, decideLead, DEFAULT_BRIEF, HOLD_LABEL, LEAD_SECTORS, LeadFinderRefused, loadActivity, loadBrief, MUST_HAVE_LABEL,
  saveBrief, searchLeads, SOURCE_NAME, labelForSector,
  type ActivityRow, type FoundLead, type LeadAllowance, type LeadBrief, type MustHave,
} from '@/services/leadFinder';

const COUNTS = [5, 10, 20] as const;
const RADII = [5, 10, 25, 50] as const;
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

export function briefSummary(b: LeadBrief): string {
  const what = b.sector === 'custom' ? b.keywords : [labelForSector(b.sector), b.keywords].filter(Boolean).join(': ');
  const musts = b.mustHave.map(m => MUST_HAVE_LABEL[m].toLowerCase());
  return [what, `${b.area}, ${countryName(b.country)}`, `within ${b.radiusKm} km`, musts.length ? `must have ${musts.join(' and ')}` : '',
    b.minScore ? `score ${b.minScore}+` : ''].filter(Boolean).join(' · ');
}

/** Find: the lead brief, Find 5/10/20, scored results to keep or skip, and the activity log. */
export function LeadFindPanel({ workspaceId, found, allowance, busy, setBusy, onChanged, say }: {
  workspaceId: string; found: FoundLead[]; allowance: LeadAllowance | null; busy: string | null;
  setBusy(v: string | null): void; onChanged(): Promise<void>; say(m: string): void;
}) {
  const [brief, setBrief] = useState<LeadBrief>(DEFAULT_BRIEF);
  const [editing, setEditing] = useState(true);
  const [count, setCount] = useState<5 | 10 | 20>(10);
  const [view, setView] = useState<'review' | 'skipped' | 'activity'>('review');
  const [activity, setActivity] = useState<ActivityRow[]>([]);

  useEffect(() => { void loadBrief(workspaceId).then(b => { if (b) { setBrief(b); setEditing(false); } }); }, [workspaceId]);
  useEffect(() => { if (view === 'activity') void loadActivity(workspaceId).then(setActivity).catch(() => say('Activity could not be loaded.')); }, [view, workspaceId]);

  const set = <K extends keyof LeadBrief>(k: K, v: LeadBrief[K]) => setBrief(b => ({ ...b, [k]: v }));
  const toggleMust = (m: MustHave) => set('mustHave', brief.mustHave.includes(m) ? brief.mustHave.filter(x => x !== m) : [...brief.mustHave, m]);
  const briefReady = Boolean(brief.sector) && brief.area.trim().length >= 2 && (brief.sector !== 'custom' || brief.keywords.trim().length >= 2);
  const toReview = found.filter(l => l.status === 'new' || l.status === 'held');
  const skipped = found.filter(l => l.status === 'skipped');
  const noneLeft = allowance !== null && allowance.left <= 0;
  const searchesLeft = allowance ? Math.max(0, allowance.searchLimit - allowance.searchesToday) : 1;

  const act = async (key: string, work: () => Promise<string>, fallback: string) => {
    setBusy(key); say('');
    try { say(await work()); } catch (e) { say(e instanceof LeadFinderRefused || (e instanceof Error && key === 'brief') ? (e as Error).message : fallback); }
    finally { setBusy(null); await onChanged(); }
  };
  const save = (e: React.FormEvent) => {
    e.preventDefault();
    if (!briefReady) { say('Add the type of business and a town.'); return; }
    const clean = { ...brief, area: brief.area.trim(), keywords: brief.keywords.trim(), exclude: brief.exclude.trim() };
    void act('brief', async () => { await saveBrief(workspaceId, clean); setBrief(clean); setEditing(false); return 'Brief saved.'; }, 'Your brief could not be saved.');
  };
  const find = () => void act('search', async () => {
    const r = await searchLeads(workspaceId, brief, count);
    setView('review');
    if (r.added === 0 && r.held === 0) return r.checked === 0 ? 'Nothing found. Try a wider area or other keywords.' : `Checked ${r.checked}. None new matched your brief. Try lowering the minimum score.`;
    return `Found ${r.added} new lead${r.added === 1 ? '' : 's'} for you to review.${r.held ? ` ${r.held} held back (already yours, opted out or closed).` : ''}`;
  }, 'Search could not be finished. Try again.');
  const decide = (lead: FoundLead, d: 'keep' | 'skip' | 'restore') => void act(lead.id, async () => {
    await decideLead(workspaceId, lead.id, d);
    return d === 'keep' ? `${lead.companyName} added to your leads.` : d === 'skip' ? 'Skipped.' : 'Back in your list.';
  }, 'That could not be saved. Refresh and try again.');

  return <section aria-label="Find leads" className="flex flex-col gap-4">
    {editing ? (
      <form className="rev-hub-surface flex flex-col gap-4" onSubmit={save} aria-label="Lead brief">
        <h2 className="text-lg font-semibold">Your lead brief</h2>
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
          <label className="flex flex-col text-sm">Keywords {brief.sector === 'custom' ? '' : '(optional)'}
            <input type="text" maxLength={60} value={brief.keywords} placeholder="e.g. emergency, commercial" onChange={e => set('keywords', e.target.value)} required={brief.sector === 'custom'} /></label>
          <label className="flex flex-col text-sm">Country
            <select value={brief.country} onChange={e => set('country', e.target.value)}>{COUNTRIES.map(c => <option key={c.code} value={c.code}>{c.name}</option>)}</select></label>
          <div className="flex gap-2">
            <label className="flex flex-col text-sm grow">Town or city<input type="text" maxLength={60} value={brief.area} placeholder="e.g. Leeds" onChange={e => set('area', e.target.value)} required /></label>
            <label className="flex flex-col text-sm">Within<select value={brief.radiusKm} onChange={e => set('radiusKm', Number(e.target.value) as LeadBrief['radiusKm'])}>{RADII.map(r => <option key={r} value={r}>{r} km</option>)}</select></label>
          </div>
        </div>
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
          <p className="text-sm"><span className="font-semibold">Brief: </span>{briefSummary(brief)}</p>
          <button type="button" className="text-sm underline shrink-0" onClick={() => setEditing(true)}>Edit</button>
        </div>
        <div className="flex flex-wrap items-center gap-2">
          <span className="text-sm">Find</span>
          {COUNTS.map(c => <button key={c} type="button" aria-pressed={count === c} className={count === c ? 'btn-primary' : 'btn-secondary'} onClick={() => setCount(c)}>{c}</button>)}
          <span className="text-sm">leads</span>
          <button type="button" className="btn-primary ml-auto" disabled={busy !== null || searchesLeft === 0 || noneLeft} onClick={find}>{busy === 'search' ? 'FINDING…' : 'FIND LEADS'}</button>
        </div>
        {allowance && <div className="flex flex-wrap gap-4" aria-label="Your usage">
          <Meter label="Leads this month" used={allowance.used} limit={allowance.limit} />
          <Meter label="Searches today" used={allowance.searchesToday} limit={allowance.searchLimit} />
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
        {(view === 'review' ? toReview : skipped).map(lead => (
          <li key={lead.id} className="rev-hub-surface flex gap-3">
            <div className={`shrink-0 w-12 h-12 rounded-full flex items-center justify-center font-bold ${scoreTone(lead.qualityScore)}`} aria-label={`Quality score ${lead.qualityScore} out of 100`}>{lead.qualityScore}</div>
            <div className="min-w-0 grow flex flex-col gap-1">
              <p className="font-semibold text-neutral-900">{lead.companyName}
                {lead.source === 'sample' && <span className="ml-2 text-xs rounded px-2 py-0.5 bg-amber-100 text-amber-900">Sample</span>}</p>
              <p className="text-sm text-neutral-600">{[lead.address, lead.postcode].filter(Boolean).join(' ') || lead.location}</p>
              <ul className="flex flex-wrap gap-1.5" aria-label="Why this score">{lead.qualityReasons.map(r =>
                <li key={r} className={`text-xs rounded px-2 py-0.5 ${isGood(r) ? 'bg-emerald-50 text-emerald-900' : 'bg-neutral-100 text-neutral-600'}`}>{isGood(r) ? '✓' : '–'} {r}</li>)}</ul>
              {lead.status === 'held' && lead.holdReason && <p className="text-sm font-semibold text-neutral-700">{HOLD_LABEL[lead.holdReason]}</p>}
              <p className="text-xs text-neutral-500 flex flex-wrap gap-3">
                {lead.phone && <a className="underline" href={`tel:${lead.phone.replace(/[^+0-9]/g, '')}`}>{lead.phone}</a>}
                {lead.website && <a className="underline" href={lead.website} target="_blank" rel="noreferrer noopener">Website</a>}
                <a className="underline" href={lead.sourceUrl} target="_blank" rel="noreferrer noopener">{SOURCE_NAME[lead.source]}</a>
                <span>Checked {day(lead.checkedAt)}</span>
              </p>
              <div className="flex gap-2 mt-1">
                {lead.status === 'new' && <button type="button" className="btn-primary" disabled={busy !== null || noneLeft} onClick={() => decide(lead, 'keep')}>{busy === lead.id ? 'ADDING…' : 'KEEP'}</button>}
                {(lead.status === 'new' || lead.status === 'held') && <button type="button" className="btn-secondary" disabled={busy !== null} onClick={() => decide(lead, 'skip')}>SKIP</button>}
                {lead.status === 'skipped' && <button type="button" className="btn-secondary" disabled={busy !== null} onClick={() => decide(lead, 'restore')}>BRING BACK</button>}
              </div>
            </div>
          </li>
        ))}
      </ul>
    )}
  </section>;
}
