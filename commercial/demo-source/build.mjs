import {buildSync} from 'esbuild';
import {readFileSync,writeFileSync,mkdirSync,mkdtempSync,rmSync} from 'node:fs';
import {createRequire} from 'node:module';
import {tmpdir} from 'node:os';
import {dirname,join,resolve} from 'node:path';
import {fileURLToPath} from 'node:url';
const here=dirname(fileURLToPath(import.meta.url)),out=resolve(here,'../../demos'),require=createRequire(import.meta.url),tmp=mkdtempSync(join(tmpdir(),'rev-demo-'));
const data=JSON.parse(readFileSync(join(here,'data.json'),'utf8')),css=JSON.parse(readFileSync(join(here,'themes.json'),'utf8'));
const esc=s=>s.replaceAll('&','&amp;').replaceAll('<','&lt;').replaceAll('>','&gt;').replaceAll('"','&quot;');
const opts={bundle:true,jsx:'automatic',minify:true,legalComments:'inline',define:{'process.env.NODE_ENV':'"production"'}};
try{
 mkdirSync(join(out,'assets'),{recursive:true});
 buildSync({...opts,entryPoints:[join(here,'client.jsx')],platform:'browser',format:'iife',outfile:join(out,'assets/demo.js')});
 buildSync({...opts,entryPoints:[join(here,'server.jsx')],platform:'node',format:'cjs',outfile:join(tmp,'server.cjs')});
 const {render}=require(join(tmp,'server.cjs'));
 const preflight=readFileSync(require.resolve('tailwindcss/src/css/preflight.css'),'utf8').replace(/theme\('[^']+',\s*([^;\n]+)\)/g,'$1');
 if(preflight.includes('theme('))throw Error('Unresolved preflight');
 writeFileSync(join(out,'assets/demo.css'),preflight+'\nhtml{scroll-behavior:smooth} /* Original Base44 demo theme, ported to static hosting. */\n'+css.roofing.replace(/^:root,\.dark\{[^}]+\}/,'')+'\n');
 for(const [name,d] of Object.entries(data)){
   const json=JSON.stringify(d).replaceAll('<','\\u003c'),theme=css[name].match(/^:root,\.dark\{[^}]+\}/)[0];
   mkdirSync(join(out,name),{recursive:true});
   writeFileSync(join(out,name,'index.html'),`<!doctype html>\n<html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1"><meta name="robots" content="noindex, nofollow"><meta name="description" content="${esc(d.sub)}"><title>${esc(d.brand)} | REV WEB concept</title><link rel="stylesheet" href="/demos/assets/demo.css"><style>${theme}</style></head><body><div id="root">${render(d)}</div><script type="application/json" id="demo-data">${json}</script><script src="/demos/assets/demo.js?v=20261218-polished" defer></script></body></html>\n`);
 }
 const notices=['react','react-dom','scheduler','lucide-react','tailwindcss'].map(name=>{const dir=dirname(require.resolve(name+'/package.json'));let license;for(const file of ['LICENSE','LICENSE.md','LICENSE.txt']){try{license=readFileSync(join(dir,file),'utf8');break}catch{}}if(!license)throw Error('Missing license: '+name);return name+'\n'+license;}).join('\n\n');
 writeFileSync(join(out,'assets/THIRD-PARTY-NOTICES.txt'),notices);
}finally{rmSync(tmp,{recursive:true,force:true})}
