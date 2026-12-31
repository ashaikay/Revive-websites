import { useEffect, useState, type ReactNode } from 'react';
import {
  addLead, LeadFinderRefused, loadAllowance, loadFoundLeads, loadLeads, logOutcome, OUTCOME_LABEL, setLeadCompany, setLeadStage, loadSequenceChoices, enrolLeads, SKIP_LABEL, updateLead, findEmail, loadTimeline, loadResults, timelineText, SOURCE_LABEL, STAGE_LABEL,
  type FoundLead, type Lead, type LeadAllowance, type LeadStage, type NewLead, type Outcome, type SequenceChoice, type LeadEdit, type TimelineEvent, type LeadResults, type LiveDetails,
} from '@/services/leadFinder';
import { LeadFindPanel } from '@/components/LeadFindPanel';
import { DoNotContactPanel } from '@/components/DoNotContactPanel';
import { addDoNotContact, sameCompanyText } from '@/services/doNotContact';
import { SalesPipeline } from '@/components/SalesPipeline';
import { loadSales, type SalesPage } from '@/services/sales';
import { companiesHouse } from '@/services/salesAuto';
import '@/styles/rev-business-hub.css';

type Tab = 'leads' | 'sales' | 'customers' | 'find' | 'emails' | 'add' | 'blocked';
export type LeadArea = 'growth' | 'customers';
const AREA_TABS: Record<LeadArea, Tab[]> = { growth: ['find', 'emails'], customers: ['leads', 'sales', 'customers', 'add', 'blocked'] };
/** The simple pipeline. Won has its own tab, and Lost is in Sales. */
export const PIPELINE: [string, string[]][] = [['New', ['new', 'qualified']], ['Contacted', ['contacted', 'follow_up', 'dormant']], ['Qualified', ['conversation']], ['Meeting', ['appointment']], ['Quote', ['quote']]];
export const pipelineOf = (stage: string) => PIPELINE.find(([, stages]) => stages.includes(stage))?.[0] ?? 'New';
const FIRST = 10;
const OUTCOMES: Outcome[] = ['no_answer', 'call_back', 'interested', 'not_for_us'];
const londonDate = (offsetDays = 0) => new Date(Date.now() + offsetDays * 86400000).toLocaleDateString('en-CA', { timeZone: 'Europe/London' });
const endOfToday = () => { const d = new Date(`${londonDate()}T23:59:59Z`); return d.getTime(); };
const EDIT_LABEL = { name: 'Person to speak to', company: 'Business', email: 'Email', phone: 'Phone', website: 'Website' } as const;
const EMPTY: NewLead = { kind: 'person', name: '', business: '', email: '', phone: '', note: '' };
const STAGES: LeadStage[] = ['new', 'contacted', 'quote', 'won', 'lost'];

export const dayLabel = (iso: string) => {
  const day = new Date(iso).toLocaleDateString('en-CA', { timeZone: 'Europe/London' });
  if (day === londonDate()) return 'today';
  if (day === londonDate(1)) return 'tomorrow';
  return new Date(iso).toLocaleDateString('en-GB', { weekday: 'short', day: 'numeric', month: 'short', timeZone: 'Europe/London' });
};
const whenLabel = (iso: string) => `${dayLabel(iso)} ${new Date(iso).toLocaleTimeString('en-GB', { hour: '2-digit', minute: '2-digit', timeZone: 'Europe/London' })}`;
const RESULT_TILES = [['added', 'New leads'], ['calls', 'Calls'], ['interested', 'Interested'], ['emailsSent', 'Emails sent'], ['replies', 'Replies'], ['won', 'Won']] as const;
export const isDue = (iso: string | null) => iso !== null && new Date(iso).getTime() <= endOfToday();
export const isLate = (iso: string | null) => iso !== null && new Date(iso).getTime() < new Date(`${londonDate()}T00:00:00Z`).getTime();
const byNextStep = (a: Lead, b: Lead) => (a.nextActionAt ?? '9999').localeCompare(b.nextActionAt ?? '9999');

/**
 * Growth and Customers. Growth: Find (brief + scored search + weekly auto-find) and the inbox and
 * emails. Customers: your leads (all sources, "Call today" first, one-tap call outcomes), Sales,
 * won customers, Add and Do not contact. canFind = the business has Lead Generation.
 */
export function LeadFinder({ workspaceId, area, view, canFind = true, emails }: { workspaceId: string; area: LeadArea; view?: string; canFind?: boolean; emails?: ReactNode }) {
  const wanted = AREA_TABS[area].find(t => t === view) ?? AREA_TABS[area][0];
  const [chosen, setTab] = useState<Tab>(wanted);
  const tab = AREA_TABS[area].includes(chosen) ? chosen : wanted;
  useEffect(() => { setTab(wanted); }, [area, wanted]);
  const [search, setSearch] = useState('');
  const [step, setStep] = useState<string | null>(null);
  const [showAll, setShowAll] = useState(false);
  const [leads, setLeads] = useState<Lead[]>([]);
  const [customers, setCustomers] = useState<Lead[]>([]);
  const [callBack, setCallBack] = useState<{ id: string; on: string } | null>(null);
  const [found, setFound] = useState<FoundLead[]>([]);
  const [allowance, setAllowance] = useState<LeadAllowance | null>(null);
  const [draft, setDraft] = useState<NewLead>(EMPTY);
  const [busy, setBusy] = useState<string | null>(null);
  const [message, setMessage] = useState('');
  const [messageFor, setMessageFor] = useState<string | null>(null);
  const [loadFailed, setLoadFailed] = useState(false);
  const [sequences, setSequences] = useState<SequenceChoice[]>([]);
  const [onSequence, setOnSequence] = useState<Record<string, string>>({});
  const [emailing, setEmailing] = useState<{ id: string; seq: string } | null>(null);
  const [editing, setEditing] = useState<{ id: string; form: LeadEdit; found?: string[] } | null>(null);
  const [history, setHistory] = useState<{ id: string; events: TimelineEvent[] | null; failed?: boolean } | null>(null);
  const [blocking, setBlocking] = useState<string | null>(null);
  const [results, setResults] = useState<LeadResults | null>(null);
  const [sales, setSales] = useState<SalesPage | null>(null);
  const [live, setLive] = useState<Record<string, LiveDetails>>({});

  const refresh = async () => {
    try {
      const [l, c] = await Promise.all([loadLeads(workspaceId), loadLeads(workspaceId, 'won')]);
      setLeads([...l].sort(byNextStep)); setCustomers(c); setLoadFailed(false);
      loadResults(workspaceId).then(setResults, () => setResults(null));
      loadSales(workspaceId).then(setSales, () => setSales(null));
      if (emails) { const q = await loadSequenceChoices(workspaceId); setSequences(q.sequences); setOnSequence(q.onSequence); }
      if (canFind) { const [f, a] = await Promise.all([loadFoundLeads(workspaceId), loadAllowance(workspaceId)]); setFound(f); setAllowance(a); }
    } catch { setLoadFailed(true); }
  };
  useEffect(() => { void refresh(); }, [workspaceId]);
  const go = (t: Tab) => {
    setMessage('');
    if (AREA_TABS[area].includes(t)) setTab(t);
    else window.location.hash = `#${area === 'growth' ? 'customers' : 'growth'}/${t}`;
  };

  const run = async (key: string, work: () => Promise<string>, fallback: string) => {
    setBusy(key); setMessage(''); setMessageFor(key);
    try { setMessage(await work()); }
    catch (e) { setMessage(e instanceof LeadFinderRefused ? e.message : fallback); }
    finally { setBusy(null); await refresh(); }
  };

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
    return stage === 'won' ? 'Marked as won. Well done.' : stage === 'lost' ? 'Marked as lost. REV won’t email them.' : `Moved to ${STAGE_LABEL[stage]}.`;
  }, 'That could not be saved. Refresh and try again.');

  const outcome = (lead: Lead, o: Outcome, on?: string) => void run(lead.opportunityId, async () => {
    const r = await logOutcome(workspaceId, lead.opportunityId, o, on);
    setCallBack(null);
    if (o === 'not_for_us') return 'Closed. It won’t come up again, and REV won’t email them.';
    return r.nextActionAt ? `Saved. Next call ${dayLabel(r.nextActionAt)}.` : 'Saved.';
  }, 'That could not be saved. Refresh and try again.');

  const block = (lead: Lead) => void run(lead.opportunityId, async () => {
    await addDoNotContact(workspaceId, { opportunityId: lead.opportunityId });
    setBlocking(null);
    return `${lead.kind === 'business' && lead.company ? lead.company : lead.name} is on your do-not-contact list. Emails have stopped.`;
  }, 'That could not be saved. Refresh and try again.');

  const markCompany = (lead: Lead, on: boolean) => void run(lead.opportunityId, async () => {
    await setLeadCompany(workspaceId, lead.opportunityId, on);
    return on ? 'Saved as a limited company on your word. REV hasn’t checked it, and nothing has been sent. They stay here in Leads.' : 'No longer marked as a limited company. REV won’t start emails to them.';
  }, 'That could not be saved. Refresh and try again.');

  const startEmails = (ids: string[], seq: string) => void run(ids.length === 1 ? ids[0] : 'enrol', async () => {
    const r = await enrolLeads(workspaceId, seq, ids);
    setEmailing(null);
    const name = sequences.find(x => x.id === seq)?.name ?? 'the sequence';
    const why = [...new Set(r.skipped)].map(k => SKIP_LABEL[k] ?? k).join(', ');
    if (r.enrolled === 0) return `Not started${why ? `: ${why}` : ''}.`;
    return `${r.enrolled === 1 ? '1 lead is' : `${r.enrolled} leads are`} on ${name}. The first email goes in the next sending window.${r.skipped.length ? ` ${r.skipped.length} left out (${why}).` : ''}`;
  }, 'Could not start the emails. Try again.');
  const startEdit = (l: Lead) => setEditing({ id: l.opportunityId, form: {
    name: l.kind === 'business' && l.name === l.company ? '' : l.name, company: l.company ?? '', email: l.email ?? '', phone: l.phone ?? '',
    website: l.website ?? '', note: l.note ?? '', opener: l.opener ?? '' } });
  const saveEdit = () => editing && void run(editing.id, async () => {
    await updateLead(workspaceId, editing.id, editing.form);
    setEditing(null);
    return 'Lead saved.';
  }, 'That could not be saved. Refresh and try again.');
  const lookForEmail = () => editing && void run(editing.id, async () => {
    const emails = await findEmail(workspaceId, editing.form.website);
    setEditing(x => x && ({ ...x, found: emails, form: { ...x.form, email: x.form.email || emails[0] || '' } }));
    return emails.length ? `Found ${emails.join(', ')} on their website. Check it, then save.` : 'No email on their website. Try their Facebook page or call them.';
  }, 'Could not check that website. Try again.');
  const showHistory = (id: string) => {
    if (history?.id === id) { setHistory(null); return; }
    setHistory({ id, events: null });
    loadTimeline(workspaceId, id).then(events => setHistory(h => h?.id === id ? { id, events } : h), () => setHistory(h => h?.id === id ? { id, events: [], failed: true } : h));
  };
  const field = (k: keyof typeof EDIT_LABEL) => editing && (
    <label key={k} className="text-sm flex flex-col">{EDIT_LABEL[k]}
      <input className="rounded-lg border border-neutral-300 bg-white px-3 py-2" type={k === 'email' ? 'email' : k === 'phone' ? 'tel' : 'text'}
        maxLength={k === 'company' ? 160 : k === 'name' ? 120 : k === 'email' ? 254 : 300} value={editing.form[k]}
        onChange={e => setEditing({ ...editing, form: { ...editing.form, [k]: e.target.value } })} /></label>);
  const canEmail = (l: Lead) => Boolean(l.email) && !l.blocked && !l.needsApproval && l.kind === 'business' && (Boolean(l.companyNumber) || Boolean(l.isCompany)) && !onSequence[l.opportunityId];
  const ready = leads.filter(canEmail);

  const q = search.trim().toLowerCase();
  const shown = leads.filter(l => (!step || pipelineOf(l.stage) === step) && (!q || [l.company, l.name, l.email, l.phone].some(x => x?.toLowerCase().includes(q))));
  const today = shown.filter(l => isDue(l.nextActionAt));
  const later = shown.filter(l => !isDue(l.nextActionAt));
  const toReview = found.filter(l => l.status === 'new' || l.status === 'held').length;
  const dueCount = leads.filter(l => isDue(l.nextActionAt)).length;
  const set = (k: keyof NewLead) => (e: React.ChangeEvent<HTMLInputElement | HTMLTextAreaElement>) => setDraft(d => ({ ...d, [k]: e.target.value }));

  const card = (lead: Lead) => (
    <article key={lead.opportunityId} className="rev-hub-surface flex flex-col gap-2">
      <div className="flex flex-wrap gap-3 items-start justify-between">
        <div className="min-w-0">
          <p className="font-semibold text-neutral-900">{lead.kind === 'business' && lead.company ? lead.company : lead.name}
            <span className="ml-2 text-xs rounded px-2 py-0.5 bg-neutral-100 text-neutral-700">{lead.kind === 'business' ? 'Business' : 'Person'}</span>
            <span className="ml-1 text-xs rounded px-2 py-0.5 bg-neutral-100 text-neutral-700">{SOURCE_LABEL[lead.source] ?? 'Other'}</span>
            {typeof lead.qualityScore === 'number' && <span className="ml-1 text-xs rounded px-2 py-0.5 bg-emerald-50 text-emerald-900">Score {lead.qualityScore}</span>}
            {lead.lastOutcome === 'interested' && <span className="ml-1 text-xs rounded px-2 py-0.5 bg-emerald-700 text-white">Interested</span>}
            {lead.blocked && <span className="ml-1 text-xs rounded px-2 py-0.5 bg-red-50 text-red-800">No emails</span>}
            {onSequence[lead.opportunityId] && <span className="ml-1 text-xs rounded px-2 py-0.5 bg-indigo-50 text-indigo-900">On emails: {onSequence[lead.opportunityId]}</span>}
          </p>
          {lead.kind === 'business' && lead.company && lead.name !== lead.company && <p className="text-sm text-neutral-600">{lead.name}</p>}
          {lead.kind === 'business' && !lead.companyNumber && <div className="text-xs flex gap-3 items-center text-neutral-700"><label className="flex gap-1.5 items-center">
            <input type="checkbox" checked={Boolean(lead.isCompany)} disabled={busy !== null} onChange={e => markCompany(lead, e.target.checked)} />Limited company</label>
            <a className="underline" href={companiesHouse(lead.company ?? lead.name)} target="_blank" rel="noreferrer noopener" aria-label={`Check ${lead.company ?? lead.name} on Companies House`}>Check on Companies House</a></div>}
          <p className="text-sm flex flex-wrap gap-3">
            {lead.phone && <a className="underline" href={`tel:${lead.phone.replace(/[^+0-9]/g, '')}`}>{lead.phone}</a>}
            {lead.email && <a className="underline" href={`mailto:${lead.email}`}>{lead.email}</a>}
            {lead.website && <a className="underline" href={lead.website} target="_blank" rel="noreferrer noopener">Website</a>}
            {!lead.phone && !lead.email && lead.sourceUrl && <a className="underline" href={lead.sourceUrl} target="_blank" rel="noreferrer noopener">Source record</a>}
            {!lead.phone && !lead.email && <span className="text-neutral-600">Find a phone number or email</span>}
          </p>
          {lead.nextActionAt && <p className={`text-sm ${isLate(lead.nextActionAt) ? 'font-semibold text-red-700' : isDue(lead.nextActionAt) ? 'font-semibold' : 'text-neutral-600'}`}>
            {isLate(lead.nextActionAt) ? `Overdue since ${dayLabel(lead.nextActionAt)}` : `Call ${isDue(lead.nextActionAt) ? 'today' : dayLabel(lead.nextActionAt)}`}
            {lead.attempts ? ` · ${lead.attempts} ${lead.attempts === 1 ? 'try' : 'tries'}, no answer` : ''}</p>}
        </div>
        <label className="text-sm flex flex-col">Stage
          <select value={['Qualified', 'Meeting'].includes(pipelineOf(lead.stage)) || STAGES.includes(lead.stage as LeadStage) ? lead.stage : pipelineOf(lead.stage) === 'Contacted' ? 'contacted' : 'new'} disabled={busy !== null} onChange={e => moveStage(lead, e.target.value as LeadStage)}>
            {['Qualified', 'Meeting'].includes(pipelineOf(lead.stage)) && <option value={lead.stage}>{pipelineOf(lead.stage)}</option>}
            {STAGES.map(s => <option key={s} value={s}>{STAGE_LABEL[s]}</option>)}
          </select>
        </label>
      </div>
      {lead.blocked && <p className="text-sm text-neutral-700 break-words">REV won’t email them. {lead.blocked.match ? sameCompanyText(lead.blocked.match) : lead.blocked.source === 'bounce' ? 'Their email address doesn’t work.' : 'They are on your do-not-contact list.'}{' '}
        <button type="button" className="underline" onClick={() => go('blocked')}>{lead.blocked.match ? 'Different company?' : 'See the list'}</button></p>}
      {emails && emailing?.id === lead.opportunityId && <div className="flex flex-wrap gap-2 items-end">
        <label className="text-sm flex flex-col">Email sequence
          <select value={emailing.seq} onChange={e => setEmailing({ id: lead.opportunityId, seq: e.target.value })}>
            {sequences.map(q => <option key={q.id} value={q.id}>{q.name}</option>)}
          </select></label>
        <button type="button" className="btn-primary" disabled={busy !== null || !emailing.seq} onClick={() => startEmails([lead.opportunityId], emailing.seq)}>START</button>
        <button type="button" className="btn-secondary" onClick={() => setEmailing(null)}>CANCEL</button>
      </div>}
      {emails && emailing?.id !== lead.opportunityId && canEmail(lead) && (sequences.length
        ? <button type="button" className="btn-secondary text-sm self-start" disabled={busy !== null} onClick={() => setEmailing({ id: lead.opportunityId, seq: sequences[0].id })}>PUT ON EMAIL SEQUENCE</button>
        : <button type="button" className="text-sm underline self-start text-neutral-700" onClick={() => go('emails')}>Make an email sequence to send to this lead</button>)}
      {emails && !lead.blocked && lead.needsApproval && <p className="text-xs text-neutral-600">REV won’t email them until you approve them. <button type="button" className="underline" onClick={() => go('sales')}>Open Sales</button></p>}
      {emails && !lead.blocked && !lead.needsApproval && lead.email && lead.kind === 'business' && !lead.companyNumber && !lead.isCompany && !onSequence[lead.opportunityId] &&
        <p className="text-xs text-neutral-600">Tick Limited company to send follow-up emails, once you’ve checked Companies House. UK rules mean sole traders must agree first.</p>}
      {emails && !lead.email && lead.kind === 'business' && !onSequence[lead.opportunityId] && editing?.id !== lead.opportunityId &&
        <button type="button" className="text-sm underline self-start text-neutral-700" onClick={() => startEdit(lead)}>Add an email to send follow-up emails</button>}
      {editing?.id === lead.opportunityId && <form className="rounded-xl border border-indigo-100 bg-indigo-50/40 p-4 flex flex-col gap-4" aria-label="Edit lead" onSubmit={e => { e.preventDefault(); saveEdit(); }}>
        <h3 className="font-semibold text-neutral-900">Edit lead</h3>
        <fieldset className="grid sm:grid-cols-2 gap-3"><legend className="text-xs font-semibold uppercase tracking-wide text-neutral-500 mb-1">Who</legend>
          {(['company', 'name'] as const).map(k => field(k))}
        </fieldset>
        <fieldset className="grid sm:grid-cols-2 gap-3"><legend className="text-xs font-semibold uppercase tracking-wide text-neutral-500 mb-1">How to reach them</legend>
          {(['phone', 'email', 'website'] as const).map(k => field(k))}
          <div className="flex items-end">{editing.form.website.trim()
            ? <button type="button" className="btn-secondary text-sm w-full" disabled={busy !== null} onClick={lookForEmail}>{busy === lead.opportunityId ? 'LOOKING…' : 'FIND EMAIL ON WEBSITE'}</button>
            : <span className="text-xs text-neutral-600">Add their website and REV can look for an email on it.</span>}</div>
          {editing.found && editing.found.length > 1 && <p className="text-xs sm:col-span-2">Also on their site: {editing.found.slice(1).map(x =>
            <button key={x} type="button" className="underline mr-2" onClick={() => setEditing({ ...editing, form: { ...editing.form, email: x } })}>{x}</button>)}</p>}
        </fieldset>
        <fieldset className="flex flex-col gap-3"><legend className="text-xs font-semibold uppercase tracking-wide text-neutral-500 mb-1">Make it personal</legend>
          <label className="text-sm flex flex-col">Personal opening line for emails
            <input className="rounded-lg border border-neutral-300 bg-white px-3 py-2" maxLength={300} placeholder="e.g. Loved the new kitchen photos on your Instagram." value={editing.form.opener}
              onChange={e => setEditing({ ...editing, form: { ...editing.form, opener: e.target.value } })} />
            <span className="text-xs text-neutral-500 mt-1">Goes at the top of their first email, so it reads like you wrote it just for them.</span></label>
          <label className="text-sm flex flex-col">Note (only you see this)<textarea className="rounded-lg border border-neutral-300 bg-white px-3 py-2" maxLength={500} rows={2} value={editing.form.note}
            onChange={e => setEditing({ ...editing, form: { ...editing.form, note: e.target.value } })} /></label>
        </fieldset>
        <div className="flex gap-2">
          <button type="submit" className="btn-primary" disabled={busy !== null}>SAVE</button>
          <button type="button" className="btn-secondary" onClick={() => setEditing(null)}>CANCEL</button>
        </div>
      </form>}
      <div className="flex flex-wrap gap-x-4 gap-y-1">
        {editing?.id !== lead.opportunityId && <button type="button" className="text-sm underline text-neutral-700" onClick={() => startEdit(lead)}>Edit lead</button>}
        <button type="button" className="text-sm underline text-neutral-700" aria-expanded={history?.id === lead.opportunityId} onClick={() => showHistory(lead.opportunityId)}>{history?.id === lead.opportunityId ? 'Hide history' : 'History'}</button>
        {blocking !== lead.opportunityId && <button type="button" className="text-sm underline text-neutral-700" onClick={() => setBlocking(lead.opportunityId)}>Do not contact</button>}
      </div>
      {blocking === lead.opportunityId && <div className="flex flex-wrap gap-2 items-center" role="group" aria-label="Do not contact">
        <span className="text-sm">Stop all emails and close this lead?</span>
        <button type="button" className="btn-secondary text-sm" disabled={busy !== null} onClick={() => block(lead)}>YES, DO NOT CONTACT</button>
        <button type="button" className="text-sm underline" onClick={() => setBlocking(null)}>Cancel</button>
      </div>}
      {history?.id === lead.opportunityId && <ol className="text-sm border-l-2 border-indigo-100 pl-3 flex flex-col gap-1" aria-label="Lead history">
        {history.events === null && <li className="text-neutral-600">Loading…</li>}
        {history.failed && <li className="text-neutral-600">History could not be loaded. Try again.</li>}
        {history.events?.map((e, i) => <li key={i}><span className="text-neutral-500">{whenLabel(e.at)}</span> · {timelineText(e)}{e.by ? <span className="text-neutral-500"> ({e.by})</span> : null}</li>)}
      </ol>}
      {message && messageFor === lead.opportunityId && <p role="status" className="text-sm font-medium text-indigo-900">{message}</p>}
      {callBack?.id === lead.opportunityId
        ? <div className="flex flex-wrap gap-2 items-end">
          <label className="text-sm flex flex-col">Call back on<input type="date" min={londonDate()} value={callBack.on} onChange={e => setCallBack({ id: lead.opportunityId, on: e.target.value })} /></label>
          <button type="button" className="btn-primary" disabled={busy !== null || !callBack.on} onClick={() => outcome(lead, 'call_back', callBack.on)}>SAVE</button>
          <button type="button" className="btn-secondary" onClick={() => setCallBack(null)}>CANCEL</button>
        </div>
        : <div className="flex flex-wrap gap-2" role="group" aria-label="How did the call go?">
          {OUTCOMES.map(o => <button key={o} type="button" className="btn-secondary text-sm" disabled={busy !== null}
            onClick={() => (o === 'call_back' ? setCallBack({ id: lead.opportunityId, on: londonDate(1) }) : outcome(lead, o))}>{OUTCOME_LABEL[o]}</button>)}
        </div>}
    </article>
  );

  return (
    <div className="max-w-4xl mx-auto px-4 sm:px-6 py-8 flex flex-col gap-5 rev-leads">
      <header>
        <h1 className="text-3xl font-bold text-neutral-900">{area === 'growth' ? 'Growth' : 'Customers'}</h1>
        <p className="text-neutral-600">{area === 'growth' ? 'Find new business, then follow up.' : <>{leads.length} open · {customers.length} customer{customers.length === 1 ? '' : 's'}{dueCount > 0 ? ` · ${dueCount} to call today` : ''}</>}</p>
      </header>

      <nav className="flex flex-wrap gap-2" role="tablist" aria-label={area === 'growth' ? 'Growth' : 'Customers'}>
        {area === 'customers' && <><button type="button" role="tab" aria-selected={tab === 'leads'} className={tab === 'leads' ? 'btn-primary' : 'btn-secondary'} onClick={() => go('leads')}>YOUR LEADS</button>
        {sales && <button type="button" role="tab" aria-selected={tab === 'sales'} className={tab === 'sales' ? 'btn-primary' : 'btn-secondary'} onClick={() => go('sales')}>SALES</button>}
        <button type="button" role="tab" aria-selected={tab === 'customers'} className={tab === 'customers' ? 'btn-primary' : 'btn-secondary'} onClick={() => go('customers')}>WON</button></>}
        {area === 'growth' && canFind && <button type="button" role="tab" aria-selected={tab === 'find'} className={tab === 'find' ? 'btn-primary' : 'btn-secondary'} onClick={() => go('find')}>FIND LEADS{toReview > 0 ? ` (${toReview})` : ''}</button>}
        {area === 'growth' && emails && <button type="button" role="tab" aria-selected={tab === 'emails'} className={tab === 'emails' ? 'btn-primary' : 'btn-secondary'} onClick={() => go('emails')}>INBOX AND EMAILS</button>}
        {area === 'customers' && <><button type="button" role="tab" aria-selected={tab === 'add'} className={tab === 'add' ? 'btn-primary' : 'btn-secondary'} onClick={() => go('add')}>ADD LEAD</button>
        <button type="button" role="tab" aria-selected={tab === 'blocked'} className={tab === 'blocked' ? 'btn-primary' : 'btn-secondary'} onClick={() => go('blocked')}>DO NOT CONTACT</button></>}
      </nav>

      {message && !leads.some(l => l.opportunityId === messageFor) && <p role="status" className="text-sm font-medium">{message}</p>}
      {loadFailed && <p role="alert" className="text-sm">Your leads could not be loaded. Refresh the page.</p>}

      {tab === 'leads' && (
        <section aria-label="Your leads" className="flex flex-col gap-3">
          {leads.length === 0 && <div className="rev-hub-surface text-center text-neutral-600">No leads yet. {canFind ? 'Use Find, or add' : 'Add'} someone you have spoken to.</div>}
          {emails && ready.length > 1 && sequences.length > 0 && <div className="rev-hub-surface flex flex-wrap gap-2 items-end">
            <label className="text-sm flex flex-col">Put all {ready.length} leads with an email on
              <select value={emailing?.id === 'all' ? emailing.seq : sequences[0].id} onChange={e => setEmailing({ id: 'all', seq: e.target.value })}>
                {sequences.map(q => <option key={q.id} value={q.id}>{q.name}</option>)}
              </select></label>
            <button type="button" className="btn-primary" disabled={busy !== null}
              onClick={() => startEmails(ready.slice(0, 100).map(l => l.opportunityId), emailing?.id === 'all' ? emailing.seq : sequences[0].id)}>{busy === 'enrol' ? 'STARTING…' : 'START EMAILS'}</button>
          </div>}
          {leads.length > 0 && <div className="flex flex-col gap-3">
            <div className="flex flex-wrap gap-2" role="group" aria-label="Pipeline">
              {PIPELINE.map(([name]) => <button key={name} type="button" className="rev-chip" aria-pressed={step === name} onClick={() => setStep(step === name ? null : name)}>{name} {leads.filter(l => pipelineOf(l.stage) === name).length}</button>)}
            </div>
            <input type="search" aria-label="Search your leads" placeholder="Search name, email or phone" maxLength={100} className="rounded-lg border border-neutral-300 bg-white px-3 py-2" value={search} onChange={e => setSearch(e.target.value)} />
          </div>}
          {leads.length > 0 && shown.length === 0 && <p className="text-sm text-neutral-600">No leads match.</p>}
          {today.length > 0 && <h2 className="text-lg font-semibold">Call today ({today.length})</h2>}
          {today.map(lead => card(lead))}
          {today.length > 0 && later.length > 0 && <h2 className="text-lg font-semibold mt-2">Coming up</h2>}
          {(showAll ? later : later.slice(0, FIRST)).map(lead => card(lead))}
          {!showAll && later.length > FIRST && <button type="button" className="btn-secondary self-start" onClick={() => setShowAll(true)}>SHOW {later.length - FIRST} MORE</button>}
        </section>
      )}

      {tab === 'customers' && (
        <section aria-label="Customers" className="flex flex-col gap-3">
          {customers.length === 0 && <div className="rev-hub-surface text-center text-neutral-600">No customers yet. Mark a lead as Won and it moves here.</div>}
          {customers.map(c => (
            <article key={c.opportunityId} className="rev-hub-surface flex flex-wrap gap-3 items-center justify-between">
              <div className="min-w-0">
                <p className="font-semibold text-neutral-900">{c.kind === 'business' && c.company ? c.company : c.name}</p>
                {c.kind === 'business' && c.company && c.name !== c.company && <p className="text-sm text-neutral-600">{c.name}</p>}
                <p className="text-sm flex flex-wrap gap-3">
                  {c.phone && <a className="underline" href={`tel:${c.phone.replace(/[^+0-9]/g, '')}`}>{c.phone}</a>}
                  {c.email && <a className="underline" href={`mailto:${c.email}`}>{c.email}</a>}
                </p>
              </div>
              <p className="text-sm text-neutral-600">{c.wonAt ? `Won ${dayLabel(c.wonAt)}` : 'Won'} · {SOURCE_LABEL[c.source] ?? 'Other'}</p>
            </article>
          ))}
        </section>
      )}

      {tab === 'sales' && sales && <SalesPipeline key={workspaceId} workspaceId={workspaceId} first={sales} onChanged={() => void refresh()} />}

      {tab === 'emails' && emails}

      {tab === 'blocked' && <DoNotContactPanel workspaceId={workspaceId} onChanged={() => void refresh()} />}

      {tab === 'find' && canFind && <LeadFindPanel workspaceId={workspaceId} found={found} allowance={allowance} busy={busy} setBusy={setBusy} onChanged={refresh} say={setMessage} live={live} setLive={setLive} />}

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

      {results && (area === 'growth' ? tab === 'find' : !canFind && tab === 'leads') && <section aria-label="This month" className="rev-hub-surface">
        <h2 className="text-sm font-semibold text-neutral-700 mb-2">This month</h2>
        <dl className="grid grid-cols-3 sm:grid-cols-6 gap-3 text-center">
          {RESULT_TILES.map(([k, label]) => <div key={k}>
            <dt className="text-xs text-neutral-600">{label}</dt>
            <dd className="text-2xl font-bold text-neutral-900">{results.current[k]}</dd>
            <dd className="text-xs text-neutral-500">last month {results.previous[k]}</dd>
          </div>)}
        </dl>
      </section>}

      <p className="text-xs text-neutral-500">REV only emails leads you put on a follow-up sequence.</p>
    </div>
  );
}
