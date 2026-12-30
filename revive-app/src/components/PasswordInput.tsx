import { useState, type InputHTMLAttributes } from 'react';
// A password box with an eye button, so people can check what they typed (Mike, 30 Dec 2026).
export function PasswordInput({ className = '', ...props }: Omit<InputHTMLAttributes<HTMLInputElement>, 'type'>) {
  const [shown, setShown] = useState(false);
  return <span className="relative mt-1 block">
    <input {...props} type={shown ? 'text' : 'password'} className={`${className} pr-12`} autoCapitalize="none" autoCorrect="off" spellCheck={false} />
    <button type="button" className="absolute inset-y-0 right-0 flex w-11 items-center justify-center text-neutral-500 hover:text-neutral-900"
      aria-label={shown ? 'Hide password' : 'Show password'} aria-pressed={shown} title={shown ? 'Hide password' : 'Show password'}
      disabled={props.disabled} onClick={() => setShown(s => !s)}>
      <svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
        <path d="M2 12s3.5-7 10-7 10 7 10 7-3.5 7-10 7S2 12 2 12z" /><circle cx="12" cy="12" r="3" />
        {shown && <path d="M3 3l18 18" />}
      </svg>
    </button>
  </span>;
}
