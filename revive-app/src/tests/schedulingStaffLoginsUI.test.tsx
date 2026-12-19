// @vitest-environment jsdom
import '@testing-library/jest-dom/vitest';
import {cleanup,fireEvent,render,screen,waitFor} from '@testing-library/react';
import {afterEach,beforeEach,describe,expect,it,vi} from 'vitest';

const ws='11111111-1111-4111-8111-111111111111',worker='22222222-2222-4222-8222-222222222222',staffId='55555555-5555-4555-8555-555555555555',job='33333333-3333-4333-8333-333333333333';
const mocks=vi.hoisted(()=>({rows:{} as Record<string,unknown[]>,invoke:vi.fn()}));
vi.mock('@/data/supabaseClient',()=>({supabaseClient:{
 from:(table:string)=>{const chain={select:()=>chain,eq:()=>chain,gte:()=>chain,order:()=>chain,range:async()=>({data:mocks.rows[table]??[],error:null})};return chain;},
 functions:{invoke:mocks.invoke},
}}));
import {MyRotaView} from '@/components/MyRotaView';
import {WorkerLoginPanel} from '@/components/WorkerLoginPanel';

describe('My rota (worker view)',()=>{
 beforeEach(()=>{mocks.rows={
  scheduling_workers:[{id:worker,display_name:'Ricki'}],
  scheduling_assignments:[{id:'44444444-4444-4444-8444-444444444444',job_id:job,start_at:'2027-01-04T09:00:00Z',end_at:'2027-01-04T17:00:00Z',status:'active'}],
  scheduling_jobs:[{id:job,title:'Site visit',location:'Walsall'}],
  scheduling_worker_unavailability:[{id:'66666666-6666-4666-8666-666666666666',category:'sickness',start_at:'2027-01-05T00:00:00Z',end_at:'2027-01-06T00:00:00Z',status:'active'}],
  annual_leave_accounts:[{leave_year_start:'2026-01-01',leave_year_end_exclusive:'2100-01-01',configured_allowance_minutes:28*450,adjustment_total_minutes:0,recorded_leave_minutes:3*450,hours_per_day_minutes:450}],
 };});
 afterEach(()=>{cleanup();vi.clearAllMocks();});
 it('shows the worker their own shifts, time off and leave left, in plain words',async()=>{
  render(<MyRotaView workspaceId={ws} workerId={worker} timezone="Europe/London"/>);
  expect(await screen.findByRole('heading',{name:'My rota'})).toBeInTheDocument();
  expect(screen.getByText('Hello Ricki')).toBeInTheDocument();
  expect(screen.getByText('Site visit')).toBeInTheDocument();
  expect(screen.getByText('Walsall')).toBeInTheDocument();
  expect(screen.getByText('Sickness')).toBeInTheDocument();
  expect(screen.getByText(/25 days left/)).toBeInTheDocument();
  expect(screen.getAllByRole('button').map(b=>b.textContent)).toEqual(['REQUEST LEAVE']);
 });
 it('says so plainly when there is nothing booked',async()=>{
  mocks.rows.scheduling_assignments=[];mocks.rows.scheduling_worker_unavailability=[];mocks.rows.annual_leave_accounts=[];
  render(<MyRotaView workspaceId={ws} workerId={worker} timezone="Europe/London"/>);
  expect(await screen.findByText('You have no upcoming shifts.')).toBeInTheDocument();
  expect(screen.getByText('No upcoming time off.')).toBeInTheDocument();
 });
});

describe('Staff login on a worker card',()=>{
 afterEach(()=>{cleanup();vi.clearAllMocks();});
 const staff=[{userId:staffId,displayName:'Ricki Staff'}];
 it('links a chosen staff login with one request and confirms in plain words',async()=>{
  mocks.invoke.mockResolvedValue({data:{workerId:worker,workspaceId:ws,userId:staffId,version:1},error:null});
  const onSaved=vi.fn();
  render(<WorkerLoginPanel workspaceId={ws} workerId={worker} workerName="Ricki" active link={null} staff={staff} linkedElsewhere={new Set()} onSaved={onSaved}/>);
  expect(screen.getByRole('button',{name:'GIVE LOGIN'})).toBeDisabled();
  fireEvent.change(screen.getByLabelText('Staff login for Ricki'),{target:{value:staffId}});
  fireEvent.click(screen.getByRole('button',{name:'GIVE LOGIN'}));
  await screen.findByText('Ricki can now log in and see their rota.');
  expect(mocks.invoke).toHaveBeenCalledTimes(1);
  const [name,{body}]=mocks.invoke.mock.calls[0];
  expect(name).toBe('rev-scheduling-worker-login-save');
  expect(body).toMatchObject({workspaceId:ws,workerId:worker,userId:staffId,expectedVersion:0});
  expect(onSaved).toHaveBeenCalledWith({workerId:worker,userId:staffId,version:1});
 });
 it('removes a login using the current version',async()=>{
  mocks.invoke.mockResolvedValue({data:{workerId:worker,workspaceId:ws,userId:null,version:0},error:null});
  const onSaved=vi.fn();
  render(<WorkerLoginPanel workspaceId={ws} workerId={worker} workerName="Ricki" active link={{workerId:worker,userId:staffId,version:3}} staff={staff} linkedElsewhere={new Set()} onSaved={onSaved}/>);
  expect(screen.getByText(/Ricki Staff uses this worker's rota/)).toBeInTheDocument();
  fireEvent.click(screen.getByRole('button',{name:'REMOVE LOGIN'}));
  await waitFor(()=>expect(onSaved).toHaveBeenCalledWith(null));
  expect(mocks.invoke.mock.calls[0][1].body).toMatchObject({userId:null,expectedVersion:3});
 });
 it('guides the manager when no staff can be linked, and hides logins used by other workers',()=>{
  const {rerender}=render(<WorkerLoginPanel workspaceId={ws} workerId={worker} workerName="Ricki" active link={null} staff={[]} linkedElsewhere={new Set()} onSaved={()=>{}}/>);
  expect(screen.getByText(/Invite this person to your team first/)).toBeInTheDocument();
  rerender(<WorkerLoginPanel workspaceId={ws} workerId={worker} workerName="Ricki" active link={null} staff={staff} linkedElsewhere={new Set([staffId])} onSaved={()=>{}}/>);
  expect(screen.getByText(/Invite this person to your team first/)).toBeInTheDocument();
  rerender(<WorkerLoginPanel workspaceId={ws} workerId={worker} workerName="Ricki" active={false} link={null} staff={staff} linkedElsewhere={new Set()} onSaved={()=>{}}/>);
  expect(screen.getByText(/Restore this worker/)).toBeInTheDocument();
 });
 it('shows a safe refusal message and never retries',async()=>{
  mocks.invoke.mockResolvedValue({data:null,error:{context:new Response(JSON.stringify({status:'refused',code:'login_in_use',requestId:'x'}),{status:409})}});
  render(<WorkerLoginPanel workspaceId={ws} workerId={worker} workerName="Ricki" active link={null} staff={staff} linkedElsewhere={new Set()} onSaved={()=>{}}/>);
  fireEvent.change(screen.getByLabelText('Staff login for Ricki'),{target:{value:staffId}});
  fireEvent.click(screen.getByRole('button',{name:'GIVE LOGIN'}));
  await screen.findByText('That login is already linked to another worker.');
  expect(mocks.invoke).toHaveBeenCalledTimes(1);
 });
});
