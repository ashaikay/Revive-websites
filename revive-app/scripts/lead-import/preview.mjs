// Offline, read-only commercial lead register preview. No provider or database calls.
import { readFileSync, statSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { resolve } from 'node:path';

const LIMIT = 200;
const emailOf = value => typeof value === 'string' ? value.trim().toLowerCase() : '';
const nameOf = value => typeof value === 'string' ? value.trim().toLowerCase().replace(/[^a-z0-9]+/g, ' ').trim() : '';
const companyOf = value => typeof value === 'string' ? value.trim().toUpperCase() : '';
const validEmail = value => value.length <= 254 && /^[^\s@]+@[^\s@.]+(?:\.[^\s@.]+)+$/.test(value);
const validCompany = value => /^(?:[0-9]{8}|[A-Z]{2}[0-9]{6})$/.test(value);
const nonblank = (value, max) => typeof value === 'string' && value.trim().length > 0 && value.length <= max;
const httpsUrl = value => {
  if (!nonblank(value, 2048)) return false;
  try { const u = new URL(value); return u.protocol === 'https:' && !u.username && !u.password; }
  catch { return false; }
};
const validDate = value => {
  if (typeof value !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(value)) return false;
  const t = Date.parse(value + 'T00:00:00Z');
  return Number.isFinite(t) && new Date(t).toISOString().slice(0, 10) === value;
};
const idOf = r => typeof r?.id === 'string' ? r.id.trim() : '';
const identities = r => {
  const email = emailOf(r?.email), company = companyOf(r?.company_number);
  const name = nameOf(r?.business);
  return [
    ...(idOf(r) ? ['id:' + idOf(r)] : []),
    ...(validEmail(email) ? ['email:' + email] : []),
    ...(validCompany(company) ? ['company:' + company] : []),
    ...(name ? ['name:' + name] : []),
  ];
};
const object = v => v !== null && typeof v === 'object' && !Array.isArray(v);

/**
 * workspaceId is a caller-selected local preview label, NOT authentication.
 * existingProspects/suppressedEmails are optional trusted review snapshots.
 * A future server adapter must derive workspace membership and suppression from
 * authenticated, tenant-scoped reads, never from this imported document.
 */
export function previewProspectImport(register, {
  workspaceId, existingProspects = [], suppressedEmails = [], suppressionChecked = false,
} = {}) {
  if (!nonblank(workspaceId, 128)) throw new Error('Explicit workspace required');
  if (!object(register) || register.schema_version !== 1 || !Array.isArray(register.records) ||
      register.records.length > LIMIT || register.lead_count !== register.records.length) {
    throw new Error('Invalid register schema or record count');
  }
  if (!Array.isArray(existingProspects) || existingProspects.some(r => !object(r) || r.workspaceId !== workspaceId)) {
    throw new Error('Existing snapshot must belong to selected workspace');
  }
  if (!Array.isArray(suppressedEmails) || suppressedEmails.some(e => !validEmail(emailOf(e))) ||
      typeof suppressionChecked !== 'boolean') {
    throw new Error('Invalid suppression snapshot');
  }
  const suppressed = new Set(suppressedEmails.map(emailOf));
  const existingKeys = new Set(existingProspects.flatMap(identities));
  const counts = new Map();
  for (const r of register.records) for (const key of identities(r)) counts.set(key, (counts.get(key) ?? 0) + 1);
  const rows = register.records.map((r, index) => {
    const email = emailOf(r?.email);
    const keys = identities(r);
    const reasons = [];
    const validRecord = object(r) && r.record_type === 'commercial_prospect' &&
      /^[A-Za-z0-9][A-Za-z0-9_.:-]{0,79}$/.test(idOf(r)) &&
      nonblank(r.business, 200) && nonblank(r.status, 200) &&
      r.outreach_authorized === false && r.sent_at === null;
    let status;
    if (!validRecord) {
      status = 'invalid';
      reasons.push('invalid_record_or_imported_send_authorization');
    } else if (suppressed.has(email)) {
      status = 'suppressed';
      reasons.push('email_on_suppression_snapshot');
    } else if (keys.some(k => existingKeys.has(k) || counts.get(k) > 1)) {
      status = 'duplicate';
      reasons.push('identity_collision_requires_review');
    } else {
      if (!validEmail(email)) reasons.push('business_email_requires_review');
      if (!validCompany(companyOf(r.company_number)) || !nonblank(r.legal_entity, 200) || !httpsUrl(r.registry_url)) {
        reasons.push('legal_entity_requires_review');
      }
      if (!httpsUrl(r.source_url) || !validDate(r.source_date) || !nonblank(r.evidence, 4000)) {
        reasons.push('source_evidence_requires_review');
      }
      if (!/^(Draft with attachments; approval pending|Reserve: qualify and (review existing draft|prepare draft))$/.test(r.status)) {
        reasons.push('source_status_requires_review');
      }
      status = reasons.length ? 'needs_review' : 'reviewable';
    }
    if (!suppressionChecked) reasons.push('suppression_not_verified');
    return {
      index, id: idOf(r), workspaceId, status, reasons,
      // Never carry imported owner, payment value, send state or workspace.
      outreachAuthorized: false,
    };
  });
  const summary = { total: rows.length, reviewable: 0, needs_review: 0, duplicate: 0, suppressed: 0, invalid: 0, authorized: 0 };
  for (const row of rows) summary[row.status]++;
  return { mode: 'preview_only', workspaceId, suppressionChecked, summary, rows };
}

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
