import { useEffect, useState } from 'react';
import { useAppStore } from '@/hooks/useAppStore';
import { loadAppointments, type Appointment } from '@/services/appointments';

const zone = 'Europe/London';
const dayOf = (d: Date) => d.toLocaleDateString('en-CA', { timeZone: zone });
const time = (iso: string) => new Date(iso).toLocaleTimeString('en-GB', { hour: '2-digit', minute: '2-digit', timeZone: zone });
const when = (a: Appointment) => {
  const start = new Date(a.startAt), today = new Date();
  const day = a.allDay ? a.startAt.slice(0, 10) : dayOf(start);
  const label = day <= dayOf(today) ? 'Today' : day === dayOf(new Date(today.getTime() + 864e5)) ? 'Tomorrow' : new Date(`${day}T12:00:00Z`).toLocaleDateString('en-GB', { weekday: 'short', day: 'numeric', month: 'short', timeZone: zone });
  return a.allDay ? `${label}, all day` : `${label}, ${time(a.startAt)} to ${time(a.endAt)}`;
};

/** Outlook appointments for the next 7 days. Read only. */
export function Appointments({ workspaceId, limit }: { workspaceId: string; limit?: number }) {
  const [list, setList] = useState<Appointment[] | null | 'loading' | 'failed'>('loading');
  const business = useAppStore(s => s.workspaces.find(w => w.id === workspaceId)?.name);
  const [reload, setReload] = useState(0);
  useEffect(() => {
    let current = true;
    setList('loading');
    loadAppointments(workspaceId).then(l => { if (current) setList(l); }, () => { if (current) setList('failed'); });
    return () => { current = false; };
  }, [workspaceId, reload]);
  const shown = Array.isArray(list) ? list.slice(0, limit) : [];
  return <section aria-label="Appointments" className="rev-hub-surface rev-appointments">
    <h2>Appointments</h2>
    {list === 'loading' && <p role="status">Loading from Outlook…</p>}
    {list === 'failed' && <p>Outlook appointments could not be loaded. <button type="button" className="rev-link" onClick={() => setReload(n => n + 1)}>Try again</button></p>}
    {list === null && <p>No Outlook calendar is chosen for {business ?? 'this business'} yet. An owner can choose one in Business, under Outlook settings.</p>}
    {Array.isArray(list) && list.length === 0 && <p>Nothing booked in the next 7 days.</p>}
    {shown.length > 0 && <ul>{shown.map((a, i) => <li key={`${a.startAt}:${i}`}><span className="min-w-0 break-words">{a.title}{a.place && <small>{a.place}</small>}</span><span>{when(a)}</span></li>)}</ul>}
    {Array.isArray(list) && list.length > shown.length && <a className="rev-link" href="#scheduling">See all {list.length}</a>}
  </section>;
}
