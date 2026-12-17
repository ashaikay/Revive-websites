// Fetch API handlers for a server runtime. Authorisation callbacks must verify
// identity, permissions, request origin and CSRF before returning trusted IDs.
// Staff review is loaded from server state. No totals or staff IDs from the body.
export function handlers({orders,payments,authorizeReview,authorizeCheckout,webhookSecret}){
  const reply=(status,data={})=>Response.json(data,{status,headers:{'Cache-Control':'no-store'}})
  function protectedPost(authorize,action){
    return async request=>{
      if(request.method!=='POST') return reply(405)
      let grant
      try {grant=await authorize(request)} catch {return reply(403)}
      if(!grant) return reply(403)
      try {return reply(200,await action(grant))} catch {return reply(409)}
    }
  }
  return {
    approve:protectedPost(authorizeReview,async ({row,staffId,reviewed})=>
      ({id:await orders.approve(row,staffId,reviewed)})),
    checkout:protectedPost(authorizeCheckout,async ({orderId})=>
      ({url:await payments.checkout(orderId)})),
    async webhook(request){
      if(request.method!=='POST') return reply(405)
      const signature=request.headers.get('stripe-signature')
      if(!signature||!request.body) return reply(400)
      const reader=request.body.getReader()
      const chunks=[]
      let size=0
      try {
        while(true){
          const {done,value}=await reader.read()
          if(done) break
          size+=value.length
          if(size>524288){await reader.cancel();return reply(413)}
          chunks.push(value)
        }
        await payments.webhook(Buffer.concat(chunks),signature,webhookSecret)
        return reply(200)
      } catch {return reply(400)}
    }
  }
}
