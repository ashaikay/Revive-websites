// REV Lead Generation: "Find leads" search. Commercial sectors only; separate from the
// programme/IPS employer discovery. Looks companies up and hands them to the database,
// which checks duplicates and opt-outs. Never sends or contacts anyone.

export const LEAD_SECTORS = {
  roofing: { label: 'Roofers', sic: ['43910'] },
  builders: { label: 'Builders', sic: ['41201', '41202', '43999'] },
  plumbing_heating: { label: 'Plumbers and heating', sic: ['43220'] },
  electricians: { label: 'Electricians', sic: ['43210'] },
  garages: { label: 'Garages and car repairs', sic: ['45200'] },
  dental: { label: 'Dentists', sic: ['86230'] },
  aesthetics_beauty: { label: 'Beauty and aesthetics', sic: ['96020', '96090'] },
  home_care: { label: 'Home care', sic: ['88100', '87300'] },
  cleaning: { label: 'Cleaning', sic: ['81210', '81222', '81229'] },
  restaurants_cafes: { label: 'Restaurants and cafés', sic: ['56101', '56102', '56103'] },
  accountants: { label: 'Accountants', sic: ['69201', '69202', '69203'] },
  estate_agents: { label: 'Estate agents', sic: ['68310'] },
};

const MAX_RESULTS = 20;
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const LOCATION = /^[A-Za-z][A-Za-z0-9 '\-.,]{1,59}$/;
const COMPANY_NUMBER = /^[A-Z0-9]{6,10}$/;
const text = (v, max) => (typeof v === 'string' ? v.trim().replace(/\s+/g, ' ').slice(0, max) : '');

export class LeadSearchError extends Error {
  constructor(code) { super(code); this.code = code; }
}

/** Companies House advanced search (free key). Returns tidy, bounded rows. */
export async function searchCompaniesHouse({ sector, location }, apiKey, fetcher = fetch) {
  const codes = LEAD_SECTORS[sector]?.sic;
  if (!codes) throw new LeadSearchError('invalid_request');
  const query = new URLSearchParams({ location, sic_codes: codes.join(','), company_status: 'active', size: String(MAX_RESULTS) });
  let response;
  try {
    response = await fetcher(`https://api.company-information.service.gov.uk/advanced-search/companies?${query}`, {
      method: 'GET', headers: { Authorization: `Basic ${btoa(`${apiKey}:`)}`, Accept: 'application/json' },
    });
  } catch { throw new LeadSearchError('provider_unavailable'); }
  if (response.status === 404) return []; // Companies House answers 404 when nothing matches.
  if (response.status === 401 || response.status === 403) throw new LeadSearchError('provider_authentication');
  if (response.status === 429) throw new LeadSearchError('provider_busy');
  if (!response.ok) throw new LeadSearchError('provider_unavailable');
  let payload;
  try { payload = await response.json(); } catch { throw new LeadSearchError('provider_unavailable'); }
  if (!payload || !Array.isArray(payload.items)) throw new LeadSearchError('provider_unavailable');
  return tidyCompanies(payload.items);
}

export function tidyCompanies(items) {
  const seen = new Set();
  const rows = [];
  for (const raw of items) {
    if (!raw || typeof raw !== 'object') continue;
    const companyNumber = text(raw.company_number, 10).toUpperCase();
    const companyName = text(raw.company_name ?? raw.title, 160);
    const companyStatus = text(raw.company_status, 40).toLowerCase();
    if (!COMPANY_NUMBER.test(companyNumber) || !companyName || !companyStatus || seen.has(companyNumber)) continue;
    seen.add(companyNumber);
    const a = raw.registered_office_address && typeof raw.registered_office_address === 'object' ? raw.registered_office_address : {};
    const address = ['address_line_1', 'address_line_2', 'locality', 'region'].map(k => text(a[k], 100)).filter(Boolean).join(', ').slice(0, 300);
    const created = text(raw.date_of_creation, 10);
    rows.push({
      companyNumber, companyName, companyStatus,
      address, postcode: text(a.postal_code, 12),
      sicCodes: Array.isArray(raw.sic_codes) ? raw.sic_codes.filter(c => typeof c === 'string' && /^\d{4,5}$/.test(c)).slice(0, 8) : [],
      incorporatedOn: /^\d{4}-\d{2}-\d{2}$/.test(created) ? created : '',
    });
    if (rows.length >= MAX_RESULTS) break;
  }
  return rows;
}

/** Made-up companies for testing before the Companies House key is added. Numbers start "SC9"/"ZZ". */
export function sampleCompanies({ sector, location }) {
  const label = LEAD_SECTORS[sector]?.label ?? 'Business';
  const town = location.split(',')[0].trim();
  const word = label.split(' ')[0];
  const names = [`${town} ${word} Co`, `Sample ${word} Services`, `Northgate ${word}`, `Example ${word} Group`, `Test ${word} & Sons`];
  const slug = (sector + town).toUpperCase().replace(/[^A-Z0-9]/g, '');
  return names.map((name, i) => ({
    companyNumber: `ZZ${String(Math.abs([...slug].reduce((h, c) => (h * 31 + c.charCodeAt(0)) | 0, 7)) % 10000).padStart(4, '0')}${i}`,
    companyName: `${name} Ltd`,
    companyStatus: i === 4 ? 'dissolved' : 'active',
    address: `${i + 1} High Street, ${town}`,
    postcode: '',
    sicCodes: LEAD_SECTORS[sector]?.sic.slice(0, 1) ?? [],
    incorporatedOn: `201${i}-0${i + 1}-15`,
  }));
}

const MESSAGES = {
  off: 'Find leads is not switched on yet.',
  limit: 'You have used today’s searches. More tomorrow.',
  too_fast: 'Too many searches at once. Wait a minute and try again.',
  provider_busy: 'Companies House is busy. Try again in a few minutes.',
  provider_authentication: 'Find leads is not set up correctly. Ask REV support.',
  provider_unavailable: 'Companies House did not answer. Try again in a few minutes.',
};

/**
 * POST { workspaceId, sector, location }. Caller must be an owner/admin with Lead Generation.
 * deps: allowedOrigins[], provider ('companies_house'|'sample'|''), apiKey, fetcher,
 *       getUserId(auth), canManage(auth, workspaceId, userId), save(input)
 */
export async function handleLeadFinderSearch(request, deps) {
  const origin = request.headers.get('origin');
  const allow = Boolean(origin) && Array.isArray(deps.allowedOrigins) && deps.allowedOrigins.includes(origin);
  const headers = {
    'Content-Type': 'application/json', 'Cache-Control': 'no-store', Vary: 'Origin',
    ...(allow ? { 'Access-Control-Allow-Origin': origin, 'Access-Control-Allow-Headers': 'authorization, apikey, x-client-info, content-type', 'Access-Control-Allow-Methods': 'POST, OPTIONS' } : {}),
  };
  const reply = (status, body) => new Response(JSON.stringify(body), { status, headers });
  if (!allow) return reply(403, { error: 'Origin not permitted.' });
  if (request.method === 'OPTIONS') return new Response(null, { status: 204, headers });
  if (request.method !== 'POST') return reply(405, { error: 'Method not allowed.' });
  const authorization = request.headers.get('authorization') ?? '';
  if (!/^Bearer \S+$/i.test(authorization)) return reply(401, { error: 'Authentication required.' });
  if (!/^application\/json(\s*;|$)/i.test(request.headers.get('content-type') ?? '')) return reply(415, { error: 'JSON required.' });
  let body;
  try {
    const raw = await request.text();
    if (raw.length > 2000) throw new Error();
    body = JSON.parse(raw);
  } catch { return reply(400, { error: 'Invalid search.' }); }
  if (!body || typeof body !== 'object' || Array.isArray(body) || Object.keys(body).sort().join(',') !== 'location,sector,workspaceId'
      || typeof body.workspaceId !== 'string' || !UUID.test(body.workspaceId)
      || typeof body.sector !== 'string' || !Object.hasOwn(LEAD_SECTORS, body.sector)
      || typeof body.location !== 'string' || !LOCATION.test(body.location.trim())) {
    return reply(400, { error: 'Pick a sector and type a town or city.' });
  }
  const workspaceId = body.workspaceId.toLowerCase();
  const location = body.location.trim().replace(/\s+/g, ' ');
  try {
    const userId = await deps.getUserId(authorization);
    if (typeof userId !== 'string' || !UUID.test(userId)) return reply(401, { error: 'Authentication required.' });
    if (!await deps.canManage(authorization, workspaceId, userId)) return reply(403, { error: 'Only owners and admins with Lead Generation can search.' });
    const source = deps.provider === 'companies_house' && deps.apiKey ? 'companies_house' : deps.provider === 'sample' ? 'sample' : '';
    if (!source) return reply(409, { code: 'off', error: MESSAGES.off });
    const companies = source === 'companies_house'
      ? await searchCompaniesHouse({ sector: body.sector, location }, deps.apiKey, deps.fetcher)
      : sampleCompanies({ sector: body.sector, location });
    const saved = await deps.save({
      target_workspace_id: workspaceId, initiating_user_id: userId, target_source: source,
      target_sector: body.sector, target_location: location, results: companies,
    });
    if (!saved || saved.workspaceId !== workspaceId || !Number.isInteger(saved.added)) throw new Error('Invalid result');
    return reply(200, { source, found: saved.found, added: saved.added, held: saved.held, alreadyInQueue: saved.alreadyInQueue });
  } catch (error) {
    const code = error instanceof LeadSearchError ? error.code
      : error?.message === 'Search limit reached' ? 'limit' : error?.message === 'Too many searches' ? 'too_fast' : null;
    if (code && MESSAGES[code]) return reply(code === 'limit' || code === 'too_fast' ? 429 : 502, { code, error: MESSAGES[code] });
    return reply(503, { error: 'Search could not be finished. Try again.' });
  }
}
