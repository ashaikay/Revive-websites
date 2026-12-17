// Mount only on a dedicated test origin. Staff actions are CLI-only.
import {previewQuote,sandbox} from './checkout.mjs'
import {orderStore} from './orders.mjs'
import {handlers} from './handlers.mjs'
import {createHash} from 'node:crypto'

export function runtime({db,Stripe,key,origin,webhookSecret}){
  if(!webhookSecret?.startsWith('whsec_')) throw Error('Missing test webhook secret')
  const orders=orderStore(db)
  const payments=sandbox(key,Stripe,orders,origin)
  const {webhook}=handlers({payments,webhookSecret})
  async function review(id){
    const {rows:[row]}=await db.query('SELECT * FROM commercial_quote_source WHERE id=$1',[id])
    if(!row) throw Error('Unknown quote')
    const price=previewQuote(row)
    const digest=createHash('sha256').update(JSON.stringify([row,price])).digest('hex')
    return {row,price,digest}
  }
  const headers={'Cache-Control':'no-store','Referrer-Policy':'no-referrer',
    'Content-Type':'text/html; charset=utf-8','Content-Security-Policy':"default-src 'none'; style-src 'unsafe-inline'; frame-ancestors 'none'"}
  const page=(title,message,status=200)=>new Response(`<!doctype html><html lang="en"><meta name="viewport" content="width=device-width, initial-scale=1"><title>REV WEB | Test checkout</title>
  <main style="font:18px/1.55 system-ui;max-width:36em;margin:12vh auto;padding:24px;color:#0a1632">
  <strong style="color:#1454ba">REV WEB &nbsp; / &nbsp; TEST MODE</strong><h1>${title}</h1><p>${message}</p>
  <a href="https://revivementors.com/">Back to REV WEB</a></main></html>`,{status,headers})
  return {
    review,
    async approve(id,staff,digest){
      const fresh=await review(id)
      if(digest!==fresh.digest) throw Error('Quote changed. Review again.')
      return orders.approve(fresh.row,staff,fresh.price)
    },
    checkout:payments.checkout,
    async handle(request){
      const url=new URL(request.url)
      if(url.origin!==origin) return new Response(null,{status:400})
      if(url.pathname==='/commercial/webhook') return webhook(request)
      if(request.method!=='GET') return new Response(null,{status:405})
      if(url.pathname==='/commercial/cancel') return page('Checkout cancelled','You can return to your original test link to try again.')
      if(url.pathname!=='/commercial/return') return new Response(null,{status:404})
      const session=url.searchParams.get('session_id')
      if(!/^cs_test_[a-zA-Z0-9]{1,240}$/.test(session)) return page('Invalid reference','Check the original link.',400)
      const {rows:[order]}=await db.query('SELECT paid_at,total,due FROM revive_test_orders WHERE session=$1',[session])
      if(!order) return page('Reference unavailable','Please contact REV WEB.',404)
      if(!order.paid_at) return page('Awaiting confirmation','Refresh this page in a moment. Please do not pay again.',202)
      const gbp=n=>new Intl.NumberFormat('en-GB',{style:'currency',currency:'GBP'}).format(n/100)
      return page(order.total===order.due?'Test payment confirmed':'Test deposit confirmed',
        'Recorded '+gbp(order.due)+'. Remaining project balance '+gbp(order.total-order.due)+'. No real funds were taken.')
    }
  }
}
