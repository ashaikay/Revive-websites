import {createServer} from 'node:http'
import {Readable} from 'node:stream'
import {runtime} from './runtime.mjs'
import pg from 'pg'
import Stripe from 'stripe'
const {REV_TEST_DB,REV_TEST_ORIGIN:origin,REV_STRIPE_TEST_KEY:key,REV_TEST_WEBHOOK_SECRET:webhookSecret}=process.env
if(!REV_TEST_DB||!origin||/\/\/(www\.)?revivementors\.com$/i.test(origin)) throw Error('Dedicated test database and origin required')
const db=new pg.Pool({connectionString:REV_TEST_DB,options:'-c search_path=rev_commercial_test,pg_catalog',max:4})
const app=runtime({db,Stripe,key,origin,webhookSecret})
const [command,id,digest,staff]=process.argv.slice(2)
if(command==='serve'){
  createServer({requestTimeout:15000},async(req,res)=>{
    try{
      const method=req.method
      const body=['HEAD','GET'].includes(method)?undefined:Readable.toWeb(req)
      const result=await app.handle(new Request(origin+req.url,{method,headers:req.headers,body,duplex:'half'}))
      res.writeHead(result.status,Object.fromEntries(result.headers))
      res.end(Buffer.from(await result.arrayBuffer()))
    }catch{res.writeHead(503);res.end()}
  }).listen(8787,'127.0.0.1')
}else{
  try{
    if(command==='review') console.log(JSON.stringify(await app.review(id),null,2))
    else if(command==='approve') console.log(await app.approve(id,staff,digest))
    else if(command==='checkout') console.log(await app.checkout(id))
    else throw Error('Expected serve, review, approve or checkout')
  }finally{await db.end()}
}
