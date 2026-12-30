import { useEffect, useRef, useState } from 'react';
import { supabaseClient } from '@/data/supabaseClient';
import { passwordProblem } from '@/services/passwordRecovery';
import { PasswordInput } from './PasswordInput';

// A customer who bought REV online gets an account with no password they know (needs_password in their
// account details). If they open REV from the email link but leave without saving a password, they would
// be locked out next time. So REV asks again, every time, until a password is saved (Mike, 30 Dec 2026).
export function useNeedsPassword(userId: string | null | undefined) {
  const [needs, setNeeds] = useState(false);
  useEffect(() => {
    let alive = true; setNeeds(false);
    if (!userId || !supabaseClient) return;
    const request = supabaseClient.auth?.getUser?.();
    if (!request) return;
    void Promise.resolve(request).then(({ data }) => {
      if (alive && data.user?.id === userId && data.user.user_metadata?.needs_password === true) setNeeds(true);
    }).catch(() => {});
    return () => { alive = false; };
  }, [userId]);
  return [needs, () => setNeeds(false)] as const;
}

export function FirstPasswordPanel({ email, onSaved }: { email: string; onSaved: () => void }) {
  const [password, setPassword] = useState(''), [confirmation, setConfirmation] = useState('');
  const [message, setMessage] = useState(''), [busy, setBusy] = useState(false);
  const pending = useRef(false);
  return <main className="mx-auto max-w-xl space-y-4 px-6 py-12">
    <h1 className="text-2xl font-bold">Set your password to finish</h1>
    <p>You will use it with {email} each time you sign in to REV. Your workspace opens as soon as it is saved.</p>
    {message && <p role="status">{message}</p>}
    <form className="space-y-4" onSubmit={async event => {
      event.preventDefault(); if (pending.current) return;
      const problem = passwordProblem(password, confirmation); if (problem) { setMessage(problem); return; }
      if (!supabaseClient) { setMessage('Password setup is unavailable.'); return; }
      pending.current = true; setBusy(true); setMessage('Saving password...');
      try {
        const { error } = await supabaseClient.auth.updateUser({ password, data: { needs_password: false } });
        if (error) throw new Error('Password not saved. Please try again.');
        setMessage(''); onSaved();
      } catch (error) { setMessage(error instanceof Error ? error.message : 'Password not saved. Please try again.'); }
      finally { setPassword(''); setConfirmation(''); pending.current = false; setBusy(false); }
    }}>
      <label className="block">New password<PasswordInput className="w-full rounded border p-3" autoComplete="new-password" required minLength={12} maxLength={72} disabled={busy} aria-describedby="rev-first-password-hint" value={password} onChange={e => setPassword(e.target.value)} /></label>
      <p id="rev-first-password-hint" className="-mt-2 text-sm text-neutral-600">At least 12 characters. A short sentence is easy to remember.</p>
      <label className="block">Type it again<PasswordInput className="w-full rounded border p-3" autoComplete="new-password" required disabled={busy} value={confirmation} onChange={e => setConfirmation(e.target.value)} /></label>
      <button className="btn-primary" disabled={busy}>{busy ? 'Saving...' : 'Save password and open REV'}</button>
    </form>
  </main>;
}
