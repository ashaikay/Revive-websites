// REV Lead Generation: "Find leads". Commercial leads only; separate from the programme/IPS
// employer discovery. Looks businesses up for a saved brief, scores each one 0-100 with plain
// reasons, and hands them to the database, which checks duplicates and opt-outs and logs the
// search. Never sends or contacts anyone.

export const LEAD_SECTORS = {
  roofing: { label: 'Roofers', sic: ['43910'], query: 'roofers', googleType: 'roofing_contractor' },
  builders: { label: 'Builders', sic: ['41201', '41202', '43999'], query: 'builders' },
  plumbing_heating: { label: 'Plumbers and heating', sic: ['43220'], query: 'plumbers', googleType: 'plumber' },
  electricians: { label: 'Electricians', sic: ['43210'], query: 'electricians', googleType: 'electrician' },
  garages: { label: 'Garages and car repairs', sic: ['45200'], query: 'car repair garage', googleType: 'car_repair' },
  dental: { label: 'Dentists', sic: ['86230'], query: 'dentist', googleType: 'dentist' },
  aesthetics_beauty: { label: 'Beauty and aesthetics', sic: ['96020', '96090'], query: 'beauty salon aesthetics clinic' },
  home_care: { label: 'Home care', sic: ['88100', '87300'], query: 'home care agency' },
  cleaning: { label: 'Cleaning', sic: ['81210', '81222', '81229'], query: 'cleaning company' },
  restaurants_cafes: { label: 'Restaurants and cafés', sic: ['56101', '56102', '56103'], query: 'restaurant' },
  accountants: { label: 'Accountants', sic: ['69201', '69202', '69203'], query: 'accountants', googleType: 'accounting' },
  estate_agents: { label: 'Estate agents', sic: ['68310'], query: 'estate agents', googleType: 'real_estate_agency' },
  gyms_fitness: { label: 'Gyms and fitness', sic: ['93130'], query: 'gym fitness studio' },
  solicitors: { label: 'Solicitors and lawyers', sic: ['69102'], query: 'solicitors', googleType: 'lawyer' },
  manufacturing: { label: 'Manufacturers and factories', sic: [], query: 'manufacturer factory' },
  bakeries: { label: 'Bakeries', sic: ['10710'], query: 'bakery', googleType: 'bakery' },
  transport: { label: 'Transport and haulage', sic: ['49410', '52290'], query: 'haulage transport logistics company' },
  engineering: { label: 'Engineering firms', sic: ['71121', '71122', '71129'], query: 'engineering company' },
  universities: { label: 'Universities and colleges', sic: ['85410', '85421', '85422'], query: 'university', googleType: 'university' },
  airports: { label: 'Airports', sic: ['52230'], query: 'airport', googleType: 'airport' },
  // Places with water systems that must have Legionella risk assessments: one search per kind, in turn.
  legionella_sites: { label: 'Sites that need Legionella checks', sic: ['87100', '55100', '85310', '93110', '68320'],
    query: 'care home', queries: ['care home', 'hotel', 'leisure centre swimming pool', 'school', 'property management company', 'nursing home', 'student accommodation'] },
  // Places where flammable liquids, gases or dust are likely, so DSEAR may apply. Whether it does is for a specialist to say.
  dsear_sites: { label: 'Sites that may need DSEAR checks', sic: ['45200', '10710', '10611', '11050', '11010', '16230', '31090'],
    query: 'car body repair paint shop', queries: ['car body repair paint shop', 'wholesale bakery', 'joinery workshop', 'brewery', 'food manufacturer', 'furniture manufacturer', 'distillery', 'flour mill', 'printing company', 'powder coating'] },
  // Who to ask about new factories, plant rooms and gas or battery installations before they open.
  dsear_new_builds: { label: 'New builds: contractors and gas installers', sic: ['41201', '43210', '43220'],
    query: 'industrial building contractor', queries: ['industrial building contractor', 'mechanical and electrical contractor', 'commercial gas installation contractor', 'battery storage installer'] },
  custom: { label: 'Other', sic: [], query: '' },
};

export const COUNTRIES = {
  GB: 'United Kingdom', IE: 'Ireland', US: 'United States', CA: 'Canada', AU: 'Australia', NZ: 'New Zealand',
  AE: 'United Arab Emirates', SA: 'Saudi Arabia', QA: 'Qatar', DE: 'Germany', FR: 'France', ES: 'Spain', IT: 'Italy',
  NL: 'Netherlands', BE: 'Belgium', SE: 'Sweden', NO: 'Norway', DK: 'Denmark', PL: 'Poland', PT: 'Portugal',
  CH: 'Switzerland', AT: 'Austria', IN: 'India', PK: 'Pakistan', NG: 'Nigeria', KE: 'Kenya', ZA: 'South Africa',
  SG: 'Singapore', MY: 'Malaysia', HK: 'Hong Kong',
};

const MUST_HAVES = ['phone', 'website', 'rating4'];
// 0 = the whole country (no town needed).
const RADII = [0, 5, 10, 25, 50, 100];
const validCount = c => Number.isInteger(c) && c >= 1 && c <= 20;
const MIN_SCORES = [0, 40, 60, 80];
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const PLACE_TEXT = /^[\p{L}\p{N}][\p{L}\p{N} '&\-.,]{1,59}$/u;
const COMPANY_NUMBER = /^[A-Z0-9]{6,10}$/;
const text = (v, max) => (typeof v === 'string' ? v.trim().replace(/\s+/g, ' ').slice(0, max) : '');

export class LeadSearchError extends Error {
  constructor(code, calls = 0) { super(code); this.code = code; this.calls = calls; }
}

/** Checks the brief strictly and returns a clean copy, or null. */
export function cleanBrief(raw) {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return null;
  const allowed = ['buyer', 'sector', 'keywords', 'country', 'area', 'radiusKm', 'mustHave', 'exclude', 'minScore'];
  if (Object.keys(raw).some(k => !allowed.includes(k))) return null;
  const sector = typeof raw.sector === 'string' && Object.hasOwn(LEAD_SECTORS, raw.sector) ? raw.sector : null;
  const keywords = text(raw.keywords, 60);
  const area = text(raw.area, 60);
  const exclude = text(raw.exclude, 120);
  if (!sector || (sector === 'custom' && keywords.length < 2)) return null;
  if (keywords && !PLACE_TEXT.test(keywords)) return null;
  if (raw.radiusKm === 0 ? area && !PLACE_TEXT.test(area) : !PLACE_TEXT.test(area)) return null;
  if (exclude && !/^[\p{L}\p{N} ,'&-]{1,120}$/u.test(exclude)) return null;
  if (!['business', 'people', 'both'].includes(raw.buyer)) return null;
  if (typeof raw.country !== 'string' || !Object.hasOwn(COUNTRIES, raw.country)) return null;
  if (!RADII.includes(raw.radiusKm) || !MIN_SCORES.includes(raw.minScore)) return null;
  if (!Array.isArray(raw.mustHave) || raw.mustHave.length > 3 || raw.mustHave.some(m => !MUST_HAVES.includes(m))) return null;
  return {
    buyer: raw.buyer, sector, sectorLabel: LEAD_SECTORS[sector].label, keywords, country: raw.country, area,
    radiusKm: raw.radiusKm, mustHave: [...new Set(raw.mustHave)], exclude, minScore: raw.minScore,
  };
}

const yearsSince = (iso, now) => {
  const t = Date.parse(iso);
  return Number.isFinite(t) ? (now - t) / (365.25 * 86400000) : null;
};

/** 0-100 with short reasons a business owner understands. Same rules for every source. */
export function scoreLead(lead, brief, now = Date.now()) {
  let score = 0;
  const reasons = [];
  if (lead.companyStatus === 'active') score += 20; else reasons.push('Not trading right now');
  if (lead.phone) { score += 20; reasons.push('Phone listed'); } else reasons.push('No phone listed');
  if (lead.website) { score += 15; reasons.push('Has a website'); } else reasons.push('No website');
  if (typeof lead.rating === 'number') {
    score += lead.rating >= 4.5 ? 15 : lead.rating >= 4 ? 10 : lead.rating >= 3.5 ? 5 : 0;
    reasons.push(`${lead.rating.toFixed(1)}★ from ${lead.reviewCount ?? 0} reviews`);
    if ((lead.reviewCount ?? 0) >= 20) score += 10;
  }
  const years = lead.incorporatedOn ? yearsSince(lead.incorporatedOn, now) : null;
  if (years !== null) {
    if (years >= 3) { score += 10; reasons.push(`Trading ${Math.floor(years)} years`); }
    else if (years < 1) { score += 10; reasons.push('New this year'); }
    else reasons.push(`Trading ${Math.max(1, Math.floor(years))} year${Math.floor(years) === 1 ? '' : 's'}`);
  }
  const words = brief.keywords.toLowerCase().split(/[\s,]+/).filter(w => w.length > 2);
  const hay = `${lead.companyName} ${(lead.types ?? []).join(' ')}`.toLowerCase();
  const hit = words.find(w => hay.includes(w));
  if (hit) { score += 10; reasons.push(`Matches “${hit}”`); }
  if (typeof lead.distanceKm === 'number') reasons.push(`${lead.distanceKm < 1 ? 'Under 1' : Math.round(lead.distanceKm)} km away`);
  return { qualityScore: Math.min(100, score), qualityReasons: reasons.slice(0, 8) };
}

/** Applies must-haves, exclusions and the minimum score; adds the score to each lead. */
export function applyBrief(leads, brief, now = Date.now()) {
  const excluded = brief.exclude.toLowerCase().split(',').map(w => w.trim()).filter(Boolean);
  return leads.flatMap(lead => {
    if (lead.companyStatus === 'closed' && lead.source === 'google_places') return [];
    if (brief.mustHave.includes('phone') && !lead.phone) return [];
    if (brief.mustHave.includes('website') && !lead.website) return [];
    if (brief.mustHave.includes('rating4') && !(typeof lead.rating === 'number' && lead.rating >= 4)) return [];
    if (excluded.some(w => lead.companyName.toLowerCase().includes(w))) return [];
    if (brief.radiusKm > 0 && typeof lead.distanceKm === 'number' && lead.distanceKm > brief.radiusKm * 1.2) return [];
    const scored = { ...lead, ...scoreLead(lead, brief, now) };
    return scored.qualityScore >= brief.minScore ? [scored] : [];
  });
}

// ---------- Companies House (UK only, free key) ----------
export async function searchCompaniesHouse(brief, apiKey, fetcher = fetch) {
  const codes = LEAD_SECTORS[brief.sector]?.sic ?? [];
  const query = new URLSearchParams({ ...(brief.radiusKm > 0 && brief.area ? { location: brief.area } : {}), company_status: 'active', size: '50' });
  if (codes.length) query.set('sic_codes', codes.join(','));
  if (brief.sector === 'custom' || brief.keywords) query.set('company_name_includes', brief.keywords || brief.sectorLabel);
  let response;
  try {
    response = await fetcher(`https://api.company-information.service.gov.uk/advanced-search/companies?${query}`, {
      method: 'GET', headers: { Authorization: `Basic ${btoa(`${apiKey}:`)}`, Accept: 'application/json' },
    });
  } catch { throw new LeadSearchError('provider_unavailable', 1); }
  if (response.status === 404) return { leads: [], calls: 1 };
  if (response.status === 401 || response.status === 403) throw new LeadSearchError('provider_authentication', 1);
  if (response.status === 429) throw new LeadSearchError('provider_busy', 1);
  if (!response.ok) throw new LeadSearchError('provider_unavailable', 1);
  let payload;
  try { payload = await response.json(); } catch { throw new LeadSearchError('provider_unavailable', 1); }
  if (!payload || !Array.isArray(payload.items)) throw new LeadSearchError('provider_unavailable', 1);
  return { leads: tidyCompanies(payload.items), calls: 1 };
}

export function tidyCompanies(items) {
  const seen = new Set();
  const rows = [];
  for (const raw of items) {
    if (!raw || typeof raw !== 'object') continue;
    const companyNumber = text(raw.company_number, 10).toUpperCase();
    const companyName = text(raw.company_name ?? raw.title, 160);
    const status = text(raw.company_status, 40).toLowerCase();
    if (!COMPANY_NUMBER.test(companyNumber) || !companyName || !status || seen.has(companyNumber)) continue;
    seen.add(companyNumber);
    const a = raw.registered_office_address && typeof raw.registered_office_address === 'object' ? raw.registered_office_address : {};
    const address = ['address_line_1', 'address_line_2', 'locality', 'region'].map(k => text(a[k], 100)).filter(Boolean).join(', ').slice(0, 300);
    const created = text(raw.date_of_creation, 10);
    rows.push({
      source: 'companies_house', sourceRef: companyNumber, companyNumber, companyName,
      companyStatus: status === 'active' ? 'active' : 'closed',
      address, postcode: text(a.postal_code, 12), country: 'GB', phone: '', website: '',
      sicCodes: Array.isArray(raw.sic_codes) ? raw.sic_codes.filter(c => typeof c === 'string' && /^\d{4,5}$/.test(c)).slice(0, 8) : [],
      incorporatedOn: /^\d{4}-\d{2}-\d{2}$/.test(created) ? created : '',
      sourceUrl: `https://find-and-update.company-information.service.gov.uk/company/${companyNumber}`,
    });
    if (rows.length >= 50) break;
  }
  return rows;
}

// ---------- Google Places (worldwide, paid beyond the free monthly calls; capped) ----------
const PLACES_URL = 'https://places.googleapis.com/v1/places:searchText';
const PLACE_FIELDS = ['id', 'displayName', 'formattedAddress', 'location', 'nationalPhoneNumber', 'internationalPhoneNumber',
  'websiteUri', 'rating', 'userRatingCount', 'businessStatus', 'googleMapsUri', 'types'].map(f => `places.${f}`).join(',');

async function placesCall(body, fieldMask, apiKey, fetcher) {
  let response;
  try {
    response = await fetcher(PLACES_URL, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'X-Goog-Api-Key': apiKey, 'X-Goog-FieldMask': fieldMask },
      body: JSON.stringify(body),
    });
  } catch { return { error: 'provider_unavailable' }; }
  if (response.status === 401 || response.status === 403) return { error: 'provider_authentication' };
  if (response.status === 429) return { error: 'provider_busy' };
  if (!response.ok) return { error: 'provider_unavailable' };
  try { return { payload: await response.json() }; } catch { return { error: 'provider_unavailable' }; }
}

export function distanceKm(a, b) {
  const rad = x => (x * Math.PI) / 180;
  const h = Math.sin(rad(b.latitude - a.latitude) / 2) ** 2
    + Math.cos(rad(a.latitude)) * Math.cos(rad(b.latitude)) * Math.sin(rad(b.longitude - a.longitude) / 2) ** 2;
  return 12742 * Math.asin(Math.sqrt(h));
}

/** One call to find the town (none for the whole country), then one page of 20 per 5-10 leads wanted (at most 3 pages). */
export const googleCallsFor = (count, radiusKm = 10, sector = '') => (radiusKm > 0 ? 1 : 0)
  + (LEAD_SECTORS[sector]?.queries ? 3 : count <= 5 ? 1 : count <= 10 ? 2 : 3);

/**
 * What Google is asked: the trade plus the place, e.g. "fire risk assessment in Walsall". Naming the place keeps niche
 * searches accurate. Extra words narrow the chosen trade ("commercial electricians"); they never replace it, or
 * "sole traders" would bring back accountants.
 */
export function googleQuery(brief, trade = LEAD_SECTORS[brief.sector].query) {
  const what = brief.sector === 'custom' ? brief.keywords : [brief.keywords, trade].filter(Boolean).join(' ');
  return `${what} in ${brief.radiusKm > 0 ? brief.area : COUNTRIES[brief.country]}`;
}

export async function searchGooglePlaces(brief, count, apiKey, fetcher = fetch) {
  let calls = 0;
  let at = null;
  if (brief.radiusKm > 0) {
    const centre = await placesCall({ textQuery: `${brief.area}, ${COUNTRIES[brief.country]}`, regionCode: brief.country, pageSize: 1 },
      'places.location', apiKey, fetcher);
    calls += 1;
    if (centre.error) throw new LeadSearchError(centre.error, calls);
    at = centre.payload?.places?.[0]?.location;
    if (!at || typeof at.latitude !== 'number' || typeof at.longitude !== 'number') throw new LeadSearchError('area_not_found', calls);
  }
  const group = LEAD_SECTORS[brief.sector].queries;
  // A group (e.g. Legionella sites) asks for a different kind of place on each page, starting at a new kind each day.
  const start = Math.floor(Date.now() / 86400000);
  const queryFor = page => (group ? googleQuery(brief, group[(start + page) % group.length]) : googleQuery(brief));
  const pages = googleCallsFor(count, brief.radiusKm, brief.sector) - calls;
  const leads = [];
  let pageToken;
  for (let page = 0; page < pages; page += 1) {
    const body = {
      textQuery: queryFor(page), regionCode: brief.country, pageSize: 20,
      // Where Google has a matching business type, only that type comes back (no accountants in an electricians search).
      ...(LEAD_SECTORS[brief.sector].googleType ? { includedType: LEAD_SECTORS[brief.sector].googleType, strictTypeFiltering: true } : {}),
      ...(at ? { locationBias: { circle: { center: at, radius: Math.min(50000, brief.radiusKm * 1000) } } } : {}),
      ...(pageToken ? { pageToken } : {}),
    };
    const result = await placesCall(body, `${PLACE_FIELDS},nextPageToken`, apiKey, fetcher);
    calls += 1;
    if (result.error) { if (leads.length) break; throw new LeadSearchError(result.error, calls); }
    leads.push(...tidyPlaces(result.payload?.places ?? [], brief, at));
    pageToken = group ? undefined : typeof result.payload?.nextPageToken === 'string' ? result.payload.nextPageToken : undefined;
    if (!pageToken && !group) break;
  }
  // The same place can come back for two kinds of site: keep it once.
  const seen = new Set();
  return { leads: leads.filter(l => !seen.has(l.sourceRef) && seen.add(l.sourceRef)), calls };
}

export function tidyPlaces(places, brief, centre) {
  const rows = [];
  for (const p of Array.isArray(places) ? places : []) {
    const id = text(p?.id, 280);
    const name = text(p?.displayName?.text, 160);
    if (!/^[A-Za-z0-9_-]{4,280}$/.test(id) || !name) continue;
    const status = p.businessStatus === 'OPERATIONAL' || !p.businessStatus ? 'active' : p.businessStatus === 'CLOSED_TEMPORARILY' ? 'temporarily_closed' : 'closed';
    const phone = text(p.internationalPhoneNumber || p.nationalPhoneNumber, 24);
    const website = text(p.websiteUri, 300);
    const maps = text(p.googleMapsUri, 500);
    rows.push({
      source: 'google_places', sourceRef: `gp:${id}`, companyNumber: '', companyName: name, companyStatus: status,
      address: text(p.formattedAddress, 300), postcode: '', country: brief.country,
      phone: /^\+?[0-9 ()-]{6,24}$/.test(phone) ? phone : '', website: /^https?:\/\//.test(website) ? website : '',
      rating: typeof p.rating === 'number' ? Math.round(p.rating * 10) / 10 : undefined,
      reviewCount: Number.isInteger(p.userRatingCount) ? p.userRatingCount : undefined,
      types: Array.isArray(p.types) ? p.types.filter(t => typeof t === 'string').slice(0, 6).map(t => t.replace(/_/g, ' ')) : [],
      distanceKm: p.location && centre ? Math.round(distanceKm(centre, p.location) * 10) / 10 : undefined,
      sicCodes: [], incorporatedOn: '',
      sourceUrl: maps.startsWith('https://') ? maps : `https://www.google.com/maps/place/?q=place_id:${id}`,
    });
  }
  return rows;
}

// Google's terms: only the place ID may be stored. These are the live fields shown on screen.
export function liveDetails(lead) {
  return { name: lead.companyName, phone: lead.phone || '', website: lead.website || '', address: lead.address || '',
    rating: lead.rating, reviewCount: lead.reviewCount, mapsUrl: lead.sourceUrl };
}

const DETAIL_FIELDS = ['id', 'displayName', 'formattedAddress', 'nationalPhoneNumber', 'internationalPhoneNumber', 'websiteUri',
  'rating', 'userRatingCount', 'businessStatus', 'googleMapsUri'].join(',');

/** Fresh Place Details for each place ID (one paid call each). Missing or failed ones are left out. */
export async function placeDetails(placeIds, apiKey, fetcher = fetch) {
  const out = {};
  let calls = 0;
  for (const id of placeIds) {
    if (!/^[A-Za-z0-9_-]{4,280}$/.test(id)) continue;
    let response;
    calls += 1;
    try {
      response = await fetcher(`https://places.googleapis.com/v1/places/${id}`, {
        method: 'GET', headers: { 'X-Goog-Api-Key': apiKey, 'X-Goog-FieldMask': DETAIL_FIELDS },
      });
    } catch { if (!Object.keys(out).length && calls === placeIds.length) throw new LeadSearchError('provider_unavailable', calls); continue; }
    if (response.status === 401 || response.status === 403) throw new LeadSearchError('provider_authentication', calls);
    if (response.status === 429) throw new LeadSearchError('provider_busy', calls);
    if (!response.ok) continue;
    let payload;
    try { payload = await response.json(); } catch { continue; }
    const [lead] = tidyPlaces([payload], { country: '' }, null);
    if (lead) out[id] = { ...liveDetails(lead), status: lead.companyStatus };
  }
  return { details: out, calls };
}

// ---------- Sample (made-up businesses for testing anywhere in the world) ----------
export function sampleLeads(brief) {
  const word = (brief.keywords || LEAD_SECTORS[brief.sector].label).split(' ')[0].replace(/^\w/, c => c.toUpperCase());
  const town = brief.area.split(',')[0].trim() || COUNTRIES[brief.country];
  const seed = [...(brief.sector + town + brief.country + brief.keywords)].reduce((h, c) => (h * 31 + c.charCodeAt(0)) | 0, 7);
  const names = [`${town} ${word} Co`, `Sample ${word} Services`, `Northgate ${word}`, `Example ${word} Group`, `Test ${word} & Sons`,
    `Bright ${word} Studio`, `${word} Experts ${town}`, `Prime ${word} Ltd`, `Corner ${word}`, `${town} ${word} Hub`, `Swift ${word}`, `Old Town ${word}`];
  return names.map((name, i) => {
    const ref = `S${Math.abs(seed % 100000)}${i}`;
    return {
      source: 'sample', sourceRef: `sample:${ref}`, companyNumber: '', companyName: name, companyStatus: i === 11 ? 'temporarily_closed' : 'active',
      address: `${i + 1} High Street, ${town}`, postcode: '', country: brief.country,
      phone: i % 3 === 2 ? '' : `+44 7700 900${String(100 + i).slice(-3)}`, website: i % 4 === 3 ? '' : `https://example.com/${ref.toLowerCase()}`,
      rating: i % 5 === 4 ? undefined : Math.round((3.2 + ((i * 7) % 18) / 10) * 10) / 10, reviewCount: (i * 37) % 210,
      types: [word.toLowerCase()], distanceKm: brief.radiusKm > 0 ? Math.round((((i * 13) % 40) / 40) * brief.radiusKm * 10) / 10 : undefined,
      sicCodes: [], incorporatedOn: i % 2 ? `20${10 + i}-03-01` : '',
      sourceUrl: `https://example.com/sample/${ref.toLowerCase()}`,
    };
  });
}

const MESSAGES = {
  off: 'Find leads is not switched on yet.',
  country_off: 'Search in this country is not switched on yet. The UK works now.',
  limit: 'You have used today’s searches. More tomorrow.',
  too_fast: 'Too many searches at once. Wait a minute and try again.',
  provider_cap: 'Search is paused for the rest of the month. Ask REV support.',
  allowance: 'You have used this month’s searches. More on the 1st, or ask REV support for more.',
  plan_town: 'Your plan covers one town, up to 25 km around it. Pick a town, or ask REV support about a bigger plan.',
  plan_town_used: 'Your plan covers one town a month, and you have already searched another. You can change it on the 1st.',
  plan_countries: 'You have reached the countries your plan covers this month. You can change them on the 1st.',
  area_not_found: 'We could not find that place. Check the town and country.',
  provider_busy: 'The search service is busy. Try again in a few minutes.',
  provider_authentication: 'Find leads is not set up correctly. Ask REV support.',
  provider_unavailable: 'The search service did not answer. Try again in a few minutes.',
};
const DB_CODES = { 'Search limit reached': 'limit', 'Too many searches': 'too_fast', 'Provider cap reached': 'provider_cap',
  'Monthly allowance reached': 'allowance', 'Plan covers one town': 'plan_town', 'Plan town used': 'plan_town_used', 'Plan countries used': 'plan_countries' };
export const DB_PASS_THROUGH = Object.keys(DB_CODES);

/** Which source serves this country, from the switched-on providers. */
export function pickSource(country, providers, keys) {
  const on = new Set(providers);
  if (on.has('google_places') && keys.google) return 'google_places';
  if (country === 'GB' && on.has('companies_house') && keys.companiesHouse) return 'companies_house';
  if (on.has('sample')) return 'sample';
  return on.size === 0 ? 'off' : 'country_off';
}

/**
 * POST { workspaceId, brief, count } to search, or { workspaceId, action: 'details', resultIds } for fresh
 * Google details (never stored). Caller must be an owner/admin with Lead Generation.
 * deps: allowedOrigins[], providers[], keys { google, companiesHouse }, fetcher, now,
 *       getUserId(auth), canManage(auth, workspaceId, userId), begin(input), save(input), fail(input),
 *       beginDetails(input), finishDetails(input)
 */
export async function handleLeadFinderSearch(request, deps) {
  if (request.headers.has('x-rev-autofind-secret')) return handleAutofind(request, deps);
  const origin = request.headers.get('origin');
  const allow = Boolean(origin) && Array.isArray(deps.allowedOrigins) && deps.allowedOrigins.includes(origin);
  const headers = {
    'Content-Type': 'application/json', 'Cache-Control': 'no-store', Vary: 'Origin',
    ...(allow ? { 'Access-Control-Allow-Origin': origin, 'Access-Control-Allow-Headers': 'authorization, apikey, x-client-info, content-type', 'Access-Control-Allow-Methods': 'POST, OPTIONS' } : {}),
  };
  const reply = (status, body) => new Response(JSON.stringify(body), { status, headers });
  const refuse = (code, status = 409) => reply(status, { code, error: MESSAGES[code] });
  if (!allow) return reply(403, { error: 'Origin not permitted.' });
  if (request.method === 'OPTIONS') return new Response(null, { status: 204, headers });
  if (request.method !== 'POST') return reply(405, { error: 'Method not allowed.' });
  const authorization = request.headers.get('authorization') ?? '';
  if (!/^Bearer \S+$/i.test(authorization)) return reply(401, { error: 'Authentication required.' });
  if (!/^application\/json(\s*;|$)/i.test(request.headers.get('content-type') ?? '')) return reply(415, { error: 'JSON required.' });
  let body;
  try {
    const raw = await request.text();
    if (raw.length > 4000) throw new Error();
    body = JSON.parse(raw);
  } catch { return reply(400, { error: 'Invalid search.' }); }
  if (body && typeof body === 'object' && body.action === 'details') return handleDetails(body, authorization, deps, reply, refuse);
  const brief = body && typeof body === 'object' && !Array.isArray(body) ? cleanBrief(body.brief) : null;
  if (!brief || Object.keys(body).sort().join(',') !== 'brief,count,workspaceId' || typeof body.workspaceId !== 'string'
      || !UUID.test(body.workspaceId) || !validCount(body.count)) {
    return reply(400, { error: 'Check your brief: type of business, country and town are needed.' });
  }
  const workspaceId = body.workspaceId.toLowerCase();
  let userId;
  try {
    userId = await deps.getUserId(authorization);
    if (typeof userId !== 'string' || !UUID.test(userId)) return reply(401, { error: 'Authentication required.' });
    if (!await deps.canManage(authorization, workspaceId, userId)) return reply(403, { error: 'Only owners and admins with Lead Generation can search.' });
  } catch { return reply(503, { error: 'Search could not be finished. Try again.' }); }
  const out = await runSearch(workspaceId, userId, brief, body.count, deps);
  return reply(out.status, out.body);
}

/** One search: reserve (limits and caps), call the provider, score, save. Used by hand and by auto-find. */
export async function runSearch(workspaceId, userId, brief, count, deps) {
  const refuse = (code, status = 409) => ({ status, code, body: { code, error: MESSAGES[code] } });
  let searchId = null;
  let calls = 0;
  try {
    const source = pickSource(brief.country, deps.providers ?? [], deps.keys ?? {});
    if (source === 'off' || source === 'country_off') return refuse(source);
    const maxCalls = source === 'google_places' ? googleCallsFor(count, brief.radiusKm, brief.sector) : source === 'companies_house' ? 1 : 0;
    try {
      searchId = await deps.begin({ target_workspace_id: workspaceId, initiating_user_id: userId, target_source: source,
        target_brief: brief, wanted: count, max_calls: maxCalls });
    } catch (error) {
      const code = DB_CODES[error?.message];
      if (code) return refuse(code, code.startsWith('plan_') ? 403 : 429);
      throw error;
    }
    const raw = source === 'google_places' ? await searchGooglePlaces(brief, count, deps.keys.google, deps.fetcher)
      : source === 'companies_house' ? await searchCompaniesHouse(brief, deps.keys.companiesHouse, deps.fetcher)
      : { leads: sampleLeads(brief), calls: 0 };
    calls = raw.calls;
    // eslint-disable-next-line no-unused-vars
    const leads = applyBrief(raw.leads, brief, deps.now ?? Date.now()).map(({ types, distanceKm: _d, source: _s, ...lead }) => lead);
    const saved = await deps.save({ target_search_id: searchId, initiating_user_id: userId, results: leads.slice(0, 60), calls_used: calls });
    if (!saved || saved.workspaceId !== workspaceId || !Number.isInteger(saved.added)) throw new Error('Invalid result');
    // Google details go back to the screen only; the database keeps the place ID.
    const live = source === 'google_places' ? Object.fromEntries(leads.map(l => [l.sourceRef, liveDetails(l)])) : undefined;
    return { status: 200, code: 'done', added: saved.added, body: { source, wanted: count, checked: raw.leads.length, matched: leads.length,
      added: saved.added, held: saved.held, ...(live ? { live } : {}) } };
  } catch (error) {
    if (error instanceof LeadSearchError) calls = Math.max(calls, error.calls);
    const code = error instanceof LeadSearchError ? error.code : 'unexpected';
    if (searchId !== null) {
      try { await deps.fail({ target_search_id: searchId, initiating_user_id: userId, code, calls_used: calls }); } catch { /* best effort */ }
    }
    if (MESSAGES[code]) return refuse(code, code === 'area_not_found' ? 400 : 502);
    return { status: 503, code: 'unexpected', body: { error: 'Search could not be finished. Try again.' } };
  }
}

/**
 * Weekly auto-find, called by the scheduler: POST { action: 'autofind' } with header
 * x-rev-autofind-secret. Claims the businesses due today and runs each saved brief once.
 * deps: autofindSecret (from function settings) and/or checkAutofindSecret(given) (the database vault),
 *       claimAutofind(), finishAutofind(input) plus the search deps.
 */
export async function handleAutofind(request, deps) {
  const json = (status, body) => new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json', 'Cache-Control': 'no-store' } });
  if (request.method !== 'POST') return json(405, { error: 'Method not allowed.' });
  const secret = typeof deps.autofindSecret === 'string' ? deps.autofindSecret : '';
  const given = request.headers.get('x-rev-autofind-secret') ?? '';
  if (given.length < 32 || given.length > 200) return json(401, { error: 'Not allowed.' });
  let allowed = secret.length >= 32 && sameText(given, secret);
  if (!allowed && typeof deps.checkAutofindSecret === 'function') {
    try { allowed = (await deps.checkAutofindSecret(given)) === true; } catch { allowed = false; }
  }
  if (!allowed) return json(401, { error: 'Not allowed.' });
  let due;
  try { due = await deps.claimAutofind(); } catch { return json(503, { error: 'Could not load auto-finds.' }); }
  const results = [];
  for (const job of Array.isArray(due) ? due : []) {
    const brief = cleanBrief(job?.brief);
    const ok = brief && typeof job.workspaceId === 'string' && UUID.test(job.workspaceId) && typeof job.userId === 'string' && UUID.test(job.userId) && [5, 10, 20].includes(job.count);
    const out = ok ? await runWeekly(job, brief, deps) : { code: 'invalid_brief', added: 0 };
    try { await deps.finishAutofind({ target_workspace_id: job.workspaceId, run_status: out.code, added: out.added ?? 0 }); } catch { /* logged in searches */ }
    results.push({ code: out.code, added: out.added ?? 0 });
  }
  return json(200, { ran: results.length, added: results.reduce((n, r) => n + r.added, 0) });
}

/** One weekly run: the brief's country plus any extra ones (whole-country briefs only), sharing the count. */
async function runWeekly(job, brief, deps) {
  const extras = brief.radiusKm === 0 && Array.isArray(job.extraCountries) ? job.extraCountries.filter(c => typeof c === 'string' && Object.hasOwn(COUNTRIES, c)) : [];
  const countries = [...new Set([brief.country, ...extras])].slice(0, 5);
  const outs = [];
  for (const [i, country] of countries.entries()) {
    const share = Math.floor(job.count / countries.length) + (i < job.count % countries.length ? 1 : 0);
    outs.push(await runSearch(job.workspaceId.toLowerCase(), job.userId, { ...brief, country }, share, deps));
  }
  // Finished if any country worked; otherwise say why the first one failed.
  return { code: (outs.find(o => o.code === 'done') ?? outs[0]).code, added: outs.reduce((n, o) => n + (o.added ?? 0), 0) };
}

function sameText(a, b) {
  if (a.length !== b.length) return false;
  let diff = 0;
  for (let i = 0; i < a.length; i += 1) diff |= a.charCodeAt(i) ^ b.charCodeAt(i);
  return diff === 0;
}

async function handleDetails(body, authorization, deps, reply, refuse) {
  const ids = body.resultIds;
  if (Object.keys(body).sort().join(',') !== 'action,resultIds,workspaceId' || typeof body.workspaceId !== 'string' || !UUID.test(body.workspaceId)
      || !Array.isArray(ids) || ids.length < 1 || ids.length > 10 || !ids.every(id => typeof id === 'string' && UUID.test(id))) {
    return reply(400, { error: 'Invalid request.' });
  }
  const workspaceId = body.workspaceId.toLowerCase();
  let userId = null;
  let searchId = null;
  let calls = 0;
  try {
    userId = await deps.getUserId(authorization);
    if (typeof userId !== 'string' || !UUID.test(userId)) return reply(401, { error: 'Authentication required.' });
    if (!await deps.canManage(authorization, workspaceId, userId)) return reply(403, { error: 'Only owners and admins with Lead Generation can search.' });
    if (!(deps.providers ?? []).includes('google_places') || !deps.keys?.google) return refuse('off');
    let started;
    try {
      started = await deps.beginDetails({ target_workspace_id: workspaceId, initiating_user_id: userId, result_ids: [...new Set(ids.map(i => i.toLowerCase()))] });
    } catch (error) {
      const code = DB_CODES[error?.message];
      if (code) return refuse(code, 429);
      throw error;
    }
    searchId = started?.searchId;
    const places = Array.isArray(started?.places) ? started.places : [];
    const found = await placeDetails(places.map(p => p.placeId), deps.keys.google, deps.fetcher);
    calls = found.calls;
    await deps.finishDetails({ target_search_id: searchId, initiating_user_id: userId, calls_used: calls });
    const details = {};
    for (const p of places) if (found.details[p.placeId]) details[p.resultId] = found.details[p.placeId];
    return reply(200, { details });
  } catch (error) {
    if (error instanceof LeadSearchError) calls = Math.max(calls, error.calls);
    const code = error instanceof LeadSearchError ? error.code : 'unexpected';
    if (searchId != null) {
      try { await deps.fail({ target_search_id: searchId, initiating_user_id: userId, code, calls_used: calls }); } catch { /* best effort */ }
    }
    if (MESSAGES[code]) return refuse(code, 502);
    return reply(503, { error: 'Details could not be loaded. Try again.' });
  }
}
