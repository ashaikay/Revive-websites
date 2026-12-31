import React, { useEffect, useRef, useState } from 'react';
import { loadTimeline, timelineText, type TimelineEvent } from '@/services/leadFinder';
import {
  aiReady, approveSales, draftProposal, importLeads, IMPORT_LABEL, loadSales, moveSales, PAGE, readLeads, SALES_GROUPS, SALES_LABEL, SalesRefused, saveContact, saveSales, writeWithAi,
  type AiHelp, type ImportResult, type SalesLead, type SalesPage, type SalesStage,
} from '@/services/sales';
import { companiesHouse, loadAuto, sendWhen, sendSales, stopAuto, type SalesAuto } from '@/services/salesAuto';
import { SalesAutoPanel } from '@/components/SalesAutoPanel';

const INPUT = 'rounded-lg border border-neutral-300 bg-white px-3 py-2';
const PACKAGES = ['Starter website', 'Business Automation', 'Lead Starter', 'Lead Pro', 'Bookings', 'CRM', 'Email Automation', 'Complete Suite'];
const TEXT = ['contactPerson', 'email', 'phone', 'website', 'industry', 'location', 'companyNumber', 'corporateStatus', 'websiteStatus', 'phoneStatus', 'observation', 'improvement', 'package', 'value', 'assignedTo', 'sourceUrl', 'researchDate', 'followUpOn', 'emailSubject', 'emailBody'] as const;
type Field = typeof TEXT[number];
type Form = Record<Field, string> & { onHold: boolean };
const CONTACT: Field[] = ['contactPerson', 'email', 'phone', 'website'];
const formOf = (l: SalesLead): Form => ({ ...Object.fromEntries(TEXT.map(k => [k, l[k] === null || l[k] === undefined ? '' : String(l[k])])) as Record<Field, string>, onHold: l.onHold });
const when = (iso: string) => new Date(iso).toLocaleString('en-GB', { day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit', timeZone: 'Europe/London' });
const tel = (p: string) => `tel:${p.replace(/[^+0-9]/g, '')}`;
const tone = (s: SalesStage) => s === 'customer_won' || s === 'approved_for_outreach' || s === 'deposit_received' ? 'bg-emerald-50 text-emerald-900'
  : s === 'do_not_contact' || s === 'customer_lost' ? 'bg-red-50 text-red-800' : s === 'verification_required' || s === 'awaiting_approval' ? 'bg-amber-50 text-amber-900' : 'bg-indigo-50 text-indigo-900';

/** What the owner still has to do before the server will accept an approval. The server checks it all again. */
const missing = (f: Form): string[] => [
  f.corporateStatus !== 'company' && 'check it is a limited company', f.websiteStatus === 'not_checked' && 'check their website', !f.email.trim() && 'add an email address',
  (!f.emailSubject.trim() || !f.emailBody.trim()) && 'write the email', f.onHold && 'take them off hold',
].filter((x): x is string => Boolean(x));

/** The sales pipeline: find a lead, check it, write the email, get the owner's yes. With autopilot, REV does those steps itself and nobody approves each email. */
export function SalesPipeline({ workspaceId, first, onChanged }: { workspaceId: string; first: SalesPage; onChanged: () => void }) {
  const [page, setPage] = useState<SalesPage>(first);
  const [filter, setFilter] = useState({ stage: '', industry: '', search: '', offset: 0 });
  const [typed, setTyped] = useState('');
  const [open, setOpen] = useState<{ lead: SalesLead; form: Form } | null>(null);
  const [history, setHistory] = useState<TimelineEvent[] | null | 'failed'>(null);
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState('');
  const [importing, setImporting] = useState(false);
  const asked = useRef(0);
  const [auto, setAutoState] = useState<SalesAuto | null>(null);
  const reloadAuto = async () => { setAutoState(await loadAuto(workspaceId)); };
  useEffect(() => { void reloadAuto(); }, [workspaceId]);

  const refresh = async (f = filter): Promise<SalesPage | null> => {
    const n = ++asked.current;
    const p = await loadSales(workspaceId, f);
    if (p && n === asked.current) setPage(p);
    return p;
  };
  const show = (f: Partial<typeof filter>) => {
    const next = { ...filter, offset: 0, ...f };
    setFilter(next); setMessage('');
    refresh(next).catch(() => setMessage('The list could not be loaded. Try again.'));
  };
  // Autopilot's OPEN: go straight to this lead's details, below the lists, instead of only filtering a list the person can't see.
  const detailsAt = useRef<HTMLElement | null>(null);
  const jump = useRef(false);
  useEffect(() => {
    if (!jump.current || !open) return;
    jump.current = false; detailsAt.current?.scrollIntoView?.({ block: 'start' }); detailsAt.current?.focus({ preventScroll: true });
  }, [open]);
  const openLead = async (opportunityId: string, business: string) => {
    const next = { stage: '', industry: '', search: business, offset: 0 };
    setFilter(next); setTyped(business); setMessage(''); setHistory(null);
    try {
      const lead = (await refresh(next))?.leads.find(l => l.opportunityId === opportunityId);
      if (!lead) { setMessage(`${business} couldn’t be found. Try searching for them below.`); return; }
      jump.current = true; setOpen({ lead, form: formOf(lead) });
    } catch { setMessage(`${business} couldn’t be opened. Try again.`); }
  };
  useEffect(() => {
    if (typed === filter.search) return;
    const t = setTimeout(() => show({ search: typed }), 300);
    return () => clearTimeout(t);
  }, [typed]);

  const id = open?.lead.opportunityId;
  const [ai, setAi] = useState(false);
  const [brief, setBrief] = useState<{ id: string; help: AiHelp } | null>(null);
  const [writing, setWriting] = useState(false);
  useEffect(() => { let on = true; setAi(false); setBrief(null); void aiReady(workspaceId).then(v => { if (on) setAi(v); }); return () => { on = false; }; }, [workspaceId]);
  // Fills the boxes for this lead only. If another lead has been opened since, its boxes are left alone.
  const askAi = async (lead: SalesLead) => {
    setWriting(true); setMessage('');
    try {
      const help = await writeWithAi(workspaceId, lead.opportunityId);
      setBrief({ id: lead.opportunityId, help });
      setOpen(o => o?.lead.opportunityId === lead.opportunityId ? { ...o, form: { ...o.form, observation: help.observation, improvement: help.improvement, emailSubject: help.subject, emailBody: help.body } } : o);
      setMessage(help.websiteRead ? 'AI draft ready. Check every fact, then save it.' : 'AI draft ready, but their website couldn’t be read. Check every fact, then save it.');
    } catch (e) { setMessage(e instanceof SalesRefused ? e.message : 'The AI draft didn’t work. Try again.'); }
    setWriting(false);
  };
  const toggle = (lead: SalesLead) => { setHistory(null); setMessage(''); setOpen(id === lead.opportunityId ? null : { lead, form: formOf(lead) }); };
  const run = async (work: () => Promise<string>) => {
    setBusy(true); setMessage(''); setHistory(null);
    let said: string;
    try { said = await work(); } catch (e) { said = e instanceof SalesRefused ? e.message : 'That could not be saved. Try again.'; }
    try {
      const [p] = await Promise.all([refresh(), reloadAuto()]);
      if (id) {
        // It may have left the current filter, so keep it open from an unfiltered look.
        const now = p?.leads.find(l => l.opportunityId === id) ?? (await loadSales(workspaceId, { search: open!.lead.business }))?.leads.find(l => l.opportunityId === id);
        if (now) setOpen(o => o && { lead: now, form: said.startsWith('Saved') || !changed(o) ? formOf(now) : o.form });
      }
      onChanged();
    } catch { /* the message below still says what happened */ }
    setMessage(said); setBusy(false);
  };
  const changed = (o: { lead: SalesLead; form: Form }) => { const was = formOf(o.lead); return TEXT.some(k => was[k] !== o.form[k]) || was.onHold !== o.form.onHold; };
  /** Saves what changed and returns the version that now holds it. */
  const save = async (): Promise<number> => {
    if (!open) return 0;
    const { lead, form } = open; const was = formOf(lead);
    if (CONTACT.some(k => form[k] !== was[k])) await saveContact(workspaceId, lead, { contactPerson: form.contactPerson, email: form.email, phone: form.phone, website: form.website });
    const details: Record<string, unknown> = {};
    for (const k of TEXT) if (!CONTACT.includes(k) && form[k] !== was[k]) details[k] = form[k];
    if (form.onHold !== was.onHold) details.onHold = form.onHold;
    return Object.keys(details).length ? (await saveSales(workspaceId, lead, details)).version : lead.version;
  };
  // Approving saves first, so the owner approves exactly what is on screen.
  const approve = (lead: SalesLead, form: Form) => {
    const todo = missing(form);
    if (todo.length) { setMessage(`Before you can approve: ${todo.join(', ')}.`); return; }
    void run(async () => { const version = await save(); await approveSales(workspaceId, { ...lead, version }, true); return 'Saved and approved. Nothing has been sent.'; });
  };
  const set = (k: Field, v: string) => setOpen(o => o && { ...o, form: { ...o.form, [k]: v } });
  const send = (lead: SalesLead, form: Form) => {
    const todo = missing(form);
    if (todo.length) { setMessage(`Before it can go: ${todo.join(', ')}.`); return; }
    void run(async () => { const version = await save(); const r = await sendSales(workspaceId, { ...lead, version }); return `Saved. It goes ${sendWhen(r.sendAt)}.`; });
  };
  const box = (k: Field, label: string, props: React.InputHTMLAttributes<HTMLInputElement> = {}) => open && (
    <label className="text-sm flex flex-col">{label}<input className={INPUT} value={open.form[k]} onChange={e => set(k, e.target.value)} {...props} /></label>);
  const pick = (k: Field, label: string, options: [string, string][]) => open && (
    <label className="text-sm flex flex-col">{label}<select className={INPUT} value={open.form[k]} onChange={e => set(k, e.target.value)}>{options.map(([v, t]) => <option key={v} value={v}>{t}</option>)}</select></label>);
  const copy = async (text: string) => { try { await navigator.clipboard.writeText(text); setMessage('Email copied.'); } catch { setMessage('Select the email and copy it.'); } };

  // With autopilot there is nothing to approve: it is going, it has gone, or one press sends it.
  const sendBox = (lead: SalesLead, form: Form, dirty: boolean, closed: boolean) => {
    const mine = auto?.leads.find(l => l.opportunityId === lead.opportunityId);
    const early = ['new_lead', 'verification_required', 'qualified', 'proposal_drafted', 'awaiting_approval', 'approved_for_outreach'].includes(lead.stage);
    return (
      <section aria-label="Send" className="rounded-xl bg-neutral-50 border border-neutral-200 p-4 flex flex-col gap-3">
        <h3 className="font-semibold">4. Send</h3>
        {mine?.status === 'scheduled' ? <>
          <p className="text-sm">Goes {sendWhen(mine.at)}. Changing the email stops it, so you can send the new one.</p>
          <button type="button" className="btn-primary text-sm self-start" disabled={busy} onClick={() => void run(async () => (await stopAuto(workspaceId, lead.opportunityId)).alreadySent ? 'The first email had already gone. No more will be sent.' : 'Stopped. They won’t be emailed.')}>STOP THIS EMAIL</button>
        </> : closed || !early ? <p className="text-sm">{closed ? 'They’re on your do-not-contact list.' : 'You’re already in touch. Reply from the Inbox.'}</p> : <>
          <p className="text-sm">{auto?.mode === 'on' && lead.needsApproval && !mine ? 'Autopilot will check this one and write to them. Or finish it yourself and send it.' : 'REV sends it the next working day.'}</p>
          {page.canApprove ? <>
            {missing(form).length > 0 && <div className="text-sm"><p>Still to do:</p><ul className="list-disc pl-5">{missing(form).map(m => <li key={m}>{m[0].toUpperCase() + m.slice(1)}</li>)}</ul></div>}
            <button type="button" className="btn-primary text-sm self-start" disabled={busy} onClick={() => send(lead, form)}>{dirty ? 'SAVE AND SEND NEXT WORKING DAY' : 'SEND NEXT WORKING DAY'}</button>
          </> : <p className="text-sm">Only the owner can send it.</p>}
        </>}
      </section>);
  };

  const details = (lead: SalesLead, form: Form) => {
    const dirty = changed({ lead, form }); const closed = lead.stage === 'do_not_contact';
    return (
      <div className="border-t border-neutral-200 pt-4 flex flex-col gap-5">
        <div className="flex flex-wrap gap-3 items-end">
          <label className="text-sm flex flex-col">Stage
            <select className={INPUT} value={lead.stage} disabled={busy || dirty || closed} onChange={e => {
              const to = e.target.value as SalesStage;
              void run(async () => { await moveSales(workspaceId, lead.opportunityId, to); return to === 'do_not_contact' ? 'On your do-not-contact list. Emails have stopped.' : `Moved to ${SALES_LABEL[to]}.`; });
            }}>
              {SALES_GROUPS.map(([g, stages]) => <optgroup key={g} label={g}>{stages.map(v => <option key={v} value={v} disabled={v === 'approved_for_outreach' && lead.stage !== v}>{SALES_LABEL[v]}</option>)}</optgroup>)}
            </select></label>
          {dirty && <span className="text-sm text-neutral-600">Save your changes first.</span>}
          {closed && <span className="text-sm text-neutral-600">To undo this, use the Do not contact tab.</span>}
        </div>
        {lead.note && !lead.approved && <p className="text-sm text-neutral-700 break-words">{lead.note}</p>}
        <form className="flex flex-col gap-5" aria-label={`Details for ${lead.business}`} onSubmit={e => { e.preventDefault(); void run(async () => { await save(); return 'Saved.'; }); }}>
          <fieldset className="grid sm:grid-cols-2 gap-3"><legend className="font-semibold mb-2">1. Check them</legend>
            {pick('corporateStatus', 'Limited company?', [['not_checked', 'Not checked'], ['company', 'Yes, on Companies House'], ['not_company', 'No, sole trader or partnership']])}
            {box('companyNumber', 'Company number', { maxLength: 8 })}
            <p className="text-sm sm:col-span-2 text-neutral-700">REV doesn’t check this answer: it records yours. <a className="underline" target="_blank" rel="noreferrer noopener" href={companiesHouse(lead.business)}>Look them up on Companies House</a>, then choose Yes only if the name and address match.</p>
            {pick('websiteStatus', 'Website', [['not_checked', 'Not checked'], ['works', 'Works well'], ['needs_work', 'Needs work'], ['not_found', 'No website']])}
            {pick('phoneStatus', 'TPS and CTPS (before calling)', [['not_checked', 'Not checked'], ['clear', 'Not listed, fine to call'], ['listed', 'Listed, do not call']])}
            {box('phone', 'Phone', { type: 'tel', maxLength: 20 })}{box('email', 'Email', { type: 'email', maxLength: 254 })}
            {box('website', 'Website address', { maxLength: 300 })}{box('contactPerson', 'Contact person', { maxLength: 120 })}
            <p className="text-sm sm:col-span-2 text-neutral-700">Email rule: {form.corporateStatus === 'company' ? 'you may email a limited company, with a way to opt out.' : form.corporateStatus === 'not_company' ? 'sole traders and partnerships must agree first.' : 'check the company first.'}</p>
            <label className="text-sm flex gap-2 items-center sm:col-span-2"><input type="checkbox" checked={form.onHold} onChange={e => setOpen(o => o && { ...o, form: { ...o.form, onHold: e.target.checked } })} />On hold: don’t email them</label>
          </fieldset>
          <fieldset className="grid sm:grid-cols-2 gap-3"><legend className="font-semibold mb-2">2. Plan the offer</legend>
            {box('industry', 'Industry', { maxLength: 80 })}{box('location', 'Location', { maxLength: 120 })}
            {box('package', 'Recommended package', { maxLength: 80, list: 'rev-sales-packages' })}{box('value', 'Possible value (£)', { inputMode: 'decimal' })}
            {box('assignedTo', 'Assigned to', { maxLength: 80 })}{box('followUpOn', 'Follow up on', { type: 'date' })}
            {box('sourceUrl', 'Where it was found (link)', { maxLength: 500 })}{box('researchDate', 'Research date', { type: 'date' })}
            <datalist id="rev-sales-packages">{PACKAGES.map(p => <option key={p} value={p} />)}</datalist>
          </fieldset>
          <fieldset className="flex flex-col gap-3"><legend className="font-semibold mb-2">3. Write the email</legend>
            {ai && !closed && <div className="flex flex-col gap-1">
              <button type="button" className="btn-secondary text-sm self-start" disabled={busy || writing} onClick={() => void askAi(lead)}>{writing ? 'READING THEIR WEBSITE…' : form.emailBody ? 'WRITE AGAIN WITH AI' : 'WRITE WITH AI'}</button>
              <p className="text-sm text-neutral-700">Reads their website, then writes a call brief and an email. {form.emailBody ? 'It replaces the email below. ' : ''}Nothing is saved or sent until you do it.</p>
            </div>}
            {brief?.id === lead.opportunityId && <section aria-label="Call brief" className="rounded-xl bg-indigo-50 p-4 text-sm"><h4 className="font-semibold">Before you ring</h4>
              <ul className="list-disc pl-5">{brief.help.callBrief.map((b, i) => <li key={i}>{b}</li>)}</ul></section>}
            {box('observation', 'I came across them and noticed… (something you checked)', { maxLength: 500, placeholder: 'Example: your website has no way to book online' })}
            {box('improvement', 'We could help by introducing…', { maxLength: 500, placeholder: 'Example: a simple online booking form' })}
            <button type="button" className="btn-secondary text-sm self-start" disabled={!form.observation.trim() || !form.improvement.trim()}
              onClick={() => { const d = draftProposal(lead.business, form.observation, form.improvement); setOpen(o => o && { ...o, form: { ...o.form, emailSubject: d.subject, emailBody: d.body } }); }}>
              {form.emailBody ? 'WRITE IT AGAIN' : 'WRITE THE DRAFT'}</button>
            {(!form.observation.trim() || !form.improvement.trim()) && !form.emailBody && <p className="text-sm text-neutral-700">Fill in both boxes to write the draft. The grey text is only an example.</p>}
            {(form.emailBody || form.emailSubject) && <>
              {box('emailSubject', 'Subject', { maxLength: 150 })}
              <label className="text-sm flex flex-col">Email<textarea className={INPUT} rows={14} maxLength={5000} value={form.emailBody} onChange={e => set('emailBody', e.target.value)} /></label>
            </>}
          </fieldset>
          <button type="submit" className="btn-primary self-start" disabled={busy || !dirty}>{busy ? 'SAVING…' : 'SAVE'}</button>
        </form>

        {auto?.sendingReady ? sendBox(lead, form, dirty, closed) :
        <section aria-label="Approval" className="rounded-xl bg-neutral-50 border border-neutral-200 p-4 flex flex-col gap-3">
          <h3 className="font-semibold">4. Approve</h3>
          <p className="text-sm">{lead.approved ? `Approved${lead.approvedAt ? ` ${when(lead.approvedAt)}` : ''}. REV hasn’t sent anything.` : 'Not approved. REV won’t email them.'}</p>
          {!lead.approved && !closed && page.canApprove && missing(form).length > 0 && <div className="text-sm"><p>Still to do:</p><ul className="list-disc pl-5">{missing(form).map(m => <li key={m}>{m[0].toUpperCase() + m.slice(1)}</li>)}</ul></div>}
          <div className="flex flex-wrap gap-2">
            {!lead.approved && lead.stage !== 'awaiting_approval' && !closed && !page.canApprove && <button type="button" className="btn-secondary text-sm" disabled={busy || dirty || !lead.emailBody}
              onClick={() => void run(async () => { await moveSales(workspaceId, lead.opportunityId, 'awaiting_approval'); return 'Sent to the owner to approve.'; })}>ASK FOR APPROVAL</button>}
            {!lead.approved && !closed && page.canApprove && <button type="button" className="btn-primary text-sm" disabled={busy}
              onClick={() => approve(lead, form)}>{dirty ? 'SAVE AND APPROVE' : 'APPROVE THIS EMAIL'}</button>}
            {lead.approved && lead.email && lead.emailBody && !dirty && <>
              <a className="btn-primary text-sm" href={`mailto:${encodeURIComponent(lead.email).replace('%40', '@')}?subject=${encodeURIComponent(lead.emailSubject ?? '')}&body=${encodeURIComponent(lead.emailBody.replace(/\n/g, '\r\n'))}`}>OPEN IN YOUR EMAIL</a>
              <button type="button" className="btn-secondary text-sm" onClick={() => void copy(`${lead.emailSubject ?? ''}\n\n${lead.emailBody}`)}>COPY</button>
              {lead.stage === 'approved_for_outreach' && <button type="button" className="btn-secondary text-sm" disabled={busy}
                onClick={() => void run(async () => { await moveSales(workspaceId, lead.opportunityId, 'contacted'); return 'Moved to Contacted.'; })}>I’VE SENT IT</button>}
              {page.canApprove && <button type="button" className="text-sm underline" disabled={busy} onClick={() => void run(async () => { await approveSales(workspaceId, lead, false); return 'Approval taken back. Emails have stopped.'; })}>Take back approval</button>}
            </>}
          </div>
        </section>}

        {lead.researchReport && <details><summary className="text-sm font-semibold cursor-pointer">Research report</summary><p className="text-sm whitespace-pre-wrap break-words mt-2">{lead.researchReport}</p></details>}
        <div>
          <button type="button" className="text-sm underline" aria-expanded={history !== null} onClick={() => { if (history) { setHistory(null); return; } setHistory([]); loadTimeline(workspaceId, lead.opportunityId).then(setHistory, () => setHistory('failed')); }}>{history ? 'Hide history' : 'History'}</button>
          {history === 'failed' && <p className="text-sm">History could not be loaded. Try again.</p>}
          {Array.isArray(history) && <ol aria-label="Lead history" className="text-sm border-l-2 border-indigo-100 pl-3 mt-2 flex flex-col gap-1">{history.map((e, i) => <li key={i}><span className="text-neutral-500">{when(e.at)}</span> · {timelineText(e)}{e.by ? <span className="text-neutral-500"> ({e.by})</span> : null}</li>)}</ol>}
        </div>
      </div>);
  };

  const all = Object.values(page.stages).reduce((a, b) => a + (b ?? 0), 0);
  return (
    <section aria-label="Sales" className="flex flex-col gap-4">
      {auto && <SalesAutoPanel workspaceId={workspaceId} auto={auto} onChanged={async () => { await Promise.all([reloadAuto(), refresh()]); onChanged(); }}
        onOpen={(opportunityId, business) => void openLead(opportunityId, business)} />}
      <div className="rev-hub-surface flex flex-wrap gap-3 items-end">
        <label className="text-sm flex flex-col grow">Search<input className={INPUT} type="search" maxLength={100} placeholder="Name, email, phone or town" value={typed} onChange={e => setTyped(e.target.value)} /></label>
        <label className="text-sm flex flex-col">Stage<select className={INPUT} value={filter.stage} onChange={e => show({ stage: e.target.value })}>
          <option value="">All stages ({all})</option>{SALES_GROUPS.map(([g, stages]) => <optgroup key={g} label={g}>{stages.map(v => <option key={v} value={v}>{SALES_LABEL[v]} ({page.stages[v] ?? 0})</option>)}</optgroup>)}</select></label>
        <label className="text-sm flex flex-col">Industry<select className={INPUT} value={filter.industry} onChange={e => show({ industry: e.target.value })}>
          <option value="">All industries</option>{page.industries.map(i => <option key={i} value={i}>{i}</option>)}</select></label>
        <button type="button" className="btn-secondary" aria-expanded={importing} onClick={() => setImporting(x => !x)}>{importing ? 'CLOSE IMPORT' : 'IMPORT LEADS'}</button>
      </div>
      {importing && <ImportPanel workspaceId={workspaceId} onDone={() => { void refresh().catch(() => undefined); onChanged(); }} />}
      {message && !open && <p role="status" className="text-sm font-medium">{message}</p>}
      <p className="text-sm text-neutral-600">{page.total} lead{page.total === 1 ? '' : 's'}</p>
      {page.leads.map(l => { const isOpen = id === l.opportunityId; return (
        <article key={l.opportunityId} ref={isOpen ? detailsAt : undefined} tabIndex={-1} className="rev-hub-surface flex flex-col gap-3 scroll-mt-4">
          <div className="flex flex-wrap gap-3 items-start justify-between">
            <div className="min-w-0">
              <h2 className="font-semibold text-neutral-900">{l.business} <span className={`ml-1 text-xs rounded px-2 py-0.5 font-normal ${tone(l.stage)}`}>{SALES_LABEL[l.stage]}</span>
                {l.onHold && <span className="ml-1 text-xs rounded px-2 py-0.5 font-normal bg-red-50 text-red-800">On hold</span>}</h2>
              <p className="text-sm text-neutral-600">{[l.industry, l.location, l.contactPerson, l.package, l.value !== null && `£${Number(l.value).toLocaleString('en-GB')}`].filter(Boolean).join(' · ')}</p>
              <p className="text-sm flex flex-wrap gap-x-3">
                {l.phone && (l.phoneStatus === 'listed' || l.stage === 'do_not_contact' ? <span>{l.phone} (do not call)</span> : <span><a className="underline" href={tel(l.phone)}>{l.phone}</a>{l.phoneStatus === 'not_checked' ? ' (check TPS first)' : ''}</span>)}
                {l.email && <span className="break-all">{l.email}</span>}
                {l.website && /^https?:\/\//i.test(l.website) && <a className="underline" href={l.website} target="_blank" rel="noreferrer noopener">Website</a>}
                {l.sourceUrl && /^https?:\/\//i.test(l.sourceUrl) && <a className="underline" href={l.sourceUrl} target="_blank" rel="noreferrer noopener">Source</a>}
              </p>
            </div>
            <button type="button" className="btn-secondary text-sm" aria-expanded={isOpen} aria-label={`${isOpen ? 'Close' : 'Open'} ${l.business}`} onClick={() => toggle(l)}>{isOpen ? 'CLOSE' : 'OPEN'}</button>
          </div>
          {isOpen && open && details(open.lead, open.form)}
          {isOpen && message && <p role="status" className="text-sm font-medium text-indigo-900">{message}</p>}
        </article>); })}
      {open && !page.leads.some(l => l.opportunityId === id) && <article className="rev-hub-surface flex flex-col gap-3">
        <div className="flex justify-between gap-3"><h2 className="font-semibold">{open.lead.business} <span className={`ml-1 text-xs rounded px-2 py-0.5 font-normal ${tone(open.lead.stage)}`}>{SALES_LABEL[open.lead.stage]}</span></h2>
          <button type="button" className="btn-secondary text-sm" aria-label={`Close ${open.lead.business}`} onClick={() => toggle(open.lead)}>CLOSE</button></div>
        {details(open.lead, open.form)}{message && <p role="status" className="text-sm font-medium text-indigo-900">{message}</p>}</article>}
      {page.leads.length === 0 && <div className="rev-hub-surface text-center text-neutral-600">No leads match.</div>}
      {page.total > PAGE && <div className="flex gap-3 items-center">
        <button type="button" className="btn-secondary text-sm" disabled={filter.offset === 0} onClick={() => show({ offset: Math.max(0, filter.offset - PAGE) })}>PREVIOUS</button>
        <span className="text-sm">{filter.offset + 1} to {Math.min(filter.offset + PAGE, page.total)} of {page.total}</span>
        <button type="button" className="btn-secondary text-sm" disabled={filter.offset + PAGE >= page.total} onClick={() => show({ offset: filter.offset + PAGE })}>NEXT</button></div>}
    </section>
  );
}

function ImportPanel({ workspaceId, onDone }: { workspaceId: string; onDone: () => void }) {
  const [text, setText] = useState('');
  const [result, setResult] = useState<ImportResult | null>(null);
  const [message, setMessage] = useState('');
  const [busy, setBusy] = useState(false);
  const batch = useRef('');
  const change = (t: string) => { setText(t); setResult(null); setMessage(''); batch.current = ''; };
  const go = async (preview: boolean) => {
    setBusy(true); setMessage('');
    try {
      batch.current ||= `app-${crypto.randomUUID()}`;
      const r = await importLeads(workspaceId, batch.current, readLeads(text), preview);
      setResult(r);
      if (!preview) { setMessage(`${r.added} added. Each one needs checking before any email.`); onDone(); }
    } catch (e) { setResult(null); setMessage(e instanceof SalesRefused ? e.message : 'Nothing was added. Try again.'); }
    finally { setBusy(false); }
  };
  return (
    <section aria-label="Import leads" className="rev-hub-surface flex flex-col gap-3">
      <h2 className="font-semibold">Import leads</h2>
      <p className="text-sm text-neutral-700">Paste the list ChatGPT gives you, or choose a CSV or JSON file. You’ll see a preview first, and nothing is emailed.</p>
      <input type="file" aria-label="Choose a file" accept=".csv,.json,.txt,text/csv,application/json" onChange={e => { const f = e.target.files?.[0]; if (!f) return; if (f.size > 1_000_000) { setMessage('That file is too big.'); return; } void f.text().then(change); }} />
      <label className="text-sm flex flex-col">Or paste it here<textarea className={INPUT} rows={6} value={text} onChange={e => change(e.target.value)} /></label>
      {result && <div className="overflow-x-auto"><table className="text-sm w-full"><thead><tr className="text-left"><th className="pr-3">Business</th><th className="pr-3">Result</th><th>Why</th></tr></thead>
        <tbody>{result.rows.map(r => <tr key={r.row} className="border-t border-neutral-200"><td className="pr-3 py-1">{r.businessName ?? `Row ${r.row}`}</td><td className="pr-3">{IMPORT_LABEL[r.result]}</td><td>{r.reason ?? ''}</td></tr>)}</tbody></table></div>}
      {message && <p role="status" className="text-sm font-medium">{message}</p>}
      <div className="flex gap-2">
        <button type="button" className={result?.preview ? 'btn-secondary' : 'btn-primary'} disabled={busy || !text.trim()} onClick={() => void go(true)}>{busy ? 'CHECKING…' : 'PREVIEW'}</button>
        {result?.preview && result.wouldAdd > 0 && <button type="button" className="btn-primary" disabled={busy} onClick={() => void go(false)}>ADD {result.wouldAdd} LEAD{result.wouldAdd === 1 ? '' : 'S'}</button>}
      </div>
    </section>
  );
}
