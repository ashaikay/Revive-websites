import {useState} from 'react';
import {supabaseClient} from '@/data/supabaseClient';
import {saveWorkerLogin,WorkerLoginRefused,type WorkerLogin} from '@/services/schedulingWorkerLogins';

/** On a worker's card: choose which staff login is this worker, so they can see "My rota". */
export function WorkerLoginPanel({workspaceId,workerId,workerName,active,link,staff,linkedElsewhere,disabled,onSaved}:{
 workspaceId:string;workerId:string;workerName:string;active:boolean;link:WorkerLogin|null;
 staff:Array<{userId:string;displayName:string}>;linkedElsewhere:Set<string>;disabled?:boolean;onSaved(link:WorkerLogin|null):void;
}){
 const [choice,setChoice]=useState(''),[busy,setBusy]=useState(false),[message,setMessage]=useState('');
 const linkedName=link?staff.find(s=>s.userId===link.userId)?.displayName??'A staff member':null;
 const options=staff.filter(s=>!linkedElsewhere.has(s.userId));
 const submit=async(userId:string|null)=>{
  setBusy(true);setMessage('');
  try{
   const saved=await saveWorkerLogin({workspaceId,requestId:crypto.randomUUID(),workerId,userId,expectedVersion:link?.version??0},async(name,body)=>{
    if(!supabaseClient)throw new Error('Unavailable');
    const {data,error}=await supabaseClient.functions.invoke(name,{body});
    if(error){const context=(error as {context?:unknown}).context;if(context instanceof Response&&context.status===409)return{status:409,data:await context.clone().json()};throw new Error('Uncertain result');}
    return{status:200,data};
   });
   onSaved(saved);setChoice('');
   setMessage(userId?`${workerName} can now log in and see their rota.`:`${workerName}'s login was removed. Their rota and history are unchanged.`);
  }catch(error){setMessage(error instanceof WorkerLoginRefused?error.message:'The change could not be confirmed. Refresh the page to check before trying again.');}
  finally{setBusy(false);}
 };
 return <div className="rev-worker-login border-t mt-4 pt-3">
  <p className="font-medium">Staff login</p>
  {link?<p className="mt-1">{linkedName} uses this worker's rota. <button type="button" className="btn-secondary ml-2" disabled={disabled||busy} onClick={()=>void submit(null)}>{busy?'SAVING...':'REMOVE LOGIN'}</button></p>
   :!active?<p className="mt-1 text-sm">Restore this worker to give them a login.</p>
   :options.length===0?<p className="mt-1 text-sm">Invite this person to your team first, then link their login here.</p>
   :<div className="mt-1 flex flex-wrap gap-2 items-center"><label className="sr-only" htmlFor={`worker-login-${workerId}`}>Staff login for {workerName}</label>
    <select id={`worker-login-${workerId}`} value={choice} disabled={disabled||busy} onChange={e=>setChoice(e.target.value)}><option value="">Choose a staff member</option>{options.map(s=><option key={s.userId} value={s.userId}>{s.displayName}</option>)}</select>
    <button type="button" className="btn-primary" disabled={disabled||busy||!choice} onClick={()=>void submit(choice)}>{busy?'SAVING...':'GIVE LOGIN'}</button></div>}
  {message&&<p role="status" className="text-sm mt-2">{message}</p>}
 </div>;
}
