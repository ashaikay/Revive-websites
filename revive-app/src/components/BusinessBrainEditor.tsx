import { useEffect, useMemo, useState } from 'react';
import {
  brainScore, BrainRefused, DAYS, EMPTY_BRAIN, loadBrain, mergeSuggestions, saveBrain, suggestFromWebsite, TONES,
  type Brain, type BrainFaq, type BrainService,
} from '@/services/businessBrainService';
import { LEAD_SECTORS } from '@/services/leadFinder';

type Tab = 'about' | 'sell' | 'sound' | 'faqs';
const TABS: { id: Tab; label: string; usedIn: string }[] = [
  { id: 'about', label: 'About you', usedIn: 'Emails · REV' },
  { id: 'sell', label: 'What you sell', usedIn: 'Leads · Emails · REV' },
  { id: 'sound', label: 'How you sound', usedIn: 'Emails · Inbox · REV' },
  { id: 'faqs', label: 'FAQs', usedIn: 'Inbox · REV' },
];
const FIELD_NAME: Record<string, string> = {
  businessName: 'name', description: 'what you do', website: 'website', phone: 'phone', contactEmail: 'email', address: 'address',
  serviceAreas: 'areas', openingHours: 'opening hours', services: 'services',
};

const UsedIn = ({ text }: { text: string }) => <span className="text-xs font-medium text-indigo-700 bg-indigo-50 rounded-full px-2 py-0.5">Used in {text}</span>;

/** A list of short phrases typed with commas, e.g. "Leeds, Bradford". */
function ListInput({ label, value, onChange, placeholder, disabled, max = 20 }: { label: string; value: string[]; onChange(v: string[]): void; placeholder?: string; disabled: boolean; max?: number }) {
  const joined = value.join(', ');
  const [text, setText] = useState(joined);
  useEffect(() => { setText(joined); }, [joined]);
  return <label className="flex flex-col text-sm">{label}
    <input type="text" value={text} placeholder={placeholder} disabled={disabled} maxLength={600}
      onChange={e => setText(e.target.value)} onBlur={() => onChange(text.split(',').map(s => s.trim()).filter(Boolean).slice(0, max))} />
  </label>;
}

/** "Your business": one page REV reads for every module. Owners and admins edit; the team can read. */
export function BusinessBrainEditor({ workspaceId }: { workspaceId: string }) {
  const [brain, setBrain] = useState<Brain>(EMPTY_BRAIN);
  const [saved, setSaved] = useState<Brain>(EMPTY_BRAIN);
  const [version, setVersion] = useState<number | null>(null);
  const [canEdit, setCanEdit] = useState(false);
  const [state, setState] = useState<'loading' | 'ready' | 'failed'>('loading');
  const [tab, setTab] = useState<Tab>('about');
  const [busy, setBusy] = useState<'save' | 'fill' | null>(null);
  const [message, setMessage] = useState('');
  const [applyToEmail, setApplyToEmail] = useState(true);

  useEffect(() => {
    let alive = true;
    setState('loading');
    loadBrain(workspaceId).then(s => {
      if (!alive) return;
      setBrain(s.brain); setSaved(s.brain); setVersion(s.version); setCanEdit(s.canEdit); setState('ready');
    }).catch(() => alive && setState('failed'));
    return () => { alive = false; };
  }, [workspaceId]);

  const score = useMemo(() => brainScore(brain), [brain]);
  const changed = JSON.stringify(brain) !== JSON.stringify(saved);
  const off = !canEdit || busy !== null;
  const set = <K extends keyof Brain>(k: K, v: Brain[K]) => setBrain(b => ({ ...b, [k]: v }));
  const text = (k: keyof Brain) => ({ value: String(brain[k] ?? ''), disabled: off, onChange: (e: React.ChangeEvent<HTMLInputElement | HTMLTextAreaElement>) => set(k, e.target.value as never) });
  const setService = (i: number, patch: Partial<BrainService>) => set('services', brain.services.map((s, j) => (j === i ? { ...s, ...patch } : s)));
  const setFaq = (i: number, patch: Partial<BrainFaq>) => set('faqs', brain.faqs.map((f, j) => (j === i ? { ...f, ...patch } : f)));

  const fill = async () => {
    if (!brain.website.trim()) { setMessage('Type your website address first.'); return; }
    setBusy('fill'); setMessage('');
    try {
      const s = await suggestFromWebsite(workspaceId, brain.website.trim());
      const { brain: next, filled } = mergeSuggestions(brain, s);
      setBrain(next);
      setMessage(filled.length ? `Filled in from your website: ${filled.map(f => FIELD_NAME[f] ?? f).join(', ')}. Check them, then press Save.` : 'Nothing new found on your website. Fill in the boxes yourself.');
    } catch (e) { setMessage(e instanceof BrainRefused ? e.message : 'Could not read that website. Try again.'); }
    setBusy(null);
  };

  const save = async () => {
    setBusy('save'); setMessage('');
    try {
      const v = await saveBrain(workspaceId, brain, version, applyToEmail);
      const fresh = await loadBrain(workspaceId).catch(() => null);
      const next = fresh?.brain ?? brain;
      setBrain(next); setSaved(next); setVersion(fresh?.version ?? v);
      setMessage(applyToEmail ? 'Saved. Your emails now use this name, address and sign-off.' : 'Saved.');
    } catch (e) { setMessage(e instanceof BrainRefused ? e.message : 'Your business could not be saved. Try again.'); }
    setBusy(null);
  };

  if (state === 'loading') return <div className="max-w-4xl mx-auto px-4 py-12 text-neutral-600">Loading your business…</div>;
  if (state === 'failed') return <div className="max-w-4xl mx-auto px-4 py-12" role="alert">Your business could not be loaded. Refresh the page.</div>;

  return (
    <div className="max-w-4xl mx-auto px-4 sm:px-6 py-8 flex flex-col gap-5 rev-business-brain">
      <header>
        <h1 className="text-3xl font-bold text-neutral-900">Your business</h1>
        <p className="text-neutral-600">Tell REV once. Leads, emails and replies all use it.</p>
      </header>

      <section className="rev-hub-surface flex flex-col gap-2" aria-label="How complete">
        <div className="flex justify-between items-baseline gap-2">
          <span className="font-semibold">{score.percent}% complete</span>
          {score.missing[0] && <span className="text-sm text-neutral-600">Next: {score.missing[0].label.toLowerCase()} <span className="text-neutral-500">({score.missing[0].usedIn})</span></span>}
        </div>
        <div className="h-2 rounded bg-neutral-200 overflow-hidden" role="progressbar" aria-label="How complete" aria-valuemin={0} aria-valuemax={100} aria-valuenow={score.percent}>
          <div className={`h-2 ${score.percent >= 80 ? 'bg-emerald-700' : score.percent >= 40 ? 'bg-amber-500' : 'bg-red-600'}`} style={{ width: `${score.percent}%` }} />
        </div>
        {!canEdit && <p className="text-sm text-neutral-600">Only owners and admins can change this page.</p>}
      </section>

      {canEdit && <section className="rev-hub-surface flex flex-col sm:flex-row gap-2 sm:items-end" aria-label="Fill from your website">
        <label className="flex flex-col text-sm grow">Your website
          <input type="url" inputMode="url" placeholder="e.g. acmegarage.co.uk" maxLength={300} {...text('website')} />
        </label>
        <button type="button" className="btn-primary" disabled={off} onClick={() => void fill()}>{busy === 'fill' ? 'READING…' : 'FILL FROM MY WEBSITE'}</button>
      </section>}

      <nav className="flex flex-wrap gap-2" role="tablist" aria-label="Your business">
        {TABS.map(t => <button key={t.id} type="button" role="tab" aria-selected={tab === t.id} className={tab === t.id ? 'btn-primary' : 'btn-secondary'} style={t.id === 'faqs' ? { textTransform: 'none' } : undefined} onClick={() => setTab(t.id)}>{t.id === 'faqs' ? t.label : t.label.toUpperCase()}</button>)}
      </nav>

      <section className="rev-hub-surface flex flex-col gap-4" aria-label={TABS.find(t => t.id === tab)!.label}>
        <UsedIn text={TABS.find(t => t.id === tab)!.usedIn} />

        {tab === 'about' && <>
          <label className="flex flex-col text-sm">Business name<input type="text" maxLength={120} required {...text('businessName')} /></label>
          <label className="flex flex-col text-sm">What you do, in a sentence or two
            <textarea rows={3} maxLength={1000} placeholder="e.g. Family-run garage in Leeds. MOTs, servicing and repairs since 1998." {...text('description')} /></label>
          <div className="grid gap-3 sm:grid-cols-2">
            <label className="flex flex-col text-sm">Phone<input type="tel" maxLength={40} {...text('phone')} /></label>
            <label className="flex flex-col text-sm">Email<input type="email" maxLength={254} {...text('contactEmail')} /></label>
          </div>
          <label className="flex flex-col text-sm">Business address <span className="text-xs text-neutral-500">The law needs it at the bottom of sales emails.</span>
            <input type="text" maxLength={300} {...text('address')} /></label>
          <details>
            <summary className="text-sm font-medium cursor-pointer">Opening hours</summary>
            <div className="grid grid-cols-2 sm:grid-cols-4 gap-2 mt-2">
              {DAYS.map(([d, label]) => <label key={d} className="flex flex-col text-sm">{label}
                <input type="text" maxLength={40} placeholder="e.g. 9am-5pm" value={brain.openingHours[d] ?? ''} disabled={off}
                  onChange={e => set('openingHours', { ...brain.openingHours, [d]: e.target.value })} /></label>)}
            </div>
          </details>
        </>}

        {tab === 'sell' && <>
          <div className="flex flex-col gap-2">
            <span className="text-sm font-medium">Your services</span>
            {brain.services.length === 0 && <p className="text-sm text-neutral-600">No services yet. Add your main ones.</p>}
            {brain.services.map((s, i) => <div key={s.id ?? `new-${i}`} className="grid gap-2 sm:grid-cols-[2fr_3fr_1.5fr_auto] items-end border-b pb-2">
              <label className="flex flex-col text-sm">Service<input type="text" maxLength={120} value={s.name} disabled={off} onChange={e => setService(i, { name: e.target.value })} /></label>
              <label className="flex flex-col text-sm">Short description<input type="text" maxLength={500} value={s.description} disabled={off} onChange={e => setService(i, { description: e.target.value })} /></label>
              <label className="flex flex-col text-sm">Price (optional)<input type="text" maxLength={120} placeholder="e.g. from £99" value={s.priceInformation} disabled={off} onChange={e => setService(i, { priceInformation: e.target.value })} /></label>
              {canEdit && <button type="button" className="btn-secondary" disabled={off} aria-label={`Remove ${s.name || 'service'}`} onClick={() => set('services', brain.services.filter((_, j) => j !== i))}>REMOVE</button>}
            </div>)}
            {canEdit && brain.services.length < 30 && <button type="button" className="btn-secondary self-start" disabled={off}
              onClick={() => set('services', [...brain.services, { name: '', description: '', priceInformation: '' }])}>ADD SERVICE</button>}
          </div>
          <label className="flex flex-col text-sm">Who you sell to
            <input type="text" maxLength={500} placeholder="e.g. busy families and small fleets in West Yorkshire" {...text('targetCustomers')} /></label>
          <ListInput label="Areas you cover (commas between)" placeholder="e.g. Leeds, Bradford" value={brain.serviceAreas} disabled={off} onChange={v => set('serviceAreas', v)} />
          <div className="grid gap-3 sm:grid-cols-2">
            <label className="flex flex-col text-sm">Businesses to find in Leads
              <select value={brain.leadSector} disabled={off} onChange={e => set('leadSector', e.target.value)}>
                <option value="">Not set</option>
                {LEAD_SECTORS.map(s => <option key={s.id} value={s.id}>{s.label}</option>)}
              </select></label>
            <label className="flex flex-col text-sm">{brain.leadSector === 'custom' ? 'What business? Be specific' : 'Narrow it down (optional)'}
              <input type="text" maxLength={60} placeholder="e.g. commercial, emergency" {...text('leadKeywords')} /></label>
          </div>
          <ListInput label="What makes you different (commas between)" placeholder="e.g. same-day repairs, 5★ on Google, 25 years" value={brain.differentiators} disabled={off} max={10} onChange={v => set('differentiators', v)} />
        </>}

        {tab === 'sound' && <>
          <fieldset className="flex flex-col gap-2">
            <legend className="text-sm font-medium mb-1">Tone</legend>
            <div className="grid gap-2 sm:grid-cols-2">
              {TONES.map(t => <label key={t.id} className={`p-3 rounded border cursor-pointer ${brain.tone === t.id ? 'border-indigo-600 bg-indigo-50' : 'border-neutral-300'}`}>
                <input type="radio" name="tone" className="sr-only" checked={brain.tone === t.id} disabled={off} onChange={() => set('tone', t.id)} />
                <span className="font-semibold block">{t.label}</span><span className="text-xs text-neutral-600">{t.sample}</span></label>)}
            </div>
          </fieldset>
          <label className="flex flex-col text-sm">Anything else about how you write (optional)
            <input type="text" maxLength={500} placeholder="e.g. use first names, keep it short, British spelling" {...text('brandVoice')} /></label>
          <label className="flex flex-col text-sm">Email sign-off
            <textarea rows={3} maxLength={1000} placeholder={'e.g. Sam Patel\nAcme Garage · 0113 496 0000'} {...text('emailSignature')} /></label>
          <ListInput label="Never say (commas between)" placeholder="e.g. cheap, guaranteed, no win no fee" value={brain.neverSay} disabled={off} onChange={v => set('neverSay', v)} />
        </>}

        {tab === 'faqs' && <>
          <p className="text-sm text-neutral-600">Questions customers often ask. REV answers from these and never makes answers up.</p>
          {brain.faqs.map((f, i) => <div key={i} className="flex flex-col gap-2 border-b pb-3">
            <label className="flex flex-col text-sm">Question<input type="text" maxLength={200} value={f.q} disabled={off} onChange={e => setFaq(i, { q: e.target.value })} /></label>
            <label className="flex flex-col text-sm">Answer<textarea rows={2} maxLength={1000} value={f.a} disabled={off} onChange={e => setFaq(i, { a: e.target.value })} /></label>
            {canEdit && <button type="button" className="btn-secondary self-start" disabled={off} onClick={() => set('faqs', brain.faqs.filter((_, j) => j !== i))}>REMOVE</button>}
          </div>)}
          {canEdit && brain.faqs.length < 20 && <button type="button" className="btn-secondary self-start" disabled={off} onClick={() => set('faqs', [...brain.faqs, { q: '', a: '' }])}>ADD QUESTION</button>}
        </>}
      </section>

      {message && <p role="status" className="text-sm font-medium">{message}</p>}

      {canEdit && <div className={`${changed ? 'sticky bottom-0 ' : ''}rev-hub-surface flex flex-col sm:flex-row gap-3 sm:items-center sm:justify-between`}>
        <label className="flex gap-2 items-center text-sm"><input type="checkbox" checked={applyToEmail} disabled={off} onChange={e => setApplyToEmail(e.target.checked)} />
          Use my name, address and sign-off in emails</label>
        <button type="button" className="btn-primary" disabled={off || !changed || !brain.businessName.trim()} onClick={() => void save()}>{busy === 'save' ? 'SAVING…' : changed ? 'SAVE' : 'SAVED'}</button>
      </div>}
    </div>
  );
}
