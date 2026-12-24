// Only the commercial frontend belongs in the public directory.
import {readFileSync,writeFileSync,copyFileSync,mkdirSync,existsSync,cpSync} from 'node:fs'
import assert from 'node:assert/strict'
import {publishDemos} from './publish-demos.mjs'
const out='rev-public'
assert.equal(process.env.CONTEXT,'production')
assert(!existsSync(out),'Use a clean directory')
mkdirSync(out)
for(const dir of ['src','public'])mkdirSync(out+'/'+dir)
const read=file=>readFileSync(file,'utf8')
assert.match(read('config.js').trim(),/^window\.SUPABASE_URL = "https:\/\/ntbowgutwyyhhnmkadlv\.supabase\.co";\s*window\.SUPABASE_ANON_KEY = "sb_publishable_[A-Za-z0-9_-]+";$/)
for(const file of ['book.html','index.html','config.js','src/script.js','src/styles.css','src/revive-commercial.css','src/revive-consultation.css','src/revive-future.css','src/revive-motion.css','src/revive-commercial.js','src/revive-motion.js','public/rev-web.webp','public/rev-marketing.webp','public/website-check.pdf','flour-dust.html','src/flour-dust.js','public/flour-dust-bg.jpg']){
 copyFileSync(file,out+'/'+file)
}
// REV CRM intake on the live form: off unless the Netlify production env sets REV_WEB_INTAKE_LIVE=true.
// The form falls back to the quotes table whenever REV is unavailable.
if(process.env.REV_WEB_INTAKE_LIVE==='true'){
 writeFileSync(out+'/config.js',read('config.js').trim()+'\nwindow.REV_WEB_INTAKE = { url: window.SUPABASE_URL, key: window.SUPABASE_ANON_KEY };\n')
 const page=read(out+'/index.html').replace('No payment has been taken.','No payment has been taken. <span id="rev-web-reference"></span>')
 assert(page.includes('id="rev-web-reference"'))
 writeFileSync(out+'/index.html',page)
}
// REV self-serve purchase: pages are published only when Mike switches it on
// (Netlify production env REV_PURCHASE_LIVE=true). The server also refuses checkouts until enabled.
if(process.env.REV_PURCHASE_LIVE==='true'){
 for(const file of ['rev-buy.html','rev-purchase-return.html','src/rev-buy.js','src/rev-buy.css'])copyFileSync(file,out+'/'+file)
 writeFileSync(out+'/config.js',read(out+'/config.js').trim()+'\nwindow.REV_PURCHASE = { url: window.SUPABASE_URL, app: "https://rev11.netlify.app" };\n')
}
publishDemos(out)
// Free one-page guides linked from the sales emails.
cpSync('public/guides',out+'/public/guides',{recursive:true})
const html=read('index.html')+read('book.html')
assert(!/Preview only|Test request|Calendar disabled/.test(html))
assert(html.includes('src="config.js"')&&html.includes('calendly-inline-widget'))
for(const match of html.matchAll(/(?:href|src)="([^"]+)"/g)){
 const ref=match[1].split(/[?#]/)[0]
 if(ref&&!ref.includes(':'))assert(existsSync(out+'/'+ref),ref)
}
writeFileSync(out+'/_headers',`/*
  X-Content-Type-Options: nosniff
  Referrer-Policy: strict-origin-when-cross-origin
  X-Frame-Options: SAMEORIGIN
`)
