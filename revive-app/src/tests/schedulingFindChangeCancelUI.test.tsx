// @vitest-environment jsdom
// Mike could not find how to change or cancel planner entries. Every entry in the planner now
// leads to the record where it can be changed or cancelled; nothing is cancelled from the planner itself.
import '@testing-library/jest-dom/vitest';
import {cleanup,fireEvent,render,screen} from '@testing-library/react';
import {afterEach,beforeEach,describe,expect,it,vi} from 'vitest';

const workspaceId='11111111-1111-4111-8111-111111111111';
const userId='99999999-9999-4999-8999-999999999999';
const workerId='22222222-2222-4222-8222-222222222222';
const jobId='33333333-3333-4333-8333-333333333333';
const patternId='55555555-5555-4555-8555-555555555555';
const sicknessId='77777777-7777-4777-8777-777777777777';

const mocks=vi.hoisted(()=>({rows:{} as Record<string,unknown[]>}));
vi.mock('@/data/supabaseClient',()=>({
 supabaseClient:{from:(table:string)=>{const chain={select:()=>chain,eq:()=>chain,order:()=>chain,range:async()=>({data:mocks.rows[table]??[],error:null})};return chain;}},
}));

import {SchedulingWeeklyPlanner} from '@/components/SchedulingWeeklyPlanner';

describe('Planner entries lead to change and cancel controls',()=>{
 beforeEach(()=>{
  mocks.rows={
   scheduling_workers:[{id:workerId,workspace_id:workspaceId,display_name:'Ricki',role_labels:[],skill_tags:[],active:true,version:1}],
   scheduling_jobs:[{id:jobId,workspace_id:workspaceId,title:'October inspection',start_at:'2026-10-09T08:00:00.000Z',end_at:'2026-10-09T11:00:00.000Z',timezone:'Europe/London',location:'Walsall',required_skills:[],skill_requirement_mode:'all',staffing_count:1,status:'open',version:1}],
   scheduling_assignments:[],
   scheduling_worker_patterns:[{id:patternId,workspace_id:workspaceId,worker_id:workerId,timezone:'Europe/London',working_days:[1,2,3,4,5],start_local:'09:00',end_local:'17:00',effective_from:'2026-01-01',effective_until:null,version:1}],
   scheduling_worker_unavailability:[{id:sicknessId,workspace_id:workspaceId,worker_id:workerId,start_at:'2026-10-08T23:00:00.000Z',end_at:'2026-10-09T23:00:00.000Z',category:'sickness',status:'active',version:1}],
  };
  Element.prototype.scrollIntoView=vi.fn();
 });
 afterEach(()=>{cleanup();vi.restoreAllMocks();document.body.innerHTML='';});

 it('opens the worker record at the exact sickness period from the week and month views',async()=>{
  const card=document.createElement('li');card.id=`scheduling-worker-${workerId}`;
  const details=document.createElement('details');const period=document.createElement('li');period.id=`scheduling-period-${sicknessId}`;period.tabIndex=-1;
  details.appendChild(period);card.appendChild(details);document.body.appendChild(card);
  render(<SchedulingWeeklyPlanner workspaceId={workspaceId} userId={userId} workspaceTimezone="Europe/London"/>);
  await screen.findByText('Weekly planner');
  fireEvent.change(screen.getByLabelText('Week beginning'),{target:{value:'2026-10-05'}});
  const weekEntry=await screen.findByRole('button',{name:/Sickness.*Change or cancel/});
  fireEvent.click(weekEntry);
  expect(details.open).toBe(true);
  expect(period.scrollIntoView).toHaveBeenCalled();
  expect(document.activeElement).toBe(period);
  details.open=false;
  fireEvent.click(screen.getByRole('button',{name:'MONTH'}));
  fireEvent.click(await screen.findByRole('button',{name:'Sickness for Ricki: change or cancel'}));
  expect(details.open).toBe(true);
 });

 it('labels job entries as the place to change or cancel the job',async()=>{
  render(<SchedulingWeeklyPlanner workspaceId={workspaceId} userId={userId} workspaceTimezone="Europe/London"/>);
  await screen.findByText('Weekly planner');
  fireEvent.change(screen.getByLabelText('Week beginning'),{target:{value:'2026-10-05'}});
  expect((await screen.findAllByText('View, change or cancel job')).length).toBeGreaterThan(0);
 });
});
