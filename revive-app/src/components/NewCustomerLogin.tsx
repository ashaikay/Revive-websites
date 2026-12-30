import { useState } from 'react';
import { PasswordResetRequest } from './PasswordResetRequest';

// A new buyer has an account but no password until they press the button in our email. One who lands on
// REV first used to see only "Sign in" and guess a password (Mike, 30 Dec 2026).
/** The website's payment page sends people here with ?new=1 when the email has not arrived. */
export const isNewCustomerLink = (search: string) => new URLSearchParams(search).get('new') === '1';
const SEND = 'Email me the link';

export function JustBoughtHelp({ email }: { email: string }) {
  return <section aria-labelledby="rev-just-bought" className="mt-6 rounded-md border border-neutral-200 bg-neutral-50 p-4 text-sm text-neutral-700">
    <h2 id="rev-just-bought" className="font-semibold text-neutral-900">Just bought REV?</h2>
    <p className="mt-1">You don&apos;t have a password yet. Open the email from REV WEB and press &quot;Set my password&quot;. Can&apos;t find it? Type your email above and we&apos;ll send a new link.</p>
    <PasswordResetRequest email={email} label={SEND} />
  </section>;
}

export function NewCustomerLogin({ onHavePassword }: { onHavePassword: () => void }) {
  const [email, setEmail] = useState('');
  return <main className="min-h-screen bg-neutral-50 grid place-items-center px-6">
    <div className="w-full max-w-md card p-8">
      <h1 className="text-3xl font-bold text-neutral-900 mb-2">Set up your REV login</h1>
      <p className="text-neutral-600 mb-6">Type the email address you used when you paid. We&apos;ll send you a link to choose your password.</p>
      <label className="block text-sm font-medium text-neutral-700 mb-2" htmlFor="rev-new-email">Email</label>
      <input id="rev-new-email" className="w-full rounded-md border border-neutral-300 px-3 py-2" type="email" value={email} onChange={event => setEmail(event.target.value)} autoComplete="email" />
      <PasswordResetRequest email={email} label={SEND} primary />
      <button type="button" className="mt-6 text-sm text-primary-600 underline" onClick={onHavePassword}>I already have a password</button>
    </div>
  </main>;
}
