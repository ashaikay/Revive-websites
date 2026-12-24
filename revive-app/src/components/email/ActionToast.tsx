import React, { useEffect, useState } from 'react';

// A clear "done" (or "didn't work") message after any button press, shown at the bottom of the screen
// wherever you are on the page, then fading after a few seconds. Screen readers get the same message from
// the panel's own status line where it has one (announce=false); otherwise this is the announcement.
export const ActionToast: React.FC<{ notice: { tone: 'ok' | 'error'; text: string } | null; announce?: boolean }> = ({ notice, announce = false }) => {
  const [shown, setShown] = useState(notice);
  useEffect(() => {
    setShown(notice);
    if (!notice) return;
    const t = setTimeout(() => setShown(null), notice.tone === 'error' ? 8000 : 4500);
    return () => clearTimeout(t);
  }, [notice]);
  if (!shown) return null;
  return <div className={`rev-toast ${shown.tone === 'error' ? 'is-error' : 'is-ok'}`} {...(announce ? { role: shown.tone === 'error' ? 'alert' : 'status' } : { 'aria-hidden': true })}>{shown.text}</div>;
};
