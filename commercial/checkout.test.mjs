import test from 'node:test'
import assert from 'node:assert/strict'
import {previewQuote,estimate,sandbox} from './checkout.mjs'
const selection={tier:'starter',addons:[],plan:'deposit'}
for(const [tier,total] of Object.entries({starter:34900,business:69900,growth:129900,custom:249900}))
 test(tier,()=>{assert.equal(estimate({...selection,tier}).due,total/2);assert.equal(estimate({...selection,tier,plan:'full'}).due,total)})
test('reject tampering',()=>{
 for(const patch of [{amount:1},{tier:'constructor'},{addons:['logo','logo']},{addons:['unknown']},{plan:'free'}]) assert.throws(()=>estimate({...selection,...patch}))
 assert.throws(()=>sandbox('sk_live_example'))
})
test('extras and manual review',()=>{
 assert.equal(estimate({...selection,addons:['logo','booking']}).due,27350)
 for(const patch of [{tier:'custom'},{addons:['automation']}]) assert.ok(estimate({...selection,...patch}).review)
})
test('mock checkout, receipt, replay and mismatches',async()=>{
 const o={selection,status:'approved',expires:Date.now()+60000,total:34900,due:17450}
 let paid=0,s
 class Mock{
  checkout={sessions:{create:async p=>{
    assert.equal(p.line_items[0].price_data.unit_amount,17450)
    return s={...p,id:'cs_test',amount_total:17450,currency:'gbp',livemode:false,url:'https://checkout.stripe.com/test'}
  }}}
  webhooks={constructEvent:(raw,sig)=>{if(sig!=='valid')throw Error();return {id:'evt',type:'checkout.session.completed',livemode:false,data:{object:s}}}}
 }
 const api=sandbox('sk_test_mock',Mock,{get:()=>o,bindOnce:(id,v)=>o.session=v,recordOnce:r=>{if(!paid)paid+=r.paid}})
 await api.checkout('order')
 const receive=(sig='valid')=>api.webhook('',sig,'whsec_mock')
 await assert.rejects(receive('invalid'))
 assert.equal(await receive(),'ignored')
 Object.assign(s,{payment_status:'paid',payment_intent:'pi'})
 for(const patch of [{amount_total:1},{currency:'usd'},{id:'wrong'}]){
 const original=s;s={...s,...patch};await assert.rejects(receive());s=original
 }
 assert.equal(paid,0)
 await receive();await receive();assert.equal(paid,17450)
})
import {readFileSync} from 'node:fs'
test('catalogue agrees with page',()=>{
 const html=readFileSync(new URL('../websites.html',import.meta.url),'utf8')
 const items=[...html.matchAll(/data-(package|extra)="(\w+)" data-price="(\d+)"/g)]
 assert.equal(items.length,19)
 for(const [,kind,id,n] of items){
 const addons=kind==='extra'?[id]:id==='design_only'?['logo']:[]
 const tier=kind==='extra'?'starter':id
 assert.equal(estimate({tier,addons,plan:'full'}).total,100*(Number(n)+(kind==='extra'?349:id==='design_only'?49:0)))
 }
})
test('quote review keeps monthly separate and detects changes',()=>{
 const row={project_details:'[REVIVE PACKAGE]\nSelection v1: {"tier":"starter","addons":["booking","logo"]}\nEstimated project: £1',payment_option:'deposit',selected_package:'starter',maintenance_plan:'care_pro',design_addons:['logo']}
 const q=previewQuote(row)
 assert.equal(q.due,27350)
 assert.equal(q.monthly,14900)
 assert.throws(()=>previewQuote({...row,selected_package:'growth'}))
 assert.throws(()=>estimate({...selection,addons:['brand_pack','logo']}))
})
test('social offers work alone or alongside a site, never as recurring care',()=>{
 for(const [code,price] of Object.entries({social_ad:4900,social_posts:14900,social_reels:29900})){
   const pick={tier:'design_only',addons:[code]}
   const q=previewQuote({project_details:'[REVIVE PACKAGE]\nSelection v1: '+JSON.stringify(pick),
     payment_option:'deposit',selected_package:'unsure',maintenance_plan:'none'})
   assert.equal(q.total,price)
   assert.equal(q.due,price/2)
   assert.equal(q.review,false)
   assert.equal(q.monthly,0)
   assert.equal(estimate({...pick,tier:'starter',plan:'full'}).due,34900+price)
 }
 assert.throws(()=>estimate({...selection,addons:['social_ad','social_reels']}))
})
