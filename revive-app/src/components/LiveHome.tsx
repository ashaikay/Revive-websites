import { useEffect, useState } from 'react';
import { dayLabel, isDue, isLate } from '@/components/LeadFinder';
import { brainScore, loadBrain } from '@/services/businessBrainService';
import { loadGoal, saveGoal, wonSince, type HomeGoal } from '@/services/homeGoal';
import { leadInboxApi } from '@/services/leadInboxClient';
import { loadLeads, loadResults, type Lead, type LeadResults } from '@/services/leadFinder';
import { loadSales, PAGE, type SalesLead, type SalesPage } from '@/services/sales';
import { loadAuto, type SalesAuto } from '@/services/salesAuto';
import '@/styles/rev-business-hub.css';
import '@/styles/rev-brand.css';

interface HomeData { leads: Lead[]; won: Lead[]; sales: SalesPage | null; auto: SalesAuto | null; quotes: SalesLead[] | null; replies: number | null; results: LeadResults | null; setup: string | null; goal: HomeGoal | null | 'off' }
interface Job { text: string; detail?: string; button: string; href: string }

const people = (n: number, one: string, many: string) => `${n} ${n === 1 ? one : many}`;
const nameOf = (l: Lead) => (l.kind === 'business' && l.company ? l.company : l.name);
const orNull = <T,>(p: Promise<T>): Promise<T | null> => p.catch(() => null);

async function loadQuotes(workspaceId: string, sales: SalesPage | null): Promise<SalesLead[] | null> {
  if (!sales) return null;
  const all: SalesLead[] = [];
  for (let offset = 0; offset < (sales.stages.quotation_sent ?? 0); offset += PAGE) {
    const p = await loadSales(workspaceId, { stage: 'quotation_sent', offset });
    if (!p) return null;
    all.push(...p.leads);
  }
  return all;
}

async function loadHome(workspaceId: string, pages: string[]): Promise<HomeData> {
  const growth = pages.includes('growth');
  const [leads, won, sales, results, auto, inbox, brain, goal] = await Promise.all([
    loadLeads(workspaceId), loadLeads(workspaceId, 'won'), orNull(loadSales(workspaceId)), orNull(loadResults(workspaceId)),
    growth ? loadAuto(workspaceId) : null, growth ? orNull(leadInboxApi.load(workspaceId)) : null,
    pages.includes('business') ? orNull(loadBrain(workspaceId)) : null,
    growth || pages.includes('business') ? loadGoal(workspaceId).catch(() => 'off' as const) : ('off' as const),
  ]);
  const score = brain?.canEdit ? brainScore(brain.brain) : null;
  return { leads, won, sales, results, auto, goal, quotes: await loadQuotes(workspaceId, sales).catch(() => null),
    replies: inbox ? inbox.conversations.filter(c => c.unread > 0).length : null, setup: score && score.percent < 80 ? score.missing[0]?.label ?? null : null };
}

/** What needs the owner, most urgent first. Each line opens the page that deals with it. */
export function jobsFor(d: HomeData, pages: string[]): Job[] {
  const jobs: Job[] = [];
  const due = d.leads.filter(l => isDue(l.nextActionAt)).length;
  const approvals = d.sales?.canApprove && !d.auto?.sendingReady ? d.sales.stages.awaiting_approval ?? 0 : 0;
  const stuck = d.auto && d.auto.mode !== 'off' ? d.auto.leads.filter(l => l.status === 'needs_you').length : 0;
  if (d.replies) jobs.push({ text: `${people(d.replies, 'person has', 'people have')} replied`, button: 'Reply', href: '#growth/emails' });
  if (d.auto?.pausedReason) jobs.push({ text: 'REV has paused your sales emails', button: 'See why', href: '#customers/sales' });
  if (due) jobs.push({ text: `${people(due, 'lead', 'leads')} to follow up today`, button: 'Start', href: '#customers' });
  if (approvals) jobs.push({ text: `${people(approvals, 'email needs', 'emails need')} your OK`, button: 'Check', href: '#customers/sales' });
  if (stuck) jobs.push({ text: `${people(stuck, 'lead needs', 'leads need')} your help`, detail: 'REV couldn’t finish checking.', button: 'Look', href: '#customers/sales' });
  if (d.setup) jobs.push({ text: 'Finish your business details', detail: `Next: ${d.setup.toLowerCase()}.`, button: 'Add', href: '#business' });
  if (!d.leads.length) jobs.push(pages.includes('growth')
    ? { text: 'Find new leads', button: 'Find leads', href: '#growth' }
    : { text: 'Add your first lead', button: 'Add', href: '#customers/add' });
  return jobs;
}

export function LiveHome({ workspaceId, pages }: { workspaceId: string; pages: string[] }) {
  const [data, setData] = useState<HomeData | null>(null);
  const [failed, setFailed] = useState(false);
  const [reload, setReload] = useState(0);
  useEffect(() => {
    let current = true;
    setFailed(false);
    loadHome(workspaceId, pages).then(d => { if (current) setData(d); }, () => { if (current) setFailed(true); });
    return () => { current = false; };
  }, [workspaceId, pages.join(), reload]);

  const hour = Number(new Date().toLocaleString('en-GB', { hour: 'numeric', hour12: false, timeZone: 'Europe/London' }));
  const heading = <h1 className="text-3xl font-bold">{hour < 12 ? 'Good morning' : hour < 18 ? 'Good afternoon' : 'Good evening'}</h1>;
  const wrap = (body: React.ReactNode) => <div className="rev-dashboard rev-home">{heading}{body}</div>;
  if (failed && !data) return wrap(<div role="alert" className="rev-hub-surface flex flex-col gap-3 items-start"><p>Today’s list could not be loaded.</p><button type="button" className="btn-primary" onClick={() => setReload(n => n + 1)}>Try again</button></div>);
  if (!data) return wrap(<p role="status">Loading today’s list…</p>);

  const [first, ...rest] = jobsFor(data, pages);
  const due = data.leads.filter(l => isDue(l.nextActionAt)).sort((a, b) => (a.nextActionAt ?? '').localeCompare(b.nextActionAt ?? ''));
  const next = data.leads.filter(l => l.nextActionAt && !isDue(l.nextActionAt)).sort((a, b) => (a.nextActionAt ?? '').localeCompare(b.nextActionAt ?? ''));
  const priced = data.quotes?.filter(q => q.value !== null) ?? [];
  const row = (l: Lead) => <li key={l.opportunityId}><span className="min-w-0 break-words">{nameOf(l)}</span><span className={isLate(l.nextActionAt) ? 'text-red-700 font-medium' : 'text-neutral-600'}>{l.stage === 'appointment' ? 'Meeting stage · ' : ''}{isLate(l.nextActionAt) ? 'Overdue' : dayLabel(l.nextActionAt!)}</span></li>;

  return wrap(<>
    {data.goal !== 'off' && <Goal workspaceId={workspaceId} goal={data.goal} won={data.won} onSaved={() => setReload(n => n + 1)} />}

    <section aria-label="Do this next" className="rev-hub-surface rev-home-next">
      {first
        ? <><div><p className="text-sm text-neutral-600">Do this next</p><h2 className="text-xl font-bold">{first.text}</h2>{first.detail && <p className="text-sm text-neutral-600">{first.detail}</p>}</div><a className="btn-primary" href={first.href}>{first.button}</a></>
        : <h2 className="text-xl font-bold">You’re up to date</h2>}
      {rest.length > 0 && <ul aria-label="Then">{rest.map(j => <li key={j.text}><span>{j.text}{j.detail && <span className="block text-sm text-neutral-600">{j.detail}</span>}</span><a className="rev-link" href={j.href}>{j.button}</a></li>)}</ul>}
    </section>

    <dl aria-label="Your numbers" className="rev-home-numbers">
      {data.results && <div><dt>New leads this month</dt><dd>{data.results.current.added}</dd></div>}
      {data.quotes && <div><dt>Quoted, waiting</dt><dd>£{priced.reduce((t, q) => t + Number(q.value), 0).toLocaleString('en-GB')}</dd>{priced.length < data.quotes.length && <dd className="text-xs text-neutral-600">{people(data.quotes.length - priced.length, 'quote has', 'quotes have')} no price</dd>}</div>}
      {data.results && <div><dt>Won this month</dt><dd>{data.results.current.won}</dd></div>}
    </dl>

    {(due.length > 0 || next.length > 0) && <div className="rev-home-lists">
      {due.length > 0 && <section aria-label="Follow up today" className="rev-hub-surface"><h2>Follow up today</h2><ul>{due.slice(0, 3).map(row)}</ul>{due.length > 3 && <a className="rev-link" href="#customers">See all {due.length}</a>}</section>}
      {next.length > 0 && <section aria-label="Coming up" className="rev-hub-surface"><h2>Coming up</h2><ul>{next.slice(0, 3).map(row)}</ul></section>}
    </div>}
  </>);
}

function Goal({ workspaceId, goal, won, onSaved }: { workspaceId: string; goal: HomeGoal | null; won: Lead[]; onSaved: () => void }) {
  const [editing, setEditing] = useState(false);
  const [target, setTarget] = useState(String(goal?.target ?? 1));
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState('');
  const done = goal ? wonSince(won, goal.startDate) : 0;
  const save = async (e: React.FormEvent) => {
    e.preventDefault(); setBusy(true); setMessage('');
    try { await saveGoal(workspaceId, Number(target), goal); setEditing(false); onSaved(); } catch { setMessage('Your goal could not be saved. Try again.'); }
    setBusy(false);
  };
  if (editing) return <form aria-label="Your goal" className="rev-hub-surface flex flex-wrap gap-3 items-end" onSubmit={e => void save(e)}>
    <label className="text-sm flex flex-col">New customers you want this month<input className="input-field" type="number" min={1} max={999} step={1} required value={target} onChange={e => setTarget(e.target.value)} /></label>
    <button type="submit" className="btn-primary" disabled={busy}>Save</button><button type="button" className="text-sm underline" onClick={() => setEditing(false)}>Cancel</button>
    {message && <p role="alert" className="text-sm text-red-700">{message}</p>}
  </form>;
  if (!goal) return <p className="text-sm"><button type="button" className="rev-link" onClick={() => setEditing(true)}>Set this month’s goal</button></p>;
  return <section aria-label="Your goal" className="rev-hub-surface flex flex-col gap-2">
    <div className="flex justify-between gap-3 items-baseline"><p className="font-semibold">Goal: {people(goal.target, 'new customer', 'new customers')} this month</p><button type="button" className="rev-link text-sm" onClick={() => { setTarget(String(goal.target)); setEditing(true); }}>Change</button></div>
    <div className="rev-campaign-bar" role="progressbar" aria-label="Goal progress" aria-valuemin={0} aria-valuemax={goal.target} aria-valuenow={Math.min(done, goal.target)}><span style={{ width: `${Math.min(100, (done / Math.max(1, goal.target)) * 100)}%` }} /></div>
    <p className="text-sm text-neutral-600">{done >= goal.target ? `${done} won. Goal reached.` : `${done} won, ${goal.target - done} to go.`}</p>
  </section>;
}
