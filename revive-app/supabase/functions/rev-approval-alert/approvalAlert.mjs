// One message a day: how many emails are waiting for the owner's yes, and for whom. It can't approve or send anything.
const line = s => String(s ?? '').replace(/\s+/g, ' ').trim().slice(0, 80);

export function alertText(a, appUrl) {
  const more = a.total - a.names.length;
  return [`${a.total} email${a.total === 1 ? '' : 's'} waiting for your approval`, line(a.workspace), '', ...a.names.map(n => `• ${line(n)}`),
    ...(more > 0 ? [`and ${more} more`] : []), '', `Read and approve them: ${appUrl}/#customers`, 'Nothing is sent until you approve it.'].join('\n');
}

/** deps: claim(), release(workspaceId), send(text) -> 'sent' | 'refused' | 'unknown', appUrl */
export async function runApprovalAlerts(deps) {
  const done = { sent: 0, refused: 0, unknown: 0 };
  for (const a of await deps.claim()) {
    const outcome = await deps.send(alertText(a, deps.appUrl));
    // An unclear answer is never tried again today, so nobody gets the same message twice.
    if (outcome === 'refused') await deps.release(a.workspaceId);
    done[outcome] += 1;
  }
  return done;
}

export function telegramSender(token, chatId, fetcher = fetch) {
  return async text => {
    try {
      const res = await fetcher(`https://api.telegram.org/bot${token}/sendMessage`, { method: 'POST', headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ chat_id: chatId, text: text.slice(0, 4000), disable_web_page_preview: true }), signal: AbortSignal.timeout(10000) });
      const data = await res.json().catch(() => null);
      return res.ok && data?.ok === true ? 'sent' : res.status >= 400 && res.status < 500 ? 'refused' : 'unknown';
    } catch { return 'unknown'; }
  };
}
