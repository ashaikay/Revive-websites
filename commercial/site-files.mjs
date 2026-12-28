// The public website's pages and shared files. Production, preview and staging builds all use this list.
export const pages=['index.html','websites.html','automation.html','leads.html','trades.html','quote.html','book.html']
export const assets=['src/script.js','src/styles.css','src/revive-commercial.css','src/revive-future.css','src/revive-motion.css','src/revive-consultation.css','src/rev-simple.css','src/revive-commercial.js','src/revive-motion.js','src/site-links.js','src/rev-book.js','public/rev-web.webp','public/rev-marketing.webp','public/website-check.pdf']
// Every local link and file on these pages must exist in the build.
export function localRefs(html){
 return [...html.matchAll(/(?:href|src)="([^"]+)"/g)].map(match=>match[1].split(/[?#]/)[0]).filter(ref=>ref&&!ref.includes(':'))
}
