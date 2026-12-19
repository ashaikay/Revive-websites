import {useEffect,useState} from 'react';
import {formatSchedulingInstant} from '@/services/schedulingDisplay';
import {formatLeaveBalance,loadMyRota,type MyRota} from '@/services/schedulingWorkerLogins';
import {MyLeaveRequests} from './MyLeaveRequests';

const timeOffLabel={leave:'Annual leave',unavailable:'Unavailable',sickness:'Sickness'} as const;

/** What a worker sees when they log in: their own shifts, time off and leave balance. Read only. */
export function MyRotaView({workspaceId,workerId,timezone}:{workspaceId:string;workerId:string;timezone:string}){
 const [rota,setRota]=useState<MyRota|null>(null),[failed,setFailed]=useState(false);
 useEffect(()=>{let live=true;setRota(null);setFailed(false);
  loadMyRota(workspaceId,workerId).then(value=>{if(live)setRota(value);}).catch(()=>{if(live)setFailed(true);});
  return()=>{live=false;};},[workspaceId,workerId]);
 if(failed)return <section className="rev-scheduling"><p role="alert">Your rota could not be loaded. Refresh the page, or ask your manager if this keeps happening.</p></section>;
 if(!rota)return <section className="rev-scheduling" role="status">Loading your rota...</section>;
 return <section className="rev-scheduling rev-my-rota w-full max-w-3xl" aria-labelledby="my-rota-heading">
  <header className="rev-hub-heading"><div><p className="rev-hub-eyebrow">Hello {rota.workerName}</p><h1 id="my-rota-heading">My rota</h1></div></header>
  {rota.balance&&<p className="rev-hub-surface p-4 my-4 text-lg"><strong>Annual leave:</strong> {formatLeaveBalance(rota.balance)}</p>}
  <MyLeaveRequests workspaceId={workspaceId}/>
  <section className="rev-hub-surface p-4 my-4" aria-labelledby="my-shifts-heading">
   <h2 id="my-shifts-heading" className="text-xl font-semibold">My shifts</h2>
   {rota.shifts.length===0?<p className="mt-2">You have no upcoming shifts.</p>:
    <ul className="mt-2 space-y-2">{rota.shifts.map(s=><li key={s.assignmentId} className="border rounded p-3"><p className="font-semibold">{s.title}</p><p>{formatSchedulingInstant(s.startAt,timezone)} to {formatSchedulingInstant(s.endAt,timezone)}</p><p>{s.location}</p></li>)}</ul>}
  </section>
  <section className="rev-hub-surface p-4 my-4" aria-labelledby="my-time-off-heading">
   <h2 id="my-time-off-heading" className="text-xl font-semibold">My time off</h2>
   {rota.timeOff.length===0?<p className="mt-2">No upcoming time off.</p>:
    <ul className="mt-2 space-y-2">{rota.timeOff.map(t=><li key={t.id} className="border rounded p-3"><p className="font-semibold">{timeOffLabel[t.category]}</p><p>{formatSchedulingInstant(t.startAt,timezone)} to {formatSchedulingInstant(t.endAt,timezone)}</p></li>)}</ul>}
  </section>
 </section>;
}
