// Offline, read-only commercial lead register preview. No provider or database calls.
import { readFileSync, statSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { resolve } from 'node:path';

import { previewProspectImport } from '../../supabase/functions/_shared/commercialLeadPreview.mjs';
export { previewProspectImport };

// CLI deliberately prints aggregate counts only. No contact data on stdout.
if (process.argv[1] && resolve(process.argv[1]) === resolve(fileURLToPath(import.meta.url))) {
  try {
    const args = process.argv.slice(2);
    const file = args[args.indexOf('--file') + 1];
    const workspaceId = args[args.indexOf('--workspace') + 1];
    if (args.length !== 4 || !args.includes('--file') || !args.includes('--workspace') || !file || !workspaceId) {
      throw new Error('Usage: node preview.mjs --file <register.json> --workspace <local-label>');
    }
    if (statSync(file).size > 1024 * 1024) throw new Error('Register exceeds size limit');
    const result = previewProspectImport(JSON.parse(readFileSync(file, 'utf8')), { workspaceId });
    console.log(JSON.stringify({ mode: result.mode, suppressionChecked: result.suppressionChecked, ...result.summary }, null, 2));
  } catch {
    console.error('Preview refused: invalid or unreadable register, arguments or workspace.');
    process.exitCode = 1;
  }
}
