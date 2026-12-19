// @vitest-environment jsdom
import '@testing-library/jest-dom/vitest';
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const ws = '11111111-1111-4111-8111-111111111111';
const id1 = '33333333-3333-4333-8333-333333333333', id2 = '44444444-4444-4444-8444-444444444444';
const mocks = vi.hoisted(() => ({ rows: [] as Record<string, unknown>[], invoke: vi.fn(), rpc: vi.fn() }));
vi.mock('@/data/supabaseClient', () => ({ supabaseClient: {
  from: () => { const chain = { select: () => chain, eq: () => chain, order: () => chain, range: async () => ({ data: mocks.rows, error: null }) }; return chain; },
  functions: { invoke: mocks.invoke },
  rpc: mocks.rpc,
} }));
import { LeadFinder } from '@/components/LeadFinder';

const row = (id: string, name: string, status: string, hold: string | null = null, source = 'sample') => ({
  id, source, company_number: 'ZZ00010', company_name: name, company_status: 'active', address: '1 High St, York', postcode: null,
  source_url: 'https://find-and-update.company-information.service.gov.uk/company/ZZ00010', sector: 'roofing', search_location: 'York',
  status, hold_reason: hold, found_at: '2026-12-19T05:00:00Z',
});
const allowance = (left: number) => ({ data: { used: 100 - left, limit: 100, left, searchesToday: 1, searchLimit: 30 }, error: null });
const opp = '55555555-5555-4555-8555-555555555555';
const lead = { opportunityId: opp, title: 'Sam - new lead', stage: 'new', source: 'website_enquiry', createdAt: '2026-12-19T05:00:00Z',
  nextActionAt: '2026-12-01T09:00:00Z', name: 'Sam Example', company: null, email: 'sam@example.invalid', phone: '0113 496 0000', sourceUrl: null, kind: 'person' };
let rpcAnswers: Record<string, () => unknown> = {};
const openFind = async () => { render(<LeadFinder workspaceId={ws} />); fireEvent.click(screen.getByRole('tab', { name: /^FIND( \(\d+\))?$/ })); };

describe('Leads', () => {
  beforeEach(() => {
    mocks.rows = [row(id1, 'Fresh Roofs Ltd', 'new'), row(id2, 'Slate People Ltd', 'held', 'opted_out')];
    rpcAnswers = {
      get_rev_lead_finder_allowance: () => allowance(99),
      list_rev_leads: () => ({ data: [lead], error: null }),
      decide_rev_lead_finder_result: () => ({ data: { status: 'kept' }, error: null }),
      add_rev_lead: () => ({ data: { status: 'added' }, error: null }),
      set_rev_lead_stage: () => ({ data: { stage: 'contacted' }, error: null }),
    };
    mocks.rpc.mockImplementation(async (name: string) => rpcAnswers[name]());
  });
  afterEach(() => { cleanup(); vi.clearAllMocks(); });

  it('your leads: call and email links, overdue follow-up, source and kind', async () => {
    render(<LeadFinder workspaceId={ws} />);
    await screen.findByText('Sam Example');
    expect(screen.getByRole('link', { name: '0113 496 0000' })).toHaveAttribute('href', 'tel:01134960000');
    expect(screen.getByRole('link', { name: 'sam@example.invalid' })).toHaveAttribute('href', 'mailto:sam@example.invalid');
    expect(screen.getByText('Website')).toBeInTheDocument();
    expect(screen.getByText('Person')).toBeInTheDocument();
    expect(screen.getByText(/to follow up today/)).toBeInTheDocument();
    fireEvent.change(screen.getByLabelText('Stage'), { target: { value: 'contacted' } });
    await screen.findByText('Moved to Contacted.');
    expect(mocks.rpc).toHaveBeenCalledWith('set_rev_lead_stage', { target_workspace_id: ws, target_opportunity_id: opp, new_stage: 'contacted', next_step_on: null });
  });

  it('find: shows the queue, the source link, the sample tag and leads left', async () => {
    await openFind();
    await screen.findByText('Fresh Roofs Ltd');
    expect(screen.getByRole('progressbar', { name: 'Leads this month' })).toHaveAttribute('aria-valuenow', '1');
    expect(screen.getByText('1 of 30')).toBeInTheDocument();
    expect(screen.getAllByText('Sample').length).toBe(2);
    expect(screen.getAllByRole('link', { name: 'Companies House record' })[0]).toHaveAttribute('href', expect.stringMatching(/^https:\/\/find-and-update/));
    expect(screen.getByText('Asked not to be contacted')).toBeInTheDocument();
    expect(screen.getAllByRole('button', { name: 'KEEP' })).toHaveLength(1);
    expect(screen.getAllByRole('button', { name: 'SKIP' })).toHaveLength(2);
  });

  it('find: searches once with the chosen sector and town', async () => {
    mocks.invoke.mockResolvedValue({ data: { source: 'sample', found: 5, added: 3, held: 1, alreadyInQueue: 2 }, error: null });
    await openFind();
    fireEvent.change(screen.getByLabelText('Type of business'), { target: { value: 'garages' } });
    fireEvent.change(screen.getByLabelText('Town or city'), { target: { value: ' Leeds ' } });
    fireEvent.click(screen.getByRole('button', { name: 'FIND' }));
    await screen.findByText('3 new to review. 2 you had already seen.');
    expect(mocks.invoke).toHaveBeenCalledTimes(1);
    expect(mocks.invoke.mock.calls[0][0]).toBe('rev-lead-finder-search');
    expect(mocks.invoke.mock.calls[0][1].body).toEqual({ workspaceId: ws, sector: 'garages', location: 'Leeds' });
  });

  it('find: a switched-off search shows the plain reason', async () => {
    mocks.invoke.mockResolvedValue({ data: null, error: { context: new Response(JSON.stringify({ code: 'off', error: 'Find leads is not switched on yet.' }), { status: 409 }) } });
    await openFind();
    fireEvent.change(screen.getByLabelText('Type of business'), { target: { value: 'garages' } });
    fireEvent.change(screen.getByLabelText('Town or city'), { target: { value: 'Leeds' } });
    fireEvent.click(screen.getByRole('button', { name: 'FIND' }));
    await screen.findByText('Find leads is not switched on yet.');
  });

  it('find: keep adds to leads; the monthly limit is explained', async () => {
    await openFind();
    fireEvent.click(await screen.findByRole('button', { name: 'KEEP' }));
    await screen.findByText('Fresh Roofs Ltd added to your leads.');
    expect(mocks.rpc).toHaveBeenCalledWith('decide_rev_lead_finder_result', { target_workspace_id: ws, target_result_id: id1, decision: 'keep' });
    rpcAnswers.get_rev_lead_finder_allowance = () => allowance(0);
    rpcAnswers.decide_rev_lead_finder_result = () => ({ data: null, error: { message: 'Monthly limit reached' } });
    fireEvent.click(screen.getByRole('button', { name: 'KEEP' }));
    await screen.findByText('You have used this month’s leads. More on the 1st, or ask us about a bigger plan.');
    await screen.findByText(/All 100 leads used/);
    expect(screen.getByRole('button', { name: 'FIND' })).toBeDisabled();
    await waitFor(() => expect(screen.getByRole('button', { name: 'KEEP' })).toBeDisabled());
  });

  it('find: skipped companies can be brought back', async () => {
    mocks.rows = [row(id2, 'Old Lead Ltd', 'skipped')];
    await openFind();
    fireEvent.click(await screen.findByRole('button', { name: 'Show skipped (1)' }));
    fireEvent.click(screen.getByRole('button', { name: 'BRING BACK' }));
    await waitFor(() => expect(mocks.rpc).toHaveBeenCalledWith('decide_rev_lead_finder_result', { target_workspace_id: ws, target_result_id: id2, decision: 'restore' }));
  });

  it('add: a person needs a name and a phone or email; a business needs its name', async () => {
    render(<LeadFinder workspaceId={ws} />);
    fireEvent.click(screen.getByRole('tab', { name: '+ ADD' }));
    const add = screen.getByRole('button', { name: 'ADD LEAD' });
    expect(add).toBeDisabled();
    fireEvent.change(screen.getByLabelText('Name'), { target: { value: 'Pat Example' } });
    fireEvent.change(screen.getByLabelText('Phone'), { target: { value: '07700 900000' } });
    fireEvent.click(add);
    await screen.findByText('Pat Example added to your leads.');
    expect(mocks.rpc).toHaveBeenCalledWith('add_rev_lead', { target_workspace_id: ws, lead_kind: 'person', person_name: 'Pat Example', business_name: null, lead_email: null, lead_phone: '07700 900000', lead_note: null });
    fireEvent.click(screen.getByRole('tab', { name: '+ ADD' }));
    fireEvent.click(screen.getByLabelText('A business'));
    expect(screen.getByLabelText('Business name')).toBeRequired();
    rpcAnswers.add_rev_lead = () => ({ data: null, error: { message: 'Opted out' } });
    fireEvent.change(screen.getByLabelText('Business name'), { target: { value: 'Slate People' } });
    fireEvent.change(screen.getByLabelText('Email'), { target: { value: 'hi@example.invalid' } });
    fireEvent.click(screen.getByRole('button', { name: 'ADD LEAD' }));
    await screen.findByText('They asked not to be contacted.');
  });
});
