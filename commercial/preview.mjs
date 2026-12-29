// Build a static review copy with no access to live quote storage or booking.
import {readFileSync, writeFileSync, mkdirSync, copyFileSync, existsSync, cpSync} from 'node:fs'
import assert from 'node:assert/strict'
import {publishDemos} from './publish-demos.mjs'
import {pages,assets,localRefs} from './site-files.mjs'
const out='rev-preview'
assert(!existsSync(out),'Use a clean build directory')
mkdirSync(out)
const read=file=>readFileSync(file,'utf8')
const write=(file,text)=>writeFileSync(out+'/'+file,text)
const quote=read('quote.html')
  .replaceAll('data-netlify="true"','onsubmit="return false"')
  .replace(/<script src="https:\/\/cdn.jsdelivr.net\/npm\/@supabase[^>]*><\/script>/,'')
  .replace('<script src="config.js"></script>','')
  .replace('Quote Request Received!','Preview complete')
  .replace('We’ll review your request and contact you with the next steps. No payment has been taken.','Nothing was saved or sent. No payment was taken.')
  .replace('Submit Request','Test request')
  .replace('Your Project','Your Project • Preview only')
  .replace('<form id="quote-form"', '<p role="note">Preview only. Use fictional details. No enquiries will be sent.</p><form id="quote-form"')
const book=read('book.html')
  .replace('<script src="config.js"></script>','')
  .replace('<form class="sv-book"','<p role="note">Preview only. Use fictional details. Nothing is saved or sent.</p><form class="sv-book"')
  .replace(/data-url="[^"]*"/,'data-url=""')
  .replace(/<p class="sv-note">Calendar not showing[^\n]*/,'<p role="note">Calendar switched off in this preview. On the live site it opens here, with the name and email already filled in.</p>')
  .replace(/<noscript>[\s\S]*?<\/noscript>/,'')
const script=read('src/script.js')
  .replace(/\/\/ ---- REV WEB staging intake[\s\S]*?(?=function initQuoteForm)/,'')
  .replace(/\/\/ Supabase integration[\s\S]*?\/\/ Show success state/,'try { // Preview only.')
  .replaceAll('Submit Request','Test request')
assert(!/config\.js|@supabase|data-netlify|Quote Request Received/.test(quote))
assert(!/supabase|fetch\(|REV_WEB_INTAKE/i.test(script))
assert(!/calendly|config\.js/i.test(book))
const built=pages.map(page=>[page,page==='quote.html'?quote:page==='book.html'?book:read(page)])
for(const [page,text] of built)write(page,text)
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
for(const path of [...assets.filter(file=>file!=='src/script.js'),'src/rev-buy.js','src/rev-buy.css'])copyFileSync(path,out+'/'+path)
cpSync('public/guides',out+'/public/guides',{recursive:true})
publishDemos(out)
for(const [,text] of built)for(const ref of localRefs(text))assert(existsSync(out+'/'+ref),ref)
// Previews may only call the Stripe TEST-mode checkout function (never the live one).
write('_headers',`/*
  X-Robots-Tag: noindex, nofollow
  Referrer-Policy: no-referrer
  Content-Security-Policy: connect-src https://ntbowgutwyyhhnmkadlv.supabase.co/functions/v1/rev-purchase-checkout-test; form-action 'none'; frame-src 'none'; object-src 'none'
`)
