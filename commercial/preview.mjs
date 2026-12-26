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
// Buy pages (linked from the homepage): previews use the STRIPE TEST MODE checkout only (test cards, no real money).
const testCheckout='<script>window.REV_PURCHASE = { url: "https://ntbowgutwyyhhnmkadlv.supabase.co", fn: "rev-purchase-checkout-test", app: "https://rev11.netlify.app" };</script>\n'
const testNote='<p role="note" class="rb-note"><strong>Preview: Stripe test mode.</strong> Pay with test card 4242 4242 4242 4242, any future date and any CVC. No real money is taken.</p>'
for(const page of ['rev-buy.html','rev-purchase-return.html']){
 const text=readFileSync(page,'utf8').replace(/<script src="config\.js"><\/script>\s*/,testCheckout).replace(/<main([^>]*)>/,'<main$1>'+testNote)
 assert(text.includes('rev-purchase-checkout-test')&&!text.includes('config.js'))
 write(page,text)
}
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
// Previews may only call the Stripe TEST-mode checkout function (never the live one).
write('_headers',`/*
  X-Robots-Tag: noindex, nofollow
  Referrer-Policy: no-referrer
  Content-Security-Policy: connect-src https://ntbowgutwyyhhnmkadlv.supabase.co/functions/v1/rev-purchase-checkout-test; form-action 'none'; frame-src 'none'; object-src 'none'
`)
