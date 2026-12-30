// @vitest-environment jsdom
import '@testing-library/jest-dom/vitest';
import {act,cleanup,fireEvent,render,screen,within} from '@testing-library/react';
import {afterEach,beforeEach,describe,expect,it,vi} from 'vitest';

const workspaceA='11111111-1111-4111-8111-111111111111';
const userId='22222222-2222-4222-8222-222222222222';
const connectionId='33333333-3333-4333-8333-333333333333';
const calendarId='44444444-4444-4444-8444-444444444444';
const callbackState='a'.repeat(43);
const mocks=vi.hoisted(()=>({invoke:vi.fn(),read:vi.fn(),membership:{data:{role:'owner',status:'active'},error:null}}));

vi.mock('@/data/supabaseClient',()=>({supabaseClient:{functions:{invoke:mocks.invoke},from:(table:string)=>{
 let columns='',filters:[string,unknown][]=[];
 const query={
  select:(value:string)=>{columns=value;return query;},
  eq:(column:string,value:unknown)=>{filters=[...filters,[column,value]];return query;},
  maybeSingle:async()=>mocks.membership,
  then:(resolve:(value:unknown)=>unknown,reject:(reason:unknown)=>unknown)=>Promise.resolve(mocks.read(table,columns,filters)).then(resolve,reject),
 };
 return query;
}}}));
vi.mock('@/components/CalendarBusinessHoursPanel',()=>({CalendarBusinessHoursPanel:()=>null}));
vi.mock('@/services/calendarOAuthBrowser',async importOriginal=>{
 const actual=await importOriginal<typeof import('@/services/calendarOAuthBrowser')>();
 return{...actual,calendarOAuthReturn:{code:'mock-oauth-code',state:'a'.repeat(43),failed:false}};
});

import {OutlookConnectionPanel} from '@/components/OutlookConnectionPanel';
import {OutlookEmailReturn} from '@/components/email/OutlookEmailReturn';
import {emailSetupFor} from '@/services/outlookEmailSetup';
import {BusinessMore} from '@/components/BusinessMore';

let connectionRows:Record<string,unknown>[];
let calendarRows:Record<string,unknown>[];

beforeEach(()=>{
 vi.stubEnv('VITE_REV_CALENDAR_OAUTH_UI_ENABLED','false');
 mocks.invoke.mockReset();
 mocks.read.mockClear();
 window.sessionStorage.clear();
 mocks.membership={data:{role:'owner',status:'active'},error:null};
 connectionRows=[{id:connectionId,connection_status:'connected',provider_account_reference:'client@example.test',authorized_by_user_id:userId,calendar_write_consent_at:null}];
 calendarRows=[{id:calendarId,connection_id:connectionId,display_name:'Client calendar',timezone:'Europe/London',is_selected:true,active:true}];
 mocks.read.mockImplementation((table:string,_columns:string,filters:[string,unknown][])=>{
  const requestedWorkspace=filters.find(([column])=>column==='workspace_id')?.[1];
  if(requestedWorkspace!==workspaceA)return{data:[],error:null};
  return{data:table==='workspace_calendar_connections'?connectionRows:calendarRows,error:null};
 });
});
afterEach(()=>{cleanup();window.sessionStorage.clear();vi.unstubAllEnvs();vi.restoreAllMocks();});

describe('mounted customer-managed Outlook connection panel',()=>{
 it('keeps the panel unavailable when the feature flag is off, including its callback route',()=>{
  const {container:regular}=render(<OutlookConnectionPanel workspaceId={workspaceA} userId={userId}/>);
  expect(regular).toBeEmptyDOMElement();
  expect(mocks.read).not.toHaveBeenCalled();
  cleanup();
  const {container:callback}=render(<OutlookConnectionPanel workspaceId={workspaceA} userId={userId} callback/>);
  expect(callback).toHaveTextContent('Connecting Outlook is not available here.');
  expect(mocks.invoke).not.toHaveBeenCalled();
 });

 it.each(['owner','admin'])('shows workspace-scoped controls to an active %s only',async role=>{
  vi.stubEnv('VITE_REV_CALENDAR_OAUTH_UI_ENABLED','true');
  mocks.membership={data:{role,status:'active'},error:null};
  render(<OutlookConnectionPanel workspaceId={workspaceA} userId={userId}/>);
  expect(await screen.findByText('client@example.test')).toBeInTheDocument();
  expect(screen.getByRole('combobox',{name:'Calendar REV uses'})).toHaveDisplayValue('Client calendar');
  expect(screen.getByRole('button',{name:'Connect another Outlook'})).toBeInTheDocument();
  const metadataReads=mocks.read.mock.calls.filter(call=>call[0]==='workspace_calendar_connections'||call[0]==='workspace_calendars') as [string,string,[string,unknown][]][];
  expect(metadataReads.length).toBeGreaterThanOrEqual(2);
  expect(metadataReads).toEqual(expect.arrayContaining([
   ['workspace_calendar_connections','id,connection_status,provider_account_reference,authorized_by_user_id,calendar_write_consent_at',[['workspace_id',workspaceA]]],
   ['workspace_calendars','id,connection_id,display_name,timezone,is_selected,active',[['workspace_id',workspaceA]]],
  ]));
  expect(metadataReads.every(([, ,filters])=>filters.every(([column,value])=>column!=='workspace_id'||value===workspaceA))).toBe(true);
 });

 it('offers a separately initiated write-consent flow only for the selected calendar',async()=>{
  vi.stubEnv('VITE_REV_CALENDAR_OAUTH_UI_ENABLED','true');
  render(<OutlookConnectionPanel workspaceId={workspaceA} userId={userId}/>);
  expect(await screen.findByRole('button',{name:'Let REV add meetings'})).toBeInTheDocument();
  expect(screen.getByText("REV can look at this calendar but can't add meetings.")).toBeInTheDocument();
 });

 it('shows the saved write-consent status instead of offering another upgrade',async()=>{
  vi.stubEnv('VITE_REV_CALENDAR_OAUTH_UI_ENABLED','true');
  connectionRows=[{...connectionRows[0],calendar_write_consent_at:'2026-10-09T12:00:00Z'}];
  render(<OutlookConnectionPanel workspaceId={workspaceA} userId={userId}/>);
  expect(await screen.findByText('REV may add meetings you approve to this calendar.')).toBeInTheDocument();
  expect(screen.queryByRole('button',{name:'Let REV add meetings'})).toBeNull();
 });

 it('lets an active workspace manager initiate consent without changing connection ownership',async()=>{
  vi.stubEnv('VITE_REV_CALENDAR_OAUTH_UI_ENABLED','true');
  connectionRows=[{...connectionRows[0],authorized_by_user_id:'55555555-5555-4555-8555-555555555555'}];
  render(<OutlookConnectionPanel workspaceId={workspaceA} userId={userId}/>);
  expect(await screen.findByRole('button',{name:'Let REV add meetings'})).toBeInTheDocument();
 });

 it.each([
  ['member','active'],
  ['admin','suspended'],
 ])('does not show or load customer calendar metadata for %s/%s membership',async(role,status)=>{
  vi.stubEnv('VITE_REV_CALENDAR_OAUTH_UI_ENABLED','true');
  mocks.membership={data:{role,status},error:null};
  const {container}=render(<OutlookConnectionPanel workspaceId={workspaceA} userId={userId}/>);
  await act(async()=>{await Promise.resolve();await Promise.resolve();});
  expect(container).toBeEmptyDOMElement();
  expect(mocks.read).not.toHaveBeenCalled();
  expect(mocks.invoke).not.toHaveBeenCalled();
 });

 it('offers the first connection after an empty workspace finishes loading',async()=>{
  vi.stubEnv('VITE_REV_CALENDAR_OAUTH_UI_ENABLED','true');
  connectionRows=[];calendarRows=[];
  const readResolvers:Array<()=>void>=[];
  mocks.read.mockImplementation((table:string)=>new Promise(resolve=>{
   readResolvers.push(()=>resolve({data:table==='workspace_calendar_connections'?connectionRows:calendarRows,error:null}));
  }));
  render(<OutlookConnectionPanel workspaceId={workspaceA} userId={userId}/>);
  expect(await screen.findByRole('status')).toHaveTextContent('Loading…');
  expect(screen.queryByRole('button',{name:'Connect Outlook or Hotmail'})).toBeNull();
  await act(async()=>{readResolvers.forEach(resolve=>resolve());});
  expect(await screen.findByRole('button',{name:'Connect Outlook or Hotmail'})).toBeInTheDocument();
 });

 it('shows connection-loading errors without offering creation until retry succeeds',async()=>{
  vi.stubEnv('VITE_REV_CALENDAR_OAUTH_UI_ENABLED','true');
  mocks.read.mockImplementation(()=>({data:null,error:new Error('metadata unavailable')}));
  render(<OutlookConnectionPanel workspaceId={workspaceA} userId={userId}/>);
  expect(await screen.findByRole('alert')).toHaveTextContent('Your Outlook settings could not be loaded.');
  expect(screen.queryByRole('button',{name:'Connect another Outlook'})).toBeNull();
  expect(screen.getByRole('button',{name:'Try again'})).toBeInTheDocument();
 });

 it('reuses delegated OAuth to add another connection and reports start errors',async()=>{
  vi.stubEnv('VITE_REV_CALENDAR_OAUTH_UI_ENABLED','true');
  let resolveCreate!:(value:{data:unknown;error:unknown})=>void;
  mocks.invoke.mockImplementation((name:string)=>{
   if(name==='rev-calendar-connection-create')return new Promise(resolve=>{resolveCreate=resolve;});
   if(name==='rev-calendar-oauth-start')return Promise.resolve({data:null,error:new Error('OAuth start unavailable')});
   throw new Error(`Unexpected endpoint ${name}`);
  });
  render(<OutlookConnectionPanel workspaceId={workspaceA} userId={userId}/>);
  await screen.findByText('client@example.test');
  const addButton=screen.getByRole('button',{name:'Connect another Outlook'});
  fireEvent.click(addButton);
  expect(screen.getByRole('button',{name:'Opening…'})).toBeDisabled();
  await vi.waitFor(()=>expect(mocks.invoke).toHaveBeenCalled());
  await act(async()=>{resolveCreate({data:{connectionId:mocks.invoke.mock.calls[0][1].body.requestId,connectionStatus:'disconnected'},error:null});});
  expect(await screen.findByRole('status')).toHaveTextContent('Outlook could not be opened. Please try again.');
  expect(mocks.invoke.mock.calls.map(([name])=>name)).toEqual(['rev-calendar-connection-create','rev-calendar-oauth-start']);
  const createRequest=mocks.invoke.mock.calls[0][1].body;
  expect(Object.keys(createRequest).sort()).toEqual(['requestId','workspaceId']);
  expect(createRequest.workspaceId).toBe(workspaceA);
  expect(mocks.invoke.mock.calls[1][1].body).toEqual({workspaceId:workspaceA,connectionId:createRequest.requestId});
 });

 it('confirms and disconnects only the selected workspace connection, then reloads revoked metadata',async()=>{
  vi.stubEnv('VITE_REV_CALENDAR_OAUTH_UI_ENABLED','true');
  mocks.invoke.mockImplementation(async(name:string,options:{body:Record<string,string>})=>{
   expect(name).toBe('rev-calendar-disconnect');
   expect(options).toEqual({body:{workspaceId:workspaceA,connectionId}});
   connectionRows=[{...connectionRows[0],connection_status:'revoked'}];
   calendarRows=[{...calendarRows[0],is_selected:false,active:false}];
   return{data:{connectionId,connectionStatus:'revoked'},error:null};
  });
  render(<OutlookConnectionPanel workspaceId={workspaceA} userId={userId}/>);
  await screen.findByText('client@example.test');
  fireEvent.click(screen.getByRole('button',{name:'Disconnect'}));
  const confirmation=screen.getByRole('group',{name:'Confirm Outlook disconnect'});
  fireEvent.click(within(confirmation).getByRole('button',{name:'Yes, disconnect'}));
  expect(await screen.findByText('Outlook is disconnected. The events in your calendar have not changed.')).toBeInTheDocument();
  expect(screen.getByText('Not connected')).toBeInTheDocument();
  expect(screen.queryByRole('button',{name:'Disconnect'})).toBeNull();
  expect(mocks.invoke).toHaveBeenCalledTimes(1);
 });

 const microsoft=(scope='Calendars.Read')=>{
  const u=new URL('https://login.microsoftonline.com/common/oauth2/v2.0/authorize');
  u.search=new URLSearchParams({client_id:userId,state:callbackState,redirect_uri:`${window.location.origin}/calendar/outlook/callback`,response_type:'code',code_challenge_method:'S256',code_challenge:'b'.repeat(43),scope:`offline_access https://graph.microsoft.com/${scope}`}).toString();
  return u.href;
 };
 const pendingId='55555555-5555-4555-8555-555555555555',pendingId2='66666666-6666-4666-8666-666666666666';
 const unfinishedRow=(id:string)=>({id,connection_status:'disconnected',provider_account_reference:null,authorized_by_user_id:userId,calendar_write_consent_at:null});
 const press=async(name:string)=>{fireEvent.click(await screen.findByRole('button',{name}));};
 const names=()=>mocks.invoke.mock.calls.map(([name])=>name);
 const opensMicrosoft=async(name:string,{body}:{body:Record<string,string>})=>{
  if(name==='rev-calendar-connection-create'){connectionRows=[...connectionRows,unfinishedRow(body.requestId)];return{data:{connectionId:body.requestId,connectionStatus:'disconnected'},error:null};}
  if(name==='rev-calendar-reconnect')return{data:{connectionId:body.connectionId,connectionStatus:'disconnected'},error:null};
  if(name==='rev-calendar-oauth-start')return{data:{authorizationUrl:microsoft(body.accessMode==='write'?'Calendars.ReadWrite':undefined)},error:null};
  return null as never;
 };
 const comeBack=(persisted=true)=>act(async()=>{window.dispatchEvent(Object.assign(new Event('pageshow'),{persisted}));});

 it('hides unfinished attempts and uses one of them again instead of adding another',async()=>{
  vi.stubEnv('VITE_REV_CALENDAR_OAUTH_UI_ENABLED','true');
  connectionRows=[unfinishedRow(pendingId),unfinishedRow(pendingId2)];calendarRows=[];
  mocks.invoke.mockImplementation(opensMicrosoft);
  render(<OutlookConnectionPanel workspaceId={workspaceA} userId={userId}/>);
  const connect=await screen.findByRole('button',{name:'Connect Outlook or Hotmail'});
  expect(screen.getAllByRole('button').map(b=>b.textContent)).toEqual(['Connect Outlook or Hotmail']);
  expect(screen.queryByText(/disconnected/i)).toBeNull();
  fireEvent.click(connect);
  await vi.waitFor(()=>expect(names()).toEqual(['rev-calendar-reconnect','rev-calendar-oauth-start']));
  expect(mocks.invoke.mock.calls[0][1].body).toEqual({workspaceId:workspaceA,connectionId:pendingId});
  expect(connectionRows).toHaveLength(2);
 });

 it('lets the owner try again after coming back from Microsoft without finishing',async()=>{
  vi.stubEnv('VITE_REV_CALENDAR_OAUTH_UI_ENABLED','true');
  connectionRows=[];calendarRows=[];
  mocks.invoke.mockImplementation(opensMicrosoft);
  render(<OutlookConnectionPanel workspaceId={workspaceA} userId={userId}/>);
  await press('Connect Outlook or Hotmail');
  await vi.waitFor(()=>expect(names()).toHaveLength(2));
  await comeBack();
  expect(screen.getByText("Outlook isn't connected yet.")).toBeInTheDocument();
  await press('Try again');
  await vi.waitFor(()=>expect(names()).toEqual(['rev-calendar-connection-create','rev-calendar-oauth-start','rev-calendar-reconnect','rev-calendar-oauth-start']));
  expect(connectionRows).toHaveLength(1);
 });

 it('opens the settings again in Business when the page was reloaded on the way back',async()=>{
  vi.stubEnv('VITE_REV_CALENDAR_OAUTH_UI_ENABLED','true');
  connectionRows=[];calendarRows=[];
  mocks.invoke.mockImplementation(opensMicrosoft);
  const view=render(<BusinessMore workspaceId={workspaceA} userId={userId} pages={['growth','business']}/>);
  expect(screen.getByText('Outlook settings').closest('details')).not.toHaveAttribute('open');
  await press('Connect Outlook or Hotmail');
  await vi.waitFor(()=>expect(names()).toHaveLength(2));
  view.unmount();
  render(<BusinessMore workspaceId={workspaceA} userId={userId} pages={['growth','business']}/>);
  expect(screen.getByText('Outlook settings').closest('details')).toHaveAttribute('open');
  expect(await screen.findByRole('button',{name:'Try again'})).toBeVisible();
 });

 it('finishes by itself after Microsoft says yes: finds the calendars, chooses one and returns to settings',async()=>{
  vi.stubEnv('VITE_REV_CALENDAR_OAUTH_UI_ENABLED','true');
  connectionRows=[];calendarRows=[];
  mocks.invoke.mockImplementation(async(name:string,options:{body:Record<string,string>})=>{
   const body=options.body,id=connectionRows[0]?.id as string;
   if(name==='rev-calendar-oauth-complete'){
    expect(body).toEqual({workspaceId:workspaceA,connectionId:id,state:callbackState,code:'mock-oauth-code'});
    return{data:{connectionId:id,connectionStatus:'disconnected',status:'authorization_saved'},error:null};
   }
   if(name==='rev-calendar-discover'){
    connectionRows=[{...connectionRows[0],connection_status:'connected',provider_account_reference:'client@example.test'}];
    calendarRows=[{id:calendarId,connection_id:id,display_name:'Calendar',timezone:'Europe/London',is_selected:false,active:true}];
    return{data:{connectionId:id,connectionStatus:'connected',calendarCount:1},error:null};
   }
   if(name==='rev-calendar-select'){calendarRows=[{...calendarRows[0],is_selected:true}];return{data:{calendarId,connectionId:id,selected:true},error:null};}
   return opensMicrosoft(name,options);
  });
  const first=render(<OutlookConnectionPanel workspaceId={workspaceA} userId={userId} returnHref="/#business/outlook"/>);
  await press('Connect Outlook or Hotmail');
  await vi.waitFor(()=>expect(names()).toHaveLength(2));
  first.unmount();
  const returned={code:'mock-oauth-code',state:callbackState,failed:false};
  const setup=emailSetupFor(returned,window.sessionStorage)!;
  const go=vi.fn(),leave=vi.fn();
  const callbackView=render(<OutlookEmailReturn setup={setup} returned={returned} userId={userId} go={go} leave={leave}/>);
  await vi.waitFor(()=>expect(leave).toHaveBeenCalledWith('/#business/outlook'));
  expect(go).not.toHaveBeenCalled();
  expect(names()).toEqual(['rev-calendar-connection-create','rev-calendar-oauth-start','rev-calendar-oauth-complete','rev-calendar-discover','rev-calendar-select']);
  callbackView.unmount();
  render(<OutlookConnectionPanel workspaceId={workspaceA} userId={userId}/>);
  expect(await screen.findByText('client@example.test')).toBeInTheDocument();
  expect(screen.getByText('Connected')).toBeInTheDocument();
  expect(screen.queryByText(/isn't connected yet/)).toBeNull();
 });

 it('sends the owner back to where they started when the Back button brings the callback page up again',async()=>{
  const setup={state:callbackState,workspaceId:workspaceA,connectionId,purpose:'email' as const,step:'allow' as const,back:'/#growth/emails',createdAt:Date.now()};
  const leave=vi.fn();
  render(<OutlookEmailReturn setup={setup} returned={{code:'',state:'',failed:true}} userId={userId} leave={leave}/>);
  expect(leave).toHaveBeenCalledWith('/#growth/emails');
  expect(mocks.invoke).not.toHaveBeenCalled();
 });

 it('opens the second Microsoft page once, and goes back to the emails if this screen is drawn again',async()=>{
  const state='d'.repeat(43),setup={state,workspaceId:workspaceA,connectionId,purpose:'email' as const,step:'connect' as const,back:'/#growth/emails',createdAt:Date.now()};
  window.sessionStorage.setItem('rev-calendar-oauth-pending',JSON.stringify({workspaceId:workspaceA,userId,connectionId,state,createdAt:Date.now()}));
  mocks.invoke.mockImplementation(async(name:string)=>{
   if(name==='rev-calendar-oauth-complete')return{data:{connectionId,connectionStatus:'disconnected',status:'authorization_saved'},error:null};
   if(name==='rev-calendar-discover')return{data:{connectionId,connectionStatus:'connected',calendarCount:1},error:null};
   if(name==='rev-calendar-oauth-start')return{data:{authorizationUrl:microsoft('Calendars.ReadWrite https://graph.microsoft.com/Mail.Send https://graph.microsoft.com/Mail.Read')},error:null};
   return{data:{},error:null};
  });
  const go=vi.fn(),leave=vi.fn(),props={setup,returned:{code:'mock-oauth-code',state,failed:false},userId,go,leave};
  const view=render(<OutlookEmailReturn {...props}/>);
  await vi.waitFor(()=>expect(go).toHaveBeenCalledTimes(1));
  view.unmount();render(<OutlookEmailReturn {...props}/>);
  await vi.waitFor(()=>expect(leave).toHaveBeenCalledWith('/#growth/emails'));
  expect(go).toHaveBeenCalledTimes(1);
 });
});
