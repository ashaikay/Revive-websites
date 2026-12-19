import {loadSchedulingManagement} from '@/services/schedulingManagementAccess';
import {SchedulingWeeklyPlanner} from './SchedulingWeeklyPlanner';
import {SchedulingJobsPanel} from './SchedulingJobsPanel';
import {AnnualLeaveView} from './AnnualLeaveView';
import {WorkerUnavailabilityPanel} from './WorkerUnavailabilityPanel';
import {WorkerWorkingPatternPanel} from './WorkerWorkingPatternPanel';
import {useEffect,useRef,useState} from 'react';
import {supabaseClient} from '@/data/supabaseClient';
import {loadSchedulingWorkers,submitWorkerAttempt,rememberWorkerAttempt,restoreWorkerAttempt,clearWorkerAttempt,visibleSchedulingWorkers,workerStatusAttempt,workerSaveOperation,workerSaveSuccessMessage,WorkerSaveRefused,type Worker,type WorkerSaveAttempt} from '@/services/schedulingWorkers';
import {schedulingParentLock} from '@/services/schedulingRecovery';
import {loadBusinessHours} from '@/services/calendarBusinessHours';
import {loadWorkspaceStaffNames} from '@/services/workspaceTeam';
import {loadMyWorkerId,loadWorkerLogins,type WorkerLogin} from '@/services/schedulingWorkerLogins';
import {MyRotaView} from './MyRotaView';
import {WorkerLoginPanel} from './WorkerLoginPanel';
import {LeaveRequestsPanel} from './LeaveRequestsPanel';
import {WorkspaceTeamPanel} from './WorkspaceTeamPanel';
import '@/styles/rev-business-hub.css';
interface Draft {workerId:string|null;displayName:string;roles:string;skills:string;active:boolean;version:number;}
const blank=():Draft=>({workerId:null,displayName:'',roles:'',skills:'',active:true,version:0});
const labels=(value:string)=>value.trim()?value.split(',').map(t=>t.trim()):[];
export function SchedulingModule({workspaceId,userId}:{workspaceId:string;userId:string}){
 const [access,setAccess]=useState<'loading'|'allowed'|'denied'>('loading'),[workers,setWorkers]=useState<Worker[]>([]),[draft,setDraft]=useState<Draft>(blank),[editing,setEditing]=useState(false),[busy,setBusy]=useState(false),[message,setMessage]=useState(''),[ready,setReady]=useState(false),[pending,setPending]=useState<WorkerSaveAttempt|null>(null),[storageBlocked,setStorageBlocked]=useState(false),[showArchived,setShowArchived]=useState(false),[statusChange,setStatusChange]=useState<{worker:Worker;active:boolean}|null>(null),[view,setView]=useState<'planner'|'annual_leave'>('planner'),[workspaceTimezone,setWorkspaceTimezone]=useState<string|null>(null);
 const [organisationManager,setOrganisationManager]=useState(false);
 const [myWorkerId,setMyWorkerId]=useState<string|null>(null),[logins,setLogins]=useState<WorkerLogin[]>([]),[staff,setStaff]=useState<Array<{userId:string;displayName:string}>>([]);
 const locked=useRef(false),mounted=useRef(true);
 const load=()=>loadSchedulingWorkers(workspaceId,async(columns,ws)=>{if(!supabaseClient)throw new Error('Unavailable');const {data,error}=await supabaseClient.from('scheduling_workers').select(columns).eq('workspace_id',ws);if(error)throw new Error('Unavailable');return data;});
 useEffect(()=>{
  mounted.current=true;let current=true;setAccess('loading');
  void(async()=>{try{
   const permission=await loadSchedulingManagement(workspaceId,userId);
   if(!mounted.current||!current)return;if(!permission.canManage){setAccess('denied');return;}setOrganisationManager(permission.managed);setAccess('allowed');
    try{const saved=restoreWorkerAttempt(window.sessionStorage,workspaceId,userId);if(mounted.current&&saved){setPending(saved);setMessage(`${saved.workerId?(saved.active?'A worker restore or update':'A worker archive'):'A new worker save'} for ${saved.displayName} is unconfirmed. Use the retry control at the top of Scheduling; the original request will be reused.`);}}catch{if(mounted.current&&current){setStorageBlocked(true);setMessage('Pending save information could not be read. Contact support before adding another worker.');}}
   let timezoneWarning='';try{const policy=await loadBusinessHours(workspaceId,async(columns,ws)=>{if(!supabaseClient)throw new Error('Unavailable');const {data,error}=await supabaseClient.from('workspace_calendar_business_hours').select(columns).eq('workspace_id',ws);if(error)throw new Error('Unavailable');return data;});if(mounted.current&&current)setWorkspaceTimezone(policy?.timezone??'Europe/London');}catch{timezoneWarning='Workspace timezone could not be loaded. Sickness recording is unavailable until it can be confirmed.';}
   void Promise.all([loadWorkerLogins(workspaceId),loadWorkspaceStaffNames(workspaceId)]).then(([l,n])=>{if(mounted.current&&current){setLogins(l);setStaff(n);}}).catch(()=>{/* Staff logins are optional; the rest of Scheduling still works. */});
   const list=await load();if(mounted.current&&current){setWorkers(list);setReady(true);if(timezoneWarning)setMessage(timezoneWarning);}
  }catch{if(mounted.current&&current)setMessage('Scheduling could not be loaded. Refresh to try again.');}})();
  return()=>{current=false;mounted.current=false;};
 },[workspaceId,userId]);
 useEffect(()=>{if(access!=='denied')return;let current=true;void loadMyWorkerId(workspaceId).catch(()=>null).then(own=>{if(current)setMyWorkerId(own);});return()=>{current=false;};},[access,workspaceId]);
 useEffect(()=>{let current=true;const check=()=>{void loadSchedulingManagement(workspaceId,userId).then(value=>{if(current){if(!value.canManage)setAccess('denied');setOrganisationManager(value.managed);}}).catch(()=>{if(current){setAccess('denied');setMessage('Scheduling permission could not be checked. Refresh or contact your organisation owner.');}});};const timer=window.setInterval(check,30000);window.addEventListener('focus',check);return()=>{current=false;window.clearInterval(timer);window.removeEventListener('focus',check);};},[workspaceId,userId]);
 const save=async(retry=false,worker:Worker|null=null,active?:boolean)=>{
  if(locked.current||access!=='allowed'||!ready||storageBlocked)return;
    locked.current=true;setBusy(true);setMessage(retry?'Retrying the same worker request...':'Saving worker...');
  let attempt=pending;
  try{
     if(!attempt){if(retry)throw new Error('Missing request');attempt=worker&&typeof active==='boolean'?workerStatusAttempt(worker,crypto.randomUUID(),active):{workspaceId,requestId:crypto.randomUUID(),workerId:draft.workerId,displayName:draft.displayName.trim(),roleLabels:labels(draft.roles),skillTags:labels(draft.skills),active:draft.active,expectedVersion:draft.version};rememberWorkerAttempt(window.sessionStorage,userId,attempt);if(mounted.current)setPending(attempt);}
     const operation=workerSaveOperation(attempt,workers);
     await submitWorkerAttempt(attempt,async(name,body)=>{if(!supabaseClient)throw new Error('Unavailable');const {data,error}=await supabaseClient.functions.invoke(name,{body});if(error){const context=(error as {context?:unknown}).context;if(context instanceof Response&&context.status===409)return{status:409,data:await context.clone().json()};throw new Error('Uncertain result');}return{status:200,data};});
   clearWorkerAttempt(window.sessionStorage,workspaceId,userId);window.dispatchEvent(new Event('rev-scheduling-changed'));
     if(!mounted.current)return;setPending(null);setStatusChange(null);setEditing(false);setDraft(blank());setMessage(workerSaveSuccessMessage(operation));
  try{const list=await load();if(mounted.current)setWorkers(list);}catch{if(mounted.current){setReady(false);setMessage(`${workerSaveSuccessMessage(operation)} Refresh to reload the worker list.`);}}
    }catch(error){
   if(!mounted.current)return;
     if(error instanceof WorkerSaveRefused){try{clearWorkerAttempt(window.sessionStorage,workspaceId,userId);setPending(null);setStatusChange(null);setMessage(error.message);const list=await load();if(mounted.current)setWorkers(list);}catch{setStorageBlocked(true);setMessage(`${error.message} Refresh the page to reload current workers.`);}}
     else{setMessage(attempt&&pendingRequestExists()?`Outcome unconfirmed for ${attempt.displayName}. Retry the same ${attempt.workerId?(attempt.active?'restore or update':'archive'):'worker save'}; its request ID and payload are retained.`:'Enter a name and up to 30 unique roles or skills, separated by commas.');try{const list=await load();if(mounted.current)setWorkers(list);}catch{/* Retain the last list; never automatically retry a write. */}}
  }finally{locked.current=false;if(mounted.current)setBusy(false);}
 };
 function pendingRequestExists(){try{return restoreWorkerAttempt(window.sessionStorage,workspaceId,userId)!==null;}catch{setStorageBlocked(true);return true;}}
 const childLock=schedulingParentLock({busy,pendingWorkerSave:!!pending,storageBlocked,ready});
 if(access==='loading')return <div className="rev-scheduling" role="status">{message||'Loading Scheduling...'}</div>;
 if(access==='denied')return myWorkerId?<MyRotaView workspaceId={workspaceId} workerId={myWorkerId} timezone={workspaceTimezone??'Europe/London'}/>:<div className="rev-scheduling">Ask your organisation owner to enable Scheduling manager permission for your account.</div>;
 return <section className="rev-scheduling w-full max-w-none min-w-0">
 <header className="rev-hub-heading"><div><p className="rev-hub-eyebrow">Workforce planning</p><h1>Scheduling</h1><p className="mt-2">Plan work, record working hours and manage assignments in one place.</p></div></header>
 <p className="rev-scheduling-guidance">Start with worker hours, then create a job and assign a suitable worker. Adding a worker does not create a login. To let a worker see their own rota, invite them to your team, then use Staff login on their card.</p>{message&&<p role="status" className="rev-scheduling-feedback">{message}</p>}
 <nav aria-label="Scheduling views" className="rev-scheduling-views"><button className={view==='planner'?'btn-primary':'btn-secondary'} aria-pressed={view==='planner'} onClick={()=>setView('planner')}>WEEKLY PLANNER</button>{organisationManager&&<button className={view==='annual_leave'&&organisationManager?'btn-primary':'btn-secondary'} aria-pressed={view==='annual_leave'&&organisationManager} onClick={()=>setView('annual_leave')}>ANNUAL LEAVE</button>}</nav>
 {view==='annual_leave'&&organisationManager?<AnnualLeaveView key={`annual-leave:${workspaceId}:${userId}`} workspaceId={workspaceId} userId={userId} workers={workers} disabled={childLock.editsBlocked} retryDisabled={childLock.retriesBlocked} parentDisabledReason={childLock.reason}/>:
 <>
 {organisationManager&&<LeaveRequestsPanel workspaceId={workspaceId} workerNames={new Map(workers.map(w=>[w.workerId,w.displayName]))}/>}
 <SchedulingWeeklyPlanner key={`planner:${workspaceId}:${userId}`} workspaceId={workspaceId} userId={userId} workspaceTimezone={workspaceTimezone} />
 <section className="rev-hub-surface rev-scheduling-workers" aria-labelledby="scheduling-workers-heading">
 <h2 id="scheduling-workers-heading" className="text-xl font-semibold">Worker management</h2>
 {organisationManager&&<details className="my-3 rounded-lg border border-neutral-200 p-3"><summary className="cursor-pointer font-medium">Invite staff and manage logins</summary><p className="text-sm my-2">Invite a worker to your team, then use Staff login on their card so they can see their own rota and request leave.</p><WorkspaceTeamPanel workspaceId={workspaceId} userId={userId} onChanged={async()=>{setStaff(await loadWorkspaceStaffNames(workspaceId));}} onLocked={()=>{}}/></details>}
 <p className="text-sm mt-2 text-neutral-600">Manage roles, skills, working availability and time off. Archived workers remain in history.</p>
 {pending&&<button className="btn-secondary my-3" disabled={busy||storageBlocked||!ready} onClick={()=>void save(true)}>{busy?'RETRYING...':pending.workerId?(pending.active?'RETRY SAME RESTORE / UPDATE':'RETRY SAME ARCHIVE'):'RETRY SAME SAVE'}</button>}
 <button className="btn-primary my-3" disabled={busy||!!pending||!ready||storageBlocked} onClick={()=>{setDraft(blank());setEditing(true);setMessage(''); requestAnimationFrame(()=>document.getElementById("worker-edit-form")?.scrollIntoView({behavior:"smooth",block:"start"}));}}>ADD WORKER</button>
 {editing&&<form id="worker-edit-form" className="card p-4 my-4" onSubmit={event=>{event.preventDefault();void save();}}><fieldset disabled={busy||!!pending||storageBlocked}><legend className="font-semibold">{draft.workerId?'Edit worker':'New worker'}</legend>
 <label className="block my-3">Worker name<input className="block border rounded p-2 w-full" required maxLength={120} value={draft.displayName} onChange={event=>setDraft({...draft,displayName:event.target.value})}/></label>
 <label className="block my-3">Roles (separated by commas)<input className="block border rounded p-2 w-full" value={draft.roles} onChange={event=>setDraft({...draft,roles:event.target.value})}/></label>
 <label className="block my-3">Skills (separated by commas)<input className="block border rounded p-2 w-full" value={draft.skills} onChange={event=>setDraft({...draft,skills:event.target.value})}/></label>
 <button className="btn-primary" type="submit">SAVE WORKER</button><button className="btn-secondary ml-3" type="button" onClick={()=>setEditing(false)}>DISCARD CHANGES</button></fieldset></form>}
 {ready&&workers.length===0&&<p>No workers recorded.</p>}
 <label className="flex gap-2 my-3 text-sm"><input type="checkbox" checked={showArchived} onChange={event=>setShowArchived(event.target.checked)}/>Show archived workers</label>
 <ul className="rev-scheduling-workers-list">{visibleSchedulingWorkers(workers,showArchived).map(worker=><li key={worker.workerId} id={`scheduling-worker-${worker.workerId}`} className="card p-4"><h3 className="font-semibold">{worker.displayName}</h3><p className={worker.active?'rev-worker-status':'rev-worker-status rev-worker-status-archived'}>{worker.active?'Active':'Archived'}</p><p>Roles: {worker.roleLabels.join(', ')||'None recorded'}</p><p>Skills: {worker.skillTags.join(', ')||'None recorded'}</p><WorkerWorkingPatternPanel key={`hours:${workspaceId}:${userId}:${worker.workerId}`} workspaceId={workspaceId} userId={userId} workerId={worker.workerId} active={worker.active} disabled={childLock.editsBlocked} retryDisabled={childLock.retriesBlocked} parentDisabledReason={childLock.reason} /><WorkerUnavailabilityPanel key={`leave:${workspaceId}:${userId}:${worker.workerId}`} workspaceId={workspaceId} userId={userId} workerId={worker.workerId} workerName={worker.displayName} active={worker.active} workspaceTimezone={workspaceTimezone} disabled={childLock.editsBlocked} retryDisabled={childLock.retriesBlocked} parentDisabledReason={childLock.reason} /><div className="rev-scheduling-worker-actions"><button className="btn-secondary" disabled={busy||!!pending||!ready||storageBlocked||!!statusChange} onClick={()=>{setDraft({workerId:worker.workerId,displayName:worker.displayName,roles:worker.roleLabels.join(', '),skills:worker.skillTags.join(', '),active:worker.active,version:worker.version});setEditing(true);setMessage(''); requestAnimationFrame(()=>document.getElementById("worker-edit-form")?.scrollIntoView({behavior:"smooth",block:"start"}));}}>EDIT WORKER</button>{worker.active?<button className="btn-secondary" disabled={busy||!!pending||!ready||storageBlocked||editing||!!statusChange} onClick={()=>setStatusChange({worker,active:false})}>ARCHIVE WORKER</button>:<button className="btn-secondary" disabled={busy||!!pending||!ready||storageBlocked||editing||!!statusChange} onClick={()=>setStatusChange({worker,active:true})}>RESTORE WORKER</button>}</div><WorkerLoginPanel key={`login:${worker.workerId}`} workspaceId={workspaceId} workerId={worker.workerId} workerName={worker.displayName} active={worker.active} link={logins.find(l=>l.workerId===worker.workerId)??null} staff={staff} linkedElsewhere={new Set(logins.filter(l=>l.workerId!==worker.workerId).map(l=>l.userId))} disabled={busy||!!pending||!ready||storageBlocked} onSaved={saved=>setLogins(current=>[...current.filter(l=>l.workerId!==worker.workerId),...(saved?[saved]:[])])}/>{statusChange?.worker.workerId===worker.workerId&&<div role="group" aria-label={`${statusChange.active?'Restore':'Archive'} ${statusChange.worker.displayName}`} className="card p-4 my-4"><p className="font-medium">{statusChange.active?`Restore ${statusChange.worker.displayName}?`:`Archive ${statusChange.worker.displayName}?`}</p><p className="text-sm my-2">{statusChange.active?'They will be active and can receive new assignments.':'Their history remains. Archived workers cannot receive new assignments. Active assignments must be cancelled first; this action will not cancel work automatically.'}</p><button className="btn-secondary" disabled={busy||!!pending||storageBlocked||!ready} onClick={()=>void save(false,statusChange.worker,statusChange.active)}>{statusChange.active?'CONFIRM RESTORE':'CONFIRM ARCHIVE'}</button><button className="btn-secondary ml-2" disabled={busy} onClick={()=>setStatusChange(null)}>KEEP CURRENT STATUS</button></div>}</li>)}</ul>
 
 </section>
 <SchedulingJobsPanel key={`jobs:${workspaceId}:${userId}`} workspaceId={workspaceId} userId={userId} disabled={busy||!!pending||storageBlocked||!ready} allowDocuments={organisationManager} />
 </>
 }
 </section>;
}
