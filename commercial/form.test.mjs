import test from 'node:test'
import assert from 'node:assert/strict'
import {readFileSync} from 'node:fs'
import {runInNewContext} from 'node:vm'

function formFixture(error){
 const steps=Array.from({length:4},()=>({classList:{toggle(){}},querySelectorAll:()=>[]}))
 const button=()=>({style:{},classList:{add(){},remove(){}},addEventListener(_,fn){this.click=fn}})
 const form={style:{},scrollIntoView(){},querySelectorAll:()=>steps,addEventListener(_,fn){this.submit=()=>fn({preventDefault(){}})}}
 const ids={'quote-form':form,'next-btn':button(),'prev-btn':button(),'submit-btn':button()}
 let saved=0,success=false,failed=false
 const document={addEventListener(){},getElementById:id=>ids[id],querySelectorAll:()=>[],
   querySelector:()=>({style:{},focus(){},classList:{add(){success=true}}})}
 const window={SUPABASE_URL:'mock',SUPABASE_ANON_KEY:'mock',supabase:{createClient:()=>({
   from:()=>({insert:async()=>{saved++;return {error}}})})}}
 const FormData=class{get(){return null}getAll(){return []}}
 runInNewContext(readFileSync(new URL('../src/script.js',import.meta.url),'utf8')+'\ninitQuoteForm()',
   {document,window,FormData,alert:()=>{failed=true}})
 return {form,state:()=>[saved,success,failed]}
}
for(const error of [false,true])test('quote steps, concurrent submits and storage error='+error,async()=>{
 const {form,state}=formFixture(error)
 for(let i=0;i<3;i++)await form.submit()
 assert.deepEqual(state(),[0,false,false])
 await Promise.all([form.submit(),form.submit()])
 assert.deepEqual(state(),[1,!error,error])
})
