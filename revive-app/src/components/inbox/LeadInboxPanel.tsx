import { useCallback, useEffect, useState } from 'react';
import { formatTime, leadInboxApi, timesText, type AssistantDraft, type Conversation, type InboxState, type LeadInboxApi } from '@/services/leadInboxClient';

const REFUSED: Record<string, string> = {
  mailbox_unavailable: 'Your Outlook needs reconnecting. Press Reconnect next to your mailbox in Follow-up emails.',
  not_allowed: 'You do not have access to Leads in this business.',
  stale: 'This message has changed. Refresh and try again.',
  send_failed: 'Outlook did not send it. Try again in a minute.',
};
const ASSIST: Record<string, string> = {
  off: 'The assistant isn’t switched on yet.',
  not_allowed: 'You do not have access to Leads in this business.',
  business_required: 'Fill in Your business first, so replies use your real services and prices.',
  limit: 'You have used this month’s prepared replies.',
  busy: 'Already preparing this one. Try again in a minute.',
  stale: 'This message has changed. Refresh and try again.',
};
const KIND: Record<AssistantDraft['kind'], { label: string; tone: string }> = {
  sales: { label: 'Sales', tone: 'bg-indigo-100 text-indigo-900' },
  service: { label: 'Customer service', tone: 'bg-emerald-100 text-emerald-900' },
  needs_you: { label: 'Needs you', tone: 'bg-amber-100 text-amber-950' },
};
const Badge = ({ draft }: { draft: AssistantDraft }) => (
  <span className="inline-flex flex-wrap gap-1 text-xs font-medium">
    <span className={`rounded-full px-2 py-0.5 ${KIND[draft.kind].tone}`}>{KIND[draft.kind].label}</span>
    {draft.urgent && <span className="rounded-full px-2 py-0.5 bg-red-100 text-red-900">Urgent</span>}
  </span>
);
const newestIn = (c: Conversation) => [...c.messages].reverse().find((m) => m.direction === 'in');
const PREPARE_AT_ONCE = 10;
const ago = (iso: string) => { const m = Math.round((Date.now() - Date.parse(iso)) / 60000); return m < 60 ? `${Math.max(m, 1)} min ago` : m < 1440 ? `${Math.round(m / 60)} h ago` : formatTime(iso); };

export function LeadInboxPanel({ workspaceId, api = leadInboxApi }: { workspaceId: string; api?: LeadInboxApi }) {
  const [state, setState] = useState<InboxState | null>(null);
  const [failed, setFailed] = useState(false);
  const [open, setOpen] = useState<string | null>(null);
  const [draft, setDraft] = useState('');
  const [busy, setBusy] = useState<'send' | 'times' | 'done' | 'block' | 'assist' | null>(null);
  const [note, setNote] = useState<{ tone: 'ok' | 'error'; text: string } | null>(null);
  const [blocking, setBlocking] = useState(false);
  const [requestId, setRequestId] = useState(() => crypto.randomUUID());

  const load = useCallback(async () => {
    try { setState(await api.load(workspaceId)); setFailed(false); } catch { setFailed(true); }
  }, [api, workspaceId]);
  useEffect(() => { void load(); const t = setInterval(() => { void load(); }, 60000); return () => clearInterval(t); }, [load]);

  const conv: Conversation | undefined = state?.conversations.find((c) => c.contactId === open);
  const lastIn = conv ? newestIn(conv) : undefined;
  const drafts = state?.drafts ?? {};
  const prepared = lastIn?.status === 'new' ? drafts[lastIn.id] : undefined;
  const assistantOn = state?.assistant?.enabled === true;
  const openConv = (id: string | null) => {
    // A message still waiting for an answer opens with its prepared reply, ready to check.
    const next = state?.conversations.find((c) => c.contactId === id);
    const message = next && newestIn(next);
    setOpen(id); setDraft(message?.status === 'new' ? drafts[message.id]?.reply ?? '' : ''); setNote(null); setBlocking(false); setRequestId(crypto.randomUUID());
  };

  const send = async () => {
    if (!lastIn || !draft.trim() || busy) return;
    setBusy('send'); setNote(null);
    const r = await api.reply(workspaceId, lastIn.id, draft.trim(), requestId);
    setBusy(null);
    if (r.ok) { setDraft(''); setRequestId(crypto.randomUUID()); setNote({ tone: 'ok', text: 'Sent from your Outlook.' }); await load(); }
    else { setRequestId(crypto.randomUUID()); setNote({ tone: 'error', text: REFUSED[r.code] ?? 'Not sent. Try again.' }); }
  };
  const addTimes = async () => {
    if (busy) return;
    setBusy('times'); setNote(null);
    try {
      const text = timesText(await api.freeTimes(workspaceId));
      if (text) setDraft((d) => (d.trim() ? `${d.trim()}\n\n` : '') + text);
      else setNote({ tone: 'error', text: 'No free times in your calendar this week.' });
    } catch { setNote({ tone: 'error', text: 'Could not check your calendar. Type your times instead.' }); }
    setBusy(null);
  };
  const prepare = async () => {
    if (!lastIn || busy) return;
    setBusy('assist'); setNote(null);
    const r = await api.prepare(workspaceId, lastIn.id);
    if (r.ok) { setDraft(r.draft.reply); await load(); }
    else setNote({ tone: 'error', text: ASSIST[r.code] ?? 'Could not prepare a reply. Write it yourself, or try again.' });
    setBusy(null);
  };
  const waiting = (state?.conversations ?? []).flatMap((c) => { const m = newestIn(c); return m?.status === 'new' && !drafts[m.id] ? [m.id] : []; }).slice(0, PREPARE_AT_ONCE);
  const prepareAll = async () => {
    if (busy || !waiting.length) return;
    setBusy('assist'); setNote(null);
    let done = 0; let stopped: string | null = null;
    for (const id of waiting) {
      const r = await api.prepare(workspaceId, id);
      if (!r.ok) { stopped = ASSIST[r.code] ?? 'Could not prepare them all. Try again.'; break; }
      done++;
    }
    await load(); setBusy(null);
    setNote(stopped ? { tone: 'error', text: stopped } : { tone: 'ok', text: `${done} ${done === 1 ? 'reply' : 'replies'} ready to check. Nothing has been sent.` });
  };
  const switchAssistant = async (enabled: boolean) => {
    if (busy) return;
    setBusy('assist'); setNote(null);
    if (await api.setAssistant(workspaceId, enabled)) await load(); else setNote({ tone: 'error', text: 'Only an owner or admin can change this.' });
    setBusy(null);
  };
  const markDone = async () => {
    if (!conv || busy) return;
    setBusy('done');
    const news = conv.messages.filter((m) => m.direction === 'in' && m.status === 'new');
    const ok = (await Promise.all(news.map((m) => api.setStatus(workspaceId, m.id, 'done')))).every(Boolean);
    setBusy(null);
    if (ok) { openConv(null); await load(); } else setNote({ tone: 'error', text: 'Could not update. Try again.' });
  };

  const block = async () => {
    if (!conv || busy) return;
    setBusy('block'); setNote(null);
    const ok = await api.doNotContact(workspaceId, conv.contactId);
    setBusy(null); setBlocking(false);
    setNote(ok ? { tone: 'ok', text: 'On your do-not-contact list. REV won’t email them.' } : { tone: 'error', text: 'Could not update. Try again.' });
    if (ok) await load();
  };

  const unread = state?.conversations.reduce((n, c) => n + c.unread, 0) ?? 0;
  return (
    <section className="card p-6 rev-motion-in" aria-labelledby="lead-inbox-heading">
      <div className="flex flex-wrap items-baseline justify-between gap-2">
        <h2 id="lead-inbox-heading" className="text-xl font-bold text-neutral-900">Inbox{unread > 0 && <span className="ml-2 align-middle text-xs rounded-full bg-indigo-600 text-white px-2 py-0.5">{unread} new</span>}</h2>
        {state?.mailbox && <p className="text-sm text-neutral-600">Replies from your leads to {state.mailbox}</p>}
      </div>

      {failed && <p className="mt-3 text-sm text-red-700" role="alert">Could not load your inbox. Refresh the page.</p>}
      {state && !state.mailbox && <p className="mt-3 text-sm text-neutral-700">Open Outlook settings at the top of this page to connect, and replies from your leads show here.</p>}
      {state?.mailbox && state.status !== 'on' && (
        <p className="mt-3 text-sm rounded border border-amber-300 bg-amber-50 p-3 text-amber-950" role="alert">
          Press <strong>Reconnect</strong> next to your mailbox in Follow-up emails, so REV can show your leads&apos; replies here.
        </p>
      )}
      {state?.mailbox && state.status === 'on' && state.conversations.length === 0 && (
        <p className="mt-3 text-sm text-neutral-600">No replies yet. When a lead writes back, it shows here.</p>
      )}

      {state?.assistant && state.mailbox && !conv && (
        <div className="mt-4 rounded border border-neutral-200 p-3 flex flex-wrap items-center justify-between gap-2">
          <p className="text-sm">{assistantOn ? 'The assistant prepares replies. You check and send them.' : 'Let the assistant sort messages and prepare replies for you to check.'}</p>
          <div className="flex flex-wrap gap-2 items-center">
            {assistantOn && waiting.length > 0 && <button type="button" className="btn-primary" disabled={busy !== null} onClick={() => void prepareAll()}>{busy === 'assist' ? 'Preparing…' : `Prepare ${waiting.length} ${waiting.length === 1 ? 'reply' : 'replies'}`}</button>}
            <button type="button" className={assistantOn ? 'text-sm underline text-neutral-700' : 'btn-secondary'} disabled={busy !== null} onClick={() => void switchAssistant(!assistantOn)}>{assistantOn ? 'Turn off' : 'Turn on assistant'}</button>
          </div>
        </div>
      )}
      {note && !conv && <p className={`mt-3 text-sm ${note.tone === 'ok' ? 'text-green-800' : 'text-red-700'}`} role={note.tone === 'error' ? 'alert' : 'status'}>{note.text}</p>}

      {state && state.conversations.length > 0 && !conv && (
        <ul className="mt-4 divide-y divide-neutral-200" aria-label="Conversations">
          {state.conversations.map((c) => {
            const last = c.messages[c.messages.length - 1];
            const message = newestIn(c);
            const ready = message?.status === 'new' ? drafts[message.id] : undefined;
            return (
              <li key={c.contactId}>
                <button type="button" className="w-full text-left py-3 flex gap-3 items-start hover:bg-neutral-50 rounded" onClick={() => openConv(c.contactId)} aria-label={`Open conversation with ${c.name}`}>
                  <span className={`mt-2 h-2 w-2 rounded-full shrink-0 ${c.unread ? 'bg-indigo-600' : 'bg-transparent'}`} aria-hidden="true" />
                  <span className="flex-1 min-w-0">
                    <span className="flex justify-between gap-2"><span className={`truncate ${c.unread ? 'font-bold' : 'font-medium'}`}>{c.name}{c.company ? ` · ${c.company}` : ''}{c.blocked && <span className="font-normal text-neutral-500"> · Do not contact</span>}</span><span className="text-xs text-neutral-500 shrink-0">{ago(c.lastAt)}</span></span>
                    <span className="block text-sm text-neutral-600 truncate">{last.direction === 'out' ? 'You: ' : ''}{last.body || last.subject || '(no text)'}</span>
                    {ready && <span className="block mt-1"><Badge draft={ready} /></span>}
                  </span>
                </button>
              </li>
            );
          })}
        </ul>
      )}

      {conv && (
        <div className="mt-4 flex flex-col gap-3">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <button type="button" className="text-sm underline text-neutral-700" onClick={() => openConv(null)}>← All messages</button>
            <p className="font-semibold">{conv.name}{conv.company ? ` · ${conv.company}` : ''} <span className="font-normal text-sm text-neutral-600">{conv.email}</span></p>
          </div>
          <ol className="flex flex-col gap-2" aria-label={`Messages with ${conv.name}`}>
            {conv.messages.map((m) => (
              <li key={m.id} className={`max-w-[85%] rounded-lg p-3 text-sm whitespace-pre-wrap ${m.direction === 'in' ? 'self-start bg-neutral-100 text-neutral-900' : 'self-end bg-indigo-600 text-white'}`}>
                {m.from && <span className="block text-xs text-neutral-600 mb-1">From {m.from}</span>}
                {m.subject && m.direction === 'in' && <span className="block font-semibold mb-1">{m.subject}</span>}
                {m.body || '(no text)'}
                <span className={`block mt-1 text-xs ${m.direction === 'in' ? 'text-neutral-500' : 'text-indigo-100'}`}>{formatTime(m.at)}{m.direction === 'out' && m.status === 'failed' ? ' · not sent' : ''}</span>
              </li>
            ))}
          </ol>
          {conv.blocked && <p className="text-sm rounded border border-neutral-300 bg-neutral-50 p-3">On your do-not-contact list. Follow-ups and campaigns are off.</p>}
          {lastIn && (
            <>
              {prepared && (
                <div className="rounded border border-neutral-200 bg-neutral-50 p-3 text-sm flex flex-col gap-1" role="note" aria-label="From the assistant">
                  <Badge draft={prepared} />
                  <p>{prepared.reason}</p>
                  {prepared.nextStep && <p><strong>Next:</strong> {prepared.nextStep}</p>}
                  <p className="text-xs text-neutral-600">Check the prepared reply before you send it.</p>
                </div>
              )}
              <label className="text-sm flex flex-col gap-1">Your reply
                <textarea className="input min-h-[120px]" value={draft} maxLength={10000} onChange={(e) => setDraft(e.target.value)} placeholder={`Reply to ${conv.name.split(' ')[0]}…`} />
              </label>
              <p className="text-xs text-neutral-500">Sent from your Outlook, with your signature, in the same email thread.</p>
              <div className="flex flex-wrap gap-2">
                <button type="button" className="btn-primary" disabled={!draft.trim() || busy !== null} onClick={() => void send()}>{busy === 'send' ? 'Sending…' : 'Send reply'}</button>
                {assistantOn && lastIn.status === 'new' && <button type="button" className="btn-secondary" disabled={busy !== null} onClick={() => void prepare()}>{busy === 'assist' ? 'Preparing…' : prepared ? 'Prepare again' : 'Prepare a reply'}</button>}
                <button type="button" className="btn-secondary" disabled={busy !== null} onClick={() => void addTimes()}>{busy === 'times' ? 'Checking calendar…' : 'Add my free times'}</button>
                {conv.unread > 0 && <button type="button" className="btn-secondary" disabled={busy !== null} onClick={() => void markDone()}>Mark done</button>}
              </div>
            </>
          )}
          {!conv.blocked && (blocking
            ? <div className="flex flex-wrap gap-2 items-center" role="group" aria-label="Do not contact">
                <span className="text-sm">Stop all emails and close this lead?</span>
                <button type="button" className="btn-secondary" disabled={busy !== null} onClick={() => void block()}>Yes, do not contact</button>
                <button type="button" className="text-sm underline" onClick={() => setBlocking(false)}>Cancel</button>
              </div>
            : <button type="button" className="text-sm underline self-start text-neutral-700" onClick={() => setBlocking(true)}>Do not contact</button>)}
          {note && <p className={`text-sm ${note.tone === 'ok' ? 'text-green-800' : 'text-red-700'}`} role={note.tone === 'error' ? 'alert' : 'status'}>{note.text}</p>}
        </div>
      )}
    </section>
  );
}
