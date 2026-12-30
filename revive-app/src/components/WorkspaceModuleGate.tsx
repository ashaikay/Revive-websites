import { useEffect, useRef, useState, type ReactNode } from 'react';
import { lockedPages } from '@/domain/planUnlocks';
import { takeUpgradeReturn, type UpgradeReturn } from '@/services/planUpgrade';
import { accessPages, loadModuleAccess } from '@/services/workspaceModuleAccess';
export function WorkspaceModuleGate({workspaceId,userId,page,onSignOut,children}: {workspaceId:string;userId:string;page:string;onSignOut:()=>Promise<void>;children:(pages:string[],page:string,locked:string[])=>ReactNode}) {
  const identity=workspaceId+':'+userId;
  const [access,setAccess]=useState<{identity:string;pages:string[];managed:boolean} | null>(null);
  const [failed,setFailed]=useState(false), [reload,setReload]=useState(0);
  const [upgrade,setUpgrade]=useState<UpgradeReturn>(null), checks=useRef(0);
  useEffect(()=>{const back=takeUpgradeReturn();if(back){setUpgrade(back);checks.current=back==='done'?10:0;}},[]);
  useEffect(()=>{
    let current=true, reading=false;
    const read=async()=>{
      if(reading)return; reading=true;
      try { const result=await loadModuleAccess(workspaceId,userId); if(current){setAccess({identity,pages:accessPages(result.modules),managed:result.managed});setFailed(false);} }
      catch {if(current){setAccess(null);setFailed(true);}}
      finally {reading=false;}
    };
    setAccess(null);setFailed(false);void read();
    const focus=()=>void read();window.addEventListener('focus',focus);
    const timer=window.setInterval(focus,30000);
    // Back from paying: Stripe tells us within seconds, so look more often for half a minute.
    const soon=window.setInterval(()=>{if(checks.current>0){checks.current--;void read();}},3000);
    return ()=>{current=false;window.clearInterval(soon);window.removeEventListener('focus',focus);window.clearInterval(timer);};
  },[workspaceId,userId,identity,reload]);
  const pages=access?.identity===identity?access.pages:null;
  const locked=pages?lockedPages(pages,access!.managed):[];
  const effective=pages?.includes(page)||locked.includes(page)?page:pages?.[0];
  useEffect(()=>{if(effective && effective!==page)window.location.hash=effective==='home'?'':effective;},[effective,page]);
  if(failed)return <main className="p-6"><p role="alert">Section access could not be loaded.</p><button className="btn-secondary" onClick={()=>setReload(v=>v+1)}>Retry access check</button><button className="btn-secondary ml-2" onClick={()=>void onSignOut()}>Sign out</button></main>;
  if(!pages)return <main className="p-6" role="status">Loading your access...</main>;
  if(!effective)return <main className="p-6"><p>{access!.managed?'Your REV plan isn’t active. Email info@revivementors.com to start it again.':'No REV sections are enabled for your account. Contact your organisation manager.'}</p><button className="btn-secondary mt-3" onClick={()=>void onSignOut()}>Sign out</button></main>;
  return <>{children(pages,effective,locked)}{upgrade&&<div role="status" className="rev-upgrade-note"><p>{upgrade==='done'?'Thank you. Your plan is updating, which usually takes a few seconds.':'Payment cancelled. Nothing was charged.'}</p><button type="button" onClick={()=>setUpgrade(null)}>Close</button></div>}</>;
}
