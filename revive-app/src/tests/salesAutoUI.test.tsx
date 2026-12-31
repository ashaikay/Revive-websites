// @vitest-environment jsdom
import '@testing-library/jest-dom/vitest';
import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const ws = '11111111-1111-4111-8111-111111111111', opp = '55555555-5555-4555-8555-555555555555';
const mocks = vi.hoisted(() => ({ rpc: vi.fn() }));
vi.mock('@/data/supabaseClient', () => ({ supabaseClient: { rpc: mocks.rpc } }));
import { SalesPipeline } from '@/components/SalesPipeline';
import type { SalesPage } from '@/services/sales';

const lead = { opportunityId: opp, version: 3, stage: 'verification_required', business: 'Alpha Garage', contactPerson: null, email: 'info@alpha.example', phone: null, website: 'https://alpha.example', industry: null, location: null, companyNumber: null,
  corporateStatus: 'company', websiteStatus: 'needs_work', phoneStatus: 'not_checked', emailRule: 'allowed_with_opt_out', observation: null, improvement: null, package: null, value: null, assignedTo: null, sourceUrl: null, researchDate: null, researchReport: null,
  emailSubject: 'Hi', emailBody: 'Reply "no thanks"', needsApproval: true, onHold: false, approved: false, approvedAt: null, followUpOn: null, note: null, opener: null, createdAt: '2026-12-26T19:00:00Z' };
const autoLead = (o: object) => ({ opportunityId: opp, business: 'Alpha Garage', email: 'info@alpha.example', status: 'scheduled', reason: null, subject: 'Your phone link', body: 'Hello there', at: '2026-12-29T09:00:00Z', ...o });
let auto: Record<string, unknown>; let page: Record<string, unknown>; let answers: Record<string, unknown>;
const base = { enabled: true, canChange: true, mode: 'off', dailyNew: 5, closing: 'I am Mo. Reply "no thanks".', version: 1, pausedReason: null, sendingReady: true, followUps: 2, nextMorning: null, waiting: 52, leads: [] as object[] };
const show = () => render(<SalesPipeline workspaceId={ws} first={page as unknown as SalesPage} onChanged={() => undefined} />);
const called = (n: string) => mocks.rpc.mock.calls.filter(c => c[0] === n).map(c => c[1]);

describe('Sales autopilot', () => {
  beforeEach(() => {
    auto = { ...base }; page = { enabled: true, canApprove: true, total: 1, stages: {}, industries: [], leads: [lead] }; answers = {};
    mocks.rpc.mockImplementation(async (n: string) => n === 'get_rev_sales_auto' ? { data: auto, error: null } : n === 'list_rev_sales' ? { data: page, error: null } : n in answers ? answers[n] : { data: null, error: { message: 'x' } });
  });
  afterEach(() => { cleanup(); vi.clearAllMocks(); });

  it('stays hidden before the database update, and the approve step stays', async () => {
    auto = { enabled: false }; show(); await waitFor(() => expect(called('get_rev_sales_auto')).toHaveLength(1));
    fireEvent.click(screen.getByRole('button', { name: 'Open Alpha Garage' }));
    expect(screen.queryByRole('region', { name: 'Autopilot' })).toBeNull(); expect(screen.getByRole('heading', { name: '4. Approve' })).toBeInTheDocument();
  });
  it('is off until the owner turns it on', async () => {
    answers.set_rev_sales_auto = { data: { version: 2, stopped: 0 }, error: null }; show();
    expect(await screen.findByRole('radio', { name: /^Off/ })).toBeChecked();
    fireEvent.click(screen.getByRole('radio', { name: /^Practice/ }));
    expect(await screen.findByText('Practice is on. Nothing will be sent.')).toBeInTheDocument();
    expect(called('set_rev_sales_auto')[0]).toMatchObject({ new_mode: 'practice', expected_version: 1, new_daily: 5 });
  });
  it('can’t be changed without a mailbox, or by anyone but the owner', async () => {
    auto = { ...base, sendingReady: false }; show(); expect(await screen.findByRole('radio', { name: /^On/ })).toBeDisabled(); cleanup();
    auto = { ...base, canChange: false }; show(); expect(await screen.findByRole('radio', { name: /^On/ })).toBeDisabled(); expect(screen.queryByRole('button', { name: 'Settings' })).toBeNull();
  });
  it('shows what goes next, lets you read it and stop it', async () => {
    auto = { ...base, mode: 'on', leads: [autoLead({})] }; answers.stop_rev_sales_auto = { data: { alreadySent: false }, error: null }; show();
    expect(await screen.findByText('Goes Tue 29 Dec to info@alpha.example')).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: 'Read the email to Alpha Garage' })); expect(screen.getByText('Hello there')).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: 'Stop the email to Alpha Garage' })); expect(await screen.findByText(/won’t be emailed/)).toBeInTheDocument();
    expect(called('stop_rev_sales_auto')).toEqual([{ target_workspace_id: ws, target_opportunity_id: opp }]);
  });
  it('nothing goes until you read the emails and approve that exact version', async () => {
    auto = { ...base, mode: 'on', leads: [autoLead({ status: 'awaiting', version: 7, later: [{ days: 7, subject: 'Second one', body: 'Still here' }] })] }; answers.send_rev_sales_email = { data: { sendAt: '2026-12-29T09:00:00Z' }, error: null }; show();
    expect(await screen.findByText('Waiting for your OK (1)')).toBeInTheDocument(); expect(screen.queryByRole('button', { name: /^Approve/ })).toBeNull();
    fireEvent.click(screen.getByRole('button', { name: 'Read the email to Alpha Garage' })); expect(screen.getByText('7 days later, if they haven’t replied')).toBeInTheDocument(); expect(screen.getByText('Still here')).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: 'Approve the email to Alpha Garage' })); expect(await screen.findByText('Approved. It goes to Alpha Garage Tue 29 Dec.')).toBeInTheDocument();
    expect(called('send_rev_sales_email')).toEqual([{ target_workspace_id: ws, target_opportunity_id: opp, expected_version: 7 }]);
  });
  it('says why a lead needs you, and why REV paused itself', async () => {
    auto = { ...base, pausedReason: 'bounces', leads: [autoLead({ status: 'needs_you', reason: 'no_company' })] }; show();
    expect(await screen.findByText('Couldn’t prove it’s a limited company.')).toBeInTheDocument(); expect(screen.getByRole('alert')).toHaveTextContent('3 email addresses didn’t exist');
  });
  it('nothing to approve on a lead: one press sends it, using what is on screen', async () => {
    answers.save_rev_sales = { data: { version: 4 }, error: null }; answers.send_rev_sales_email = { data: { sendAt: '2026-12-29T09:00:00Z' }, error: null };
    show(); await screen.findByRole('region', { name: 'Autopilot' }); fireEvent.click(screen.getByRole('button', { name: 'Open Alpha Garage' }));
    expect(screen.queryByRole('heading', { name: '4. Approve' })).toBeNull();
    fireEvent.change(screen.getByLabelText('Subject'), { target: { value: 'New subject' } });
    fireEvent.click(screen.getByRole('button', { name: 'SAVE AND SEND NEXT WORKING DAY' }));
    expect(await screen.findByText('Saved. It goes Tue 29 Dec from 9am.')).toBeInTheDocument();
    expect(called('send_rev_sales_email')[0]).toMatchObject({ expected_version: 4 }); expect(called('approve_rev_sales')).toHaveLength(0);
  });
  it('a refusal is shown in plain words, and missing steps are listed', async () => {
    answers.send_rev_sales_email = { data: null, error: { message: 'Already in touch' } }; show(); await screen.findByRole('region', { name: 'Autopilot' });
    fireEvent.click(screen.getByRole('button', { name: 'Open Alpha Garage' })); fireEvent.click(screen.getByRole('button', { name: 'SEND NEXT WORKING DAY' }));
    expect(await screen.findByText('You’ve already been in touch with them.')).toBeInTheDocument(); cleanup();
    page = { ...page, leads: [{ ...lead, corporateStatus: 'not_checked' }] }; show(); await screen.findByRole('region', { name: 'Autopilot' });
    fireEvent.click(screen.getByRole('button', { name: 'Open Alpha Garage' })); expect(within(screen.getByRole('region', { name: 'Send' })).getByText('Check it is a limited company')).toBeInTheDocument();
  });
});
