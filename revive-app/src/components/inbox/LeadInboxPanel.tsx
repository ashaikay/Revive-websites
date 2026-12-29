import { useCallback, useEffect, useState } from 'react';
import { formatTime, leadInboxApi, timesText, type Conversation, type InboxState, type LeadInboxApi } from '@/services/leadInboxClient';

const REFUSED: Record<string, string> = {
  mailbox_unavailable: 'Your mailbox needs reconnecting. See your mailbox in Follow-up emails.',
  not_allowed: 'You do not have access to Leads in this business.',
  stale: 'This message has changed. Refresh and try again.',
  send_failed: 'Your mailbox did not send it. Try again in a minute.',
};
const ago = (iso: string) => { const m = Math.round((Date.now() - Date.parse(iso)) / 60000); return m < 60 ? `${Math.max(m, 1)} min ago` : m < 1440 ? `${Math.round(m / 60)} h ago` : formatTime(iso); };

export function LeadInboxPanel({ workspaceId, api = leadInboxApi }: { workspaceId: string; api?: LeadInboxApi }) {
  const [state, setState] = useState<InboxState | null>(null);
  const [failed, setFailed] = useState(false);
  const [open, setOpen] = useState<string | null>(null);
  const [draft, setDraft] = useState('');
  const [busy, setBusy] = useState<'send' | 'times' | 'done' | 'block' | null>(null);
  const [note, setNote] = useState<{ tone: 'ok' | 'error'; text: string } | null>(null);
  const [blocking, setBlocking] = useState(false);
  const [requestId, setRequestId] = useState(() => crypto.randomUUID());

  const load = useCallback(async () => {
    try { setState(await api.load(workspaceId)); setFailed(false); } catch { setFailed(true); }
  }, [api, workspaceId]);
  useEffect(() => { void load(); const t = setInterval(() => { void load(); }, 60000); return () => clearInterval(t); }, [load]);

  const conv: Conversation | undefined = state?.conversations.find((c) => c.contactId === open);
  const lastIn = conv ? [...conv.messages].reverse().find((m) => m.direction === 'in') : undefined;
  const openConv = (id: string | null) => { setOpen(id); setDraft(''); setNote(null); setBlocking(false); setRequestId(crypto.randomUUID()); };

  const send = async () => {
    if (!lastIn || !draft.trim() || busy) return;
    setBusy('send'); setNote(null);
    const r = await api.reply(workspaceId, lastIn.id, draft.trim(), requestId);
    setBusy(null);
    if (r.ok) { setDraft(''); setRequestId(crypto.randomUUID()); setNote({ tone: 'ok', text: 'Sent from your mailbox.' }); await load(); }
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
      {state && !state.mailbox && <p className="mt-3 text-sm text-neutral-700">Connect your mailbox in Follow-up emails, and replies from your leads show here.</p>}
      {state?.mailbox && !state.status && (
        <p className="mt-3 text-sm text-neutral-700">Your mailbox is connected. REV checks it about every 15 minutes while sending is on, and replies from your leads show here after the first check.</p>
      )}
      {state?.mailbox && state.status && state.status !== 'on' && (
        <p className="mt-3 text-sm rounded border border-amber-300 bg-amber-50 p-3 text-amber-950" role="alert">
          REV can&apos;t read this mailbox. In Follow-up emails, press <strong>Reconnect</strong> for Outlook or <strong>Change password</strong> for Titan, so REV can show your leads&apos; replies here.
        </p>
      )}
      {state?.mailbox && state.status === 'on' && state.conversations.length === 0 && (
        <p className="mt-3 text-sm text-neutral-600">No replies yet. When a lead writes back, it shows here.</p>
      )}

      {state && state.conversations.length > 0 && !conv && (
        <ul className="mt-4 divide-y divide-neutral-200" aria-label="Conversations">
          {state.conversations.map((c) => {
            const last = c.messages[c.messages.length - 1];
            return (
              <li key={c.contactId}>
                <button type="button" className="w-full text-left py-3 flex gap-3 items-start hover:bg-neutral-50 rounded" onClick={() => openConv(c.contactId)} aria-label={`Open conversation with ${c.name}`}>
                  <span className={`mt-2 h-2 w-2 rounded-full shrink-0 ${c.unread ? 'bg-indigo-600' : 'bg-transparent'}`} aria-hidden="true" />
                  <span className="flex-1 min-w-0">
                    <span className="flex justify-between gap-2"><span className={`truncate ${c.unread ? 'font-bold' : 'font-medium'}`}>{c.name}{c.company ? ` · ${c.company}` : ''}{c.blocked && <span className="font-normal text-neutral-500"> · Do not contact</span>}</span><span className="text-xs text-neutral-500 shrink-0">{ago(c.lastAt)}</span></span>
                    <span className="block text-sm text-neutral-600 truncate">{last.direction === 'out' ? 'You: ' : ''}{last.body || last.subject || '(no text)'}</span>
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
              <label className="text-sm flex flex-col gap-1">Your reply
                <textarea className="input min-h-[120px]" value={draft} maxLength={10000} onChange={(e) => setDraft(e.target.value)} placeholder={`Reply to ${conv.name.split(' ')[0]}…`} />
              </label>
              <p className="text-xs text-neutral-500">Sent from your mailbox, with your signature, in the same email thread.</p>
              <div className="flex flex-wrap gap-2">
                <button type="button" className="btn-primary" disabled={!draft.trim() || busy !== null} onClick={() => void send()}>{busy === 'send' ? 'Sending…' : 'Send reply'}</button>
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
