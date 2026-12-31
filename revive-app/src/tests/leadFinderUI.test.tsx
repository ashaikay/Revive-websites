// @vitest-environment jsdom
import '@testing-library/jest-dom/vitest';
import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const ws = '11111111-1111-4111-8111-111111111111';
const id1 = '33333333-3333-4333-8333-333333333333', id2 = '44444444-4444-4444-8444-444444444444';
const mocks = vi.hoisted(() => ({ rows: [] as Record<string, unknown>[], briefs: [] as Record<string, unknown>[], auto: [] as Record<string, unknown>[], seqs: [] as Record<string, unknown>[], enrols: [] as Record<string, unknown>[], invoke: vi.fn(), rpc: vi.fn() }));
vi.mock('@/data/supabaseClient', () => ({ supabaseClient: {
  from: (table: string) => {
    const chain: Record<string, unknown> = { select: () => chain, eq: () => chain, order: () => chain, limit: () => chain, range: async () => ({ data: table === 'lead_briefs' ? mocks.briefs : table === 'lead_autofind' ? mocks.auto : mocks.rows, error: null }) };
    if (table.startsWith('email_')) chain.then = (ok: (v: unknown) => void) => ok({ data: table === 'email_sequences' ? mocks.seqs : mocks.enrols, error: null });
    return chain;
  },
  functions: { invoke: mocks.invoke },
  rpc: mocks.rpc,
} }));
import { LeadFinder } from '@/components/LeadFinder';

const row = (id: string, name: string, status: string, hold: string | null = null, source = 'sample') => ({
  id, source, source_ref: `${source === 'google_places' ? 'gp' : 'sample'}:${id.slice(0, 8)}`, company_name: name, company_status: 'active', address: '1 High St, York', postcode: null, country: 'GB',
  phone: '+44 113 496 0000', website: 'https://roofs.example', rating: 4.6, review_count: 80,
  source_url: 'https://example.com/sample/x', sector: 'roofing', search_location: 'York, GB', quality_score: 85,
  quality_reasons: ['Phone listed', 'Has a website', 'No website'], checked_at: '2026-12-19T05:00:00Z',
  status, hold_reason: hold, found_at: '2026-12-19T05:00:00Z',
});
const savedBrief = { buyer: 'business', sector: 'roofing', keywords: '', country: 'US', area: 'Austin', radiusKm: 10, mustHave: ['phone'], exclude: '', minScore: 40 };
const allowance = (left: number) => ({ data: { used: 100 - left, limit: 100, left, searchesToday: 1, searchLimit: 30 }, error: null });
const opp = '55555555-5555-4555-8555-555555555555';
const lead = { opportunityId: opp, title: 'Sam - new lead', stage: 'new', source: 'website_enquiry', createdAt: '2026-12-19T05:00:00Z',
  nextActionAt: '2026-12-01T09:00:00Z', name: 'Sam Example', company: null, email: 'sam@example.invalid', phone: '0113 496 0000', sourceUrl: null, kind: 'person' };
const won = { ...lead, opportunityId: '66666666-6666-4666-8666-666666666666', name: 'Won Customer Ltd', company: 'Won Customer Ltd', kind: 'business', stage: 'won', wonAt: '2026-12-18T10:00:00Z', nextActionAt: null };
let rpcAnswers: Record<string, (a?: unknown) => unknown> = {};
const openFind = async () => { const view = render(<LeadFinder workspaceId={ws} area="growth" />); fireEvent.click(screen.getByRole('tab', { name: /^FIND LEADS( \(\d+\))?$/ })); return view; };

describe('Leads', () => {
  beforeEach(() => {
    mocks.rows = [row(id1, 'Fresh Roofs Ltd', 'new'), row(id2, 'Slate People Ltd', 'held', 'opted_out')];
    mocks.briefs = [{ brief: savedBrief }];
    rpcAnswers = {
      save_rev_lead_brief: () => ({ data: { saved: true }, error: null }),
      list_rev_lead_activity: () => ({ data: [{ id: 3, at: '2026-12-19T05:10:00Z', by: 'mike@example.invalid', source: 'sample', wanted: 10, found: 12, added: 8, status: 'done', error: null, what: 'Roofers · Austin · US' },
        { id: 2, at: '2026-12-19T05:00:00Z', by: 'mike@example.invalid', source: 'google_places', wanted: 5, found: 0, added: 0, status: 'failed', error: 'provider_busy', what: 'Roofers · Austin · US' }], error: null }),
      get_rev_lead_finder_allowance: () => allowance(99),
      list_rev_leads: (args?: unknown) => ({ data: (args as { which?: string } | undefined)?.which === 'won' ? [won] : [lead], error: null }),
      log_rev_lead_outcome: () => ({ data: { stage: 'contacted', nextActionAt: '2026-12-21T09:00:00Z' }, error: null }),
      set_rev_lead_autofind: () => ({ data: { enabled: true }, error: null }),
      set_rev_lead_company: () => ({ data: { isCompany: true }, error: null }),
      decide_rev_lead_finder_result: () => ({ data: { status: 'kept' }, error: null }),
      add_rev_lead: () => ({ data: { status: 'added' }, error: null }),
      set_rev_lead_stage: () => ({ data: { stage: 'contacted' }, error: null }),
    };
    mocks.rpc.mockImplementation(async (name: string, args?: Record<string, unknown>) => (rpcAnswers[name] as (a?: unknown) => unknown)(args));
  });
  afterEach(() => { cleanup(); vi.clearAllMocks(); });

  it('your leads: call and email links, overdue follow-up, source and kind', async () => {
    render(<LeadFinder workspaceId={ws} area="customers" />);
    await screen.findByText('Sam Example');
    expect(screen.getByRole('link', { name: '0113 496 0000' })).toHaveAttribute('href', 'tel:01134960000');
    expect(screen.getByRole('link', { name: 'sam@example.invalid' })).toHaveAttribute('href', 'mailto:sam@example.invalid');
    expect(screen.getByText('Website')).toBeInTheDocument();
    expect(screen.getByText('Person')).toBeInTheDocument();
    expect(screen.getByText(/1 to call today/)).toBeInTheDocument();
    expect(screen.getByRole('heading', { name: 'Call today (1)' })).toBeInTheDocument();
    expect(screen.getByText(/Overdue since/)).toBeInTheDocument();
    fireEvent.change(screen.getByLabelText('Stage'), { target: { value: 'contacted' } });
    await screen.findByText('Moved to Contacted.');
    expect(mocks.rpc).toHaveBeenCalledWith('set_rev_lead_stage', { target_workspace_id: ws, target_opportunity_id: opp, new_stage: 'contacted', next_step_on: null });
  });

  it('customers: the simple pipeline and the search narrow the list', async () => {
    const other = { ...lead, opportunityId: id2, name: 'Pat Meeting', email: 'pat@example.invalid', stage: 'appointment', nextActionAt: null };
    rpcAnswers.list_rev_leads = args => ({ data: (args as { which?: string } | undefined)?.which === 'won' ? [won] : [lead, other], error: null });
    render(<LeadFinder workspaceId={ws} area="customers" />);
    await screen.findByText('Sam Example');
    fireEvent.click(screen.getByRole('button', { name: 'Meeting 1' }));
    expect(screen.queryByText('Sam Example')).toBeNull(); expect(screen.getByText('Pat Meeting')).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: 'Meeting 1' }));
    fireEvent.change(screen.getByLabelText('Search your leads'), { target: { value: 'sam@' } });
    expect(screen.getByText('Sam Example')).toBeInTheDocument(); expect(screen.queryByText('Pat Meeting')).toBeNull();
    fireEvent.change(screen.getByLabelText('Search your leads'), { target: { value: 'zzz' } });
    expect(screen.getByText('No leads match.')).toBeInTheDocument();
  });

  it('find: saved brief in one line; each lead shows score, reasons, source and date checked', async () => {
    await openFind();
    await screen.findByText('Fresh Roofs Ltd');
    expect(screen.getByText(/Roofers · Austin, United States · within 10 km · must have phone number · score 40\+/)).toBeInTheDocument();
    expect(screen.getAllByLabelText('Quality score 85 out of 100')).toHaveLength(2);
    expect(screen.getAllByText('✓ Phone listed')).toHaveLength(2);
    expect(screen.getAllByText('– No website')).toHaveLength(2);
    expect(screen.getAllByText('Checked 19 Dec')).toHaveLength(2);
    expect(screen.getAllByText('Sample').length).toBeGreaterThan(0);
    expect(screen.getByRole('progressbar', { name: 'Leads this month' })).toHaveAttribute('aria-valuenow', '1');
    expect(screen.getByText('Asked not to be contacted')).toBeInTheDocument();
    expect(screen.getAllByRole('button', { name: 'KEEP' })).toHaveLength(1);
  });

  it('find: new business writes a brief first; worldwide countries; people buyers get the privacy note', async () => {
    mocks.briefs = [];
    await openFind();
    expect(await screen.findByRole('form', { name: 'Lead brief' })).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'SAVE BRIEF' })).toBeDisabled();
    fireEvent.click(screen.getByLabelText('People'));
    expect(screen.getByText(/Private people can’t be searched for/)).toBeInTheDocument();
    fireEvent.click(screen.getByLabelText('Both'));
    fireEvent.change(screen.getByLabelText('Businesses to find'), { target: { value: 'custom' } });
    fireEvent.change(screen.getByLabelText(/What business/), { target: { value: 'interior design' } });
    fireEvent.change(screen.getByLabelText('Country'), { target: { value: 'AE' } });
    fireEvent.change(screen.getByLabelText('Town or city'), { target: { value: 'Dubai' } });
    fireEvent.change(screen.getByLabelText('Search area'), { target: { value: '25' } });
    fireEvent.click(screen.getByLabelText('Website'));
    fireEvent.change(screen.getByLabelText('Only show quality score of at least'), { target: { value: '60' } });
    fireEvent.click(screen.getByRole('button', { name: 'SAVE BRIEF' }));
    await screen.findByText('Brief saved.');
    expect(mocks.rpc).toHaveBeenCalledWith('save_rev_lead_brief', { target_workspace_id: ws, new_brief: {
      buyer: 'both', sector: 'custom', keywords: 'interior design', country: 'AE', area: 'Dubai', radiusKm: 25, mustHave: ['phone', 'website'], exclude: '', minScore: 60 } });
    expect(screen.getByText(/interior design · Dubai, United Arab Emirates · within 25 km/)).toBeInTheDocument();
  });

  it('find: the slider picks how many (1 to 20) and sends the saved brief once', async () => {
    mocks.invoke.mockResolvedValue({ data: { source: 'sample', wanted: 20, checked: 12, matched: 9, added: 8, held: 1 }, error: null });
    await openFind();
    fireEvent.change(await screen.findByLabelText('How many leads to find'), { target: { value: '20' } });
    fireEvent.click(screen.getByRole('button', { name: 'FIND 20 LEADS' }));
    await screen.findByText('Found 8 new leads of the 20 you asked for. Of 12 checked, 3 did not meet your must-haves or minimum score, 1 already yours, opted out or closed. To see more, untick some must-haves, lower the minimum score or widen the area.');
    expect(mocks.invoke).toHaveBeenCalledTimes(1);
    expect(mocks.invoke.mock.calls[0][0]).toBe('rev-lead-finder-search');
    expect(mocks.invoke.mock.calls[0][1].body).toEqual({ workspaceId: ws, brief: savedBrief, count: 20 });
  });

  it('find: fewer than asked offers a wider search; whole country needs no town', async () => {
    mocks.invoke.mockResolvedValue({ data: { source: 'google_places', wanted: 10, checked: 3, matched: 3, added: 3, held: 0 }, error: null });
    await openFind();
    fireEvent.click(await screen.findByRole('button', { name: 'FIND 10 LEADS' }));
    fireEvent.click(await screen.findByRole('button', { name: 'WIDEN TO 25 KM AND SEARCH' }));
    await waitFor(() => expect(mocks.invoke).toHaveBeenCalledTimes(2));
    expect(mocks.invoke.mock.calls[1][1].body.brief.radiusKm).toBe(25);
    fireEvent.click(screen.getByRole('button', { name: 'Edit' }));
    fireEvent.change(screen.getByLabelText('Search area'), { target: { value: '0' } });
    expect(screen.queryByLabelText('Town or city')).toBeNull();
    fireEvent.click(screen.getByRole('button', { name: 'SAVE BRIEF' }));
    await screen.findByText(/anywhere in United States/);
  });

  it('find: several countries are each searched as a whole country, leads shared between them', async () => {
    localStorage.clear();
    mocks.invoke.mockResolvedValue({ data: { source: 'google_places', wanted: 4, checked: 6, matched: 4, added: 4, held: 0 }, error: null });
    await openFind();
    fireEvent.click(await screen.findByRole('button', { name: 'Edit' }));
    fireEvent.change(screen.getByLabelText('Add another country'), { target: { value: 'IE' } });
    fireEvent.change(screen.getByLabelText('Add another country'), { target: { value: 'AE' } });
    expect(screen.queryByLabelText('Town or city')).toBeNull();
    expect(screen.queryByLabelText('Search area')).toBeNull();
    fireEvent.click(screen.getByRole('button', { name: 'SAVE BRIEF' }));
    await screen.findByText(/anywhere in United States, Ireland, United Arab Emirates/);
    fireEvent.click(screen.getByRole('button', { name: 'FIND 10 LEADS' }));
    await screen.findByText(/Found 12 new leads/);
    expect(mocks.invoke).toHaveBeenCalledTimes(3);
    expect(mocks.invoke.mock.calls.map(c => [c[1].body.brief.country, c[1].body.count, c[1].body.brief.radiusKm])).toEqual([['US', 4, 0], ['IE', 3, 0], ['AE', 3, 0]]);
    expect(screen.queryByRole('button', { name: /WIDEN/ })).toBeNull();
    fireEvent.click(screen.getByRole('button', { name: 'Edit' }));
    fireEvent.click(screen.getByRole('button', { name: 'Remove Ireland' }));
    fireEvent.click(screen.getByRole('button', { name: 'Remove United Arab Emirates' }));
    expect(screen.getByLabelText('Search area')).toBeInTheDocument();
    localStorage.clear();
  });

  it('find: a locked or switched-off search shows the plain reason', async () => {
    mocks.invoke.mockResolvedValue({ data: null, error: { context: new Response(JSON.stringify({ code: 'country_off', error: 'Search in this country is not switched on yet. The UK works now.' }), { status: 409 }) } });
    await openFind();
    fireEvent.click(await screen.findByRole('button', { name: /^FIND \d+ LEADS?$/ }));
    await screen.findByText('Search in this country is not switched on yet. The UK works now.');
  });

  it('find: keep adds to leads; when the month is used up, Find and Keep lock', async () => {
    await openFind();
    fireEvent.click(await screen.findByRole('button', { name: 'KEEP' }));
    await screen.findByText('Fresh Roofs Ltd added to your leads.');
    expect(mocks.rpc).toHaveBeenCalledWith('decide_rev_lead_finder_result', { target_workspace_id: ws, target_result_id: id1, decision: 'keep', lead_details: null });
    rpcAnswers.get_rev_lead_finder_allowance = () => allowance(0);
    rpcAnswers.decide_rev_lead_finder_result = () => ({ data: null, error: { message: 'Monthly limit reached' } });
    fireEvent.click(screen.getByRole('button', { name: 'KEEP' }));
    await screen.findByText('You have used this month’s leads. More on the 1st, or ask us about a bigger plan.');
    await screen.findByText(/All 100 leads used/);
    expect(screen.getByRole('button', { name: /^FIND \d+ LEADS?$/ })).toBeDisabled();
    expect(screen.getByRole('button', { name: 'KEEP' })).toBeDisabled();
  });

  it('find: activity shows who searched, what and the outcome, failures included', async () => {
    await openFind();
    fireEvent.click(await screen.findByRole('tab', { name: 'Activity' }));
    await screen.findByText('10 asked · 8 added');
    expect(screen.getByText('Failed (service busy)')).toBeInTheDocument();
    expect(screen.getAllByText(/mike@example.invalid/)).toHaveLength(2);
  });

  it('find: skipped companies can be brought back', async () => {
    mocks.rows = [row(id2, 'Old Lead Ltd', 'skipped')];
    await openFind();
    fireEvent.click(await screen.findByRole('tab', { name: 'Skipped (1)' }));
    fireEvent.click(screen.getByRole('button', { name: 'BRING BACK' }));
    await waitFor(() => expect(mocks.rpc).toHaveBeenCalledWith('decide_rev_lead_finder_result', { target_workspace_id: ws, target_result_id: id2, decision: 'restore', lead_details: null }));
  });

  it('google: only the place ID is stored; details are shown live, and Keep asks you to type them', async () => {
    const g = { ...row(id1, 'x', 'new', null, 'google_places'), company_name: null, phone: null, website: null, rating: null, review_count: null, address: null,
      source_url: 'https://www.google.com/maps/place/?q=place_id:ChIJ1' };
    mocks.rows = [g];
    const { rerender } = await openFind();
    await screen.findByText('Name hidden until you press Show details');
    expect(screen.queryByText('+44 113 496 0000')).not.toBeInTheDocument();
    mocks.invoke.mockResolvedValue({ data: { details: { [id1]: { name: 'Live Roofs', phone: '+1 512 555 0100', website: 'https://live.example', address: '9 Elm St', rating: 4.7, reviewCount: 12, mapsUrl: 'https://maps.google.com/?cid=1' } } }, error: null });
    fireEvent.click(screen.getByRole('button', { name: 'Show details' }));
    await screen.findByText('Live Roofs');
    expect(mocks.invoke.mock.calls.at(-1)?.[1].body).toEqual({ workspaceId: ws, action: 'details', resultIds: [id1] });
    expect(screen.getByText('+1 512 555 0100')).toBeInTheDocument();
    // Going to Customers and back keeps the details for this visit (memory only), so names don't vanish.
    rerender(<LeadFinder workspaceId={ws} area="customers" />);
    expect(screen.queryByText('Live Roofs')).toBeNull();
    rerender(<LeadFinder workspaceId={ws} area="growth" />);
    await screen.findByText('Live Roofs');
    fireEvent.click(screen.getByRole('button', { name: 'KEEP' }));
    const name = screen.getByLabelText('Business name') as HTMLInputElement;
    expect(name.value).toBe('');
    expect(screen.getByRole('button', { name: 'ADD TO LEADS' })).toBeDisabled();
    fireEvent.change(name, { target: { value: 'Live Roofs' } });
    fireEvent.change(screen.getByLabelText('Phone (optional)'), { target: { value: '+1 512 555 0100' } });
    fireEvent.click(screen.getByRole('button', { name: 'ADD TO LEADS' }));
    await screen.findByText('Live Roofs added to your leads.');
    expect(mocks.rpc).toHaveBeenCalledWith('decide_rev_lead_finder_result', { target_workspace_id: ws, target_result_id: id1, decision: 'keep',
      lead_details: { name: 'Live Roofs', phone: '+1 512 555 0100', email: '', note: '' } });
  });

  it('google: one button shows details for every hidden result', async () => {
    const g = (id: string, n: number) => ({ ...row(id, 'x', 'new', null, 'google_places'), company_name: null, phone: null, website: null, rating: null, review_count: null, address: null,
      source_ref: `gp:${n}`, source_url: 'https://www.google.com/maps/place/?q=place_id:ChIJ' + n });
    mocks.rows = [g(id1, 1), g(id2, 2)];
    await openFind();
    mocks.invoke.mockResolvedValue({ data: { details: { [id1]: { name: 'Roofs One', phone: '', website: '', address: '', mapsUrl: '' }, [id2]: { name: 'Roofs Two', phone: '', website: '', address: '', mapsUrl: '' } } }, error: null });
    fireEvent.click(await screen.findByRole('button', { name: 'SHOW DETAILS FOR 2' }));
    await screen.findByText('Roofs One'); await screen.findByText('Roofs Two');
    expect(mocks.invoke.mock.calls.at(-1)?.[1].body).toEqual({ workspaceId: ws, action: 'details', resultIds: [id1, id2] });
  });

  it('call outcomes: one tap saves and sets the next call; call back asks for a day', async () => {
    render(<LeadFinder workspaceId={ws} area="customers" />);
    await screen.findByText('Sam Example');
    fireEvent.click(screen.getByRole('button', { name: 'No answer' }));
    await screen.findByText(/Saved. Next call/);
    expect(mocks.rpc).toHaveBeenCalledWith('log_rev_lead_outcome', { target_workspace_id: ws, target_opportunity_id: opp, outcome: 'no_answer', call_back_on: null, outcome_note: null });
    fireEvent.click(screen.getByRole('button', { name: 'Call back' }));
    fireEvent.change(screen.getByLabelText('Call back on'), { target: { value: '2030-01-07' } });
    fireEvent.click(screen.getByRole('button', { name: 'SAVE' }));
    await waitFor(() => expect(mocks.rpc).toHaveBeenCalledWith('log_rev_lead_outcome', expect.objectContaining({ outcome: 'call_back', call_back_on: '2030-01-07' })));
  });

  it('customers: won leads are listed; without Lead Generation there is no Find', async () => {
    render(<LeadFinder workspaceId={ws} area="customers" canFind={false} view="customers" />);
    await screen.findByText('Won Customer Ltd');
    expect(screen.getByText(/Won .*18 Dec/)).toBeInTheDocument();
    expect(screen.queryByRole('tab', { name: /^FIND/ })).not.toBeInTheDocument();
    expect(screen.getByRole('heading', { name: 'Customers' })).toBeInTheDocument();
  });

  it('auto-find: turn on for a day and a number of leads', async () => {
    await openFind();
    await screen.findByText('Fresh Roofs Ltd');
    fireEvent.change(screen.getByLabelText('Day'), { target: { value: '3' } });
    await waitFor(() => expect(mocks.rpc).toHaveBeenCalledWith('set_rev_lead_autofind', { target_workspace_id: ws, turn_on: false, run_weekday: 3, run_count: 10, extras: [] }));
    fireEvent.click(screen.getByLabelText('Auto-find every'));
    await screen.findByText('Auto-find is on: 10 leads every Wednesday.');
  });

  it('limited company tick on business leads (needed before follow-up emails)', async () => {
    rpcAnswers.list_rev_leads = (args?: unknown) => ({ data: (args as { which?: string } | undefined)?.which === 'won' ? [] : [{ ...lead, kind: 'business', company: 'Tick Ltd', isCompany: false }], error: null });
    render(<LeadFinder workspaceId={ws} area="customers" />);
    fireEvent.click(await screen.findByLabelText('Limited company'));
    await screen.findByText(/on your word. REV hasn’t checked it, and nothing has been sent/);
    expect(screen.getByRole('link', { name: 'Check Tick Ltd on Companies House' })).toHaveAttribute('href', expect.stringContaining('company-information.service.gov.uk'));
    expect(mocks.rpc).toHaveBeenCalledWith('set_rev_lead_company', { target_workspace_id: ws, target_opportunity_id: opp, is_company: true });
  });

  it('add: a person needs a name and a phone or email; a business needs its name', async () => {
    render(<LeadFinder workspaceId={ws} area="customers" />);
    fireEvent.click(screen.getByRole('tab', { name: 'ADD LEAD' }));
    const add = screen.getByRole('button', { name: 'ADD LEAD' });
    expect(add).toBeDisabled();
    fireEvent.change(screen.getByLabelText('Name'), { target: { value: 'Pat Example' } });
    fireEvent.change(screen.getByLabelText('Phone'), { target: { value: '07700 900000' } });
    fireEvent.click(add);
    await screen.findByText('Pat Example added to your leads.');
    expect(mocks.rpc).toHaveBeenCalledWith('add_rev_lead', { target_workspace_id: ws, lead_kind: 'person', person_name: 'Pat Example', business_name: null, lead_email: null, lead_phone: '07700 900000', lead_note: null });
    fireEvent.click(screen.getByRole('tab', { name: 'ADD LEAD' }));
    fireEvent.click(screen.getByLabelText('A business'));
    expect(screen.getByLabelText('Business name')).toBeRequired();
    rpcAnswers.add_rev_lead = () => ({ data: null, error: { message: 'Opted out' } });
    fireEvent.change(screen.getByLabelText('Business name'), { target: { value: 'Slate People' } });
    fireEvent.change(screen.getByLabelText('Email'), { target: { value: 'hi@example.invalid' } });
    fireEvent.click(screen.getByRole('button', { name: 'ADD LEAD' }));
    await screen.findByText('They are on your do-not-contact list.');
  });

  const planned = (plan: Record<string, unknown>) => () => ({ data: { used: 0, limit: 30, left: 30, searchesToday: 0, searchLimit: 30, resetsOn: '2027-01-01',
    plan: { maxCountries: 1, townOnly: false, autoFind: false, countriesUsed: [], townUsed: null, ...plan } }, error: null });

  it('Taster: one town, no whole country, no second country, no weekly search', async () => {
    mocks.briefs = [{ brief: { ...savedBrief, radiusKm: 25 } }];
    rpcAnswers.get_rev_lead_finder_allowance = planned({ townOnly: true, countriesUsed: ['US'], townUsed: 'Austin' });
    mocks.invoke.mockResolvedValue({ data: { source: 'google_places', wanted: 10, checked: 3, matched: 3, added: 3, held: 0 }, error: null });
    await openFind();
    expect(await screen.findByText('Your plan covers one town a month. Yours is Austin until 1 Jan.')).toBeInTheDocument();
    expect(screen.queryByLabelText(/Auto-find every/)).toBeNull();
    expect(screen.getByText(/Weekly search comes with Pro and Complete Suite/)).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: 'FIND 10 LEADS' }));
    await screen.findByText(/Found 3 new leads/);
    expect(screen.queryByRole('button', { name: /^WIDEN/ })).toBeNull();
    fireEvent.click(screen.getByRole('button', { name: 'Edit' }));
    expect(within(screen.getByLabelText('Search area')).getAllByRole('option').map(o => o.textContent)).toEqual(['5 km', '10 km', '25 km']);
    expect(screen.queryByLabelText('Add another country')).toBeNull();
  });

  it('Starter: one country, any area in it; extra countries saved earlier are not searched', async () => {
    localStorage.setItem(`rev-lead-extra-countries:${ws}`, '["FR","DE"]');
    mocks.briefs = [{ brief: { ...savedBrief, area: '', radiusKm: 0 } }];
    rpcAnswers.get_rev_lead_finder_allowance = planned({ countriesUsed: ['US'] });
    mocks.invoke.mockResolvedValue({ data: { source: 'google_places', wanted: 10, checked: 10, matched: 10, added: 10, held: 0 }, error: null });
    await openFind();
    await screen.findByText('Your plan covers one country a month. Yours is United States until 1 Jan.');
    fireEvent.click(screen.getByRole('button', { name: 'FIND 10 LEADS' }));
    await screen.findByText(/Found 10 new leads/);
    expect(mocks.invoke).toHaveBeenCalledTimes(1);
    localStorage.clear();
  });

  it('Pro: weekly search is there and remembers the extra countries', async () => {
    localStorage.setItem(`rev-lead-extra-countries:${ws}`, '["FR","DE"]');
    mocks.briefs = [{ brief: { ...savedBrief, area: '', radiusKm: 0 } }];
    rpcAnswers.get_rev_lead_finder_allowance = planned({ maxCountries: 5, autoFind: true });
    await openFind();
    expect(await screen.findByText(/anywhere in United States, France, Germany/)).toBeInTheDocument();
    expect(screen.queryByLabelText('Your plan')).toBeNull();
    fireEvent.click(screen.getByLabelText(/Auto-find every/));
    await screen.findByText(/Auto-find is on/);
    expect(mocks.rpc).toHaveBeenCalledWith('set_rev_lead_autofind', { target_workspace_id: ws, turn_on: true, run_weekday: 1, run_count: 10, extras: ['FR', 'DE'] });
    localStorage.clear();
  });

  it('Pro: another device picks up the weekly search countries', async () => {
    mocks.briefs = [{ brief: { ...savedBrief, area: '', radiusKm: 0 } }];
    mocks.auto = [{ enabled: true, weekday: 2, lead_count: 10, extra_countries: ['IE'], last_run_on: null, last_status: null, last_added: null }];
    rpcAnswers.get_rev_lead_finder_allowance = planned({ maxCountries: 5, autoFind: true });
    await openFind();
    expect(await screen.findByText(/anywhere in United States, Ireland/)).toBeInTheDocument();
    mocks.auto = [];
  });
});

describe('foundMessage', () => {
  it('says why fewer leads came back than asked', async () => {
    const { foundMessage } = await import('@/components/LeadFindPanel');
    const msg = foundMessage({ wanted: 5, checked: 12, matched: 4, added: 1, held: 1 });
    expect(msg).toContain('Found 1 new lead of the 5 you asked for.');
    expect(msg).toContain('8 did not meet your must-haves or minimum score');
    expect(msg).toContain('2 you have seen before');
    expect(msg).toContain('untick some must-haves');
    expect(foundMessage({ wanted: 5, checked: 12, matched: 9, added: 5, held: 0 })).toBe('Found 5 new leads. Review them below.');
  });
});

describe('Leads to email sequences', () => {
  const biz = { opportunityId: opp, title: 'Acme', stage: 'new', source: 'lead_finder', createdAt: '2026-12-19T05:00:00Z', nextActionAt: null,
    name: 'Acme Builders Ltd', company: 'Acme Builders Ltd', email: 'hello@acme.example', phone: null, sourceUrl: null, kind: 'business', isCompany: true };
  const seq = '77777777-7777-4777-8777-777777777777';
  beforeEach(() => {
    mocks.seqs = [{ id: seq, name: 'Builders intro' }]; mocks.enrols = [];
    mocks.rpc.mockImplementation(async (name: string, args?: { which?: string }) => name === 'list_rev_leads' ? { data: args?.which === 'won' ? [] : [biz], error: null }
      : name === 'get_rev_lead_finder_allowance' ? { data: { used: 0, limit: 100, left: 100, searchesToday: 0, searchLimit: 30 }, error: null } : { data: [], error: null });
    mocks.invoke.mockResolvedValue({ data: { enrolled: 1, skipped: [] }, error: null });
  });
  afterEach(() => { cleanup(); vi.clearAllMocks(); });

  it('puts a company lead with an email on a sequence', async () => {
    render(<LeadFinder workspaceId={ws} area="customers" canFind={false} emails={<p>emails panel</p>} />);
    fireEvent.click(await screen.findByRole('button', { name: 'PUT ON EMAIL SEQUENCE' }));
    expect(screen.getByLabelText('Email sequence')).toHaveValue(seq);
    fireEvent.click(screen.getByRole('button', { name: 'START' }));
    await screen.findByText('1 lead is on Builders intro. The first email goes in the next sending window.');
    expect(mocks.invoke).toHaveBeenCalledWith('rev-email-sequence-enrol', { body: expect.objectContaining({ workspaceId: ws, sequenceId: seq, opportunityIds: [opp] }) });
  });

  it('shows who is already on a sequence and asks for the company tick first', async () => {
    mocks.enrols = [{ opportunity_id: opp, sequence_id: seq }];
    render(<LeadFinder workspaceId={ws} area="customers" canFind={false} emails={<p>emails panel</p>} />);
    expect(await screen.findByText('On emails: Builders intro')).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'PUT ON EMAIL SEQUENCE' })).not.toBeInTheDocument();
    cleanup(); mocks.enrols = []; biz.isCompany = false;
    render(<LeadFinder workspaceId={ws} area="customers" canFind={false} emails={<p>emails panel</p>} />);
    expect(await screen.findByText(/Tick Limited company to send follow-up emails/)).toBeInTheDocument();
    biz.isCompany = true;
  });
});

describe('Edit a lead and find its email', () => {
  const biz = { opportunityId: opp, title: 'Acme', stage: 'new', source: 'lead_finder', createdAt: '2026-12-19T05:00:00Z', nextActionAt: null,
    name: 'Acme Builders Ltd', company: 'Acme Builders Ltd', email: null, phone: '0113 496 0000', sourceUrl: null, kind: 'business', isCompany: true, website: 'https://acme.example.org' };
  beforeEach(() => {
    mocks.rpc.mockImplementation(async (name: string, args?: { which?: string }) => name === 'list_rev_leads' ? { data: args?.which === 'won' ? [] : [biz], error: null }
      : name === 'update_rev_lead' ? { data: { status: 'saved' }, error: null } : { data: { used: 0, limit: 100, left: 100 }, error: null });
    mocks.invoke.mockResolvedValue({ data: { emails: ['info@acme.example.org', 'jo@acme.example.org'] }, error: null });
  });
  afterEach(() => { cleanup(); vi.clearAllMocks(); });

  it('finds the email on their website, adds an opening line and saves', async () => {
    render(<LeadFinder workspaceId={ws} area="customers" canFind={false} />);
    fireEvent.click(await screen.findByRole('button', { name: 'Edit lead' }));
    expect(screen.getByLabelText('Person to speak to')).toHaveValue('');
    fireEvent.click(screen.getByRole('button', { name: 'FIND EMAIL ON WEBSITE' }));
    await screen.findByText(/Found info@acme.example.org, jo@acme.example.org on their website/);
    expect(mocks.invoke).toHaveBeenCalledWith('rev-lead-find-email', { body: { workspaceId: ws, website: 'https://acme.example.org' } });
    expect(screen.getByLabelText('Email')).toHaveValue('info@acme.example.org');
    fireEvent.change(screen.getByLabelText('Person to speak to'), { target: { value: 'Jo Smith' } });
    fireEvent.change(screen.getByLabelText(/Personal opening line for emails/), { target: { value: 'Loved the loft conversion on your site.' } });
    fireEvent.click(screen.getByRole('button', { name: 'SAVE' }));
    await screen.findByText('Lead saved.');
    expect(mocks.rpc).toHaveBeenCalledWith('update_rev_lead', { target_workspace_id: ws, target_opportunity_id: opp, person_name: 'Jo Smith',
      business_name: 'Acme Builders Ltd', lead_email: 'info@acme.example.org', lead_phone: '0113 496 0000', lead_website: 'https://acme.example.org',
      lead_note: '', lead_opener: 'Loved the loft conversion on your site.' });
  });
});

describe('Lead history and this month', () => {
  const lead = { opportunityId: opp, title: 'Acme', stage: 'contacted', source: 'manual', createdAt: '2026-12-19T05:00:00Z', nextActionAt: null,
    name: 'Jo Smith', company: 'Acme Ltd', email: 'jo@acme.example.org', phone: null, sourceUrl: null, kind: 'business', isCompany: true };
  const zero = { searches: 0, found: 0, added: 0, calls: 0, interested: 0, emailsSent: 0, replies: 0, won: 0, lost: 0 };
  beforeEach(() => {
    mocks.rpc.mockImplementation(async (name: string, args?: { which?: string }) => name === 'list_rev_leads' ? { data: args?.which === 'won' ? [] : [lead], error: null }
      : name === 'get_rev_lead_results' ? { data: { current: { ...zero, added: 7, calls: 4, interested: 1, emailsSent: 3, replies: 1 }, previous: { ...zero, added: 2 } }, error: null }
      : name === 'get_rev_lead_timeline' ? { data: [
        { at: '2026-12-20T10:00:00Z', kind: 'emails_ended', status: 'replied', sequence: 'Intro' },
        { at: '2026-12-20T09:00:00Z', kind: 'email_sent', step: 1, subject: 'Quick question' },
        { at: '2026-12-19T15:00:00Z', kind: 'call', outcome: 'interested', note: 'Wants a demo', by: 'owner@example.org' },
        { at: '2026-12-19T05:00:00Z', kind: 'added' }, { at: 'x', kind: 'hacked' }], error: null }
      : { data: { used: 0, limit: 100, left: 100 }, error: null });
  });
  afterEach(() => { cleanup(); vi.clearAllMocks(); });

  it('shows this month against last month, and one lead’s calls and emails in order', async () => {
    render(<LeadFinder workspaceId={ws} area="customers" canFind={false} />);
    const month = await screen.findByRole('region', { name: 'This month' });
    expect(month).toHaveTextContent('New leads7last month 2');
    expect(month).toHaveTextContent('Replies1');
    fireEvent.click(screen.getByRole('button', { name: 'History' }));
    await screen.findByText('Lead added', { exact: false });
    const items = within(screen.getByRole('list', { name: 'Lead history' })).getAllByRole('listitem');
    expect(items.map(i => i.textContent?.split(' · ')[1])).toEqual(['They replied. Emails stopped', 'Email 1 sent: “Quick question”',
      'Call: Interested. “Wants a demo” (owner@example.org)', 'Lead added']);
    expect(mocks.rpc).toHaveBeenCalledWith('get_rev_lead_timeline', { target_workspace_id: ws, target_opportunity_id: opp });
    fireEvent.click(screen.getByRole('button', { name: 'Hide history' }));
    expect(screen.queryByRole('list', { name: 'Lead history' })).toBeNull();
  });
});
