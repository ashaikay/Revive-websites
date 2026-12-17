// Server only. db.query accepts PostgreSQL-style parameters and returns {rows}.
// Use a private search_path and a trusted connection with no browser access.
import { randomUUID } from 'node:crypto'
import { previewQuote } from './checkout.mjs'

function identifier(s) {
  if(typeof s !== 'string'||!s.trim()||s.length>255) throw Error('Missing identifier')
  return s
}

export function orderStore(db){
  async function get(id){
    const {rows:[r]}=await db.query('SELECT * FROM revive_test_orders WHERE id=$1',[identifier(id)])
    if(!r) return null
    const paid=r.paid_at===null?0:r.due
    return {id:r.id,selection:JSON.parse(r.selection),expires:Number(r.expires),
      total:r.total,due:r.due,monthly:r.monthly,paid,balance:r.total-paid,
      session:r.session,status:!paid?'approved':paid===r.total?'paid':'deposit_paid'}
  }
  return {
    get,
    // Only call after authorising staff and reloading the saved quote on the server.
    async approve(row,staffId,reviewed){
      const q=previewQuote(row)
      const {tier,addons,plan}=q
      if(q.review||JSON.stringify(q)!==JSON.stringify(reviewed)) throw Error('Review required')
      const id=randomUUID(),now=Date.now()
      await db.query(`INSERT INTO revive_test_orders
        (id,quote_id,approved_by,approved_at,expires,selection,monthly,total,due)
        VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9)`,
        [id,identifier(row.id),identifier(staffId),now,now+3600000,
          JSON.stringify({tier,addons,plan}),q.monthly,q.total,q.due])
      return id
    },
    async bindOnce(id,session){
      const {rows}=await db.query(`UPDATE revive_test_orders SET session=$1
        WHERE id=$2 AND (session IS NULL OR session=$1)
        AND paid_at IS NULL AND expires>$3 RETURNING id`,
        [identifier(session),identifier(id),Date.now()])
      if(!rows.length) throw Error('Session conflict or expired approval')
    },
    async recordOnce({id,session,event,intent,paid,balance}){
      // One atomic transition also queues confirmation. Late verified events are valid.
      const args=[id,session,event,intent].map(identifier)
      const {rows}=await db.query(`UPDATE revive_test_orders SET stripe_event=$3,
        intent=$4,paid_at=$5,notification='pending' WHERE id=$1 AND session=$2
        AND paid_at IS NULL AND due=$6 AND total-due=$7 RETURNING id`,
        [...args,Date.now(),paid,balance])
      if(rows.length) return 'recorded'
      const existing=await db.query(`SELECT id FROM revive_test_orders WHERE id=$1
        AND session=$2 AND intent=$3 AND due=$4 AND total-due=$5`,
        [id,session,intent,paid,balance])
      if(existing.rows.length) return 'duplicate'
      throw Error('Receipt conflict')
    }
  }
}
