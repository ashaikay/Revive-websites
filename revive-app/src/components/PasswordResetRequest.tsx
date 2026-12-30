import { useRef, useState } from 'react';
import { requestPassword } from '@/services/passwordRecovery';
export function PasswordResetRequest({ email, invitationId, label = 'Forgot your password?', primary = false }: { email: string; invitationId?: string | null; label?: string; primary?: boolean }) {
  const [message, setMessage] = useState(''), [busy, setBusy] = useState(false);
  const pending = useRef(false);
  return <div className="mt-4 space-y-2">
    <button type="button" className={primary ? 'btn-primary w-full' : 'btn-secondary'} disabled={busy} onClick={async () => {
      if (pending.current) return;
      if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email.trim())) { setMessage('Type your email address in the box above first, then press this again.'); return; }
      pending.current = true; setBusy(true); setMessage('Sending...');
      try { await requestPassword(email, invitationId); setMessage(`Check your email. If ${email.trim()} has a REV account, a link to set your password is on its way from REV WEB. It can take a minute, so check spam too, and open the newest email.`); }
      catch (error) { setMessage(error instanceof Error ? error.message : 'Email request not confirmed. Please try again later.'); }
      finally { pending.current = false; setBusy(false); }
    }}>{busy ? 'Sending...' : label}</button>
    {message && <p role="status">{message}</p>}
  </div>;
}
