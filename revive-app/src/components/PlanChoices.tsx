import { useEffect, useRef, useState } from 'react';
import '@/styles/rev-brand.css';
import '@/styles/rev-business-hub.css';
import { loadPlanOptions, startUpgrade, type PlanOptions } from '@/services/planUpgrade';

const EMAIL = 'info@revivementors.com';
const plain = (label: string) => label.replace(/^REV /, '');
const money = (p: number) => `£${(p / 100).toLocaleString('en-GB', { minimumFractionDigits: p % 100 ? 2 : 0 })}`;

/** The plans that would add a section, or more of it, to this account. With no section, every plan it can buy. If they can't be loaded, it offers our email instead. */
export function PlanChoices({ workspaceId, page }: { workspaceId: string; page?: string }) {
  const [plans, setPlans] = useState<PlanOptions | 'loading' | 'failed'>('loading');
  const [busy, setBusy] = useState<string | null>(null);
  const [message, setMessage] = useState('');
  const keys = useRef<Record<string, string>>({});
  useEffect(() => {
    let current = true;
    setPlans('loading');
    loadPlanOptions(workspaceId).then(p => { if (current) setPlans(p); }, () => { if (current) setPlans('failed'); });
    return () => { current = false; };
  }, [workspaceId]);
  if (plans === 'loading') return <p role="status">Loading prices…</p>;
  const options = plans === 'failed' ? [] : plans.options.filter(o => !page || o.modules.includes(page)).sort((a, b) => a.monthly - b.monthly);
  if (plans !== 'failed' && !plans.canBuy && plans.reason === 'not_owner') return <p>Ask your account owner to add this.</p>;
  if (plans === 'failed' || !plans.canBuy || !options.length) return <p>{page ? 'To add this' : 'To start it again'}, email <a className="rev-link" href={`mailto:${EMAIL}`}>{EMAIL}</a>.</p>;
  const buy = async (product: string) => {
    setBusy(product); setMessage('');
    // The same key on a second tap, so one choice can never become two payments.
    try { window.location.assign(await startUpgrade(workspaceId, product, keys.current[product] ??= crypto.randomUUID())); }
    catch { setMessage('The payment page could not be opened. Nothing has been charged. Try again.'); setBusy(null); }
  };
  return <div className="w-full">
    <ul className="rev-plan-choices">{options.map(o => <li key={o.product}>
      <div><strong>{plain(o.label)}</strong><span>{money(o.today)} today, then {money(o.monthly)} a month{o.replaces.length > 0 && `. Replaces ${o.replaces.map(r => plain(r.label)).join(' and ')}`}</span></div>
      <button type="button" className="btn-primary" aria-label={`Unlock ${plain(o.label)}`} disabled={busy !== null} onClick={() => void buy(o.product)}>{busy === o.product ? 'Opening…' : 'Unlock'}</button>
    </li>)}</ul>
    {message && <p role="alert" className="text-sm text-red-700 mt-2">{message}</p>}
    <p className="text-sm text-neutral-600 mt-3">You pay on Stripe’s secure page. Everything you’ve saved stays in this account.</p>
  </div>;
}
