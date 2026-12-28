// Copy only the reviewed public demonstration output; no source or backend code.
import {copyFileSync,mkdirSync,readFileSync} from 'node:fs';
import assert from 'node:assert/strict';
export function publishDemos(out){
 const paths=['assets/demo.js','assets/demo.css','assets/THIRD-PARTY-NOTICES.txt',...['roofing','garage','dental','aesthetics','care','home-improvements'].map(name=>name+'/index.html')];
 for(const rel of paths){
  const input='demos/'+rel, target=out+'/'+input;
  mkdirSync(target.slice(0,target.lastIndexOf('/')),{recursive:true});
  if(rel.endsWith('.html')){
   const html=readFileSync(input,'utf8');
   assert.match(html,/Interactive website demo/);
   assert.match(html,/noindex, nofollow/);
   assert.match(html,/No actual bookings, messages or payments are made/);
   assert.doesNotMatch(html,/base44\.app|Edit with Base44|@base44\/sdk/i);
  }
  copyFileSync(input,target);
 }
}
