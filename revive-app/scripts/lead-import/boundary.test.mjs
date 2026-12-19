import test from 'node:test';
import assert from 'node:assert/strict';
import { handleCommercialLeadPreview } from '../../supabase/functions/rev-commercial-lead-preview/boundary.mjs';
const w = '11111111-1111-4111-8111-111111111111';
const u = '22222222-2222-4222-8222-222222222222';
const c = '33333333-3333-4333-8333-333333333333';
const other = '44444444-4444-4444-8444-444444444444';
const origin = 'https://rev.example.test';
const row = { id:'PILOT-1', business:'Example Limited', email:'hello@example.com', company_number:'01234567',
  legal_entity:'Example Limited', source_url:'https://example.com', registry_url:'https://example.org/company/01234567',
  source_date:'2026-12-18', evidence:'Synthetic fixture', record_type:'commercial_prospect',
  status:'Reserve: qualify and prepare draft', outreach_authorized:false, sent_at:null };
const payload = { workspaceId:w, register:{schema_version:1, lead_count:1, records:[row]} };
const member = {workspace_id:w,user_id:u,status:'active',role:'owner'};
const snapshot = {workspaceId:w,complete:true,contacts:[],suppressions:[]};
const req = (body = payload, headers = {}, method='POST') => new Request('https://edge.example.test/preview', {
  method, headers:{authorization:'Bearer synthetic', 'content-type':'application/json',origin,...headers},
  ...(method === 'POST' ? {body: typeof body === 'string' ? body : JSON.stringify(body)} : {}),
});
const deps = (overrides={}) => ({allowedOrigins:[origin],getUserId:async()=>u,
  getMembership:async()=>member,loadSnapshot:async()=>snapshot,...overrides});
const call = async (options={}, request=req()) => handleCommercialLeadPreview(request,deps(options));

test('owner preview succeeds but never commits or sends', async()=>{
  const response=await call(); const body=await response.json();
  assert.equal(response.status,200);
  assert.equal(response.headers.get('cache-control'),'no-store');
  assert.equal(body.summary.reviewable,1);
  assert.equal(body.summary.authorized,0);
  assert.equal(body.commitEnabled,false);
  assert.equal(body.sendEnabled,false);
  assert.equal(body.checks.globalEmailSuppression,'not_established');
  assert.equal(body.rows[0].email,undefined);
});
test('invalid/missing auth and unauthorized origins do not read snapshot',async()=>{
  let reads=0; const loadSnapshot=async()=>{reads++;return snapshot};
  assert.equal((await call({loadSnapshot},req(payload,{authorization:''}))).status,401);
  assert.equal((await call({getUserId:async()=>null,loadSnapshot})).status,401);
  assert.equal((await call({loadSnapshot},req(payload,{origin:'https://bad.example'}))).status,403);
  assert.equal(reads,0);
});
test('viewer, suspended membership, different tenant or user refused',async()=>{
  for(const m of [{...member,role:'viewer'},{...member,status:'suspended'},{...member,workspace_id:other},{...member,user_id:other},null]){
    assert.equal((await call({getMembership:async()=>m,loadSnapshot:async()=>{throw Error('must never load')}})).status,403);
  }
});
test('admin permits preview; revoked access before response refused',async()=>{
  assert.equal((await call({getMembership:async()=>({...member,role:'admin'})})).status,200);
  let n=0;
  assert.equal((await call({getMembership:async()=>++n===1?member:null})).status,403);
});
test('client cannot forge snapshots, actor or send controls',async()=>{
  for(const extra of [{suppressionChecked:true},{existingProspects:[]},{userId:u},{sendEnabled:true}]){
    assert.equal((await call({},req({...payload,...extra}))).status,400);
  }
});
test('real contact match is suppressed from existing scoped table',async()=>{
  const res=await call({loadSnapshot:async()=>({...snapshot,contacts:[{id:c,workspace_id:w,name:'Test',email:'HELLO@example.com'}],suppressions:[{workspace_id:w,contact_id:c,reason:'unsubscribed'}]})});
  assert.equal(res.status,200);assert.equal((await res.json()).summary.suppressed,1);
});
test('existing company or display name match is held',async()=>{
  for(const contact of [{company:'Example Limited',name:'Contact'},{name:'Example Limited',email:null}]){
    const res=await call({loadSnapshot:async()=>({...snapshot,contacts:[{id:c,workspace_id:w,...contact}]})});
    assert.equal((await res.json()).summary.duplicate,1);
  }
});
test('incomplete or inconsistent snapshot fails closed without leaked details',async()=>{
  for (const s of [{...snapshot,complete:false},{...snapshot,workspaceId:other},
    {...snapshot,contacts:[{id:c,workspace_id:other}]},
    {...snapshot,suppressions:[{workspace_id:w,contact_id:c}]},
    {...snapshot,contacts:[{id:c,workspace_id:w},{id:c,workspace_id:w}]},
    {...snapshot,contacts:[{id:c,workspace_id:w}],suppressions:[{workspace_id:other,contact_id:c}]}]){
    assert.equal((await call({loadSnapshot:async()=>s})).status,503);
  }
  const res=await call({loadSnapshot:async()=>{throw new Error('PRIVATE_DETAIL')}});
  assert.equal(res.status,503); assert.equal((await res.text()).includes('PRIVATE_DETAIL'),false);
});
test('reject malformed, oversized and non-JSON requests, accept allowed preflight',async()=>{
  assert.equal((await call({},req('{'))).status,400);
  assert.equal((await call({},req('x'.repeat(1024*1024+1)))).status,413);
  assert.equal((await call({},req(payload,{'content-type':'text/plain'}))).status,415);
  assert.equal((await call({},req(payload,{},'OPTIONS'))).status,204);
  assert.equal((await call({},req(payload,{},'GET'))).status,405);
});
