// Is this really an active limited company? Asks Companies House (free) and matches the answer to the website.
const API = 'https://api.company-information.service.gov.uk';
const CORPORATE = /^(ltd|plc|llp|private-|community-interest-company)/;
const NUMBER = /^(?:\d{8}|(?:SC|NI|OC|SO|NC)\d{6})$/;
export class CompaniesHouseDown extends Error {}

/** The name without Ltd, punctuation and spacing, so "Smith & Sons Ltd." equals "Smith and Sons Limited". */
export const nameKey = s => String(s ?? '').toLowerCase().replace(/&amp;|&|\+/g, ' and ').replace(/['’.]/g, '').replace(/[^a-z0-9 ]/g, ' ').replace(/\s+/g, ' ').trim()
  .replace(/^the /, '').replace(/( (ltd|limited|plc|llp|uk|cic))+$/, '').replace(/ /g, '');
const plain = s => String(s ?? '').toLowerCase().replace(/&/g, ' and ').replace(/['’.]/g, '').replace(/[^a-z0-9]+/g, ' ').trim();

/** Company numbers the website itself states, such as "Company No. 01234567". */
export function numbersOnSite(text) {
  const out = new Set();
  for (const m of text.matchAll(/(?:compan(?:y|ies)|registered|registration|\breg\b)[^0-9]{0,60}?\b((?:SC|NI|OC|SO|NC)\s?\d{6}|\d{7,8})\b/gi)) {
    if (/vat|charity|phone|tel|ico\b|data protection|gas safe|fca|cqc/i.test(text.slice(Math.max(0, m.index - 12), m.index) + m[0])) continue;
    const n = m[1].replace(/\s/g, '').toUpperCase(); out.add(/^\d{7}$/.test(n) ? `0${n}` : n);
  }
  return [...out].slice(0, 3);
}

async function ask(path, key, fetcher) {
  let res;
  try { res = await fetcher(API + path, { headers: { Authorization: `Basic ${btoa(`${key}:`)}`, Accept: 'application/json' }, signal: AbortSignal.timeout(8000) }); } catch { throw new CompaniesHouseDown('unreachable'); }
  if (res.status === 404) return null;
  if (!res.ok) throw new CompaniesHouseDown(String(res.status));
  return await res.json();
}

/** { ok, number, name } or { ok: false, reason }. Any doubt goes to a person. */
export async function checkCompany({ business, companyNumber, siteText }, key, fetcher = fetch) {
  const site = plain(siteText), wanted = nameKey(business), stated = numbersOnSite(siteText);
  const numbers = [...new Set([String(companyNumber ?? '').toUpperCase(), ...stated])].filter(n => NUMBER.test(n));
  let closed = false;
  for (const n of numbers) {
    const c = await ask(`/company/${n}`, key, fetcher);
    if (!c?.company_name) continue;
    // A number someone else gave us must carry their name; a number on their own site must come with that company's name.
    const theirs = nameKey(c.company_name) === wanted || (stated.includes(n) && site.includes(plain(c.company_name).replace(/ (ltd|limited|plc|llp)$/, '')));
    if (!theirs) continue;
    if (c.company_status !== 'active' || c.has_insolvency_history === true) { closed = true; continue; }
    if (CORPORATE.test(c.type ?? '')) return { ok: true, number: n, name: c.company_name };
  }
  if (closed) return { ok: false, reason: 'company_closed' };
  if (wanted.length < 5) return { ok: false, reason: 'no_company' };
  const r = await ask(`/search/companies?q=${encodeURIComponent(business)}&items_per_page=20`, key, fetcher);
  const same = (r?.items ?? []).filter(c => nameKey(c.title) === wanted);
  const live = same.filter(c => c.company_status === 'active' && CORPORATE.test(c.company_type ?? ''));
  if (!live.length && same.length) return { ok: false, reason: 'company_closed' };
  // Same name isn't enough: the site must also show its full "Ltd" name or its registered postcode.
  const sure = live.filter(c => { const pc = plain(c.address?.postal_code); return new RegExp(`\\b${plain(c.title).replace(/ (ltd|limited)$/, '')} (ltd|limited)\\b`).test(site) || (pc && site.replace(/ /g, '').includes(pc.replace(/ /g, ''))); });
  if (sure.length === 1 && NUMBER.test(sure[0].company_number)) return { ok: true, number: sure[0].company_number, name: sure[0].title };
  return { ok: false, reason: 'no_company' };
}
