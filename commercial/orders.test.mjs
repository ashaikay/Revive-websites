import test from 'node:test'
import assert from 'node:assert/strict'
import {DatabaseSync} from 'node:sqlite'
import {readFileSync} from 'node:fs'
import {orderStore} from './orders.mjs'
import {previewQuote,sandbox} from './checkout.mjs'

function setup(t,plan='deposit'){
  const db=new DatabaseSync(':memory:')
  t.after(()=>db.close())
  db.exec(readFileSync(new URL('./orders.sql',import.meta.url),'utf8'))
  const store=orderStore({query(sql,values){
    const params=Object.fromEntries(values.map((v,i)=>['$'+(i+1),v]))
    return {rows:db.prepare(sql).all(params)}
  }})
  const row={id:'quote1',selected_package:'starter',maintenance_plan:'care_growth',
    payment_option:plan,project_details:'[REVIVE PACKAGE]\nSelection v1: {"tier":"starter","addons":[]}'}
  const approve=()=>store.approve(row,'staff',previewQuote(row))
  return {db,store,row,approve}
}

for(const plan of ['deposit','full']) test('stored quote to '+plan+' and repeated webhook',async t=>{
  const {store,db,approve}=setup(t,plan)
  const id=await approve()
  await assert.rejects(approve())
  let session
  class StripeMock{
    checkout={sessions:{create:async p=>session={...p,amount_total:p.line_items[0].price_data.unit_amount,
      currency:'gbp',livemode:false,id:'cs_test',url:'https://checkout.stripe.com/test'}}}
    webhooks={constructEvent:()=>({livemode:false,type:'checkout.session.completed',id:'evt',data:{object:session}})}
  }
  const api=sandbox('sk_test_fake',StripeMock,store)
  await api.checkout(id)
  await assert.rejects(store.bindOnce(id,'other'))
  Object.assign(session,{payment_status:'paid',payment_intent:'pi'})
  const send=()=>api.webhook('raw','sig','whsec_mock')
  assert.deepEqual((await Promise.all([send(),send()])).sort(),['duplicate','recorded'])
  const order=await store.get(id)
  assert.equal(order.balance,plan==='deposit'?17450:0)
  assert.equal(order.monthly,7900)
  assert.equal(db.prepare('SELECT notification FROM revive_test_orders').get().notification,'pending')
  await assert.rejects(api.checkout(id))
  session.payment_intent='different'
  await assert.rejects(send())
})
test('reject changed approval and incorrect payment',async t=>{
  const {store,row,approve}=setup(t)
  const old=previewQuote(row)
  row.payment_option='full'
  await assert.rejects(store.approve(row,'staff',old))
  const id=await approve()
  await store.bindOnce(id,'cs')
  await assert.rejects(store.recordOnce({id,session:'cs',event:'evt',intent:'pi',paid:1,balance:0}))
  assert.equal((await store.get(id)).paid,0)
})
import {handlers} from './handlers.mjs'
test('checkout requires a grant and ignores posted order IDs',async()=>{
  const request=new Request('https://example.org',{method:'POST',body:'{"orderId":"other"}'})
  let grant,calls=0
  const h=handlers({authorizeCheckout:()=>grant,payments:{checkout(id){calls++;return id}}})
  assert.equal((await h.checkout(request)).status,403)
  assert.equal(calls,0)
  grant={orderId:'trusted'}
  assert.deepEqual(await (await h.checkout(request)).json(),{url:'trusted'})
})
test('webhook passes unmodified bytes and rejects missing signature',async()=>{
  let raw
  const h=handlers({payments:{webhook(body){raw=body.toString()}}})
  const post=headers=>h.webhook(new Request('https://example.org',{method:'POST',body:'  {}\n',headers}))
  assert.equal((await post({})).status,400)
  assert.equal((await post({'stripe-signature':'mock'})).status,200)
  assert.equal(raw,'  {}\n')
})
