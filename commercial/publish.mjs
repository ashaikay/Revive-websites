// Only the commercial frontend belongs in the public directory.
import {readFileSync,writeFileSync,copyFileSync,mkdirSync,existsSync} from 'node:fs'
import assert from 'node:assert/strict'
import {publishDemos} from './publish-demos.mjs'
const out='rev-public'
assert.equal(process.env.CONTEXT,'production')
assert(!existsSync(out),'Use a clean directory')
mkdirSync(out)
for(const dir of ['src','public'])mkdirSync(out+'/'+dir)
const read=file=>readFileSync(file,'utf8')
assert.match(read('config.js').trim(),/^window\.SUPABASE_URL = "https:\/\/ntbowgutwyyhhnmkadlv\.supabase\.co";\s*window\.SUPABASE_ANON_KEY = "sb_publishable_[A-Za-z0-9_-]+";$/)
for(const file of ['book.html','index.html','config.js','src/script.js','src/styles.css','src/revive-commercial.css','src/revive-consultation.css','src/revive-future.css','src/revive-motion.css','src/revive-commercial.js','src/revive-motion.js','public/rev-web.webp','public/rev-marketing.webp']){
 copyFileSync(file,out+'/'+file)
}
publishDemos(out)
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
