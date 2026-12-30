import { useEffect, useRef, useState } from 'react';
import { supabaseClient } from '@/data/supabaseClient';
import { calendarOAuthReturn, completeCalendarOAuth } from '@/services/calendarOAuthBrowser';
import { requestCalendarDisconnect, requestCalendarSelection } from '@/services/calendarConnectionMetadata';
import { loadOutlook, outlookInvoke } from '@/services/outlookBrowser';
import { allowCalendarChanges, connectOutlookForCalendar, neverFinished, reconnectOutlookForCalendar } from '@/services/outlookEmailSetup';
import { CalendarBusinessHoursPanel } from './CalendarBusinessHoursPanel';
import { useOutlookVisit } from './email/useOutlookVisit';

type Metadata = Awaited<ReturnType<typeof loadOutlook>>;
const LOAD_FAILED='Your Outlook settings could not be loaded.';
const store=()=>window.sessionStorage;

/** Outlook settings: connect it, choose the calendar, disconnect it. Owners and admins only. */
export function OutlookConnectionPanel({workspaceId,userId,callback=false,returnHref='/#rev'}:{workspaceId:string;userId:string;callback?:boolean;returnHref?:string}) {
  const [allowed,setAllowed]=useState(false),[working,setWorking]=useState(false),[message,setMessage]=useState('');
  const [metadataStatus,setMetadataStatus]=useState<'loading'|'ready'|'error'>('loading');
  const [metadata,setMetadata]=useState<Metadata>({connections:[],calendars:[]});
  const [disconnectConfirmation,setDisconnectConfirmation]=useState<string|null>(null);
  const locked=useRef(false);
  const visit=useOutlookVisit(workspaceId,'calendar');
  const busy=working||visit.opening;
  const enabled=import.meta.env.VITE_REV_CALENDAR_OAUTH_UI_ENABLED==='true';
  useEffect(()=>{
    let mounted=true;setDisconnectConfirmation(null);setAllowed(false);setMetadata({connections:[],calendars:[]});setMetadataStatus('loading');setMessage('');
    const client=supabaseClient;
    if(!enabled||!client||callback)return;
    void (async()=>{
      const{data,error}=await client.from('workspace_members').select('role,status').eq('workspace_id',workspaceId).eq('user_id',userId).maybeSingle();
      if(!mounted)return;
      const permitted=!error&&data?.status==='active'&&['owner','admin'].includes(data.role);setAllowed(permitted);
      if(permitted){try{const loaded=await loadOutlook(workspaceId);if(mounted){setMetadata(loaded);setMetadataStatus('ready');}}catch{if(mounted){setMetadataStatus('error');setMessage(LOAD_FAILED);}}}
    })();
    return()=>{mounted=false;};
  },[workspaceId,userId,enabled,callback]);
  if(callback)return <OutlookReturn userId={userId} returnHref={returnHref} enabled={enabled}/>;
  if(!enabled||!allowed)return null;
  const reloadMetadata=async()=>{
    setMetadataStatus('loading');setMessage('');
    try{setMetadata(await loadOutlook(workspaceId));setMetadataStatus('ready');}
    catch{setMetadataStatus('error');setMessage(LOAD_FAILED);}
  };
  // Opens Microsoft's page. Coming back finishes the job by itself.
  const openMicrosoft=async(address:()=>Promise<string>)=>{
    if(locked.current||disconnectConfirmation!==null)return;
    locked.current=true;setMessage('');
    if(!await visit.open(address)){
      try{setMetadata(await loadOutlook(workspaceId));}catch{/* Keep the last known list. */}
      setMessage('Outlook could not be opened. Please try again.');
    }
    locked.current=false;
  };
  const connect=()=>openMicrosoft(()=>connectOutlookForCalendar(workspaceId,userId,returnHref,store(),outlookInvoke,async workspace=>(await loadOutlook(workspace)).connections));
  const reconnect=(connectionId:string)=>openMicrosoft(()=>reconnectOutlookForCalendar(workspaceId,userId,connectionId,returnHref,store(),outlookInvoke));
  const allowChanges=(connectionId:string)=>openMicrosoft(()=>allowCalendarChanges(workspaceId,userId,connectionId,returnHref,store(),outlookInvoke));
  const selectCalendar=async(calendarId:string,connectionId:string)=>{
    if(locked.current)return;locked.current=true;setWorking(true);setMessage('');
    try{
      await requestCalendarSelection(workspaceId,calendarId,connectionId,outlookInvoke);
      try{setMetadata(await loadOutlook(workspaceId));setMessage('Calendar saved.');}
      catch{setMessage('Calendar saved. Refresh the page to see it.');}
    }catch{
      try{setMetadata(await loadOutlook(workspaceId));}catch{/* Keep the last known list. */}
      setMessage('We could not confirm that change. Check which calendar is chosen, then try again.');
    }finally{setWorking(false);locked.current=false;}
  };
  const disconnect=async(connectionId:string)=>{
    if(locked.current||disconnectConfirmation!==connectionId)return;
    locked.current=true;setWorking(true);setMessage('');
    try{
      await requestCalendarDisconnect(workspaceId,connectionId,outlookInvoke);
      // A validated durable response is sufficient to hide stale controls.
      setMetadata(previous=>({connections:previous.connections.map(c=>c.id===connectionId?{...c,status:'revoked'}:c),calendars:previous.calendars.map(c=>c.connectionId===connectionId?{...c,active:false,selected:false}:c)}));
      setDisconnectConfirmation(null);
      try{
        const loaded=await loadOutlook(workspaceId);
        if(loaded.connections.find(c=>c.id===connectionId)?.status!=='revoked'||loaded.calendars.some(c=>c.connectionId===connectionId&&(c.active||c.selected)))throw new Error('Stale metadata');
        setMetadata(loaded);setMessage('Outlook is disconnected. The events in your calendar have not changed.');
      }catch{setMessage('Outlook is disconnected. Refresh the page to check.');}
    }catch{
      try{setMetadata(await loadOutlook(workspaceId));}catch{/* No automatic retry. */}
      setDisconnectConfirmation(null);
      setMessage('We could not confirm that Outlook was disconnected. Check below, then try again.');
    }finally{setWorking(false);locked.current=false;}
  };
  const accounts=metadata.connections.filter(connection=>!neverFinished(connection));
  const connected=accounts.filter(connection=>connection.status==='connected');
  const calendars=metadata.calendars.filter(calendar=>calendar.active&&connected.some(connection=>connection.id===calendar.connectionId));
  const chosen=calendars.find(calendar=>calendar.selected);
  const off=busy||disconnectConfirmation!==null;
  return <section aria-labelledby="outlook-connection-heading" className="max-w-5xl mx-auto card border border-neutral-200 p-5 sm:p-6 my-6 font-normal">
    <h2 id="outlook-connection-heading" className="text-lg font-semibold">Outlook</h2>
    {metadataStatus==='loading'?<p className="my-3" role="status">Loading…</p>:metadataStatus==='error'?<div className="my-3"><p role="alert">{message}</p><button className="btn-secondary mt-3" onClick={()=>void reloadMetadata()}>Try again</button></div>:<>
      {message&&<p role="status" className="my-3">{message}</p>}
      {connected.length===0&&<div className="my-3">
        <p>{visit.unfinished?<><strong>Outlook isn't connected yet.</strong> You came back before finishing on Microsoft's page. If it said "Need admin approval", ask whoever manages your Microsoft 365.</>:"Connect Outlook so REV can see when you're busy. You sign in on Microsoft's page, so REV never sees your password."}</p>
        {accounts.length===0&&<button className="btn-primary mt-3" disabled={off} onClick={()=>void connect()}>{visit.opening?'Opening…':visit.unfinished?'Try again':'Connect Outlook or Hotmail'}</button>}
      </div>}
      {connected.length>0&&visit.unfinished&&<p role="status" className="my-3">{visit.unfinished==='allow'?"REV can't add meetings yet. You came back before saying yes on Microsoft's page.":"That Outlook isn't connected yet. You came back before finishing on Microsoft's page."}</p>}
      {calendars.length>0&&<label className="block my-3 font-medium">Calendar REV uses
        <select className="block w-full max-w-md border rounded px-3 py-2 mt-1 font-normal" disabled={off} value={chosen?.id??''} onChange={event=>{const calendar=calendars.find(c=>c.id===event.target.value);if(calendar)void selectCalendar(calendar.id,calendar.connectionId);}}>
          {!chosen&&<option value="">Choose a calendar</option>}
          {calendars.map(calendar=><option key={calendar.id} value={calendar.id}>{calendar.displayName}{connected.length>1?` (${connected.find(c=>c.id===calendar.connectionId)?.account??'Outlook'})`:''}</option>)}
        </select>
      </label>}
      {accounts.map(connection=><div key={connection.id} className="border rounded-lg p-4 mt-3">
        <p className="font-medium break-words">{connection.account??'Outlook'}</p>
        <p className="text-sm text-neutral-600">{connection.status==='connected'?'Connected':connection.status==='expired'||connection.status==='error'?'Needs you to sign in again':'Not connected'}</p>
        {connection.status==='connected'&&chosen?.connectionId===connection.id&&(connection.writeConsentGranted
          ?<p className="text-sm mt-2">REV may add meetings you approve to this calendar.</p>
          :<p className="text-sm mt-2">REV can look at this calendar but can't add meetings.</p>)}
        {disconnectConfirmation===connection.id?<div className="mt-3" role="group" aria-label="Confirm Outlook disconnect">
          <p className="text-sm mb-2">Disconnect this Outlook? REV will stop using its calendar and can't send email from it. The events in your calendar stay as they are.</p>
          <div className="flex flex-wrap gap-2"><button className="btn-secondary" disabled={busy} onClick={()=>void disconnect(connection.id)}>Yes, disconnect</button><button className="btn-secondary" disabled={busy} onClick={()=>setDisconnectConfirmation(null)}>Cancel</button></div>
        </div>:<div className="flex flex-wrap gap-2 mt-3">
          {connection.status==='connected'?<>
            {chosen?.connectionId===connection.id&&!connection.writeConsentGranted&&<button className="btn-secondary" disabled={off} onClick={()=>void allowChanges(connection.id)}>Let REV add meetings</button>}
          </>:<button className={connected.length?'btn-secondary':'btn-primary'} disabled={off} onClick={()=>void reconnect(connection.id)}>Reconnect</button>}
          {connection.status!=='revoked'&&<button className="btn-secondary" disabled={off} onClick={()=>setDisconnectConfirmation(connection.id)}>Disconnect</button>}
        </div>}
      </div>)}
      {accounts.length>0&&<button className="btn-secondary mt-3" disabled={off} onClick={()=>void connect()}>{visit.opening?'Opening…':'Connect another Outlook'}</button>}
      <CalendarBusinessHoursPanel key={workspaceId} workspaceId={workspaceId} disabled={off} />
    </>}
  </section>;
}

/** A return from Microsoft that no screen here is waiting for, such as an old tab. */
function OutlookReturn({userId,returnHref,enabled}:{userId:string;returnHref:string;enabled:boolean}){
  const started=Boolean(calendarOAuthReturn?.state);
  const [busy,setBusy]=useState(false),[done,setDone]=useState(!started),[message,setMessage]=useState(started?'':"Outlook wasn't connected on this visit. Go back and press Connect Outlook.");
  const locked=useRef(false);
  const finish=async()=>{
    if(locked.current||done||!calendarOAuthReturn)return;locked.current=true;setBusy(true);
    try{await completeCalendarOAuth(calendarOAuthReturn,userId,store(),outlookInvoke);setMessage('Microsoft said yes. Go back and check your Outlook settings.');}
    catch{setMessage('Outlook was not connected. Go back and press Connect Outlook.');}
    finally{setDone(true);setBusy(false);locked.current=false;}
  };
  return <section aria-labelledby="outlook-return-heading" className="max-w-xl mx-auto card border border-neutral-200 p-6 my-6">
    <h1 id="outlook-return-heading" className="text-lg font-semibold">Outlook</h1>
    {!enabled?<p className="my-3">Connecting Outlook is not available here.</p>:<>
      {message&&<p role="status" className="my-3">{message}</p>}
      {!done&&<button className="btn-primary my-3" disabled={busy} onClick={()=>void finish()}>{busy?'Please wait…':'Finish connecting Outlook'}</button>}
    </>}
    <a className="block mt-3" href={returnHref}>Back to REV</a>
  </section>;
}
