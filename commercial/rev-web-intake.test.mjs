import test from 'node:test'
import assert from 'node:assert/strict'
import {readFileSync} from 'node:fs'
import {runInNewContext} from 'node:vm'

// Staging-only REV CRM intake path in src/script.js. Production config.js never sets REV_WEB_INTAKE.
function fixture(responses,{staging=false}={}){
 const steps=Array.from({length:4},()=>({classList:{toggle(){}},querySelectorAll:()=>[]}))
 const button=()=>({style:{},classList:{add(){},remove(){}},addEventListener(_,fn){this.click=fn}})
 const form={style:{},scrollIntoView(){},querySelectorAll:()=>steps,addEventListener(_,fn){this.submit=()=>fn({preventDefault(){}})}}
 const ref={textContent:''}
 const ids={'quote-form':form,'next-btn':button(),'prev-btn':button(),'submit-btn':button(),'rev-web-reference':ref}
 const calls=[];let success=0,failed=0,quotes=0
 const values={full_name:'Sam Fictional',email:'sam@example.invalid',phone:'07700 900123',business_name:'Fictional Garage',
  selected_package:'custom',business_type:'small_business',project_details:'Garage site with MOT booking. Synthetic.'}
 const FormData=class{get(k){return values[k]??null}getAll(k){return k==='features_needed'?['booking']:[]}}
 const fetch=async(url,init)=>{calls.push({url,body:JSON.parse(init.body)});const r=responses.shift();return {ok:r.ok,json:async()=>r.body}}
 const window=staging?{REV_WEB_INTAKE:{url:'http://127.0.0.1:54321',key:'local-anon'}}:{REV_WEB_INTAKE:{url:'http://127.0.0.1:54321',key:'local-anon'},SUPABASE_URL:'x',SUPABASE_ANON_KEY:'x',
  supabase:{createClient:()=>({from:()=>({insert:async()=>{quotes++;return {}}})})}}
 const document={addEventListener(){},getElementById:id=>ids[id],querySelectorAll:()=>[],
  querySelector:()=>({style:{},focus(){},classList:{add(){success++}}})}
 let n=0
 runInNewContext(readFileSync(new URL('../src/script.js',import.meta.url),'utf8')+'\ninitQuoteForm()',
  {document,window,FormData,fetch,crypto:{randomUUID:()=>'00000000-0000-4000-8000-00000000000'+(++n)},alert:()=>{failed++}})
 return {form,calls,ref,state:()=>({success,failed,quotes})}
}
const go=async form=>{for(let i=0;i<3;i++)await form.submit()}

test('staging intake: one RPC call, mapped fields, reference shown, quotes table untouched',async()=>{
 const f=fixture([{ok:true,body:{reference:'6d944cb1-459a-42d2-935c-dc6dd651942f',status:'captured',duplicate:false}}])
 await go(f.form)
 await Promise.all([f.form.submit(),f.form.submit()])
 assert.equal(f.calls.length,1)
 assert.match(f.calls[0].url,/\/rest\/v1\/rpc\/submit_rev_web_enquiry$/)
 const e=f.calls[0].body.p_enquiry
 assert.deepEqual(Object.keys(e).sort(),['business','email','message','name','package','phone','sector'])
 assert.equal(e.package,'enterprise'); assert.equal(e.sector,'other'); assert.match(e.message,/Features: booking/)
 assert.equal(f.ref.textContent,'Reference: REV-6D944C')
 assert.deepEqual(f.state(),{success:1,failed:0,quotes:0})
})

test('staging intake (no quotes config): a failed attempt shows the error and the retry reuses the same key',async()=>{
 const f=fixture([{ok:false,body:{message:'intake_unavailable'}},{ok:true,body:{reference:'ref-2'}}],{staging:true})
 await go(f.form)
 await f.form.submit()
 await f.form.submit()
 assert.equal(f.calls.length,2)
 assert.equal(f.calls[0].body.p_idempotency_key,f.calls[1].body.p_idempotency_key)
 assert.deepEqual(f.state(),{success:1,failed:1,quotes:0})
})

test('live intake: if REV fails, the enquiry is kept in the quotes table and the visitor sees success',async()=>{
 const f=fixture([{ok:false,body:{message:'intake_unavailable'}}])
 await go(f.form)
 await f.form.submit()
 assert.equal(f.calls.length,1)
 assert.deepEqual(f.state(),{success:1,failed:0,quotes:1})
})

test('live intake: when REV works, nothing is written to the quotes table',async()=>{
 const f=fixture([{ok:true,body:{reference:'ref-3'}}])
 await go(f.form)
 await f.form.submit()
 assert.equal(f.ref.textContent,'Reference: REV-REF3')
 assert.deepEqual(f.state(),{success:1,failed:0,quotes:0})
})
