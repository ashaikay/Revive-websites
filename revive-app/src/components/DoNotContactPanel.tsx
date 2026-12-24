import { useEffect, useState } from 'react';
import { loadDoNotContact, removeDoNotContact, sameCompanyText, type OptOut } from '@/services/doNotContact';

const HOW: Record<string, string> = { link: 'Pressed unsubscribe', reply: 'Replied “no thanks”', button: 'Added by your team', bounce: 'Email address doesn’t work', match: 'Looks like a company that opted out' };
const REFUSED = {
  opted_out: 'They unsubscribed themselves, so they stay on the list.',
  not_allowed: 'Only an owner or admin can take someone off the list.',
  failed: 'That could not be saved. Refresh and try again.',
};
const day = (iso: string) => new Date(iso).toLocaleDateString('en-GB', { day: 'numeric', month: 'short', year: 'numeric', timeZone: 'Europe/London' });
const label = (p: OptOut) => p.company || p.name;

/** Everyone REV must not email. onChanged runs after someone is taken off, so the leads refresh. */
export function DoNotContactPanel({ workspaceId, onChanged }: { workspaceId: string; onChanged?: () => void }) {
  const [people, setPeople] = useState<OptOut[] | null>(null);
  const [failed, setFailed] = useState(false);
  const [find, setFind] = useState('');
  const [asking, setAsking] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState('');

  const load = () => loadDoNotContact(workspaceId).then(p => { setPeople(p); setFailed(false); }, () => setFailed(true));
  useEffect(() => { void load(); }, [workspaceId]);

  const allow = async (p: OptOut) => {
    setBusy(true); setMessage('');
    const r = await removeDoNotContact(workspaceId, p.contactId).catch(() => ({ ok: false, reason: 'failed' } as const));
    setMessage(r.ok ? r.stillBlocked ? `${label(p)} is still on the list, because they match someone else on it. The reason is shown below.` : `${label(p)} is off the list. Emails stay off until you start them again.` : REFUSED[r.reason]);
    setAsking(null); setBusy(false);
    await load();
    if (r.ok) onChanged?.();
  };

  const q = find.trim().toLowerCase();
  const shown = (people ?? []).filter(p => !q || [p.name, p.company, p.email, p.phone].some(v => v?.toLowerCase().includes(q)));
  return (
    <section aria-label="Do not contact" className="flex flex-col gap-3">
      <div>
        <h2 className="text-lg font-semibold">Do not contact{people && people.length > 0 ? ` (${people.length})` : ''}</h2>
        <p className="text-sm text-neutral-600">No follow-ups or campaigns go to anyone here. People who reply “no thanks” or unsubscribe are added for you, and so are addresses that don’t work and other leads at the same company.</p>
      </div>
      {message && <p role="status" className="text-sm font-medium">{message}</p>}
      {failed && <p role="alert" className="text-sm">The list could not be loaded. Refresh the page.</p>}
      {people && people.length > 5 && <input type="search" className="rounded-lg border border-neutral-300 bg-white px-3 py-2" aria-label="Search the list" placeholder="Search by name or email" value={find} onChange={e => setFind(e.target.value)} />}
      {people?.length === 0 && <div className="rev-hub-surface text-center text-neutral-600">Nobody is on the list.</div>}
      {people && people.length > 0 && shown.length === 0 && <p className="text-sm text-neutral-600">Not on the list.</p>}
      {shown.map(p => (
        <article key={p.contactId} className="rev-hub-surface flex flex-col gap-1">
          <div className="flex flex-wrap gap-2 items-baseline justify-between">
            <p className="font-semibold text-neutral-900 min-w-0 break-words">{label(p)}{p.company && p.name !== p.company && <span className="font-normal text-neutral-600"> · {p.name}</span>}</p>
            <p className="text-xs text-neutral-600">{(p.source && HOW[p.source]) || 'Opted out'} · {day(p.at)}</p>
          </div>
          {(p.email || p.phone) && <p className="text-sm text-neutral-600 break-words">{[p.email, p.phone].filter(Boolean).join(' · ')}</p>}
          {p.said && <p className="text-sm text-neutral-700 break-words">“{p.said}”</p>}
          {p.match && <p className="text-sm text-neutral-700 break-words">{sameCompanyText(p.match)}</p>}
          {(p.source === 'match' || p.source === 'button' || p.source === 'reply' || p.source === 'bounce') && (asking === p.contactId
            ? <div className="flex flex-wrap gap-2 items-center mt-1">
              <span className="text-sm">{p.source === 'match' ? 'Only do this if they are a different company.' : 'Only do this if they were added by mistake.'}</span>
              <button type="button" className="btn-secondary text-sm" disabled={busy} onClick={() => void allow(p)}>YES, TAKE OFF</button>
              <button type="button" className="text-sm underline" onClick={() => setAsking(null)}>Cancel</button>
            </div>
            : <button type="button" className="text-sm underline self-start text-neutral-700" aria-label={`${p.source === 'match' ? 'Different company' : 'Added by mistake'}: ${label(p)}`} onClick={() => { setAsking(p.contactId); setMessage(''); }}>{p.source === 'match' ? 'Different company?' : 'Added by mistake?'}</button>)}
        </article>
      ))}
    </section>
  );
}
