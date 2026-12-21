import React, { useCallback, useEffect, useState } from 'react';
import { whatsappApi, type WhatsAppApi, type WhatsAppMessage, type WhatsAppState } from '@/services/whatsappClient';
import '@/styles/rev-brand.css';

// WhatsApp chat (Meta WhatsApp Business Platform). Customers message the business's own number;
// replies are free-form for 24 hours after their last message (Meta's rule).
const MESSAGES: Record<string, string> = {
  not_allowed: 'Only an owner or admin can change this.',
  stale: 'Someone else changed this. Reload and try again.',
  number_in_use: 'That number is connected to another business.',
  whatsapp_off: 'WhatsApp is off. Turn it on first.',
  window_closed: 'More than 24 hours since their last message. WhatsApp only allows a reply once they message again.',
  limit_reached: "This month's WhatsApp limit is used.",
  send_failed: 'WhatsApp did not accept the message. Try again.',
  invalid: 'Check the details and try again.',
  unavailable: 'Not saved. Try again.',
};
const DAY = 86400000;
const time = (iso: string) => new Date(iso).toLocaleString('en-GB', { day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit' });
const TICKS: Record<string, string> = { sending: '…', sent: '✓', delivered: '✓✓', read: '✓✓ read', failed: 'not sent' };

export const WhatsAppPanel: React.FC<{ workspaceId: string; api?: WhatsAppApi; now?: () => number }> = ({ workspaceId, api = whatsappApi, now = Date.now }) => {
  const [state, setState] = useState<WhatsAppState | null>(null);
  const [loadFailed, setLoadFailed] = useState(false);
  const [open, setOpen] = useState<string | null>(null);
  const [thread, setThread] = useState<WhatsAppMessage[]>([]);
  const [draft, setDraft] = useState('');
  const [busy, setBusy] = useState(false);
  const [notice, setNotice] = useState<{ tone: 'ok' | 'error'; text: string } | null>(null);
  const [form, setForm] = useState<{ phoneNumberId: string; displayNumber: string; monthlyLimit: number } | null>(null);

  const reload = useCallback(async () => {
    try { setState(await api.load(workspaceId)); setLoadFailed(false); } catch { setLoadFailed(true); }
  }, [api, workspaceId]);
  const loadThread = useCallback(async (id: string) => { try { setThread(await api.messages(workspaceId, id)); } catch { setThread([]); } }, [api, workspaceId]);
  useEffect(() => { void reload(); const t = window.setInterval(() => { void reload(); }, 30000); return () => window.clearInterval(t); }, [reload]);
  useEffect(() => { if (open) void loadThread(open); }, [open, loadThread, state]);

  const run = async (body: Record<string, unknown>, done?: string) => {
    setBusy(true); setNotice(null);
    const result = await api.call({ workspaceId, ...body });
    setBusy(false);
    if (result.ok) { if (done) setNotice({ tone: 'ok', text: done }); await reload(); return true; }
    setNotice({ tone: 'error', text: MESSAGES[result.code] ?? MESSAGES.unavailable }); return false;
  };
  const openChat = (id: string) => { setOpen(id); setDraft(''); setNotice(null); void api.call({ workspaceId, action: 'read', conversationId: id }); };
  const send = async () => {
    if (!open || !draft.trim()) return;
    if (await run({ action: 'send', conversationId: open, requestId: crypto.randomUUID(), body: draft })) { setDraft(''); await loadThread(open); }
  };
  const saveSettings = (enabled: boolean) => {
    const f = form ?? { phoneNumberId: state?.settings?.phoneNumberId ?? '', displayNumber: state?.settings?.displayNumber ?? '', monthlyLimit: state?.settings?.monthlyLimit ?? 1000 };
    return run({ action: 'settings', phoneNumberId: f.phoneNumberId.trim(), displayNumber: f.displayNumber.trim() || null, enabled, monthlyLimit: f.monthlyLimit, expectedVersion: state?.settings?.version ?? 0 }, enabled ? 'WhatsApp is on.' : 'Saved. WhatsApp is off.').then((ok) => { if (ok) setForm(null); });
  };

  if (loadFailed) return <section className="rev-hub-surface p-4 my-4"><h2 className="text-xl font-semibold">WhatsApp</h2><p className="text-neutral-600">Couldn't load. <button type="button" className="btn-secondary ml-2" onClick={() => void reload()}>Retry</button></p></section>;
  if (!state) return <section className="rev-hub-surface p-4 my-4"><h2 className="text-xl font-semibold">WhatsApp</h2><p className="text-neutral-600">Loading…</p></section>;

  const s = state.settings;
  const chat = state.conversations.find((c) => c.id === open) ?? null;
  const windowOpen = Boolean(chat?.lastInboundAt && now() - Date.parse(chat.lastInboundAt) < DAY);
  const f = form ?? { phoneNumberId: s?.phoneNumberId ?? '', displayNumber: s?.displayNumber ?? '', monthlyLimit: s?.monthlyLimit ?? 1000 };

  return (
    <section className="rev-hub-surface p-4 my-4 rev-whatsapp" aria-labelledby="whatsapp-heading">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div>
          <h2 id="whatsapp-heading" className="text-xl font-semibold">WhatsApp</h2>
          <p className="text-neutral-600 text-sm">Chat with customers who message your WhatsApp number.</p>
        </div>
        <span role="status" className={`rev-email-switch ${s?.enabled ? 'is-on' : 'is-off'}`}>{s?.enabled ? `On${s.displayNumber ? ` · ${s.displayNumber}` : ''}` : 'Off'}</span>
      </div>
      {notice && <p role={notice.tone === 'error' ? 'alert' : 'status'} className={`mt-3 text-sm ${notice.tone === 'error' ? 'text-red-700' : 'text-green-700'}`}>{notice.text}</p>}

      {(!s || form) ? (
        <form className="mt-4 grid gap-3 sm:grid-cols-3" aria-label="Connect WhatsApp" onSubmit={(e) => { e.preventDefault(); void saveSettings(true); }}>
          <label className="flex flex-col text-sm">Phone number ID (from Meta)<input type="text" inputMode="numeric" maxLength={30} value={f.phoneNumberId} onChange={(e) => setForm({ ...f, phoneNumberId: e.target.value })} /></label>
          <label className="flex flex-col text-sm">Your WhatsApp number<input type="text" maxLength={30} placeholder="+44 7…" value={f.displayNumber} onChange={(e) => setForm({ ...f, displayNumber: e.target.value })} /></label>
          <label className="flex flex-col text-sm">Messages a month (max)<input type="number" min={0} max={100000} value={f.monthlyLimit} onChange={(e) => setForm({ ...f, monthlyLimit: Number(e.target.value) })} /></label>
          <div className="sm:col-span-3 flex gap-2"><button type="submit" className="btn-primary" disabled={busy || !/^[0-9]{5,30}$/.test(f.phoneNumberId.trim())}>Connect and turn on</button>{s && <button type="button" className="btn-secondary" onClick={() => setForm(null)}>Cancel</button>}</div>
        </form>
      ) : (
        <div className="mt-4 flex flex-wrap gap-2">
          {s.enabled ? <button type="button" className="btn-secondary" disabled={busy} onClick={() => void saveSettings(false)}>Turn WhatsApp off</button> : <button type="button" className="btn-primary" disabled={busy} onClick={() => void saveSettings(true)}>Turn WhatsApp on</button>}
          <button type="button" className="btn-secondary" onClick={() => setForm(f)}>Number and limits</button>
        </div>
      )}

      {s && (
        <div className="mt-4 grid gap-3 md:grid-cols-[minmax(200px,1fr)_2fr]">
          <ul aria-label="Chats" className="flex flex-col gap-2">
            {state.conversations.length === 0 && <li className="text-neutral-600 text-sm">No chats yet. Messages to your WhatsApp number show here.</li>}
            {state.conversations.map((c) => (
              <li key={c.id}><button type="button" className={`rev-email-row w-full text-left ${c.id === open ? 'is-open' : ''}`} onClick={() => openChat(c.id)}>
                <span><strong>{c.name ?? `+${c.waId}`}</strong> <span className="text-neutral-600 text-sm">· {time(c.lastMessageAt)}</span></span>
                {c.unread > 0 && <span className="rev-wa-unread" aria-label={`${c.unread} unread`}>{c.unread}</span>}
              </button></li>
            ))}
          </ul>
          {chat ? (
            <div className="rev-wa-thread flex flex-col gap-2" aria-label={`Chat with ${chat.name ?? chat.waId}`}>
              <div className="flex flex-col gap-2 max-h-96 overflow-y-auto">
                {thread.map((m) => (
                  <p key={m.id} className={`rev-wa-bubble ${m.direction === 'outbound' ? 'is-out' : 'is-in'}`}>
                    {m.body ?? '[message]'}<span className="block text-xs text-neutral-500">{time(m.createdAt)}{m.direction === 'outbound' ? ` · ${TICKS[m.status] ?? m.status}` : ''}</span>
                  </p>
                ))}
              </div>
              {windowOpen ? (
                <form className="flex gap-2" onSubmit={(e) => { e.preventDefault(); void send(); }}>
                  <textarea aria-label="Reply" rows={2} maxLength={4096} className="grow" value={draft} onChange={(e) => setDraft(e.target.value)} />
                  <button type="submit" className="btn-primary" disabled={busy || !draft.trim() || !s.enabled}>Send</button>
                </form>
              ) : <p className="text-sm text-neutral-600">More than 24 hours since their last message. You can reply once they message again.</p>}
            </div>
          ) : state.conversations.length > 0 && <p className="text-neutral-600 text-sm">Pick a chat.</p>}
        </div>
      )}
    </section>
  );
};
