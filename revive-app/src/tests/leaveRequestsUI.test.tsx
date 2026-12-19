// @vitest-environment jsdom
import '@testing-library/jest-dom/vitest';
import {cleanup,fireEvent,render,screen,waitFor} from '@testing-library/react';
import {afterEach,beforeEach,describe,expect,it,vi} from 'vitest';

const ws='11111111-1111-4111-8111-111111111111',worker='22222222-2222-4222-8222-222222222222',lr='55555555-5555-4555-8555-555555555555';
const mocks=vi.hoisted(()=>({rows:[] as unknown[],invoke:vi.fn()}));
vi.mock('@/data/supabaseClient',()=>({supabaseClient:{
 from:()=>{const chain={select:()=>chain,eq:()=>chain,order:()=>chain,range:async()=>({data:mocks.rows,error:null})};return chain;},
 functions:{invoke:mocks.invoke},
}}));
import {MyLeaveRequests} from '@/components/MyLeaveRequests';
import {LeaveRequestsPanel} from '@/components/LeaveRequestsPanel';
const open={id:lr,worker_id:worker,first_date:'2027-05-10',last_date:'2027-05-11',note:'Family visit',status:'requested',decline_reason:null,version:1};
const reply=(status:string,version:number,extra={})=>({data:{leaveRequestId:lr,workspaceId:ws,workerId:worker,firstDate:'2027-05-10',lastDate:'2027-05-11',note:null,status,declineReason:null,version,...extra},error:null});

describe('Worker: request leave',()=>{
 beforeEach(()=>{mocks.rows=[];});
 afterEach(()=>{cleanup();vi.clearAllMocks();});
 it('sends one request with the chosen days and shows it as waiting',async()=>{
  mocks.invoke.mockResolvedValue(reply('requested',1));
  render(<MyLeaveRequests workspaceId={ws}/>);
  const button=screen.getByRole('button',{name:'REQUEST LEAVE'});expect(button).toBeDisabled();
  fireEvent.change(screen.getByLabelText('First day'),{target:{value:'2027-05-10'}});
  fireEvent.change(screen.getByLabelText('Last day'),{target:{value:'2027-05-11'}});
  fireEvent.change(screen.getByLabelText('Note (optional)'),{target:{value:'Family visit'}});
  fireEvent.click(button);
  await screen.findByText('Request sent. Your manager will approve or decline it.');
  expect(screen.getByText('Waiting for approval')).toBeInTheDocument();
  expect(mocks.invoke).toHaveBeenCalledTimes(1);
  expect(mocks.invoke.mock.calls[0][0]).toBe('rev-annual-leave-request-submit');
  expect(mocks.invoke.mock.calls[0][1].body).toMatchObject({workspaceId:ws,action:'request',firstDate:'2027-05-10',lastDate:'2027-05-11',note:'Family visit',expectedVersion:0});
 });
 it('a single day needs only the first day; a refusal is explained plainly',async()=>{
  mocks.invoke.mockResolvedValue({data:null,error:{context:new Response(JSON.stringify({status:'refused',code:'already_requested',requestId:'x'}),{status:409})}});
  render(<MyLeaveRequests workspaceId={ws}/>);
  fireEvent.change(screen.getByLabelText('First day'),{target:{value:'2027-05-10'}});
  fireEvent.click(screen.getByRole('button',{name:'REQUEST LEAVE'}));
  await screen.findByText('You have already asked for some of those days.');
  expect(mocks.invoke.mock.calls[0][1].body).toMatchObject({firstDate:'2027-05-10',lastDate:'2027-05-10',note:null});
 });
 it('shows declined reasons and lets the worker withdraw an open request',async()=>{
  mocks.rows=[open,{...open,id:'66666666-6666-4666-8666-666666666666',first_date:'2027-06-07',last_date:'2027-06-07',status:'declined',decline_reason:'Busy week'}];
  mocks.invoke.mockResolvedValue(reply('withdrawn',2));
  render(<MyLeaveRequests workspaceId={ws}/>);
  expect(await screen.findByText('Declined: Busy week')).toBeInTheDocument();
  fireEvent.click(screen.getByRole('button',{name:'WITHDRAW'}));
  await screen.findByText('Request withdrawn.');
  expect(mocks.invoke.mock.calls[0][1].body).toMatchObject({action:'withdraw',leaveRequestId:lr,expectedVersion:1});
 });
});

describe('Manager: leave requests',()=>{
 beforeEach(()=>{mocks.rows=[open];});
 afterEach(()=>{cleanup();vi.clearAllMocks();});
 const names=new Map([[worker,'Ricki']]);
 it('approves with one click and removes it from the list',async()=>{
  mocks.invoke.mockResolvedValue(reply('approved',2));
  render(<LeaveRequestsPanel workspaceId={ws} workerNames={names}/>);
  expect(await screen.findByRole('heading',{name:'Leave requests (1)'})).toBeInTheDocument();
  expect(screen.getByText(/Ricki: /)).toBeInTheDocument();
  fireEvent.click(screen.getByRole('button',{name:'APPROVE'}));
  await screen.findByText(/Approved. The leave is booked/);
  expect(screen.queryByRole('button',{name:'APPROVE'})).toBeNull();
  expect(mocks.invoke.mock.calls[0][1].body).toMatchObject({decision:'approve',declineReason:null,leaveRequestId:lr,expectedVersion:1});
 });
 it('decline needs a reason, and a blocked approval is explained',async()=>{
  mocks.invoke.mockResolvedValueOnce({data:null,error:{context:new Response(JSON.stringify({status:'refused',code:'shifts_booked',requestId:'x'}),{status:409})}});
  render(<LeaveRequestsPanel workspaceId={ws} workerNames={names}/>);
  fireEvent.click(await screen.findByRole('button',{name:'APPROVE'}));
  await screen.findByText(/has shifts on those days/);
  mocks.invoke.mockResolvedValueOnce(reply('declined',2));
  fireEvent.click(screen.getByRole('button',{name:'DECLINE'}));
  expect(screen.getByRole('button',{name:'CONFIRM DECLINE'})).toBeDisabled();
  fireEvent.change(screen.getByLabelText('Reason (the worker will see this)'),{target:{value:'Busy week'}});
  fireEvent.click(screen.getByRole('button',{name:'CONFIRM DECLINE'}));
  await waitFor(()=>expect(mocks.invoke).toHaveBeenCalledTimes(2));
  expect(mocks.invoke.mock.calls[1][1].body).toMatchObject({decision:'decline',declineReason:'Busy week'});
 });
 it('stays hidden when nothing is waiting',async()=>{
  mocks.rows=[];
  const {container}=render(<LeaveRequestsPanel workspaceId={ws} workerNames={names}/>);
  await waitFor(()=>expect(container).toBeEmptyDOMElement());
 });
});
