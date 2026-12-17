// Test mail sink only. Never deliver test receipts to the customer's real address.
export async function deliverTestReceipt(db,orderId,sendToSink){
 const {rows:[o]}=await db.query("SELECT id,due,total FROM revive_test_orders WHERE id=$1 AND notification='pending' AND paid_at IS NOT NULL",[orderId])
 if(!o)return false
 const money=n=>new Intl.NumberFormat('en-GB',{style:'currency',currency:'GBP'}).format(n/100)
 const accepted=await sendToSink({idempotencyKey:'rev-test-'+o.id,
   subject:'REV WEB | Test '+(o.due===o.total?'payment':'deposit')+' confirmed',
   text:'Test only. No real funds were taken. Recorded '+money(o.due)+'. Remaining project balance '+money(o.total-o.due)+'.\n\nREV WEB | Revive Mentors\ninfo@revivementors.com'})
 if(accepted!==true)throw Error('Test sink did not confirm delivery')
 await db.query("UPDATE revive_test_orders SET notification='sent' WHERE id=$1 AND notification='pending'",[o.id])
 return true
}
