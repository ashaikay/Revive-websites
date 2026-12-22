// Build a staging copy of the commercial site whose quote form writes to the REV CRM
// intake on a NON-production Supabase project. Never used by Netlify production.
// Usage: REV_WEB_STAGING_URL=http://127.0.0.1:54321 REV_WEB_STAGING_KEY=<anon/publishable> node commercial/staging.mjs
import {readFileSync,writeFileSync,copyFileSync,mkdirSync,existsSync} from 'node:fs'
import assert from 'node:assert/strict'
import {publishDemos} from './publish-demos.mjs'
const out='rev-staging'
// Mike approved (19 Dec 2026) a switched-off test area in the live REV database, in its own
// "REV WEB Pilot" workspace. Only then may the staging page use the live project's public key.
const liveTestArea=process.env.REV_WEB_STAGING_USE_LIVE_TEST_AREA==='true'
const live=liveTestArea?readFileSync('config.js','utf8').match(/SUPABASE_URL = "([^"]+)";\s*window\.SUPABASE_ANON_KEY = "([^"]+)"/):null
if(liveTestArea)assert(live,'config.js not recognised')
const url=liveTestArea?live[1]:process.env.REV_WEB_STAGING_URL??'', key=liveTestArea?live[2]:process.env.REV_WEB_STAGING_KEY??''
assert(/^https?:\/\/[^/]+$/.test(url),'REV_WEB_STAGING_URL required (origin only)')
assert(liveTestArea||!url.includes('ntbowgutwyyhhnmkadlv'),'Refusing to point staging at the production project')
assert.notEqual(process.env.CONTEXT,'production','Staging build must never run in production')
assert(key.length>20&&!/service_role|sb_secret_/.test(key)&&!key.startsWith('sb_secret'),'Browser key only')
if(key.startsWith('eyJ'))assert.equal(JSON.parse(Buffer.from(key.split('.')[1],'base64url')).role,'anon','Browser key only')
assert(!existsSync(out),'Use a clean directory')
for(const dir of ['','/src','/public'])mkdirSync(out+dir)
const read=file=>readFileSync(file,'utf8')
const home=read('index.html')
  .replace('data-netlify="true"','')
  .replace('<form id="quote-form"','<p role="note">STAGING. Use fictional details only.</p><form id="quote-form"')
  .replace('No payment has been taken.','No payment has been taken. <span id="rev-web-reference"></span>')
assert(home.includes('id="rev-web-reference"'))
writeFileSync(out+'/index.html',home)
writeFileSync(out+'/config.js',`window.REV_WEB_INTAKE = ${JSON.stringify({url,key})};\nwindow.REV_PURCHASE = ${JSON.stringify({url,app:process.env.REV_APP_URL??'https://rev11.netlify.app'})};\n`)
for(const file of ['rev-buy.html','rev-purchase-return.html','src/rev-buy.js','src/rev-buy.css','book.html','src/script.js','src/styles.css','src/revive-commercial.css','src/revive-consultation.css','src/revive-future.css','src/revive-motion.css','src/revive-commercial.js','src/revive-motion.js','public/rev-web.webp','public/rev-marketing.webp'])copyFileSync(file,out+'/'+file)
publishDemos(out)
writeFileSync(out+'/_headers','/*\n  X-Robots-Tag: noindex, nofollow\n')
console.log('Staging site built in '+out)
