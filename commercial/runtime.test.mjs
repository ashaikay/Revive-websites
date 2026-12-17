import test from 'node:test'
import assert from 'node:assert/strict'
import {runtime} from './runtime.mjs'
const origin='https://example.test'
function fixture(){
  const row={id:'1',selected_package:'starter',maintenance_plan:'none',payment_option:'deposit',
    project_details:'[REVIVE PACKAGE]\nSelection v1: {"tier":"starter","addons":["booking"]}'}
  const receipt={paid_at:null,due:24900,total:49800}
  const db={query:async(sql,args)=>({rows:sql.includes('commercial_quote_source')?[row]:
    args[0]==='cs_test_abc'?[receipt]:[]})}
  const app=runtime({db,origin,Stripe:class{},key:'sk_test_mock',webhookSecret:'whsec_test'})
  return {app,row,receipt,get:path=>app.handle(new Request(origin+'/commercial/'+path))}
}
test('staff review blocks changed quote and recomputes add-on',async()=>{
 const {app,row}=fixture()
 const {price,digest}=await app.review('1')
 assert.equal(price.due,24900)
 row.payment_option='full'
 await assert.rejects(app.approve('1','staff',digest),/changed/)
})
test('return parameters cannot mark paid',async()=>{
 const {get,receipt}=fixture()
 assert.equal((await get('return?session_id=cs_live_x')).status,400)
 assert.equal((await get('return?session_id=cs_test_missing')).status,404)
 const path='return?session_id=cs_test_abc&paid=true'
 assert.equal((await get(path)).status,202)
 receipt.paid_at=1
 assert.match(await (await get(path)).text(),/Test deposit confirmed.*£249.00/s)
 assert.equal((await get('approve')).status,404)
 assert.equal((await get('webhook')).status,405)
})
import {deliverTestReceipt} from './notifications.mjs'
test('failed receipt stays pending and retry uses the same key',async()=>{
 let pending=true
 const db={query(sql){if(sql.startsWith('UPDATE'))pending=false
 return {rows:pending?[{id:'1',total:34900,due:17450}]:[]}}}
 let previous
 await assert.rejects(deliverTestReceipt(db,'1',msg=>{previous=msg;return false}))
 assert.equal(pending,true)
 await deliverTestReceipt(db,'1',msg=>{assert.deepEqual(msg,previous);assert.match(msg.text,/£174.50/);return true})
 assert.equal(await deliverTestReceipt(db,'1',()=>assert.fail()),false)
})
