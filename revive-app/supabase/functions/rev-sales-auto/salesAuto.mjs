// One run: take the next few leads, check each company and website, write the email, hand it back.
// The database decides whether it waits for approval, is held for a person or only shown (practice).
import { checkCompany, CompaniesHouseDown } from './companyCheck.mjs';
import { checkSite } from './siteCheck.mjs';
import { personalPieces } from './aiEmail.mjs';

const GENERIC = /^(info|hello|contact|contactus|enquir(y|ies)|office|admin|sales|bookings?|reception|mail|team|service|workshop|garage|manager|smile|appointments)$/i;

// What we could do about it. Only for faults where the help is a service REV WEB already sells.
const HELP = { book_dead: 'booking', no_booking: 'booking' };
const OFFER = { booking: 'We can set up online booking, so customers can pick a time when you are busy or closed, and you get a message for each one. I can show you a working example.' };

/** Normal sentences in short paragraphs, with no forced line breaks: the email app wraps them to fit the screen. */
export function writeEmail(finding, closing, opener = null) {
  return { subject: finding.subject, body: `Hello,\n\n${opener ? `${opener}\n\n` : ''}I was looking at your website and noticed something.\n\n${[...finding.lines, OFFER[HELP[finding.kind]]].filter(Boolean).join(' ')}\n\n${closing.trim()}` };
}

/** The address must belong to the business: on its own domain as a shared box, or printed on its own site. */
export function pickEmail(email, site) {
  const usable = e => { const [box, domain = ''] = e.split('@'); return site.emails.includes(e) || (GENERIC.test(box) && (domain === site.host || site.host.endsWith(`.${domain}`))); };
  if (email) return usable(email) ? email : null;
  return site.emails.find(e => { const [box, domain] = e.split('@'); return GENERIC.test(box) && domain === site.host; }) ?? null;
}

export async function checkLead(lead, deps) {
  if (lead.notCompany) return { reason: 'no_company' };
  if (!lead.website) return { reason: 'no_website' };
  const site = await checkSite(lead.website, deps.fetcher, deps.unread);
  if (!site) return { reason: 'site_down' };
  const facts = { websiteStatus: site.finding ? 'needs_work' : 'works' };
  // Always asked, even when the lead came in marked as a company: an imported list isn't proof.
  const company = await checkCompany({ business: lead.business, companyNumber: lead.companyNumber, siteText: site.text }, deps.companiesHouseKey, deps.fetcher);
  if (!company.ok) return { ...facts, reason: company.reason };
  Object.assign(facts, { companyOk: 'true', companyNumber: company.number });
  const email = pickEmail(lead.email, site);
  if (!email) return { ...facts, reason: lead.email ? 'email_unsure' : 'no_email' };
  facts.email = email;
  if (!site.finding) return { ...facts, reason: 'no_finding' };
  const pieces = await personalPieces({ business: lead.business, fault: site.finding.lines.join(' '), siteText: site.text }, { apiKey: deps.openAiKey, fetcher: deps.fetcher, neverSay: await deps.neverSay?.(lead.workspaceId) });
  const { subject, body } = writeEmail(site.finding, lead.closing, pieces?.opener);
  if (/[[\]{}]/.test(subject + body)) return { ...facts, reason: 'check_failed' };
  return { ...facts, subject, body, observation: site.finding.lines.join(' ').slice(0, 500), finding: site.finding.kind, evidence: { ...site.finding.evidence, company: company.name, ...(pieces ? { followUp: pieces.followUp } : {}) } };
}

// One at a time, every 5 minutes: a very large website that runs out of computing time can't take others down with it.
export async function runSalesAuto(deps, limit = 1) {
  const result = { checked: 0, awaiting: 0, practice: 0, needsYou: 0, failed: 0 }, unread = [];
  const leads = await deps.claim(limit);
  if (!Array.isArray(leads)) throw new Error('Invalid leads');
  await Promise.all(leads.map(async lead => {
    let answer;
    try { answer = await checkLead(lead, { ...deps, unread: status => unread.push(status) }); } catch (e) { result.failed += 1; answer = { reason: e instanceof CompaniesHouseDown ? 'companies_house_down' : 'check_failed' }; }
    const said = await deps.finish(lead.workspaceId, lead.opportunityId, answer);
    result.checked += 1; if (said === 'awaiting') result.awaiting += 1; else if (said === 'practice') result.practice += 1; else if (said === 'needs_you') result.needsYou += 1;
  }));
  // The website's own answers (403 = it blocks checkers, 0 = no answer), so a refusal can be explained. No names.
  return unread.length ? { ...result, unread } : result;
}
