// Build a static review copy with no access to live quote storage or booking.
import {readFileSync, writeFileSync, mkdirSync, copyFileSync, existsSync} from 'node:fs'
import assert from 'node:assert/strict'
import {publishDemos} from './publish-demos.mjs'
const out='rev-preview'
assert(!existsSync(out),'Use a clean build directory')
mkdirSync(out)
const read=file=>readFileSync(file,'utf8')
const write=(file,text)=>writeFileSync(out+'/'+file,text)
const home=read('index.html')
  .replaceAll('data-netlify="true"','onsubmit="return false"')
  .replace(/<script src="https:\/\/cdn.jsdelivr.net\/npm\/@supabase[^>]*><\/script>/,'')
  .replace('<script src="config.js"></script>','')
  .replace('Quote Request Received!','Preview complete')
  .replace('We’ll review your request and contact you with the next steps. No payment has been taken.','Nothing was saved or sent. No payment was taken.')
  .replace('Submit Request','Test request')
  .replace('Your Project','Your Project • Preview only')
  .replace('<form id="quote-form"', '<p role="note">Preview only. Use fictional details. No enquiries will be sent.</p><form id="quote-form"')
  .replace('href="privacy.html"','href="mailto:info@revivementors.com?subject=Privacy"').replace('>Privacy Policy<','>Request privacy information<')
  .replace('href="terms.html"','href="mailto:info@revivementors.com?subject=Terms"').replace('>Terms of Service<','>Request terms<')
const book=read('book.html').replace(/<p>Tell us who you want as customers[\s\S]+?<\/main>/,'<p>Calendar disabled for preview. No appointments can be made here.</p></main>')
const script=read('src/script.js')
  .replace(/\/\/ ---- REV WEB staging intake[\s\S]*?(?=function initQuoteForm)/,'')
  .replace(/\/\/ Supabase integration[\s\S]*?\/\/ Show success state/,'try { // Preview only.')
  .replaceAll('Submit Request','Test request')
assert(!/config\.js|@supabase|data-netlify|Quote Request Received/.test(home))
assert(!/supabase|fetch\(|REV_WEB_INTAKE/i.test(script))
assert(!/calendly/i.test(book))
write('index.html',home)
write('book.html',book)
// Buy pages (linked from the homepage): shown in previews with no payment config, so they say "not open yet".
for(const page of ['rev-buy.html','rev-purchase-return.html'])write(page,readFileSync(page,'utf8').replace(/<script src="config\.js"><\/script>\s*/,''))
mkdirSync(out+'/src')
mkdirSync(out+'/public')
write('src/script.js',script)
for(const path of ['src/styles.css','src/revive-commercial.css','src/revive-consultation.css','src/revive-future.css','src/revive-motion.css','src/revive-commercial.js','src/revive-motion.js','public/rev-web.webp','public/rev-marketing.webp','src/rev-buy.js','src/rev-buy.css']){
 copyFileSync(path,out+'/'+path)
}
publishDemos(out)
for(const match of (home+book).matchAll(/(?:href|src)="([^"]+)"/g)){
 const ref=match[1].split(/[?#]/)[0]
 if(ref&&!ref.includes(':'))assert(existsSync(out+'/'+ref),ref)
}
write('_headers',`/*
  X-Robots-Tag: noindex, nofollow
  Referrer-Policy: no-referrer
  Content-Security-Policy: connect-src 'none'; form-action 'none'; frame-src 'none'; object-src 'none'
`)
