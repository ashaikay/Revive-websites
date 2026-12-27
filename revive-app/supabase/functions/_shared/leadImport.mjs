// Reads a list of researched businesses from JSON or CSV. Used by the import endpoint and the Sales page.
// It only reads: the database checks every row again and decides what is added.
export const LEAD_FIELDS = ['businessName', 'industry', 'location', 'website', 'email', 'phone', 'contactPerson', 'companyNumber', 'observation', 'improvement',
  'recommendedPackage', 'potentialValue', 'emailSubject', 'emailBody', 'sourceUrl', 'researchDate', 'researchReport'];
export const MAX_LEADS = 100;
const ALIASES = { business: 'businessName', name: 'businessName', company: 'businessName', companyname: 'businessName', sector: 'industry', town: 'location', area: 'location',
  websiteurl: 'website', url: 'website', businessemail: 'email', emailaddress: 'email', telephone: 'phone', telephonenumber: 'phone', phonenumber: 'phone', contact: 'contactPerson', contactname: 'contactPerson',
  companieshousenumber: 'companyNumber', companieshouseregistrationnumber: 'companyNumber', companyregistrationnumber: 'companyNumber', identifiedimprovementopportunity: 'improvement', opportunity: 'improvement',
  package: 'recommendedPackage', recommendedwebsitepackage: 'recommendedPackage', potentialcontractvalue: 'potentialValue', value: 'potentialValue', personalisedemailproposal: 'emailBody', source: 'sourceUrl', report: 'researchReport' };
const key = (header) => {
  const k = header.toLowerCase().replace(/[^a-z0-9]/g, '');
  return LEAD_FIELDS.find((f) => f.toLowerCase() === k) ?? ALIASES[k] ?? header.trim();
};
export class ImportError extends Error {}

/** Quoted fields, doubled quotes and line breaks inside quotes. */
export function csvRows(text) {
  const rows = []; let row = [], cell = '', quoted = false;
  const src = text.replace(/^\uFEFF/, '');
  for (let i = 0; i < src.length; i++) {
    const c = src[i];
    if (quoted) { if (c === '"') { if (src[i + 1] === '"') { cell += '"'; i++; } else quoted = false; } else cell += c; }
    else if (c === '"' && cell.trim() === '') { quoted = true; cell = ''; }
    else if (c === ',') { row.push(cell); cell = ''; }
    else if (c === '\n' || c === '\r') { if (c === '\r' && src[i + 1] === '\n') i++; row.push(cell); rows.push(row); row = []; cell = ''; }
    else cell += c;
  }
  if (quoted) throw new ImportError('The CSV has a quote that never closes.');
  if (cell !== '' || row.length) { row.push(cell); rows.push(row); }
  return rows.filter((r) => r.some((x) => x.trim() !== ''));
}

const checkCount = (leads) => {
  if (!leads.length) throw new ImportError('There are no businesses in it.');
  if (leads.length > MAX_LEADS) throw new ImportError(`That is ${leads.length} businesses. Send ${MAX_LEADS} at most.`);
  return leads;
};
export function leadsFromCsv(text) {
  const [head, ...rows] = csvRows(text);
  if (!head) throw new ImportError('There are no businesses in it.');
  const keys = head.map(key);
  if (!keys.includes('businessName')) throw new ImportError('The first line must name the columns, including businessName.');
  if (new Set(keys).size !== keys.length) throw new ImportError('Two columns have the same name.');
  return checkCount(rows.map((r, i) => {
    if (r.length > keys.length) throw new ImportError(`Line ${i + 2} has too many columns. Put quotes around text with commas.`);
    return Object.fromEntries(keys.map((k, n) => [k, (r[n] ?? '').trim() || null]));
  }));
}
/** A whole request ({ batchId, preview, leads }) or a bare list. */
export function requestFromJson(text) {
  let v;
  try { v = JSON.parse(text); } catch { throw new ImportError('That is not valid JSON.'); }
  const body = Array.isArray(v) ? { leads: v } : v;
  if (!body || typeof body !== 'object' || !Array.isArray(body.leads)) throw new ImportError('It needs a "leads" list.');
  return { batchId: body.batchId, preview: body.preview, leads: checkCount(body.leads) };
}
/** Pasted text or a file: JSON (also inside a ``` block) or CSV. */
export function leadsFromText(text) {
  const t = text.trim().replace(/^```[a-z]*\s*\n([\s\S]*?)\n?```$/i, '$1').trim();
  if (!t) throw new ImportError('There are no businesses in it.');
  return t.startsWith('{') || t.startsWith('[') ? requestFromJson(t).leads : leadsFromCsv(t);
}
