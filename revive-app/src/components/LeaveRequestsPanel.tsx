import {useEffect,useState} from 'react';
import {decideLeave,formatLeaveDates,LeaveRequestRefused,loadLeaveRequests,type LeaveRequest} from '@/services/leaveRequests';

/** Manager side: open leave requests with one-click Approve, or Decline with a short reason. */
export function LeaveRequestsPanel({workspaceId,workerNames,onApproved}:{workspaceId:string;workerNames:Map<string,string>;onApproved?():void}){
 const [open,setOpen]=useState<LeaveRequest[]>([]),[busy,setBusy]=useState<string|null>(null),[declining,setDeclining]=useState<string|null>(null),[reason,setReason]=useState(''),[message,setMessage]=useState('');
 const refresh=()=>loadLeaveRequests(workspaceId,true).then(setOpen).catch(()=>setMessage('Leave requests could not be loaded. Refresh the page.'));
 useEffect(()=>{void refresh();const t=window.setInterval(()=>void refresh(),60000);return()=>window.clearInterval(t);},[workspaceId]);
 const decide=async(r:LeaveRequest,decision:'approve'|'decline')=>{
  setBusy(r.leaveRequestId);setMessage('');
  try{await decideLeave(workspaceId,r,decision,decision==='decline'?reason.trim():null);setOpen(c=>c.filter(x=>x.leaveRequestId!==r.leaveRequestId));setDeclining(null);setReason('');
   setMessage(decision==='approve'?`Approved. The leave is booked on the planner and taken off ${workerNames.get(r.workerId)??'their'} allowance.`:'Declined. The worker will see your reason.');if(decision==='approve')onApproved?.();}
  catch(e){setMessage(e instanceof LeaveRequestRefused?e.message:'That could not be confirmed. Refresh the page to check before trying again.');}
  finally{setBusy(null);}
 };
 if(open.length===0&&!message)return null;
 return <section className="rev-hub-surface p-4 my-4 rev-leave-requests" aria-labelledby="leave-requests-heading">
  <h2 id="leave-requests-heading" className="text-xl font-semibold">Leave requests{open.length>0?` (${open.length})`:''}</h2>
  {message&&<p role="status" className="text-sm mt-2">{message}</p>}
  <ul className="mt-2 space-y-2">{open.map(r=><li key={r.leaveRequestId} className="border rounded p-3">
   <p className="font-semibold">{workerNames.get(r.workerId)??'A worker'}: {formatLeaveDates(r.firstDate,r.lastDate)}</p>
   {r.note&&<p className="text-sm">“{r.note}”</p>}
   {declining===r.leaveRequestId?<div className="mt-2 flex flex-wrap gap-2 items-end">
    <label className="flex flex-col text-sm grow">Reason (the worker will see this)<input type="text" maxLength={300} value={reason} onChange={e=>setReason(e.target.value)}/></label>
    <button type="button" className="btn-primary" disabled={busy!==null||!reason.trim()} onClick={()=>void decide(r,'decline')}>CONFIRM DECLINE</button>
    <button type="button" className="btn-secondary" disabled={busy!==null} onClick={()=>{setDeclining(null);setReason('');}}>BACK</button></div>
   :<div className="mt-2 flex gap-2"><button type="button" className="btn-primary" disabled={busy!==null} onClick={()=>void decide(r,'approve')}>{busy===r.leaveRequestId?'APPROVING...':'APPROVE'}</button>
    <button type="button" className="btn-secondary" disabled={busy!==null} onClick={()=>{setDeclining(r.leaveRequestId);setReason('');}}>DECLINE</button></div>}
  </li>)}</ul>
 </section>;
}
