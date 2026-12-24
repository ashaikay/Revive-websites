import React, { useCallback, useEffect, useRef, useState } from 'react';
import { ATTACHMENT_ACCEPT, MAX_ATTACHMENT_BYTES, type Attachment } from '@/services/emailSequencesClient';
import { emailCampaignsApi, personalise, sendingDays, type Audience, type AudienceList, type AudiencePreview, type Campaign, type CampaignsState, type EmailCampaignsApi, type ListPerson } from '@/services/emailCampaignsClient';
import { ActionToast } from '@/components/email/ActionToast';
import '@/styles/rev-brand.css';

// Email campaigns: write one email, pick who gets it, check it, send. Each person gets their own copy,
// personalised, from the business's Outlook. REV spreads the sending out and skips anyone who unsubscribed.
const MESSAGES: Record<string, string> = {
  not_allowed: 'Only an owner or admin can do this.',
  stale: 'This changed somewhere else. Reload and try again.',
  address_required: 'Add your sender name and business address in Follow-up emails first.',
  mailbox_unavailable: 'Choose your sending mailbox in Follow-up emails first.',
  invalid: 'Check the details and try again.',
  nobody: 'Nobody to send to yet. Pick leads or customers with an email address.',
  too_many: 'Up to 2,000 people per campaign. Narrow it down a little.',
  too_many_tests: 'That\'s 5 tests today. Try again tomorrow.',
  too_large: 'Files can be up to 2.5 MB in total.',
  wrong_type: 'Attach a PDF, image, Word, Excel, PowerPoint, TXT or CSV file.',
  unavailable: 'That didn\'t work. Try again.',
};
const STATUS: Record<Campaign['status'], string> = { draft: 'Draft', sending: 'Sending', paused: 'Paused', done: 'Sent', cancelled: 'Stopped' };
const STAGES = [{ v: 'new', l: 'New' }, { v: 'contacted', l: 'Contacted' }, { v: 'conversation', l: 'Talking' }, { v: 'quote', l: 'Quoted' }, { v: 'follow_up', l: 'Follow up' }, { v: 'dormant', l: 'Gone quiet' }];
const FIELDS = [{ label: 'First name', token: '{{first_name}}' }, { label: 'Company', token: '{{company}}' }, { label: 'Opening line', token: '{{opener}}' }];
const STARTERS = [
  { label: 'Offer', subject: 'Something for {{company}}', body: 'Hi {{first_name}},\n\n{{opener}}\n\nThis month we\'re offering [your offer] to a few businesses like {{company}}.\n\nWould it be useful? Just reply and I\'ll send the details.\n\nThanks' },
  { label: 'News', subject: 'Quick update, {{first_name}}', body: 'Hi {{first_name}},\n\nA quick update: we\'ve just [your news].\n\nI thought it might help {{company}}. Happy to show you in 10 minutes if you\'d like.\n\nThanks' },
  { label: 'Check-in', subject: 'How are things at {{company}}?', body: 'Hi {{first_name}},\n\nIt\'s been a while, so I wanted to check in. How are things going at {{company}}?\n\nIf there\'s anything we can help with, just reply to this email.\n\nAll the best' },
];
const newId = () => crypto.randomUUID();
// Show placeholders as words in the list: "Hi {{first_name}}" reads "Hi [First name]".
const readable = (t: string) => t.replace(/\{\{\s*(first_name|name|company|opener)\s*\}\}/gi, (_m, k: string) => `[${({ first_name: 'First name', name: 'Name', company: 'Company', opener: 'Opening line' } as Record<string, string>)[k.toLowerCase()]}]`);
const size = (bytes: number) => bytes >= 1048576 ? `${(bytes / 1048576).toFixed(1)} MB` : `${Math.max(1, Math.round(bytes / 1024))} KB`;
const when = (iso: string) => new Date(iso).toLocaleString('en-GB', { weekday: 'short', day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit' });
const DEFAULT_AUDIENCE: Audience = { groups: ['leads'], stages: [], skipInSequence: true, list: 'all', kind: 'any', contactIds: [] };
// Ready-made lists: one tap picks who it goes to.
const LISTS: { id: string; label: string; hint: string; groups: Audience['groups']; list: AudienceList }[] = [
  { id: 'top', label: '⭐ Top leads', hint: 'Lead score 70+', groups: ['leads'], list: 'top' },
  { id: 'new', label: '🆕 New leads', hint: 'Added in the last 2 weeks', groups: ['leads'], list: 'new' },
  { id: 'follow', label: '🔁 In follow-up', hint: 'Getting your follow-up emails', groups: ['leads'], list: 'in_sequence' },
  { id: 'leads', label: 'All leads', hint: 'Every open lead', groups: ['leads'], list: 'all' },
  { id: 'customers', label: '💚 Customers', hint: 'People who\'ve bought', groups: ['customers'], list: 'all' },
  { id: 'everyone', label: 'Everyone', hint: 'Leads and customers', groups: ['leads', 'customers'], list: 'all' },
];
const KINDS: { v: Audience['kind']; l: string }[] = [{ v: 'any', l: 'Businesses & individuals' }, { v: 'business', l: 'Businesses' }, { v: 'person', l: 'Individuals' }];
const WHY: Record<string, string> = { suppressed: 'Unsubscribed', not_company: 'Individual lead (UK rules)', in_sequence: 'In follow-ups' };
const listOf = (a: Audience) => LISTS.find((l) => l.list === a.list && l.groups.length === a.groups.length && l.groups.every((g) => a.groups.includes(g)))?.id ?? null;
interface Draft { id: string | null; version: number; name: string; subject: string; body: string; files: Attachment[]; audience: Audience; }
type Step = 'write' | 'who' | 'send';

export const EmailCampaignsPanel: React.FC<{ workspaceId: string; api?: EmailCampaignsApi }> = ({ workspaceId, api = emailCampaignsApi }) => {
  const [state, setState] = useState<CampaignsState | null>(null);
  const [loadFailed, setLoadFailed] = useState(false);
  const [notice, setNotice] = useState<{ tone: 'ok' | 'error'; text: string } | null>(null);
  const [busy, setBusy] = useState(false);
  const [draft, setDraft] = useState<Draft | null>(null);
  const [step, setStep] = useState<Step>('write');
  const [preview, setPreview] = useState<AudiencePreview | null>(null);
  const [sample, setSample] = useState(0);
  const [later, setLater] = useState('');
  const [confirming, setConfirming] = useState<null | { kind: 'send' } | { kind: 'stop'; id: string }>(null);
  const [editLimit, setEditLimit] = useState<number | null>(null);
  const lastBox = useRef<HTMLInputElement | HTMLTextAreaElement | null>(null);
  const [people, setPeople] = useState<ListPerson[] | null>(null);
  const [showPeople, setShowPeople] = useState(false);
  // The list someone started from before ticking people by hand, so the full list stays visible.
  const [pickFrom, setPickFrom] = useState<{ groups: Audience['groups']; list: AudienceList } | null>(null);

  const reload = useCallback(async () => {
    try { setState(await api.load(workspaceId)); setLoadFailed(false); } catch { setLoadFailed(true); }
  }, [api, workspaceId]);
  useEffect(() => { void reload(); }, [reload]);

  const call = async <T,>(body: Record<string, unknown>, done?: string) => {
    setBusy(true); setNotice(null);
    const result = await api.call<T>({ workspaceId, ...body });
    setBusy(false);
    if (!result.ok) { setNotice({ tone: 'error', text: MESSAGES[result.code] ?? MESSAGES.unavailable }); return null; }
    if (done) setNotice({ tone: 'ok', text: done });
    return result.data;
  };

  // Who it goes to, recounted whenever the choice changes.
  const audienceKey = draft ? JSON.stringify(draft.audience) : '';
  useEffect(() => {
    if (!draft || step === 'write') return;
    let live = true;
    void api.call<AudiencePreview>({ workspaceId, action: 'preview', audience: draft.audience }).then((r) => { if (live) { setPreview(r.ok ? r.data : null); setSample(0); } });
    return () => { live = false; };
  }, [audienceKey, step, workspaceId, api]);

  // The people on the list (ticked = will get it), loaded when "See who" is open.
  const baseKey = draft ? JSON.stringify({ ...draft.audience, ...(draft.audience.list === 'picked' && pickFrom ? { ...pickFrom, contactIds: [] } : {}) }) : '';
  useEffect(() => {
    if (!draft || !showPeople || step !== 'who') return;
    let live = true;
    const a = draft.audience.list === 'picked' && pickFrom ? { ...draft.audience, ...pickFrom, contactIds: [] } : draft.audience;
    void api.call<{ people: ListPerson[] }>({ workspaceId, action: 'people', audience: a }).then((r) => { if (live) setPeople(r.ok ? r.data.people : []); });
    return () => { live = false; };
  }, [baseKey, showPeople, step, workspaceId, api]);
  const setAudience = (a: Partial<Audience>) => { if (draft) setDraft({ ...draft, audience: { ...draft.audience, ...a } }); };
  const chooseList = (id: string) => { const l = LISTS.find((x) => x.id === id)!; setPickFrom(null); setAudience({ groups: l.groups, list: l.list, contactIds: [], stages: l.groups.includes('leads') ? draft?.audience.stages ?? [] : [] }); };
  const tick = (p: ListPerson) => {
    if (!draft || !people) return;
    const from = draft.audience.list === 'picked' && pickFrom ? pickFrom : { groups: draft.audience.groups, list: draft.audience.list };
    const current = draft.audience.list === 'picked' ? draft.audience.contactIds : people.filter((x) => !x.reason).map((x) => x.contact_id);
    const next = current.includes(p.contact_id) ? current.filter((id) => id !== p.contact_id) : [...current, p.contact_id];
    if (next.length === 0) return;
    setPickFrom(from); setAudience({ list: 'picked', contactIds: next });
  };

  const save = async (d: Draft) => {
    const r = await call<{ campaign_id: string; version: number }>({ action: 'save', requestId: newId(), campaignId: d.id, name: d.name.trim(), subject: d.subject.trim(), body: d.body,
      attachmentIds: d.files.map((f) => f.id), audience: d.audience, expectedVersion: d.version });
    if (!r) return null;
    const next = { ...d, id: r.campaign_id, version: Number(r.version) };
    setDraft(next);
    return next;
  };
  const go = async (to: Step) => { if (!draft) return; if (await save(draft)) { setStep(to); setConfirming(null); setNotice({ tone: 'ok', text: 'Draft saved.' }); } };
  const open = (c?: Campaign) => {
    setNotice(null); setStep('write'); setPreview(null); setLater(''); setConfirming(null); setPeople(null); setShowPeople(false); setPickFrom(null);
    setDraft(c ? { id: c.id, version: c.version, name: c.name, subject: c.subject, body: c.body, audience: c.audience, files: c.attachmentIds.map((id) => state?.files.find((f) => f.id === id)).filter((f): f is Attachment => Boolean(f)) }
      : { id: null, version: 0, name: '', subject: '', body: '', files: [], audience: DEFAULT_AUDIENCE });
  };
  const insert = (token: string) => {
    if (!draft) return;
    const el = lastBox.current, part = el?.name === 'subject' ? 'subject' : 'body', text = draft[part];
    const start = el ? el.selectionStart ?? text.length : text.length, end = el ? el.selectionEnd ?? start : start;
    const next = text.slice(0, start) + token + text.slice(end);
    if (next.length > (part === 'subject' ? 150 : 10000)) return;
    setDraft({ ...draft, [part]: next });
    if (el) requestAnimationFrame(() => { el.focus(); el.setSelectionRange(start + token.length, start + token.length); });
  };
  const attach = async (file: File | undefined) => {
    if (!draft || !file) return;
    if (draft.files.reduce((t, f) => t + f.sizeBytes, 0) + file.size > MAX_ATTACHMENT_BYTES) { setNotice({ tone: 'error', text: MESSAGES.too_large }); return; }
    setBusy(true); setNotice(null);
    const r = await api.upload(workspaceId, file);
    setBusy(false);
    if (!r.ok) { setNotice({ tone: 'error', text: MESSAGES[r.code] ?? 'File not attached. Try again.' }); return; }
    setDraft((d) => d && { ...d, files: [...d.files, r.attachment] });
  };
  const sendTest = async () => {
    if (!draft) return;
    const saved = await save(draft); if (!saved) return;
    const r = await call<{ to: string }>({ action: 'test', campaignId: saved.id }, undefined);
    if (r) setNotice({ tone: 'ok', text: `Test on its way to ${r.to}. It arrives within 15 minutes.` });
  };
  const start = async () => {
    if (!draft?.id) return;
    const sendAfter = later ? new Date(later).toISOString() : null;
    const r = await call<{ recipients: number }>({ action: 'start', requestId: newId(), campaignId: draft.id, sendAfter, expectedVersion: draft.version });
    if (!r) return;
    setDraft(null); setConfirming(null);
    setNotice({ tone: 'ok', text: `${sendAfter ? 'Scheduled' : 'Sending'}: ${r.recipients} ${r.recipients === 1 ? 'person' : 'people'}. Watch it go out below.` });
    await reload();
  };
  const status = async (id: string, action: 'pause' | 'resume' | 'cancel', done: string) => { setConfirming(null); if (await call({ action, campaignId: id }, done)) await reload(); };
  const saveLimit = async () => { if (editLimit === null) return; if (await call({ action: 'limit', dailyLimit: editLimit }, 'Saved.')) { setEditLimit(null); await reload(); } };

  if (loadFailed) return <section className="rev-hub-surface rev-campaigns p-4 my-4"><h2 className="text-xl font-semibold">Email campaigns</h2><p className="text-neutral-600">Couldn't load. <button type="button" className="btn-secondary ml-2" onClick={() => void reload()}>Retry</button></p></section>;
  if (!state) return <section className="rev-hub-surface rev-campaigns p-4 my-4"><h2 className="text-xl font-semibold">Email campaigns</h2><p className="text-neutral-600">Loading…</p></section>;

  const s = state.settings;
  const writeOk = Boolean(draft && draft.name.trim() && draft.subject.trim() && draft.body.trim());
  const person = preview?.sample[sample] ?? { email: 'jo@example.co.uk', contact_name: 'Jo Bloggs', company: 'Example Ltd', opener: null };
  const left = preview ? preview.skipped.suppressed + preview.skipped.not_company + preview.skipped.in_sequence : 0;
  const days = preview ? sendingDays(preview.will_send, s.campaignDailyLimit, s.sendFromHour, s.sendUntilHour) : 1;
  const toggle = <T,>(list: T[], v: T) => list.includes(v) ? list.filter((x) => x !== v) : [...list, v];

  return (
    <section className="rev-hub-surface rev-campaigns p-4 my-4" aria-labelledby="campaigns-heading">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div>
          <h2 id="campaigns-heading" className="text-xl font-semibold">Email campaigns</h2>
          <p className="text-neutral-600 text-sm">One email, sent personally to each person.</p>
        </div>
        {!draft && <button type="button" className="btn-primary" onClick={() => open()}>+ New campaign</button>}
      </div>
      {!s.ready && !draft && <ReadySteps steps={s.steps} />}
      {!(draft && step === 'send') && <ActionToast notice={notice} announce />}

      {draft && (
        <div className="rev-campaign-editor mt-4">
          <ol className="rev-campaign-steps" aria-label="Campaign steps">
            {(['write', 'who', 'send'] as Step[]).map((k, i) => (
              <li key={k}><button type="button" aria-current={step === k ? 'step' : undefined} disabled={busy || (k !== 'write' && !writeOk)} onClick={() => void (k === 'write' ? setStep('write') : go(k))}>
                <span className="rev-campaign-num">{i + 1}</span>{k === 'write' ? 'Write' : k === 'who' ? 'Who' : 'Send'}</button></li>
            ))}
          </ol>

          {step === 'write' && (
            <div className="flex flex-col gap-3 mt-4">
              <label className="flex flex-col text-sm">Campaign name <span className="text-neutral-500 text-xs">Only you see this</span><input type="text" maxLength={80} placeholder="January offer" value={draft.name} onChange={(e) => setDraft({ ...draft, name: e.target.value })} /></label>
              {!draft.body && <div className="flex flex-wrap gap-2 items-center text-sm"><span className="text-neutral-600">Start from:</span>{STARTERS.map((t) => <button key={t.label} type="button" className="rev-chip" onClick={() => setDraft({ ...draft, subject: t.subject, body: t.body })}>{t.label}</button>)}</div>}
              <label className="flex flex-col text-sm">Subject<input name="subject" type="text" maxLength={150} value={draft.subject} onFocus={(e) => { lastBox.current = e.currentTarget; }} onChange={(e) => setDraft({ ...draft, subject: e.target.value })} /></label>
              <label className="flex flex-col text-sm">Message<textarea name="body" rows={9} maxLength={10000} value={draft.body} onFocus={(e) => { lastBox.current = e.currentTarget; }} onChange={(e) => setDraft({ ...draft, body: e.target.value })} /></label>
              <div className="flex flex-wrap gap-2 items-center text-sm"><span className="text-neutral-600">Insert:</span>{FIELDS.map((f) => <button key={f.token} type="button" className="rev-chip" onMouseDown={(e) => e.preventDefault()} onClick={() => insert(f.token)}>{f.label}</button>)}</div>
              <div className="flex flex-wrap gap-2 items-center text-sm">
                {draft.files.map((f) => <span key={f.id} className="rev-email-file">📎 {f.name} <span className="text-neutral-600">({size(f.sizeBytes)})</span> <button type="button" className="btn-secondary" aria-label={`Remove ${f.name}`} onClick={() => setDraft({ ...draft, files: draft.files.filter((x) => x.id !== f.id) })}>×</button></span>)}
                {draft.files.length < 3 && <label className="btn-secondary cursor-pointer">Attach file<input type="file" className="sr-only" accept={ATTACHMENT_ACCEPT} disabled={busy} aria-label="Attach a file" onChange={(e) => { const f = e.target.files?.[0]; e.target.value = ''; void attach(f); }} /></label>}
              </div>
              <p className="text-neutral-500 text-xs">Your signature, address and an unsubscribe link are added for you.</p>
              <div className="flex flex-wrap gap-2"><button type="button" className="btn-primary" disabled={busy || !writeOk} title={writeOk ? 'Saves your draft and moves on' : 'Add a name, subject and message first'} onClick={() => void go('who')}>Next: who gets it</button><button type="button" className="btn-secondary" onClick={() => { setDraft(null); void reload(); }}>Close</button></div>
            </div>
          )}

          {step === 'who' && (
            <div className="flex flex-col gap-4 mt-4">
              <div>
                <div className="text-sm font-semibold mb-2">Choose a list</div>
                <div className="rev-campaign-lists">
                  {LISTS.map((l) => (
                    <button key={l.id} type="button" className="rev-campaign-list" aria-pressed={listOf(draft.audience.list === 'picked' && pickFrom ? { ...draft.audience, ...pickFrom } : draft.audience) === l.id} onClick={() => chooseList(l.id)}>
                      <strong>{l.label}</strong><span>{l.hint}</span>
                    </button>
                  ))}
                </div>
                {draft.audience.list === 'picked' && <p className="text-sm mt-2"><strong>Your own pick:</strong> {draft.audience.contactIds.length} ticked. <button type="button" className="rev-link" onClick={() => chooseList(LISTS.find((l) => pickFrom && l.list === pickFrom.list && l.groups.join() === pickFrom.groups.join())?.id ?? 'leads')}>Undo my changes</button></p>}
              </div>
              <div className="flex flex-wrap gap-2 items-center text-sm">
                {KINDS.map((k) => <button key={k.v} type="button" className="rev-chip" aria-pressed={draft.audience.kind === k.v} onClick={() => setAudience({ kind: k.v })}>{k.l}</button>)}
              </div>
              {draft.audience.kind === 'person' && <p className="rev-action-hint">UK rules: individuals can only get marketing emails if they're your customers (or have said yes). Individual leads are left out for you.</p>}
              <details className="text-sm">
                <summary className="cursor-pointer text-neutral-600">More filters</summary>
                <div className="flex flex-col gap-3 mt-2">
                  {draft.audience.groups.includes('leads') && (
                    <div className="flex flex-wrap gap-2 items-center"><span className="text-neutral-600">Leads at:</span>
                      <button type="button" className="rev-chip" aria-pressed={draft.audience.stages.length === 0} onClick={() => setAudience({ stages: [] })}>Any stage</button>
                      {STAGES.map((st) => <button key={st.v} type="button" className="rev-chip" aria-pressed={draft.audience.stages.includes(st.v)} onClick={() => setAudience({ stages: toggle(draft.audience.stages, st.v) })}>{st.l}</button>)}
                    </div>
                  )}
                  {draft.audience.list !== 'in_sequence' && <label className="flex items-center gap-2"><input type="checkbox" checked={draft.audience.skipInSequence} onChange={(e) => setAudience({ skipInSequence: e.target.checked })} />Skip people already getting follow-up emails</label>}
                </div>
              </details>
              <div className="rev-campaign-count" role="status">
                {preview ? <><span className="rev-campaign-big">{preview.will_send}</span> {preview.will_send === 1 ? 'person' : 'people'} will get it
                  {left > 0 && <span className="block text-neutral-600 text-xs mt-1">Left out: {[preview.skipped.suppressed && `${preview.skipped.suppressed} unsubscribed or blocked`, preview.skipped.not_company && `${preview.skipped.not_company} not a company (UK rules)`, preview.skipped.in_sequence && `${preview.skipped.in_sequence} in follow-ups`].filter(Boolean).join(' · ')}</span>}</>
                  : <span className="text-neutral-600">Counting…</span>}
              </div>
              <div>
                <button type="button" className="rev-link text-sm" aria-expanded={showPeople} onClick={() => setShowPeople((v) => !v)}>{showPeople ? 'Hide the list' : 'See who, and untick anyone'}</button>
                {showPeople && (people === null ? <p className="text-neutral-600 text-sm mt-2">Loading…</p> : (
                  <ul className="rev-campaign-people mt-2" aria-label="People on this list">
                    {people.length === 0 && <li className="text-neutral-600">Nobody on this list yet.</li>}
                    {people.map((p) => {
                      const on = !p.reason && (draft.audience.list !== 'picked' || draft.audience.contactIds.includes(p.contact_id));
                      return (
                        <li key={p.contact_id} className={p.reason ? 'is-out' : ''}>
                          <label className="flex items-center gap-3">
                            <input type="checkbox" checked={on} disabled={Boolean(p.reason)} onChange={() => tick(p)} aria-label={`Send to ${p.contact_name || p.email}`} />
                            <span className="min-w-0"><span className="block truncate font-medium">{p.contact_name || p.email}{p.company && p.company !== p.contact_name ? ` · ${p.company}` : ''}</span>
                              <span className="block truncate text-xs text-neutral-500">{p.reason ? `${WHY[p.reason]} · ` : ''}{p.email}{p.score !== null ? ` · score ${p.score}` : ''}{p.customer ? ' · customer' : ''}</span></span>
                          </label>
                        </li>
                      );
                    })}
                  </ul>))}
              </div>
              <div className="flex flex-wrap gap-2"><button type="button" className="btn-primary" disabled={busy || !preview?.will_send} onClick={() => void go('send')}>Next: check & send</button><button type="button" className="btn-secondary" onClick={() => setStep('write')}>Back</button></div>
            </div>
          )}

          {step === 'send' && (
            <div className="flex flex-col gap-4 mt-4">
              <div className="rev-campaign-mail" aria-label="Email preview">
                <div className="rev-campaign-mail-head">
                  <div><span className="text-neutral-500">From</span> {s.senderName ?? 'You'} {s.senderEmail ? `<${s.senderEmail}>` : ''}</div>
                  <div><span className="text-neutral-500">To</span> {person.email} <span className="text-neutral-500 text-xs">(only them)</span></div>
                  <div className="font-semibold mt-1">{personalise(draft.subject, person)}</div>
                </div>
                <div className="rev-campaign-mail-brand">{s.senderEmail?.toLowerCase().endsWith('@revivementors.com') ? <img src="/email/rev-web-logo.gif" width={150} height={143} alt="REV WEB" /> : s.senderName ?? 'Your business'}</div>
                <div className="rev-campaign-mail-body">{personalise(draft.body, person).trim()}
                  {s.signature && `\n\n${s.signature}`}
                  <span className="rev-campaign-mail-foot">{`${s.senderName ?? ''}\n${s.businessAddress ?? ''}\nDon't want these emails? Unsubscribe`}</span>
                  {draft.files.length > 0 && <span className="block mt-2">{draft.files.map((f) => `📎 ${f.name}`).join('   ')}</span>}
                </div>
                {preview && preview.sample.length > 1 && <div className="flex items-center gap-2 text-sm mt-2"><button type="button" className="rev-chip" aria-label="Previous person" onClick={() => setSample((sample + preview.sample.length - 1) % preview.sample.length)}>‹</button><span className="text-neutral-600">As {person.contact_name || person.email} sees it</span><button type="button" className="rev-chip" aria-label="Next person" onClick={() => setSample((sample + 1) % preview.sample.length)}>›</button></div>}
              </div>
              <div><div className="flex flex-wrap gap-2 items-center"><button type="button" className="btn-secondary" disabled={busy || !s.steps.mailbox || !s.steps.allowed} onClick={() => void sendTest()}>Send me a test</button></div>
                <p className="rev-action-hint">{s.steps.mailbox ? `Sends one copy to ${s.senderEmail} only, within 15 minutes.` : 'Needs your Outlook connected first (steps below).'}</p></div>
              <fieldset className="flex flex-col gap-2 text-sm">
                <legend className="font-semibold">When</legend>
                <label className="flex items-center gap-2"><input type="radio" name="when" checked={!later} onChange={() => setLater('')} />Now</label>
                <label className="flex items-center gap-2 flex-wrap"><input type="radio" name="when" checked={Boolean(later)} onChange={() => { const t = new Date(Date.now() + 86400000); t.setHours(s.sendFromHour, 0, 0, 0); setLater(new Date(t.getTime() - t.getTimezoneOffset() * 60000).toISOString().slice(0, 16)); }} />Later
                  {later && <input type="datetime-local" aria-label="Start sending at" value={later} onChange={(e) => setLater(e.target.value)} />}</label>
              </fieldset>
              <p className="text-neutral-600 text-sm">Sent gently between {s.sendFromHour}:00 and {s.sendUntilHour}:00, up to {s.campaignDailyLimit} a day, so Outlook stays happy. {preview ? (days === 1 ? 'Done the same day.' : `Takes about ${days} days.`) : ''}</p>
              {confirming?.kind === 'send'
                ? <div className="rev-campaign-confirm" role="alertdialog" aria-label="Confirm send"><p>Send to <strong>{preview?.will_send ?? 0} people</strong> from {s.senderEmail}{later ? `, starting ${when(new Date(later).toISOString())}` : ''}?</p>
                  <div className="flex gap-2 mt-2"><button type="button" className="btn-primary" disabled={busy} onClick={() => void start()}>Yes, send</button><button type="button" className="btn-secondary" onClick={() => setConfirming(null)}>Not yet</button></div></div>
                : <div><div className="flex flex-wrap gap-2"><button type="button" className="btn-primary" disabled={busy || !s.ready || !preview?.will_send} onClick={() => setConfirming({ kind: 'send' })}>{later ? 'Schedule' : 'Send'} to {preview?.will_send ?? 0} people</button><button type="button" className="btn-secondary" onClick={() => setStep('who')}>Back</button></div>
                  {s.ready ? <p className="rev-action-hint">You'll be asked to confirm before anything is sent.</p> : <div className="mt-3"><ReadySteps steps={s.steps} /></div>}</div>}
                {notice && <p role={notice.tone === 'error' ? 'alert' : 'status'} className={`text-sm ${notice.tone === 'error' ? 'text-red-700' : 'text-green-700 rev-done'}`}>{notice.text}</p>}
            </div>
          )}
        </div>
      )}

      {!draft && (state.campaigns.every((c) => c.status === 'cancelled' && !c.startedAt)
        ? <p className="rev-campaign-empty mt-4">No campaigns yet. Press <strong>New campaign</strong> to write your first.</p>
        : <ul className="mt-4 flex flex-col gap-3">
          {state.campaigns.filter((c) => !(c.status === 'cancelled' && !c.startedAt)).map((c) => {
            const done = c.sent + c.failed + c.blocked, pct = c.total ? Math.round((done / c.total) * 100) : 0;
            const scheduled = c.status === 'sending' && c.sendAfter && Date.parse(c.sendAfter) > Date.now();
            return (
              <li key={c.id} className="rev-campaign-card">
                <div className="flex flex-wrap items-start justify-between gap-2">
                  <div className="min-w-0"><strong>{c.name}</strong> <span className={`rev-campaign-pill is-${c.status}`}>{scheduled ? 'Scheduled' : STATUS[c.status]}</span>
                    <div className="text-neutral-600 text-sm truncate">{readable(c.subject)}</div></div>
                  <div className="flex flex-wrap gap-2">
                    {c.status === 'draft' && <button type="button" className="btn-secondary" onClick={() => open(c)}>Open</button>}
                    {c.status === 'sending' && <button type="button" className="btn-secondary" disabled={busy} onClick={() => void status(c.id, 'pause', 'Paused.')}>Pause</button>}
                    {c.status === 'paused' && <button type="button" className="btn-secondary" disabled={busy} onClick={() => void status(c.id, 'resume', 'Sending again.')}>Resume</button>}
                    {['draft', 'sending', 'paused'].includes(c.status) && (confirming?.kind === 'stop' && confirming.id === c.id
                      ? <><button type="button" className="btn-primary" disabled={busy} onClick={() => void status(c.id, 'cancel', c.status === 'draft' ? 'Draft removed.' : 'Stopped. Nobody else will get it.')}>{c.status === 'draft' ? 'Yes, remove' : 'Yes, stop'}</button><button type="button" className="btn-secondary" onClick={() => setConfirming(null)}>Keep</button></>
                      : <button type="button" className="btn-secondary" disabled={busy} onClick={() => setConfirming({ kind: 'stop', id: c.id })}>{c.status === 'draft' ? 'Remove' : 'Stop'}</button>)}
                  </div>
                </div>
                {c.status !== 'draft' && (<>
                  <div className="rev-campaign-bar" role="progressbar" aria-label={`${c.name} progress`} aria-valuemin={0} aria-valuemax={100} aria-valuenow={pct}><span style={{ width: `${pct}%` }} /></div>
                  <div className="rev-campaign-stats text-sm">
                    <span><b>{c.sent}</b> of {c.total} sent</span>
                    <span><b>{c.replied}</b> replied</span>
                    <span><b>{c.unsubscribed}</b> unsubscribed</span>
                    {c.failed > 0 && <span className="text-red-700"><b>{c.failed}</b> not delivered</span>}
                    {scheduled && <span className="text-neutral-600">Starts {when(c.sendAfter!)}</span>}
                  </div>
                </>)}
                {c.testsWaiting > 0 && <p className="text-neutral-500 text-xs mt-1">Test email on its way.</p>}
              </li>
            );
          })}
        </ul>)}

      {!draft && (
        <div className="mt-4 text-sm text-neutral-600 flex flex-wrap items-center gap-2">
          {editLimit === null
            ? <>Up to {s.campaignDailyLimit} campaign emails a day. <button type="button" className="rev-link" onClick={() => setEditLimit(s.campaignDailyLimit)}>Change</button></>
            : <><label className="flex items-center gap-2">Emails a day<input type="number" min={1} max={500} value={editLimit} onChange={(e) => setEditLimit(Number(e.target.value))} /></label>
              <button type="button" className="btn-primary" disabled={busy || editLimit < 1 || editLimit > 500} onClick={() => void saveLimit()}>Save</button><button type="button" className="btn-secondary" onClick={() => setEditLimit(null)}>Cancel</button>
              <span className="text-xs block w-full">Up to 500. Follow-up emails count too. Keep it low while info@ is new to bulk sending.</span></>}
        </div>
      )}
    </section>
  );
};

// Plain steps to get sending working, ticked off as they're done.
const ReadySteps: React.FC<{ steps: { mailbox: boolean; allowed: boolean; details: boolean; on: boolean } }> = ({ steps }) => {
  const toSettings = () => document.getElementById('email-sequences-heading')?.scrollIntoView({ behavior: 'smooth', block: 'start' });
  const items: [boolean, string][] = [
    [steps.mailbox, 'Connect your Outlook (REV page), then choose it under Send from'],
    [steps.allowed, 'Press Allow sending'],
    [steps.details, 'Add your sender name and business address (Sender and limits)'],
    [steps.on, 'Turn sending on'],
  ];
  return (
    <div className="rev-campaign-ready mt-3" role="note">
      <strong>To send, finish these in Follow-up emails:</strong>
      <ul>{items.map(([done, text]) => <li key={text}><span aria-hidden="true">{done ? '✅' : '⬜'}</span><span className={done ? 'line-through opacity-60' : ''}>{text}</span><span className="sr-only">{done ? ' (done)' : ' (to do)'}</span></li>)}</ul>
      <button type="button" className="rev-link mt-2" onClick={toSettings}>Take me there</button>
    </div>
  );
};
