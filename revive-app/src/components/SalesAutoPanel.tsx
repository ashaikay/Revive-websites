import { useState } from 'react';
import { SalesRefused } from '@/services/sales';
import { approveAuto, recheckAuto, sendDay, setAuto, stopAuto, whyText, type AutoLead, type AutoMode, type SalesAuto } from '@/services/salesAuto';

const MODES: [AutoMode, string, string][] = [
  ['off', 'Off', 'Nothing is checked or sent.'],
  ['practice', 'Practice', 'REV checks and writes. Nothing can be sent.'],
  ['on', 'On', 'REV checks and writes. You approve each email before it goes.'],
];

/** Checks and writes to new leads by itself. A person approves each email before it is scheduled. */
export function SalesAutoPanel({ workspaceId, auto, onChanged, onOpen }: { workspaceId: string; auto: SalesAuto; onChanged: () => Promise<void>; onOpen: (business: string) => void }) {
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState('');
  const [editing, setEditing] = useState(false);
  const [daily, setDaily] = useState(String(auto.dailyNew));
  const [closing, setClosing] = useState(auto.closing ?? '');
  const [reading, setReading] = useState<string | null>(null);
  const run = async (work: () => Promise<string>) => {
    setBusy(true); setMessage('');
    let said: string;
    try { said = await work(); } catch (e) { said = e instanceof SalesRefused ? e.message : 'That didn’t work. Try again.'; }
    await onChanged().catch(() => undefined);
    setMessage(said); setBusy(false);
  };
  const change = (mode: AutoMode) => void run(async () => {
    const r = await setAuto(workspaceId, auto, mode, auto.dailyNew, auto.closing ?? '');
    return mode === 'on' ? 'Autopilot is on.' : mode === 'practice' ? 'Practice is on. Nothing will be sent.' : `Autopilot is off.${r.stopped ? ` ${r.stopped} email${r.stopped === 1 ? '' : 's'} stopped.` : ''}`;
  });
  const of = (s: AutoLead['status']) => auto.leads.filter(l => l.status === s);
  const row = (l: AutoLead) => (
    <li key={l.opportunityId} className="border-t border-neutral-200 py-3 flex flex-col gap-2">
      <div className="flex flex-wrap gap-2 items-center justify-between">
        <div className="min-w-0"><p className="font-medium break-words">{l.business}</p>
          <p className="text-sm text-neutral-600 break-all">{l.status === 'needs_you' ? whyText(l.reason) : l.status === 'awaiting' ? `To ${l.email}` : l.status === 'scheduled' ? `Goes ${sendDay(l.at)} to ${l.email}` : l.status === 'sent' ? `Sent ${sendDay(l.at)}` : l.status === 'practice' ? `Would go to ${l.email}` : 'Stopped. It won’t be sent.'}</p></div>
        <div className="flex flex-wrap gap-2">
          {l.body && l.status !== 'needs_you' && <button type="button" className="btn-secondary text-sm" aria-expanded={reading === l.opportunityId} aria-label={`Read the email to ${l.business}`} onClick={() => setReading(reading === l.opportunityId ? null : l.opportunityId)}>READ</button>}
          {l.status === 'scheduled' && <button type="button" className="btn-primary text-sm" aria-label={`Stop the email to ${l.business}`} disabled={busy}
            onClick={() => void run(async () => (await stopAuto(workspaceId, l.opportunityId)).alreadySent ? 'The first email had already gone. No more will be sent.' : `Stopped. ${l.business} won’t be emailed.`)}>STOP</button>}
          {l.status === 'awaiting' && <button type="button" className="btn-secondary text-sm" aria-label={`Don’t send to ${l.business}`} disabled={busy} onClick={() => void run(async () => { await stopAuto(workspaceId, l.opportunityId); return `${l.business} won’t be emailed.`; })}>DON’T SEND</button>}
          {(l.status === 'needs_you' || l.status === 'stopped' || l.status === 'awaiting') && <button type="button" className="btn-secondary text-sm" aria-label={`Open ${l.business} from autopilot`} onClick={() => onOpen(l.business)}>OPEN</button>}
          {l.status === 'needs_you' && l.reason !== 'in_touch' && l.reason !== 'own_draft' && <button type="button" className="text-sm underline" aria-label={`Check ${l.business} again`} disabled={busy} onClick={() => void run(async () => { await recheckAuto(workspaceId, l.opportunityId); return `${l.business} will be checked again.`; })}>Check again</button>}
        </div>
      </div>
      {reading === l.opportunityId && <div className="rounded-lg bg-neutral-50 border border-neutral-200 p-3 text-sm"><p className="font-semibold">{l.subject}</p><p className="whitespace-pre-wrap break-words mt-2">{l.body}</p>
        {(l.later ?? []).map(f => <div key={f.days} className="border-t border-neutral-200 mt-3 pt-3"><p className="text-neutral-600">{f.days} days later, if they haven’t replied</p><p className="font-semibold">{f.subject}</p><p className="whitespace-pre-wrap break-words mt-2">{f.body}</p></div>)}
        {l.status === 'awaiting' && auto.canChange && <button type="button" className="btn-primary text-sm mt-3" aria-label={`Approve the email to ${l.business}`} disabled={busy}
          onClick={() => void run(async () => `Approved. It goes to ${l.business} ${sendDay((await approveAuto(workspaceId, l)).sendAt)}.`)}>APPROVE</button>}</div>}
    </li>);
  const list = (title: string, s: AutoLead['status'], open: boolean) => of(s).length > 0 && (
    <details open={open}><summary className="font-semibold cursor-pointer">{title} ({of(s).length})</summary><ul aria-label={title}>{of(s).map(row)}</ul></details>);
  return (
    <section aria-label="Autopilot" className="rev-hub-surface flex flex-col gap-4">
      <div><h2 className="font-semibold text-lg">Autopilot</h2>
        <p className="text-sm text-neutral-700">REV checks each new lead and writes the email. Nothing goes until you read it and press Approve.</p></div>
      {auto.pausedReason && <p role="alert" className="text-sm rounded-lg bg-red-50 text-red-900 p-3">{auto.pausedReason === 'bounces' ? 'REV turned this off: 3 email addresses didn’t exist.' : 'REV turned this off: 5 companies said no thanks in a week.'} Check the leads and the wording before you turn it on again.</p>}
      {!auto.sendingReady && <p className="text-sm rounded-lg bg-amber-50 text-amber-900 p-3">Connect your mailbox and turn on sending in Follow-up emails first.</p>}
      <fieldset disabled={busy || !auto.canChange || !auto.sendingReady} className="grid sm:grid-cols-3 gap-2"><legend className="sr-only">Autopilot mode</legend>
        {MODES.map(([v, t, d]) => <label key={v} className={`rounded-lg border p-3 text-sm flex gap-2 cursor-pointer ${auto.mode === v ? 'border-indigo-600 bg-indigo-50' : 'border-neutral-300'}`}>
          <input type="radio" name="rev-autopilot" checked={auto.mode === v} onChange={() => change(v)} /><span><b className="block">{t}</b>{d}</span></label>)}
      </fieldset>
      {!auto.canChange && <p className="text-sm text-neutral-600">Only the owner can change this.</p>}
      {message && <p role="status" className="text-sm font-medium">{message}</p>}
      <p className="text-sm text-neutral-700">{auto.waiting} leads to check. Up to {auto.dailyNew} new each working day{auto.followUps ? `, then ${auto.followUps} follow-up${auto.followUps === 1 ? '' : 's'}` : ''}. Emails stop if they reply or say no.</p>
      {list('Waiting for your OK', 'awaiting', true)}{list('Going out next', 'scheduled', true)}{list('Practice emails', 'practice', true)}{list('Needs you', 'needs_you', false)}{list('Stopped', 'stopped', false)}{list('Sent', 'sent', false)}
      {auto.canChange && <button type="button" className="text-sm underline self-start" aria-expanded={editing} onClick={() => { setDaily(String(auto.dailyNew)); setClosing(auto.closing ?? ''); setEditing(!editing); }}>{editing ? 'Close settings' : 'Settings'}</button>}
      {editing && <form className="flex flex-col gap-3" onSubmit={e => { e.preventDefault(); void run(async () => { await setAuto(workspaceId, auto, auto.mode, Number(daily), closing); setEditing(false); return 'Saved. New emails will use this.'; }); }}>
        <label className="text-sm flex flex-col">New companies each working day<input className="rounded-lg border border-neutral-300 px-3 py-2 w-24" type="number" min={1} max={20} required value={daily} onChange={e => setDaily(e.target.value)} /></label>
        <label className="text-sm flex flex-col">How every first email ends<textarea className="rounded-lg border border-neutral-300 px-3 py-2" rows={11} minLength={20} maxLength={1500} required value={closing} onChange={e => setClosing(e.target.value)} /></label>
        <p className="text-sm text-neutral-600">Keep the “no thanks” line. Your signature is added below.</p>
        <button type="submit" className="btn-primary self-start" disabled={busy}>SAVE SETTINGS</button></form>}
    </section>);
}
