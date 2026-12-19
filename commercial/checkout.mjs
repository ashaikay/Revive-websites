// Server only. Pass a test Stripe SDK client and a private commercial order store.
const packages = new Map(Object.entries({starter:349,business:699,growth:1299,custom:2499,ai_business_systems:999,business_automation:1299,website_enhancements:299,design_only:0}))
const social = {social_ad:49,social_posts:149,social_reels:299}
const extras = new Map(Object.entries({...social,logo:49,flyer:29,business_cards:19,favicon:9,brand_pack:89,ai:999,booking:149,automation:1299}))
export function estimate(input){
  const {tier,addons,plan}=input
  if(Object.keys(input).sort().join()!=='addons,plan,tier'||!packages.has(tier)||
    !['deposit','full'].includes(plan)||!Array.isArray(addons)||addons.length>extras.size||
    new Set(addons).size!==addons.length||!addons.every(x=>extras.has(x))) throw Error('Invalid selection')
  if(addons.filter(x=>Object.hasOwn(social,x)).length>1) throw Error('Choose one campaign')
  const total=100*(packages.get(tier)+addons.reduce((sum,x)=>sum+extras.get(x),0))
  if(!total || (addons.includes('brand_pack') && addons.some(x=>['logo','flyer','business_cards','favicon'].includes(x)))) throw Error('Invalid bundle')
  const due=plan==='deposit'?total/2:total
  return {tier,addons:[...addons].sort(),plan,total,due,balance:total-due,
    review:!(['starter','business','growth'].includes(tier)||(tier==='design_only'&&addons.length===1&&Object.hasOwn(social,addons[0])))||addons.includes('automation')||addons.includes('ai')}
}

// Read a stored quote for staff review only. Never use this to approve an order.
export function previewQuote(row){
  const lines=row.project_details?.split('\n')||[]
  if(lines[0]!=='[REVIVE PACKAGE]'||!lines[1]?.startsWith('Selection v1: ')||
     lines.filter(x=>x.startsWith('Selection v1: ')).length!==1) throw Error('Manual quote required')
  const selection=JSON.parse(lines[1].slice(14))
  const q=estimate({...selection,plan:row.payment_option})
  const care=new Map([['none',0],['care_starter',3900],['care_growth',7900],['care_pro',14900]])
  const design=q.addons.filter(x=>!Object.hasOwn(social,x)&&!['ai','booking','automation'].includes(x))
  if(!care.has(row.maintenance_plan)||row.selected_package!==(['starter','business','growth','custom'].includes(q.tier)?q.tier:'unsure')||
    JSON.stringify(design)!==JSON.stringify([...(row.design_addons||[])].sort())) throw Error('Review changed scope')
  return {...q,monthly:care.get(row.maintenance_plan)}
}
export function sandbox(key,Stripe,orders,origin='https://revivementors.com'){
  if(new URL(origin).origin!==origin || !origin.startsWith('https://')) throw Error('Invalid return origin')
  if(!/^sk_test_[a-zA-Z0-9]+$/.test(key)) throw Error('Test mode only')
  const stripe=new Stripe(key)
  return {
    async checkout(id){ // ID must come from an authorised server-side lookup
      const order=await orders.get(id)
      if(!order||order.status!=='approved'||order.expires<=Date.now()||!Number.isSafeInteger(order.expires)) throw Error('Unavailable order')
      const q=estimate(order.selection)
      if(q.review||q.total!==order.total||q.due!==order.due) throw Error('Review required')
      const session=await stripe.checkout.sessions.create({
        mode:'payment',client_reference_id:id,metadata:{order:id,plan:q.plan},
        payment_method_types:['card'],
        line_items:[{quantity:1,price_data:{currency:'gbp',unit_amount:q.due,
          product_data:{name:'Revive Websites • '+q.tier+' • '+q.plan,description:q.addons.join(', ')||'Website package'}}}],
        success_url:origin+'/commercial/return?session_id={CHECKOUT_SESSION_ID}',
        cancel_url:origin+'/commercial/cancel'
      },{idempotencyKey:'revive-v1-'+id})
      if(session.livemode!==false||session.amount_total!==q.due||session.currency!=='gbp'||!session.url?.startsWith('https://checkout.stripe.com/')) throw Error('Unexpected session')
      await orders.bindOnce(id,session.id)
      return session.url
    },
    async webhook(raw,signature,secret){
      if(!secret?.startsWith('whsec_')) throw Error('Missing secret')
      const event=stripe.webhooks.constructEvent(raw,signature,secret)
      if(event.livemode!==false) throw Error('Wrong mode')
      if(event.type!=='checkout.session.completed') return 'ignored'
      const s=event.data.object
      if(s.payment_status!=='paid') return 'ignored'
      const id=s.client_reference_id
      if(!id||s.metadata?.order!==id||!s.payment_intent||s.mode!=='payment'||s.currency!=='gbp'||s.livemode!==false) throw Error('Invalid payment')
      const o=await orders.get(id)
      if(!o||o.session!==s.id||o.due!==s.amount_total||o.selection.plan!==s.metadata.plan) throw Error('Payment mismatch')
      return orders.recordOnce({id,session:s.id,event:event.id,intent:s.payment_intent,paid:o.due,balance:o.total-o.due})
    }
  }
}
