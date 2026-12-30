import type { ReactNode } from 'react';
import { StarField } from './StarField';
import '@/styles/rev-sky.css';

/** What people see before they are signed in: the REV constellation, with the form beside it (below it on a phone). */
export function RevSky({ children }: { children: ReactNode }) {
  return <div className="rev-sky">
    <StarField className="rev-sky-dust" />
    <div className="rev-sky-side">
      <StarField word="REV" className="rev-sky-word" />
      <p className="rev-sky-line">Finds your leads. Writes your emails. Tells you who to ring.</p>
    </div>
    <div className="rev-sky-form">{children}</div>
  </div>;
}
