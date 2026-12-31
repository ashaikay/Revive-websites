// @vitest-environment jsdom
import '@testing-library/jest-dom/vitest';
import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { ProgrammeHubEmployer, ProgrammeHubProgramme } from '@/domain/programmeHub';

const workspaceId = '11111111-1111-4111-8111-111111111111';
const userId = '22222222-2222-4222-8222-222222222222';
const programmeId = '33333333-3333-4333-8333-333333333333';
const secondProgrammeId = '33333333-3333-4333-8333-444444444444';
const searchId = '44444444-4444-4444-8444-444444444444';
const employerId = '55555555-5555-4555-8555-555555555555';
const candidate = {
  sourceIdentity: '12345678',
  name: 'MIDLAND BUILDERS LTD',
  sector: 'Construction',
  location: 'Birmingham, West Midlands',
  address: '1 Test Street, Birmingham, B1 1AA',
  sourceUrl: 'https://find-and-update.company-information.service.gov.uk/company/12345678',
  retrievedAt: '2026-10-10T00:00:00.000Z',
  evidence: [
    { kind: 'verified_fact', label: 'Companies House identity', value: 'MIDLAND BUILDERS LTD (12345678) is active.' },
    { kind: 'unknown', label: 'Vacancies and contacts', value: 'Companies House does not verify these details.' },
  ],
};
const mocks = vi.hoisted(() => ({
  rows: {} as Record<string, unknown[]>,
  invoke: vi.fn(),
  discoveryAvailable: true,
  outreachAvailable: false,
}));

vi.mock('@/data/supabaseClient', () => ({
  supabaseClient: {
    from: (table: string) => {
      const filters: Array<[string, unknown]> = [];
      const query = {
        select: () => query,
        eq: (column: string, value: unknown) => { filters.push([column, value]); return query; },
        order: async () => ({
          data: (mocks.rows[table] ?? []).filter((row) => filters.every(([column, value]) => (row as Record<string, unknown>)[column] === value)),
          error: null,
        }),
      };
      return query;
    },
    functions: {
      invoke: (name: string, options: { body: Record<string, unknown> }) => mocks.invoke(name, options),
    },
  },
}));

import { ProgrammeEmployerEngagement } from '@/components/ProgrammeEmployerEngagement';

const programme = (id = programmeId): ProgrammeHubProgramme => ({
  id, workspaceId, name: id === programmeId ? 'West Midlands Employment Support' : 'Second Programme',
  timezone: 'Europe/London', brandingName: 'Programme Brand', senderDisplayName: 'Employment Team',
  senderReplyTo: 'team@example.test', active: true, version: 1,
});
const employer: ProgrammeHubEmployer = {
  id: employerId, workspaceId, programmeId, employerKey: 'CH-12345678', displayName: candidate.name,
  sectorKey: 'Construction', primaryGeographyKey: 'Birmingham', sourceProvider: 'companies_house',
  sourceIdentity: '12345678', sourceUrl: candidate.sourceUrl, sourceRetrievedAt: candidate.retrievedAt,
  sourceAddress: candidate.address, sourceEvidence: candidate.evidence, active: true, version: 1,
};
const emptyRows = () => {
  mocks.rows = {
    programme_hub_employer_discovery_searches: [],
    programme_hub_employers: [],
    programme_hub_outreach_settings: [],
    programme_hub_employer_engagements: [],
    programme_hub_employer_engagement_events: [],
    programme_hub_employer_outreach_drafts: [],
  };
};
const props = (selected = programme(), employers: ProgrammeHubEmployer[] = []) => ({
  workspaceId, userId, programme: selected, employers, contacts: [], advisers: [], members: [],
  isManager: true, canMaintain: true, onEmployersChanged: vi.fn(async () => {}),
});

beforeEach(() => {
  emptyRows();
  mocks.discoveryAvailable = true;
  mocks.outreachAvailable = false;
  mocks.invoke.mockReset().mockImplementation(async (name: string, { body }: { body: Record<string, unknown> }) => {
    if (name === 'rev-programme-employer-discovery' && body.action === 'status') return { data: { available: mocks.discoveryAvailable, provider: 'Companies House' }, error: null };
    if (name === 'rev-programme-employer-outreach-draft' && body.action === 'status') return { data: { available: mocks.outreachAvailable, model: mocks.outreachAvailable ? 'gpt-6-luna' : null }, error: null };
    throw new Error(`Unexpected provider call: ${name}:${String(body.action ?? '')}`);
  });
  vi.stubGlobal('crypto', { randomUUID: () => searchId });
});
afterEach(() => {
  cleanup();
  window.sessionStorage.clear();
  vi.unstubAllGlobals();
});

async function renderEngagement(element: React.ReactElement) {
  const result = render(element);
  fireEvent.click(await screen.findByText('Find employers', { selector: 'summary' }));
  expect(screen.getByRole('heading', { name: 'Write an email with AI' })).toBeInTheDocument();
  return result;
}

describe('Programme Hub employer discovery and engagement', () => {
  it('shows editable pilot filters, separate postal sectors and disabled-provider setup without paid calls', async () => {
    mocks.discoveryAvailable = false;
    await renderEngagement(<ProgrammeEmployerEngagement {...props()} />);
    expect(await screen.findByRole('heading', { name: 'Find employers' })).toBeVisible();
    expect(screen.getByLabelText('Search geography')).toHaveValue('Birmingham / West Midlands');
    expect(screen.getByRole('checkbox', { name: 'Royal Mail and postal delivery' })).toBeChecked();
    expect(screen.getByRole('checkbox', { name: 'Post Office branch roles' })).toBeChecked();
    expect(screen.getByLabelText(/Exclude employer-name terms/)).toHaveValue('barbering');
    expect(screen.getByText(/COMPANIES_HOUSE_API_KEY/)).not.toBeVisible();
    expect(screen.getByText(/OPENAI_API_KEY/)).not.toBeVisible();
    for (const setup of screen.getAllByText('Manager setup details')) fireEvent.click(setup);
    expect(screen.getByText(/OPENAI_API_KEY/)).toBeVisible();
    expect(screen.queryByRole('button', { name: /^send/i })).toBeNull();
    expect(mocks.invoke.mock.calls.filter(([name, options]) => name === 'rev-programme-employer-outreach-draft' && options.body.action === 'prepare')).toHaveLength(0);
  });

  it('reviews evidence and saves only the selected Companies House identity through the trusted boundary', async () => {
    mocks.invoke.mockImplementation(async (name: string, { body }: { body: Record<string, unknown> }) => {
      if (name === 'rev-programme-employer-discovery' && body.action === 'status') return { data: { available: true, provider: 'Companies House' }, error: null };
      if (name === 'rev-programme-employer-outreach-draft' && body.action === 'status') return { data: { available: false, model: null }, error: null };
      if (name === 'rev-programme-employer-discovery' && body.action === 'search') {
        mocks.rows.programme_hub_employer_discovery_searches = [{
          id: searchId, workspace_id: workspaceId, programme_id: programmeId, filters: body.filters,
          status: 'succeeded', results: [candidate], error_code: null, retrieved_at: candidate.retrievedAt, created_at: candidate.retrievedAt,
        }];
        return { data: { searchId, status: 'succeeded', results: [candidate], errorCode: null, retrievedAt: candidate.retrievedAt }, error: null };
      }
      if (name === 'rev-programme-employer-engagement-save') return { data: { operation: body.operation, recordId: employerId, workspaceId, programmeId, version: 1, duplicate: false }, error: null };
      throw new Error(`Unexpected call ${name}`);
    });
    await renderEngagement(<ProgrammeEmployerEngagement {...props()} />);
    fireEvent.click(await screen.findByRole('button', { name: 'SEARCH COMPANIES HOUSE' }));
    const result = await screen.findByRole('heading', { name: candidate.name });
    const card = result.closest('article');
    if (!card) throw new Error('Result card missing');
    expect(within(card).getByText(/Verified fact/)).toBeVisible();
    expect(within(card).getByText(/Unknown/)).toBeVisible();
    fireEvent.click(within(card).getByRole('button', { name: 'Save employer' }));
    await waitFor(() => expect(mocks.invoke).toHaveBeenCalledWith('rev-programme-employer-engagement-save', {
      body: expect.objectContaining({
        operation: 'discovery_employer', workspaceId, programmeId,
        payload: { searchId, sourceIdentity: candidate.sourceIdentity },
      }),
    }));
    expect(await screen.findByText(`${candidate.name} was saved to West Midlands Employment Support for review.`)).toBeVisible();
  });

  it('accepts comma-separated exclusion typing and submits the normalized search once', async () => {
    mocks.invoke.mockImplementation(async (name: string, { body }: { body: Record<string, unknown> }) => {
      if (name === 'rev-programme-employer-discovery' && body.action === 'status') return { data: { available: true, provider: 'Companies House' }, error: null };
      if (name === 'rev-programme-employer-outreach-draft' && body.action === 'status') return { data: { available: false, model: null }, error: null };
      if (name === 'rev-programme-employer-discovery' && body.action === 'search') {
        return { data: { searchId, status: 'succeeded', results: [], errorCode: null, retrievedAt: candidate.retrievedAt }, error: null };
      }
      throw new Error(`Unexpected call ${name}`);
    });
    await renderEngagement(<ProgrammeEmployerEngagement {...props()} />);
    const exclusions = await screen.findByLabelText(/Exclude employer-name terms/);
    fireEvent.change(exclusions, { target: { value: 'barbering, beauty salons' } });
    expect(exclusions).toHaveValue('barbering, beauty salons');
    const search = screen.getByRole('button', { name: 'SEARCH COMPANIES HOUSE' });
    fireEvent.click(search);
    fireEvent.click(search);
    await waitFor(() => expect(mocks.invoke.mock.calls.filter(([name, options]) =>
      name === 'rev-programme-employer-discovery' && options.body.action === 'search')).toHaveLength(1));
    expect(mocks.invoke).toHaveBeenCalledWith('rev-programme-employer-discovery', {
      body: expect.objectContaining({ filters: expect.objectContaining({ excludeTerms: ['barbering', 'beauty salons'] }) }),
    });
  });

  it('shows validation for an empty manual-history submission without retaining a request', async () => {
    await renderEngagement(<ProgrammeEmployerEngagement {...props(programme(), [employer])} />);
    const history = (await screen.findByText('Record a call or meeting', { selector: 'summary' })).closest('details');
    if (!history) throw new Error('Engagement history form missing');
    fireEvent.click(within(history).getByRole('button', { name: 'Save record' }));
    expect(await screen.findByRole('alert')).toHaveTextContent('Describe what happened before adding engagement history.');
    expect(mocks.invoke.mock.calls.filter(([name]) => name === 'rev-programme-employer-engagement-save')).toHaveLength(0);
    expect(window.sessionStorage.getItem(`rev-programme-employer-save:${workspaceId}:${userId}:${programmeId}`)).toBeNull();
  });

  it('opens one employer as its own page and goes back to the list', async () => {
    await renderEngagement(<ProgrammeEmployerEngagement {...props(programme(), [employer])} />);
    const list = await screen.findByRole('region', { name: 'Your employers' });
    const page = screen.getByText('Calls, meetings and next step').closest('.rev-outcomes-employer')!;
    expect(page).toHaveClass('rev-closed');
    expect(list).not.toHaveClass('rev-closed');
    fireEvent.click(within(list).getByRole('button', { name: `Open ${employer.displayName}` }));
    expect(page).not.toHaveClass('rev-closed');
    expect(list).toHaveClass('rev-closed');
    fireEvent.click(screen.getByRole('button', { name: 'Back to your employers' }));
    expect(page).toHaveClass('rev-closed');
    expect(list).not.toHaveClass('rev-closed');
  });

  it('writes to an employer typed in by hand, and opens the email ready to send to their contact', async () => {
    const draftId = '77777777-7777-4777-8777-777777777777';
    const typed: ProgrammeHubEmployer = { ...employer, employerKey: 'EMP-1', displayName: 'Corner Cafe', sourceProvider: null, sourceIdentity: null, sourceUrl: null, sourceRetrievedAt: null, sourceAddress: null, sourceEvidence: null };
    mocks.rows.programme_hub_outreach_settings = [{ id: draftId, workspace_id: workspaceId, programme_id: programmeId, offer_summary: 'We provide practical recruitment support to local employers.', version: 1 }];
    mocks.outreachAvailable = true;
    const contact = { id: '66666666-6666-4666-8666-666666666666', workspaceId, programmeId, employerId, contactKey: 'C-1', preferredName: 'Sam', roleTitle: null, businessEmail: 'sam@cafe.test', businessPhone: null, suppressed: false, suppressionReasonKey: null, active: true, version: 1 };
    const view = await renderEngagement(<ProgrammeEmployerEngagement {...props(programme(), [typed])} contacts={[contact]} />);
    fireEvent.click(await screen.findByRole('button', { name: 'Write to Corner Cafe' }));
    await waitFor(() => expect(screen.getByRole('button', { name: 'Write the email' })).toBeEnabled());
    expect(screen.getByLabelText('Send it to')).toHaveValue(contact.id);
    view.unmount();
    mocks.rows.programme_hub_employer_outreach_drafts = [{ id: draftId, root_draft_id: draftId, workspace_id: workspaceId, programme_id: programmeId, employer_id: employerId, employer_contact_id: null, revision: 1, subject: 'Hiring & help', body: 'Hello Sam,\n\nCould we help with hiring this spring?', status: 'prepared_not_sent', current: true, created_at: '2026-10-10T00:00:00.000Z' }];
    render(<ProgrammeEmployerEngagement {...props(programme(), [typed])} contacts={[contact]} />);
    const link = await screen.findByRole('link', { name: 'Open in my email' });
    await waitFor(() => expect(link).toHaveAttribute('href', `mailto:sam%40cafe.test?subject=Hiring%20%26%20help&body=${encodeURIComponent('Hello Sam,\r\n\r\nCould we help with hiring this spring?')}`));
    expect(screen.queryByRole('button', { name: /^Write to/ })).toBeNull();
    expect(mocks.invoke.mock.calls.filter(([, options]) => options.body.action === 'prepare')).toHaveLength(0);
  });

  it('retains and retries the exact engagement plan after an unconfirmed save', async () => {
    mocks.invoke.mockImplementationOnce(async (name: string, { body }: { body: Record<string, unknown> }) => {
      if (name === 'rev-programme-employer-discovery' && body.action === 'status') return { data: { available: true, provider: 'Companies House' }, error: null };
      throw new Error(`Unexpected initial call ${name}`);
    });
    const originalImplementation = mocks.invoke.getMockImplementation();
    await renderEngagement(<ProgrammeEmployerEngagement {...props(programme(), [employer])} />);
    await screen.findByRole('heading', { name: 'Calls, meetings and next step' });
    mocks.invoke.mockImplementation(async (name: string, { body }: { body: Record<string, unknown> }) => {
      if (name === 'rev-programme-employer-engagement-save') {
        return { data: null, error: { context: new Response(JSON.stringify({ error: 'denied' }), { status: 409 }) } };
      }
      return originalImplementation?.(name, { body });
    });
    const plan = screen.getByRole('button', { name: 'Save next step' }).closest('form');
    if (!plan) throw new Error('Engagement plan form missing');
    fireEvent.change(within(plan).getByLabelText('Next action'), { target: { value: 'Call the employer on Friday' } });
    fireEvent.click(within(plan).getByRole('button', { name: 'Save next step' }));
    expect(await screen.findByRole('alert')).toHaveTextContent('save not confirmed');
    const firstSave = mocks.invoke.mock.calls.find(([name]) => name === 'rev-programme-employer-engagement-save')?.[1].body;
    expect(firstSave).toBeTruthy();
    mocks.invoke.mockImplementation(async (name: string, { body }: { body: Record<string, unknown> }) => {
      if (name === 'rev-programme-employer-engagement-save') return { data: { operation: body.operation, recordId: employerId, workspaceId, programmeId, version: 1, duplicate: false }, error: null };
      if (name === 'rev-programme-employer-discovery' && body.action === 'status') return { data: { available: true, provider: 'Companies House' }, error: null };
      if (name === 'rev-programme-employer-outreach-draft' && body.action === 'status') return { data: { available: false, model: null }, error: null };
      throw new Error(`Unexpected call ${name}`);
    });
    fireEvent.click(screen.getByRole('button', { name: 'Retry exact saved change' }));
    await waitFor(() => expect(mocks.invoke.mock.calls.filter(([name]) => name === 'rev-programme-employer-engagement-save')).toHaveLength(2));
    const secondSave = mocks.invoke.mock.calls.filter(([name]) => name === 'rev-programme-employer-engagement-save')[1][1].body;
    expect(secondSave).toEqual(firstSave);
  });

  it('drops a late search response after programme switching', async () => {
    let resolveSearch!: (value: unknown) => void;
    const deferred = new Promise((resolve) => { resolveSearch = resolve; });
    mocks.invoke.mockImplementation(async (name: string, { body }: { body: Record<string, unknown> }) => {
      if (name === 'rev-programme-employer-discovery' && body.action === 'status') return { data: { available: true, provider: 'Companies House' }, error: null };
      if (name === 'rev-programme-employer-outreach-draft' && body.action === 'status') return { data: { available: false, model: null }, error: null };
      if (name === 'rev-programme-employer-discovery' && body.action === 'search') return deferred;
      throw new Error(`Unexpected call ${name}`);
    });
    const { rerender } = await renderEngagement(<ProgrammeEmployerEngagement {...props()} />);
    fireEvent.click(await screen.findByRole('button', { name: 'SEARCH COMPANIES HOUSE' }));
    rerender(<ProgrammeEmployerEngagement {...props(programme(secondProgrammeId))} />);
    resolveSearch({ data: { searchId, status: 'succeeded', results: [candidate], errorCode: null, retrievedAt: candidate.retrievedAt }, error: null });
    const searchDisclosure = screen.getByText('Find employers', { selector: 'summary' }).closest('details')!;
    await waitFor(() => expect(searchDisclosure).not.toHaveAttribute('open'));
    fireEvent.click(within(searchDisclosure).getByText('Find employers', { selector: 'summary' }));
    expect(within(searchDisclosure).getByRole('heading', { name: 'Find employers' })).toBeVisible();
    expect(screen.queryByRole('heading', { name: candidate.name })).toBeNull();
    expect(screen.getByText(/No discovery results are ready for review/)).toBeVisible();
  });

  it('shows prepared-not-sent controls and keeps suppressed contacts unavailable', async () => {
    const contactId = '66666666-6666-4666-8666-666666666666';
    mocks.rows.programme_hub_outreach_settings = [{ id: '77777777-7777-4777-8777-777777777777', workspace_id: workspaceId, programme_id: programmeId, offer_summary: 'We provide practical recruitment support to local employers.', version: 1 }];
    mocks.outreachAvailable = true;
    await renderEngagement(<ProgrammeEmployerEngagement {...props(programme(), [employer])} contacts={[{
      id: contactId, workspaceId, programmeId, employerId, contactKey: 'CONTACT-1', preferredName: 'Suppressed Contact',
      roleTitle: null, businessEmail: 'contact@example.test', businessPhone: null, suppressed: true,
      suppressionReasonKey: 'do_not_contact', active: true, version: 1,
    }]} />);
    const outreach = (await screen.findByRole('heading', { name: 'Write an email with AI' })).closest('section');
    if (!outreach) throw new Error('Outreach section missing');
    expect(within(outreach).getByRole('option', { name: 'Suppressed Contact, contact@example.test (do not contact)' })).toBeDisabled();
    expect(screen.queryByRole('button', { name: /^send/i })).toBeNull();
  });
  it.each([
    ['Save next step', 'engagement', 'Employer engagement plan saved.'],
    ['Save record', 'engagement_event', 'Engagement history added as a manual record. Nothing was sent by REV.'],
    ['Save offer', 'outreach_settings', 'Programme offer summary saved.'],
    ['Save email', 'draft_revision', 'Outreach draft revision saved. Nothing was sent.'],
  ])('shows saving and confirmation inside the %s form', async (buttonName, operation, confirmation) => {
    const draftId = '77777777-7777-4777-8777-777777777777';
    mocks.rows.programme_hub_employer_outreach_drafts = [{ id: draftId, root_draft_id: draftId, workspace_id: workspaceId, programme_id: programmeId, employer_id: employerId, employer_contact_id: null, revision: 1, subject: 'Introduction', body: 'Our programme helps local employers with suitable introductions.', status: 'prepared_not_sent', current: true, created_at: '2026-10-10T00:00:00.000Z' }];
    let resolveSave!: (value: unknown) => void;
    const statuses = mocks.invoke.getMockImplementation()!;
    mocks.invoke.mockImplementation((name: string, options: { body: Record<string, unknown> }) => name === 'rev-programme-employer-engagement-save'
      ? new Promise((resolve) => { resolveSave = resolve; }) : statuses(name, options));
    await renderEngagement(<ProgrammeEmployerEngagement {...props(programme(), [employer])} />);
    const button = await screen.findByRole('button', { name: buttonName });
    const form = button.closest('form')!;
    if (operation === 'engagement_event') fireEvent.change(within(form).getByLabelText('What happened'), { target: { value: 'Discussed recruitment needs.' } });
    if (operation === 'outreach_settings') fireEvent.change(within(form).getByLabelText('What we offer employers', { selector: 'textarea' }), { target: { value: 'We support employers with suitable candidate introductions.' } });
    fireEvent.click(button);
    expect(await within(form).findByRole('button', { name: 'Saving...' })).toBeDisabled();
    const call = mocks.invoke.mock.calls.find(([name]) => name === 'rev-programme-employer-engagement-save');
    expect(call?.[1].body.operation).toBe(operation);
    resolveSave({ data: { operation, recordId: draftId, workspaceId, programmeId, version: 1, duplicate: false }, error: null });
    expect(await within(form).findByText(confirmation)).toBeVisible();
    expect(screen.getAllByText(confirmation)).toHaveLength(1);
    expect(within(form).getByRole('button', { name: buttonName })).toBeEnabled();
  });

  it('keeps short-offer validation next to the offer button without invoking a save', async () => {
    await renderEngagement(<ProgrammeEmployerEngagement {...props()} />);
    const button = await screen.findByRole('button', { name: 'Save offer' });
    const form = button.closest('form')!;
    fireEvent.change(within(form).getByLabelText('What we offer employers', { selector: 'textarea' }), { target: { value: 'Too short' } });
    fireEvent.click(button);
    expect(await within(form).findByRole('alert')).toHaveTextContent('at least 20 characters');
    expect(mocks.invoke.mock.calls.filter(([name]) => name === 'rev-programme-employer-engagement-save')).toHaveLength(0);
  });

});
