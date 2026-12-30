import React, { useCallback, useEffect, useRef, useState } from 'react';
import { ATTACHMENT_ACCEPT, DEFAULT_SETTINGS, MAX_ATTACHMENT_BYTES, emailSequencesApi, type EmailSequencesApi, type EmailSequencesState, type SendingSettings, type Sequence, type SequenceStep } from '@/services/emailSequencesClient';
import { useOutlookVisit } from './useOutlookVisit';
import '@/styles/rev-brand.css';

// Follow-up emails (Email Automation). Leads are added from the Leads list; this panel sets up the
// emails, the sending switch and limits, and shows who is in a sequence. Nothing sends while the switch is off.
const MESSAGES: Record<string, string> = {
  not_allowed: 'Only an owner or admin can change this.',
  stale: 'Someone else changed this. Reload and try again.',
  address_required: 'Add your sender name and business address first.',
  invalid: 'Check the details and try again.',
  sequence_unavailable: 'That sequence is no longer available.',
  mailbox_unavailable: 'That mailbox is no longer connected. Reconnect it in Business, under Outlook settings.',
  login_refused: 'Titan refused that email or password. Check that you can sign in to Titan with them. If Titan has "Enable Titan on Other Apps" in its Settings, press it, then try again.',
  yahoo_refused: 'Yahoo refused that. Use an app password made in your Yahoo account, not your normal Yahoo password.',
  use_outlook: 'That is a Microsoft address. Press Cancel, then Connect Outlook or Hotmail.',
  mail_unreachable: "The mail servers didn't answer. Try again in a few minutes.",
  too_many_attempts: 'Too many tries. Wait an hour, then try again.',
  unavailable: 'Not saved. Try again.',
  too_large: 'Files can be up to 2.5 MB in total per email.',
  wrong_type: 'Attach a PDF, image (PNG, JPG, GIF), Word, Excel, PowerPoint, TXT or CSV file.',
};
const size = (bytes: number) => bytes >= 1048576 ? `${(bytes / 1048576).toFixed(1)} MB` : `${Math.max(1, Math.round(bytes / 1024))} KB`;
const STATUS: Record<string, string> = { active: 'Active', completed: 'Finished', replied: 'Replied', unsubscribed: 'Unsubscribed', stopped: 'Stopped', failed: 'Not delivered' };
// Free addresses are held to 20 emails a day by the database (rev_email_private.is_free_address).
const isYahoo = (email: string) => /@(yahoo\.(?!co\.jp$)[a-z]{2,3}(\.[a-z]{2})?|ymail\.com|rocketmail\.com)$/i.test(email.trim());
const isFree = (email: string | null) => Boolean(email && (isYahoo(email) || /@((hotmail|outlook|live)\.[a-z]{2,3}(\.[a-z]{2})?|msn\.com)$/i.test(email)));
const newId = () => crypto.randomUUID();
const blankStep = (delayDays: number): SequenceStep => ({ delayDays, subject: '', body: '' });
const MAX_STEPS = 10;
const MAX_DAY = 90;
// Written to read like a real person typed them: short, plain, no sales jargon. {{opener}} is the
// personal first line saved on each lead (left out cleanly when a lead has none).
const STARTER: SequenceStep[] = [
  { delayDays: 0, subject: 'quick question', body: 'Hi {{first_name}},\n\n{{opener}}\n\nWould a quick call this week be useful? Happy to work around you.\n\nThanks' },
  { delayDays: 3, subject: 'Re: quick question', body: 'Hi {{first_name}}, just making sure this didn\'t get lost. No worries if now isn\'t a good time.' },
];
// Ten emails over two months, aimed at getting noticed and starting a collaboration. Any reply stops it.
const COLLABORATE: SequenceStep[] = [
  { delayDays: 0, subject: 'idea for {{company}}', body: 'Hi {{first_name}},\n\n{{opener}}\n\nI had a small idea that could help {{company}} win a few more customers. Would you be up for a quick chat this week?\n\nThanks' },
  { delayDays: 3, subject: 'Re: idea for {{company}}', body: 'Hi {{first_name}},\n\nJust bumping this up in case it got buried. Happy to send the idea over by email first if that\'s easier. Just reply "send it".' },
  { delayDays: 7, subject: 'something that worked for a similar business', body: 'Hi {{first_name}},\n\nOne business we work with kept missing enquiries because nobody had time to follow up. We sorted that and now every enquiry gets a reply within minutes.\n\nI think something similar could work for {{company}}. Worth 15 minutes?' },
  { delayDays: 11, subject: '15 minutes?', body: 'Hi {{first_name}},\n\nNo pitch, I promise. Give me 15 minutes and I\'ll share three quick wins for {{company}}. If they\'re useful, great. If not, no hard feelings.\n\nShall I send a couple of times?' },
  { delayDays: 16, subject: 'the thing most small teams miss', body: 'Hi {{first_name}},\n\nThe most common thing I see: an enquiry comes in, someone replies once, and then it goes quiet. A couple of friendly follow-ups often doubles the number who book.\n\nHappy to help {{company}} set that up if it\'s useful.' },
  { delayDays: 21, subject: 'working together?', body: 'Hi {{first_name}},\n\nI\'m always keen to team up with good local businesses, whether that\'s referrals, a joint offer or just sharing each other\'s customers. If {{company}} serves a similar crowd, there could be something in it for both of us.\n\nFancy a chat?' },
  { delayDays: 28, subject: 'a short checklist for you', body: 'Hi {{first_name}},\n\nI put together a one-page checklist on turning more website visitors into enquiries. Reply "yes" and I\'ll send it over. No strings.' },
  { delayDays: 35, subject: 'still worth a chat?', body: 'Hi {{first_name}},\n\nI don\'t want to clog up your inbox. Is getting more customers a priority for {{company}} right now, or shall I check back later in the year?' },
  { delayDays: 45, subject: 'something new', body: 'Hi {{first_name}},\n\nWe\'ve just built something that\'s saving small teams a few hours a week. If you\'d like a quick look, reply and I\'ll send a two-minute video.' },
  { delayDays: 60, subject: 'last one from me', body: 'Hi {{first_name}},\n\nI\'ll leave it here so I\'m not a nuisance. If the timing is ever right for {{company}}, just reply to this email and I\'ll pick it up.\n\nAll the best' },
];
const TEMPLATES = [
  { label: 'Short follow-up', name: 'Follow-up', steps: STARTER },
  { label: 'Get noticed & collaborate (10 emails)', name: 'Get noticed & collaborate', steps: COLLABORATE },
];
// The date an email would go if a lead were started today, so the timing is easy to picture.
const sendDate = (days: number, from = new Date()) => new Date(from.getTime() + days * 86400000).toLocaleDateString('en-GB', { weekday: 'short', day: 'numeric', month: 'short' });
const FIELDS = [{ label: 'First name', token: '{{first_name}}' }, { label: 'Company', token: '{{company}}' }, { label: 'Opening line', token: '{{opener}}' }];

export const EmailSequencesPanel: React.FC<{ workspaceId: string; api?: EmailSequencesApi }> = ({ workspaceId, api = emailSequencesApi }) => {
  const [state, setState] = useState<EmailSequencesState | null>(null);
  const [loadFailed, setLoadFailed] = useState(false);
  const [notice, setNotice] = useState<{ tone: 'ok' | 'error'; text: string } | null>(null);
  const [working, setBusy] = useState(false);
  const outlook = useOutlookVisit(workspaceId, 'email');
  const busy = working || outlook.opening;
  const [settings, setSettings] = useState<SendingSettings>(DEFAULT_SETTINGS);
  const [editing, setEditing] = useState<{ id: string | null; name: string; active: boolean; version: number; steps: SequenceStep[] } | null>(null);
  const [showSettings, setShowSettings] = useState(false);
  // Titan or Yahoo form. The password stays here only until it is sent, and is cleared straight after.
  const [titanForm, setTitanForm] = useState<{ kind: 'Titan' | 'Yahoo'; email: string; password: string } | null>(null);
  // The subject or message box last typed in, so Insert puts the field where the cursor is.
  const lastField = useRef<{ index: number; part: 'subject' | 'body'; el: HTMLInputElement | HTMLTextAreaElement } | null>(null);

  const reload = useCallback(async () => {
    try { const next = await api.load(workspaceId); setState(next); setSettings(next.settings); setLoadFailed(false); }
    catch { setLoadFailed(true); }
  }, [api, workspaceId]);
  useEffect(() => { void reload(); }, [reload]);

  const run = async (body: Record<string, unknown>, done: string, fn: Parameters<EmailSequencesApi['call']>[0] = 'rev-email-sequence-manage', messages: Record<string, string> = {}) => {
    setBusy(true); setNotice(null);
    const result = await api.call(fn, { workspaceId, ...body });
    setBusy(false);
    if (result.ok) { setNotice({ tone: 'ok', text: done }); await reload(); return true; }
    setNotice({ tone: 'error', text: messages[result.code] ?? MESSAGES[result.code] ?? MESSAGES.unavailable });
    return false;
  };
  const saveSettings = (enabled: boolean) => run({
    action: 'settings', requestId: newId(), enabled, dailyLimit: settings.dailyLimit, sendFromHour: settings.sendFromHour, sendUntilHour: settings.sendUntilHour,
    senderName: settings.senderName?.trim() || null, businessAddress: settings.businessAddress?.trim() || null, expectedVersion: state?.settings.version ?? 0,
  }, enabled ? 'Sending is on.' : 'Saved. Sending is off.');
  // Sender form Save: the settings, then the signature if it changed.
  const saveSenderForm = async () => {
    const ok = await saveSettings(state?.settings.enabled ?? false);
    const next = settings.signature?.trim() || null;
    if (ok && next !== (state?.settings.signature ?? null)) await run({ action: 'signature', signature: next }, 'Saved.');
  };
  const connectTitan = async () => {
    if (!titanForm) return;
    const { kind, email, password } = titanForm;
    if (kind === 'Yahoo' && !isYahoo(email)) { setNotice({ tone: 'error', text: 'That is not a Yahoo address. Check it, or press Cancel and choose another button.' }); return; }
    setTitanForm({ kind, email, password: '' });
    if (await run({ action: 'connect', email: email.trim(), password }, `${kind} mailbox connected.`, 'rev-email-titan-connect', isYahoo(email) ? { login_refused: MESSAGES.yahoo_refused } : {})) setTitanForm(null);
  };
  const openOutlook = async (address: () => Promise<string>) => {
    setNotice(null);
    if (!await outlook.open(address)) setNotice({ tone: 'error', text: 'Outlook could not be opened. Try again.' });
  };
  // Put a lead field at the cursor in the box last typed in for that email (the message if none yet).
  const insertField = (index: number, token: string) => {
    if (!editing) return;
    const target = lastField.current && lastField.current.index === index ? lastField.current : null;
    const part = target?.part ?? 'body';
    const step = editing.steps[index];
    const current = step[part];
    const start = target ? target.el.selectionStart ?? current.length : current.length;
    const end = target ? target.el.selectionEnd ?? start : start;
    const next = current.slice(0, start) + token + current.slice(end);
    if (next.length > (part === 'subject' ? 150 : 5000)) return;
    const steps = [...editing.steps]; steps[index] = { ...step, [part]: next };
    setEditing({ ...editing, steps });
    if (target) requestAnimationFrame(() => { target.el.focus(); target.el.setSelectionRange(start + token.length, start + token.length); });
  };
  // Upload the chosen file, then add it to that email (up to 3 files, 2.5 MB in total).
  const attach = async (index: number, file: File | undefined) => {
    if (!editing || !file) return;
    const current = editing.steps[index].attachments ?? [];
    if (current.length >= 3) { setNotice({ tone: 'error', text: 'Up to 3 files per email.' }); return; }
    if (current.reduce((t, a) => t + a.sizeBytes, 0) + file.size > MAX_ATTACHMENT_BYTES) { setNotice({ tone: 'error', text: MESSAGES.too_large }); return; }
    setBusy(true); setNotice(null);
    const result = await api.upload(workspaceId, file);
    setBusy(false);
    if (!result.ok) { setNotice({ tone: 'error', text: MESSAGES[result.code] ?? 'File not attached. Try again.' }); return; }
    setEditing((e) => { if (!e) return e; const steps = [...e.steps]; steps[index] = { ...steps[index], attachments: [...(steps[index].attachments ?? []), result.attachment] }; return { ...e, steps }; });
  };
  const detach = (index: number, id: string) => {
    if (!editing) return;
    const steps = [...editing.steps]; steps[index] = { ...steps[index], attachments: (steps[index].attachments ?? []).filter((a) => a.id !== id) }; setEditing({ ...editing, steps });
  };
  const saveSequence = async () => {
    if (!editing) return;
    const ok = await run({ action: 'save', requestId: newId(), sequenceId: editing.id, name: editing.name.trim(), active: editing.active, expectedVersion: editing.version,
      steps: editing.steps.map((s) => ({ delayDays: s.delayDays, subject: s.subject.trim(), body: s.body, ...(s.attachments?.length ? { attachmentIds: s.attachments.map((a) => a.id) } : {}) })) }, 'Sequence saved.');
    if (ok) setEditing(null);
  };

  if (loadFailed) return <section className="rev-hub-surface p-4 my-4"><h2 className="text-xl font-semibold">Follow-up emails</h2><p className="text-neutral-600">Couldn't load. <button type="button" className="btn-secondary ml-2" onClick={() => void reload()}>Retry</button></p></section>;
  if (!state) return <section className="rev-hub-surface p-4 my-4"><h2 className="text-xl font-semibold">Follow-up emails</h2><p className="text-neutral-600">Loading…</p></section>;

  const saved = state.settings;
  const onTitan = Boolean(state.titan && saved.senderConnectionId === state.titan.connectionId);
  // Outlook said yes, though nothing has been sent from it yet.
  const outlookNew = !onTitan && !saved.senderStatus && Boolean(state.mailboxes.find((m) => m.connectionId === saved.senderConnectionId)?.allowed);
  const outlookReady = saved.senderStatus === 'ok' || outlookNew;
  const choosing = state.mailboxes.length === 0 && !onTitan && !titanForm;
  const mailProvider = onTitan && isYahoo(state.titan!.email) ? 'Yahoo' : 'Titan';
  const free = isFree(saved.senderEmail);
  const maxDaily = free ? 20 : onTitan ? 50 : 200;
  // "3 of 10 sent · email 4 on Wed 23 Dec", so it's clear where a lead is and when to stop them.
  const progress = (e: typeof state.enrolments[number]) => {
    const total = state.sequences.find((q) => q.id === e.sequenceId)?.steps.length ?? 0;
    const sent = Math.max(0, e.nextPosition - 1);
    const next = e.status === 'active' && e.nextSendAt && e.nextPosition <= total ? ` · email ${e.nextPosition} on ${new Date(e.nextSendAt).toLocaleDateString('en-GB', { weekday: 'short', day: 'numeric', month: 'short' })}` : '';
    return total ? ` · ${sent} of ${total} sent${next}` : next;
  };
  const active = state.enrolments.filter((e) => e.status === 'active');
  const canEnable = Boolean(settings.senderName?.trim() && settings.businessAddress?.trim());
  const valid = editing && editing.name.trim() && editing.steps.every((s, i) => s.subject.trim() && s.body.trim() && (i === 0 || (s.delayDays > editing.steps[i - 1].delayDays && s.delayDays <= MAX_DAY)));

  return (
    <section className="rev-hub-surface p-4 my-4 rev-email-sequences" aria-labelledby="email-sequences-heading">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div>
          <h2 id="email-sequences-heading" className="text-xl font-semibold">Follow-up emails</h2>
          <p className="text-neutral-600 text-sm">Send leads a series of emails, at least a day apart. Stops when they reply. Press Stop on a lead at any time.</p>
        </div>
        <span role="status" className={`rev-email-switch ${saved.enabled ? 'is-on' : 'is-off'}`}>{saved.enabled ? 'Sending on' : 'Sending off'}</span>
      </div>

      <div className="rev-email-sender mt-4">
        <span className="text-sm font-semibold">Send from</span>
        {onTitan && <div className="flex flex-wrap items-center gap-2 mt-1">
          <span>{state.titan!.email} <span className="text-neutral-600 text-sm">· {mailProvider}</span></span>
          <button type="button" className={saved.senderStatus === 'ok' ? 'btn-secondary' : 'btn-primary'} disabled={busy} onClick={() => setTitanForm({ kind: mailProvider, email: state.titan!.email, password: '' })}>Change password</button>
          <button type="button" className="btn-secondary" disabled={busy} title="Deletes the password from REV and turns sending off" onClick={() => void run({ action: 'disconnect' }, `${mailProvider} disconnected. Sending is off.`, 'rev-email-titan-connect')}>Disconnect</button>
        </div>}
        {choosing && <>
          {outlook.unfinished ? <p role="status" className="text-sm"><strong>Outlook isn't connected yet.</strong> You came back before finishing on Microsoft's page. If it said "Need admin approval", ask whoever manages your Microsoft 365.</p>
            : <p className="text-neutral-600 text-sm">Which email does your business use?</p>}
          <div className="flex flex-wrap gap-2 mt-2">
            <button type="button" className="btn-primary" disabled={busy} onClick={() => void openOutlook(() => api.connectOutlook(workspaceId))}>{outlook.opening ? 'Opening…' : outlook.unfinished ? 'Try Outlook again' : 'Connect Outlook or Hotmail'}</button>
            {state.titan !== undefined && (['Titan', 'Yahoo'] as const).map((kind) => <button key={kind} type="button" className="btn-secondary" disabled={busy} onClick={() => setTitanForm({ kind, email: '', password: '' })}>Connect {kind}</button>)}
          </div>
          <p className="text-neutral-600 text-sm mt-2">Outlook opens a Microsoft page. It asks twice: once for your calendar, once for your email. Say yes to both.</p>
          <p className="text-neutral-600 text-sm mt-2">Best choice: an address at your own website name. Free ones (Hotmail, Outlook.com, Yahoo) can send up to 20 emails a day.</p>
        </>}
        {state.mailboxes.length > 0 && <div className="flex flex-wrap items-center gap-2 mt-1">
            <select aria-label="Send from" value={onTitan ? '' : saved.senderConnectionId ?? ''} disabled={busy} onChange={(e) => { if (e.target.value) void run({ action: 'sender', connectionId: e.target.value }, 'Mailbox saved.'); }}>
              <option value="">{onTitan ? 'Use Outlook instead' : 'Choose a mailbox'}</option>
              {state.mailboxes.map((m) => <option key={m.connectionId} value={m.connectionId}>{m.email}</option>)}
            </select>
            {!onTitan && saved.senderConnectionId && <button type="button" className={outlookReady ? 'btn-secondary' : 'btn-primary'} disabled={busy} onClick={() => void openOutlook(() => api.allowSending(workspaceId, saved.senderConnectionId!))}>{outlookReady ? 'Reconnect' : 'Allow sending'}</button>}
          </div>}
        {outlook.unfinished === 'allow' && !onTitan && !outlookReady && saved.senderStatus !== 'needs_permission' && saved.senderConnectionId && <p role="status" className="text-sm mt-2"><strong>REV can't send from Outlook yet.</strong> Press Allow sending, then say yes on Microsoft's page.</p>}
        {state.titan !== undefined && state.mailboxes.length > 0 && !onTitan && !titanForm && <div className="flex flex-wrap gap-2 mt-2">{(['Titan', 'Yahoo'] as const).map((kind) => <button key={kind} type="button" className="btn-secondary" disabled={busy} onClick={() => setTitanForm({ kind, email: '', password: '' })}>Connect {kind} instead</button>)}</div>}
        {titanForm && <form className="mt-3 grid gap-3 sm:grid-cols-2" aria-label={`Connect ${titanForm.kind}`} onSubmit={(e) => { e.preventDefault(); void connectTitan(); }}>
          {titanForm.kind === 'Yahoo' ? <p className="text-sm text-neutral-600 sm:col-span-2">First, get an app password from Yahoo: open <a className="underline" href="https://login.yahoo.com/account/security" target="_blank" rel="noreferrer">Yahoo account security</a>, press "Create app password", name it REV, then copy the password here. Your normal Yahoo password won't work. No such button? Yahoo doesn't offer it on every account.</p>
          : <p className="text-sm text-neutral-600 sm:col-span-2">First, in Titan: open Settings, then press "Enable Titan on Other Apps". If you use two-factor sign-in, make an application password there and use it here. Can't see that button? Your Titan may not need it, for example if you bought it from 123 Reg or GoDaddy. Use your normal password.</p>}
          <label className="flex flex-col text-sm">{titanForm.kind} email address<input type="email" required maxLength={320} autoComplete="off" value={titanForm.email} onChange={(e) => setTitanForm({ ...titanForm, email: e.target.value })} /></label>
          <label className="flex flex-col text-sm">{titanForm.kind === 'Yahoo' ? 'Yahoo app password' : 'Titan password'}<input type="password" required maxLength={256} autoComplete="new-password" value={titanForm.password} onChange={(e) => setTitanForm({ ...titanForm, password: e.target.value })} /></label>
          <p className="text-sm text-neutral-600 sm:col-span-2">Your password is stored encrypted and never shown again. REV opens only messages from your leads and their companies, and delivery failure notices. Up to {titanForm.kind === 'Yahoo' ? 20 : 50} emails a day.</p>
          <div className="flex flex-wrap gap-2 sm:col-span-2"><button type="submit" className="btn-primary" disabled={busy || !titanForm.email.trim() || !titanForm.password}>{busy ? 'Checking…' : 'Connect'}</button><button type="button" className="btn-secondary" disabled={busy} onClick={() => setTitanForm(null)}>Cancel</button></div>
        </form>}
        {saved.senderStatus === 'needs_permission' && <p role="alert" className="text-sm text-red-700 mt-1">{onTitan ? `${mailProvider} is refusing the password, so emails are paused. Press Change password.` : "Outlook hasn't allowed sending yet. Press Allow sending."}</p>}
        {outlookNew && <p className="text-sm text-green-700 mt-1">Outlook is connected.{saved.enabled ? '' : ' Next, turn sending on.'}</p>}
        {saved.senderStatus === 'ok' && <p className="text-sm text-green-700 mt-1">Ready to send from {saved.senderEmail}.{saved.replyCheck === 'on' ? ' Replies stop the emails automatically.' : ''}</p>}
        {saved.senderStatus === 'ok' && !onTitan && saved.replyCheck === 'needs_permission' && <p role="alert" className="text-sm text-amber-700 mt-1">Press Reconnect so REV can see when a lead replies and stop their emails.</p>}
      </div>

      {notice && <p role={notice.tone === 'error' ? 'alert' : 'status'} className={`mt-3 text-sm ${notice.tone === 'error' ? 'text-red-700' : 'text-green-700'}`}>{notice.text}</p>}

      <div className="mt-4 flex flex-wrap gap-2">
        {saved.enabled
          ? <button type="button" className="btn-secondary" disabled={busy} onClick={() => void saveSettings(false)}>Turn sending off</button>
          : <button type="button" className="btn-primary" disabled={busy || !canEnable} title={canEnable ? undefined : 'Add your sender name and address first'} onClick={() => void saveSettings(true)}>Turn sending on</button>}
        <button type="button" className="btn-secondary" aria-expanded={showSettings} onClick={() => setShowSettings((v) => !v)}>Sender and limits</button>
      </div>

      {!saved.enabled && !canEnable && <p className="mt-2 text-sm text-neutral-600">Before you can send, add your name and business address in Sender and limits.</p>}

      {showSettings && (
        <form className="mt-4 grid gap-3 sm:grid-cols-2" onSubmit={(e) => { e.preventDefault(); void saveSenderForm(); }}>
          <label className="flex flex-col text-sm">Sender name<input type="text" maxLength={80} value={settings.senderName ?? ''} onChange={(e) => setSettings({ ...settings, senderName: e.target.value })} /></label>
          <label className="flex flex-col text-sm">Emails a day (max {maxDaily})<input type="number" min={1} max={maxDaily} value={settings.dailyLimit} onChange={(e) => setSettings({ ...settings, dailyLimit: Number(e.target.value) })} /></label>
          <label className="flex flex-col text-sm sm:col-span-2">Business address (shown in every email)<input type="text" maxLength={300} value={settings.businessAddress ?? ''} onChange={(e) => setSettings({ ...settings, businessAddress: e.target.value })} /></label>
          <label className="flex flex-col text-sm">Send from (hour)<input type="number" min={0} max={23} value={settings.sendFromHour} onChange={(e) => setSettings({ ...settings, sendFromHour: Number(e.target.value) })} /></label>
          <label className="flex flex-col text-sm">Send until (hour)<input type="number" min={1} max={24} value={settings.sendUntilHour} onChange={(e) => setSettings({ ...settings, sendUntilHour: Number(e.target.value) })} /></label>
          <p className="text-sm text-neutral-600 sm:col-span-2">Emails go on weekdays only, not England and Wales bank holidays.</p>
          <label className="flex flex-col text-sm sm:col-span-2">Your signature (added under every email, links work)<textarea rows={4} maxLength={1000} placeholder={'Your name\nYour role, your business\nhttps://yourwebsite.co.uk'} value={settings.signature ?? ''} onChange={(e) => setSettings({ ...settings, signature: e.target.value })} /></label>
          <div className="sm:col-span-2"><button type="submit" className="btn-primary" disabled={busy}>Save</button></div>
        </form>
      )}

      <h3 className="mt-6 font-semibold">Sequences</h3>
      {state.sequences.length === 0 && !editing && <p className="text-neutral-600 text-sm">No sequences yet.</p>}
      <ul className="mt-2 flex flex-col gap-2">
        {state.sequences.map((q: Sequence) => (
          <li key={q.id} className="rev-email-row">
            <span><strong>{q.name}</strong> <span className="text-neutral-600 text-sm">· {q.steps.length} {q.steps.length === 1 ? 'email' : 'emails'}{q.active ? '' : ' · paused'}</span></span>
            <button type="button" className="btn-secondary" onClick={() => setEditing({ id: q.id, name: q.name, active: q.active, version: q.version, steps: q.steps.map((s) => ({ ...s, attachments: [...(s.attachments ?? [])] })) })}>Edit</button>
          </li>
        ))}
      </ul>
      {/* The examples are only a starting point: once a business has its own emails, it sees just those. */}
      {!editing && <div className="flex flex-wrap gap-2 my-3">{state.sequences.length > 0 && <button type="button" className="btn-secondary" onClick={() => setEditing({ id: null, name: '', active: false, version: 0, steps: [blankStep(0)] })}>+ New sequence</button>}
        {state.sequences.length === 0 && TEMPLATES.map((t) => <button key={t.label} type="button" className="btn-secondary" onClick={() => setEditing({ id: null, name: t.name, active: true, version: 0, steps: t.steps.map((s) => ({ ...s })) })}>+ {t.label}</button>)}</div>}

      {editing && (
        <form className="mt-3 flex flex-col gap-3" aria-label="Edit sequence" onSubmit={(e) => { e.preventDefault(); void saveSequence(); }}>
          <div className="flex flex-wrap gap-3 items-end">
            <label className="flex flex-col text-sm grow">Name<input type="text" maxLength={80} value={editing.name} onChange={(e) => setEditing({ ...editing, name: e.target.value })} /></label>
            <label className="flex items-center gap-2 text-sm"><input type="checkbox" checked={editing.active} onChange={(e) => setEditing({ ...editing, active: e.target.checked })} />Active</label>
          </div>
          {editing.steps.map((step, i) => (
            <fieldset key={i} className="rev-email-step">
              <legend className="text-sm font-semibold">{i === 0 ? 'Email 1 · straight away' : `Email ${i + 1} · day ${step.delayDays}`}</legend>
              <p className="text-neutral-600 text-xs">If you start a lead today, this goes on {sendDate(step.delayDays)}.</p>
              {i > 0 && <label className="flex flex-col text-sm">Days after the first email<input type="number" min={editing.steps[i - 1].delayDays + 1} max={MAX_DAY} value={step.delayDays} onChange={(e) => { const steps = [...editing.steps]; steps[i] = { ...step, delayDays: Number(e.target.value) }; setEditing({ ...editing, steps }); }} /></label>}
              <label className="flex flex-col text-sm">Subject<input type="text" maxLength={150} value={step.subject} onFocus={(e) => { lastField.current = { index: i, part: 'subject', el: e.currentTarget }; }} onChange={(e) => { const steps = [...editing.steps]; steps[i] = { ...step, subject: e.target.value }; setEditing({ ...editing, steps }); }} /></label>
              <label className="flex flex-col text-sm">Message<textarea rows={4} maxLength={5000} value={step.body} onFocus={(e) => { lastField.current = { index: i, part: 'body', el: e.currentTarget }; }} onChange={(e) => { const steps = [...editing.steps]; steps[i] = { ...step, body: e.target.value }; setEditing({ ...editing, steps }); }} /></label>
              <div className="flex flex-wrap gap-2 items-center text-sm"><span className="text-neutral-600">Insert:</span>{FIELDS.map((f) => <button key={f.token} type="button" className="btn-secondary" onMouseDown={(e) => e.preventDefault()} onClick={() => insertField(i, f.token)}>{f.label}</button>)}
                {i > 0 && <button type="button" className="btn-secondary" onClick={() => setEditing({ ...editing, steps: editing.steps.filter((_, j) => j !== i) })}>Remove</button>}</div>
              <div className="flex flex-wrap gap-2 items-center text-sm">
                {(step.attachments ?? []).map((a) => <span key={a.id} className="rev-email-file">📎 {a.name} <span className="text-neutral-600">({size(a.sizeBytes)})</span> <button type="button" className="btn-secondary" aria-label={`Remove ${a.name}`} onClick={() => detach(i, a.id)}>×</button></span>)}
                {(step.attachments ?? []).length < 3 && <label className="btn-secondary cursor-pointer">Attach file<input type="file" className="sr-only" accept={ATTACHMENT_ACCEPT} disabled={busy} aria-label={`Attach a file to email ${i + 1}`} onChange={(e) => { const file = e.target.files?.[0]; e.target.value = ''; void attach(i, file); }} /></label>}
              </div>
            </fieldset>
          ))}
          <p className="text-neutral-600 text-xs">Use Insert to add the lead's first name or company. Attach up to 3 files per email (2.5 MB in total). Your address and an unsubscribe link are added to every email.</p>
          <div className="flex flex-wrap gap-2">
            {editing.steps.length < MAX_STEPS && editing.steps[editing.steps.length - 1].delayDays + 3 <= MAX_DAY && <button type="button" className="btn-secondary" onClick={() => setEditing({ ...editing, steps: [...editing.steps, blankStep(editing.steps[editing.steps.length - 1].delayDays + 3)] })}>+ Add email</button>}
            <button type="submit" className="btn-primary" disabled={busy || !valid}>Save sequence</button>
            <button type="button" className="btn-secondary" onClick={() => setEditing(null)}>Cancel</button>
          </div>
        </form>
      )}

      <h3 className="mt-6 font-semibold">In a sequence{active.length > 0 ? ` (${active.length})` : ''}</h3>
      {state.enrolments.length === 0 ? <p className="text-neutral-600 text-sm">Nobody yet. Add companies from your Leads list.</p> : (
        <ul className="mt-2 flex flex-col gap-2">
          {state.enrolments.map((e) => (
            <li key={e.id} className="rev-email-row">
              <span>{e.email} <span className="text-neutral-600 text-sm">· {STATUS[e.status] ?? e.status}{progress(e)}</span></span>
              {e.status === 'active' && <button type="button" className="btn-secondary" disabled={busy} onClick={() => void run({ action: 'stop', enrolmentId: e.id }, 'Stopped.')}>Stop</button>}
            </li>
          ))}
        </ul>
      )}
    </section>
  );
};
