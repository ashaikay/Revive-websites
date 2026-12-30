// @vitest-environment jsdom
import '@testing-library/jest-dom/vitest';
import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const ws = '11111111-1111-4111-8111-111111111111', opp = '55555555-5555-4555-8555-555555555555';
const mocks = vi.hoisted(() => ({ rpc: vi.fn(), invoke: vi.fn() }));
vi.mock('@/data/supabaseClient', () => ({ supabaseClient: { rpc: mocks.rpc, functions: { invoke: mocks.invoke },
  from: () => { const c: Record<string, unknown> = { select: () => c, eq: () => c, order: () => c, limit: () => c, range: async () => ({ data: [], error: null }) }; c.then = (ok: (v: unknown) => void) => ok({ data: [], error: null }); return c; } } }));
import { LeadFinder } from '@/components/LeadFinder';
import { draftProposal } from '@/services/sales';

const lead = { opportunityId: opp, version: 1, stage: 'verification_required', business: 'Alpha Garage', contactPerson: null, email: 'info@alpha.example', phone: '0113 496 0001', website: 'https://alpha.example',
  industry: 'Garages', location: 'Walsall', companyNumber: null, corporateStatus: 'not_checked', websiteStatus: 'not_checked', phoneStatus: 'not_checked', emailRule: 'not_checked', observation: null, improvement: null, package: null, value: null,
  assignedTo: null, sourceUrl: 'javascript:alert(1)', researchDate: null, researchReport: null, emailSubject: null, emailBody: null, needsApproval: true, onHold: false, approved: false, approvedAt: null, followUpOn: null, note: 'NEEDS VERIFICATION.', opener: null, createdAt: '2026-12-26T19:00:00Z' };
let sales: Record<string, unknown>; let answers: Record<string, (a: Record<string, unknown>) => unknown>;
const page = (l: object, extra = {}) => ({ enabled: true, canApprove: true, total: 1, stages: { verification_required: 1 }, industries: ['Garages'], leads: [l], ...extra });
const openSales = async () => { render(<LeadFinder workspaceId={ws} area="customers" emails={<p>emails</p>} />); fireEvent.click(await screen.findByRole('tab', { name: 'SALES' })); };
const openLead = async () => { await openSales(); fireEvent.click(screen.getByRole('button', { name: 'Open Alpha Garage' })); };

describe('Sales page', () => {
  beforeEach(() => {
    sales = page(lead);
    answers = { list_rev_sales: () => ({ data: sales, error: null }), list_rev_leads: () => ({ data: [], error: null }) };
    mocks.rpc.mockImplementation(async (n: string, a: Record<string, unknown>) => answers[n]?.(a) ?? { data: null, error: { message: 'x' } });
  });
  afterEach(() => { cleanup(); vi.clearAllMocks(); });

  it('stays hidden for a business that doesn’t use it, or before the database update', async () => {
    sales = { enabled: false };
    const { unmount } = render(<LeadFinder workspaceId={ws} area="customers" />);
    await waitFor(() => expect(mocks.rpc).toHaveBeenCalledWith('list_rev_sales', expect.anything()));
    expect(screen.queryByRole('tab', { name: 'SALES' })).toBeNull(); unmount();
    answers.list_rev_sales = () => ({ data: null, error: { message: 'no function' } });
    render(<LeadFinder workspaceId={ws} area="customers" />);
    await screen.findByText(/No leads yet/); expect(screen.queryByRole('tab', { name: 'SALES' })).toBeNull();
  });

  it('shows the 14 stages, a call link with a TPS reminder, and no unsafe links', async () => {
    await openSales();
    expect(within(screen.getByLabelText('Stage')).getAllByRole('option')).toHaveLength(15);
    expect(screen.getByRole('link', { name: '0113 496 0001' })).toHaveAttribute('href', 'tel:01134960001');
    expect(screen.getByText(/check TPS first/)).toBeInTheDocument();
    expect(screen.queryByRole('link', { name: 'Source' })).toBeNull();
    expect(screen.getByText('Verification required', { selector: 'span' })).toBeInTheDocument();
  });

  it('hides AI writing until it is switched on', async () => {
    mocks.invoke.mockResolvedValue({ data: { available: false }, error: null });
    await openLead(); await waitFor(() => expect(mocks.invoke).toHaveBeenCalled());
    expect(screen.queryByRole('button', { name: 'WRITE WITH AI' })).toBeNull();
  });

  it('AI fills in the email and call brief without saving anything', async () => {
    const help = { callBrief: ['They fix cars', 'Mention the phone link', 'Ask who runs the site'], observation: 'the phone link is wrong', improvement: 'a corrected link', subject: 'Your phone link', body: 'Hi, a draft', websiteRead: true };
    mocks.invoke.mockImplementation(async (_n: string, { body }: { body: Record<string, string> }) => ({ data: body.opportunityId ? help : { available: true }, error: null }));
    await openLead(); fireEvent.click(await screen.findByRole('button', { name: 'WRITE WITH AI' }));
    expect(await screen.findByText('Mention the phone link')).toBeInTheDocument();
    expect(screen.getByLabelText('Email', { selector: 'textarea' })).toHaveValue('Hi, a draft'); expect(screen.getByLabelText('Subject')).toHaveValue('Your phone link');
    expect(screen.getByText(/Check every fact/)).toBeInTheDocument();
    expect(mocks.rpc.mock.calls.some(([n]) => /save_rev_sales|approve_rev_sales|send_rev/.test(n))).toBe(false);
  });

  it('no call link for a listed number', async () => {
    sales = page({ ...lead, phoneStatus: 'listed' }); await openSales();
    expect(screen.queryByRole('link', { name: '0113 496 0001' })).toBeNull(); expect(screen.getByText(/do not call/)).toBeInTheDocument();
  });

  it('filters and searches on the server', async () => {
    await openSales();
    fireEvent.change(screen.getByLabelText('Stage'), { target: { value: 'qualified' } });
    await waitFor(() => expect(mocks.rpc).toHaveBeenCalledWith('list_rev_sales', expect.objectContaining({ stage_filter: 'qualified' })));
    fireEvent.change(screen.getByLabelText('Search'), { target: { value: 'walsall' } });
    await waitFor(() => expect(mocks.rpc).toHaveBeenCalledWith('list_rev_sales', expect.objectContaining({ stage_filter: 'qualified', search: 'walsall', page_offset: 0 })));
  });

  it('writes the draft from the approved wording and saves only what changed', async () => {
    answers.save_rev_sales = () => { sales = page({ ...lead, version: 2, observation: 'you have no booking form.', improvement: 'one', ...Object.fromEntries([['emailSubject', 's'], ['emailBody', 'b']]) }); return { data: { version: 2 }, error: null }; };
    await openLead();
    const write = screen.getByRole('button', { name: 'WRITE THE DRAFT' }); expect(write).toBeDisabled();
    fireEvent.change(screen.getByLabelText(/noticed/), { target: { value: 'you have no booking form.' } });
    fireEvent.change(screen.getByLabelText(/introducing/), { target: { value: 'an online booking form' } });
    fireEvent.click(write);
    const d = draftProposal('Alpha Garage', 'you have no booking form.', 'an online booking form');
    expect(d.body).toContain('I came across Alpha Garage and noticed you have no booking form.\n'); expect(d.body).toContain("we won't contact you again.");
    expect(screen.getByLabelText('Email', { selector: 'textarea' })).toHaveValue(d.body);
    fireEvent.click(screen.getByRole('button', { name: 'SAVE' }));
    await screen.findByText('Saved.');
    expect(mocks.rpc).toHaveBeenCalledWith('save_rev_sales', { target_workspace_id: ws, target_opportunity_id: opp, expected_version: 1,
      details: { observation: 'you have no booking form.', improvement: 'an online booking form', emailSubject: d.subject, emailBody: d.body } });
    expect(mocks.rpc).not.toHaveBeenCalledWith('update_rev_lead', expect.anything());
  });

  it('approval says what is missing, and sends nothing', async () => {
    sales = page({ ...lead, corporateStatus: 'company', websiteStatus: 'needs_work', emailSubject: 'Hi', emailBody: 'Hello' });
    answers.approve_rev_sales = () => ({ data: null, error: { message: 'Opt-out line needed' } });
    await openLead();
    expect(screen.queryByRole('link', { name: 'OPEN IN YOUR EMAIL' })).toBeNull();
    fireEvent.click(screen.getByRole('button', { name: 'APPROVE THIS EMAIL' }));
    await screen.findByText(/Add a line saying how to opt out/);
    cleanup();
    sales = page({ ...lead, stage: 'approved_for_outreach', approved: true, emailSubject: 'Hi & bye', emailBody: 'Line 1\nLine 2' });
    await openLead();
    expect(screen.getByRole('link', { name: 'OPEN IN YOUR EMAIL' })).toHaveAttribute('href', 'mailto:info@alpha.example?subject=Hi%20%26%20bye&body=Line%201%0D%0ALine%202');
  });

  it('Approve always answers: it lists what is missing and asks the server nothing', async () => {
    await openLead();
    fireEvent.click(screen.getByRole('button', { name: 'APPROVE THIS EMAIL' }));
    await screen.findByText('Before you can approve: check it is a limited company, check their website, write the email.');
    expect(screen.getByText('Check their website')).toBeInTheDocument(); expect(screen.getByText(/grey text is only an example/)).toBeInTheDocument();
    expect(mocks.rpc).not.toHaveBeenCalledWith('approve_rev_sales', expect.anything());
  });

  it('Approve saves unsaved changes first, then approves that version', async () => {
    const ready = { ...lead, corporateStatus: 'company', emailSubject: 'Hi', emailBody: 'Hello' }; sales = page(ready);
    answers.save_rev_sales = () => ({ data: { version: 2 }, error: null });
    answers.approve_rev_sales = () => { sales = page({ ...ready, version: 3, websiteStatus: 'works', approved: true, stage: 'approved_for_outreach' }); return { data: {}, error: null }; };
    await openLead();
    fireEvent.change(screen.getByLabelText('Website'), { target: { value: 'works' } });
    fireEvent.click(screen.getByRole('button', { name: 'SAVE AND APPROVE' }));
    await screen.findByText('Saved and approved. Nothing has been sent.');
    expect(mocks.rpc).toHaveBeenCalledWith('approve_rev_sales', { target_workspace_id: ws, target_opportunity_id: opp, expected_version: 2, approve: true });
    expect(screen.getByRole('link', { name: 'OPEN IN YOUR EMAIL' })).toBeInTheDocument();
  });

  it('a failed save never approves', async () => {
    sales = page({ ...lead, corporateStatus: 'company', emailSubject: 'Hi', emailBody: 'Hello' });
    answers.save_rev_sales = () => ({ data: null, error: { message: 'Lead changed' } });
    await openLead();
    fireEvent.change(screen.getByLabelText('Website'), { target: { value: 'works' } });
    fireEvent.click(screen.getByRole('button', { name: 'SAVE AND APPROVE' }));
    await screen.findByText(/This lead changed since you opened it/);
    expect(mocks.rpc).not.toHaveBeenCalledWith('approve_rev_sales', expect.anything());
  });

  it('only the owner gets an Approve button', async () => {
    sales = page({ ...lead, emailSubject: 'Hi', emailBody: 'Hello' }, { canApprove: false }); await openLead();
    expect(screen.queryByRole('button', { name: 'APPROVE THIS EMAIL' })).toBeNull(); expect(screen.getByRole('button', { name: 'ASK FOR APPROVAL' })).toBeInTheDocument();
  });

  it('imports with a preview first, using one batch id', async () => {
    const res = (preview: boolean) => ({ data: { batchId: 'b', preview, repeat: false, received: 2, added: preview ? 0 : 1, wouldAdd: preview ? 1 : 0, duplicates: 1, doNotContact: 0, invalid: 0, overLimit: 0,
      rows: [{ row: 1, businessName: 'New Co', result: preview ? 'would_add' : 'added' }, { row: 2, businessName: 'Old Co', result: 'duplicate', reason: 'same phone as a lead you have' }] }, error: null });
    answers.import_rev_leads = a => res(a.preview === true);
    await openSales(); fireEvent.click(screen.getByRole('button', { name: 'IMPORT LEADS' }));
    const paste = screen.getByLabelText('Or paste it here');
    fireEvent.change(paste, { target: { value: 'not a list' } }); fireEvent.click(screen.getByRole('button', { name: 'PREVIEW' }));
    await screen.findByText(/including businessName/); expect(mocks.rpc).not.toHaveBeenCalledWith('import_rev_leads', expect.anything());
    fireEvent.change(paste, { target: { value: 'businessName,phone\nNew Co,0113 496 0009\nOld Co,0113 496 0001' } }); fireEvent.click(screen.getByRole('button', { name: 'PREVIEW' }));
    fireEvent.click(await screen.findByRole('button', { name: 'ADD 1 LEAD' }));
    await screen.findByText(/1 added. Each one needs checking/);
    const calls = mocks.rpc.mock.calls.filter(c => c[0] === 'import_rev_leads').map(c => c[1]);
    expect(calls.map(c => c.preview)).toEqual([true, false]); expect(calls[0].batch_id).toBe(calls[1].batch_id);
  });

  it('a lead waiting for approval has no email button in Your leads', async () => {
    answers.list_rev_leads = () => ({ data: [{ opportunityId: opp, title: 't', stage: 'new', source: 'other', createdAt: '2026-12-26T19:00:00Z', nextActionAt: null, name: 'Alpha Garage', company: 'Alpha Garage', email: 'info@alpha.example', phone: null, sourceUrl: null, kind: 'business', isCompany: true, needsApproval: true }], error: null });
    render(<LeadFinder workspaceId={ws} area="customers" emails={<p>emails</p>} />);
    expect((await screen.findAllByText(/until you approve them/)).length).toBeGreaterThan(0);
    expect(screen.queryByText(/email sequence/i)).toBeNull();
  });
});
