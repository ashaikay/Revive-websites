import { useState } from 'react';

// Shown when someone opens the unsubscribe link from a follow-up email (rev11/#unsubscribe=<token>).
// They are not a REV user, so this page never needs a login. Nothing happens until they press the button.
const uuid = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
export const unsubscribeTokenFromHash = (hash: string) => { const m = /^#unsubscribe=([^&]+)$/.exec(hash); return m && uuid.test(m[1]) ? m[1] : null; };

export function UnsubscribePage({ token, endpoint, apiKey, fetcher = fetch }: { token: string | null; endpoint: string | undefined; apiKey: string | undefined; fetcher?: typeof fetch }) {
  const [state, setState] = useState<'ask' | 'working' | 'done' | 'failed'>(token && endpoint ? 'ask' : 'failed');
  const confirm = async () => {
    setState('working');
    try {
      const response = await fetcher(`${endpoint}?t=${encodeURIComponent(token!)}`, { method: 'POST', headers: { 'Content-Type': 'application/json', ...(apiKey ? { apikey: apiKey } : {}) }, body: '{}' });
      setState(response.ok ? 'done' : 'failed');
    } catch { setState('failed'); }
  };
  return (
    <main className="rev-unsubscribe" style={{ minHeight: '100vh', display: 'grid', placeItems: 'center', background: '#0b0d17', color: '#fff', fontFamily: 'Inter, system-ui, sans-serif', padding: 24 }}>
      <section style={{ maxWidth: 420, textAlign: 'center', display: 'grid', gap: 16, justifyItems: 'center' }}>
        {state === 'done' ? <><h1>You're unsubscribed</h1><p style={{ opacity: 0.75 }}>You won't get any more of these emails.</p></>
          : state === 'failed' ? <><h1>Link not valid</h1><p style={{ opacity: 0.75 }}>Reply to the email and ask to be removed.</p></>
          : <><h1>Unsubscribe?</h1><p style={{ opacity: 0.75 }}>You won't get any more of these emails.</p>
            <button type="button" onClick={confirm} disabled={state === 'working'} style={{ font: 'inherit', fontWeight: 600, color: '#fff', border: 0, borderRadius: 10, padding: '12px 24px', background: 'linear-gradient(135deg,#6366f1,#0ea5e9)', cursor: 'pointer' }}>{state === 'working' ? 'Unsubscribing…' : 'Unsubscribe'}</button></>}
      </section>
    </main>
  );
}
