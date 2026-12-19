import {useEffect,useState} from 'react';
import {formatLeaveDates,LeaveRequestRefused,loadLeaveRequests,requestLeave,statusLabel,withdrawLeave,type LeaveRequest} from '@/services/leaveRequests';

/** Worker side: ask for days off and see what happened to each request. */
export function MyLeaveRequests({workspaceId}:{workspaceId:string}){
 const [requests,setRequests]=useState<LeaveRequest[]>([]),[first,setFirst]=useState(''),[last,setLast]=useState(''),[note,setNote]=useState(''),[busy,setBusy]=useState(false),[message,setMessage]=useState('');
 useEffect(()=>{let live=true;loadLeaveRequests(workspaceId).then(r=>{if(live)setRequests(r);}).catch(()=>{if(live)setMessage('Your leave requests could not be loaded. Refresh the page.');});return()=>{live=false;};},[workspaceId]);
 const run=async(action:()=>Promise<LeaveRequest>,done:string)=>{
  setBusy(true);setMessage('');
  try{const saved=await action();setRequests(c=>[...c.filter(r=>r.leaveRequestId!==saved.leaveRequestId),saved].sort((a,b)=>a.firstDate.localeCompare(b.firstDate)));setMessage(done);return true;}
  catch(e){setMessage(e instanceof LeaveRequestRefused?e.message:'That could not be confirmed. Refresh the page to check before trying again.');return false;}
  finally{setBusy(false);}
 };
 const submit=async()=>{if(await run(()=>requestLeave(workspaceId,first,last||first,note.trim()||null),'Request sent. Your manager will approve or decline it.')){setFirst('');setLast('');setNote('');}};
 const valid=!!first&&(!last||last>=first);
 return <section className="rev-hub-surface p-4 my-4" aria-labelledby="request-leave-heading">
  <h2 id="request-leave-heading" className="text-xl font-semibold">Request leave</h2>
  <div className="mt-2 flex flex-wrap gap-3 items-end">
   <label className="flex flex-col text-sm">First day<input type="date" value={first} disabled={busy} onChange={e=>setFirst(e.target.value)}/></label>
   <label className="flex flex-col text-sm">Last day<input type="date" value={last} min={first||undefined} disabled={busy} onChange={e=>setLast(e.target.value)}/></label>
   <label className="flex flex-col text-sm grow">Note (optional)<input type="text" maxLength={300} value={note} disabled={busy} onChange={e=>setNote(e.target.value)}/></label>
   <button type="button" className="btn-primary" disabled={busy||!valid} onClick={()=>void submit()}>{busy?'SENDING...':'REQUEST LEAVE'}</button>
  </div>
  {message&&<p role="status" className="text-sm mt-2">{message}</p>}
  {requests.length>0&&<ul className="mt-3 space-y-2" aria-label="My leave requests">{requests.map(r=><li key={r.leaveRequestId} className="border rounded p-3">
   <p className="font-semibold">{formatLeaveDates(r.firstDate,r.lastDate)}</p>
   <p>{statusLabel[r.status]}{r.status==='declined'&&r.declineReason?`: ${r.declineReason}`:''}</p>
   {r.status==='requested'&&<button type="button" className="btn-secondary mt-2" disabled={busy} onClick={()=>void run(()=>withdrawLeave(workspaceId,r),'Request withdrawn.')}>WITHDRAW</button>}
  </li>)}</ul>}
 </section>;
}
