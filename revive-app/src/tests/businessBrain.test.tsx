// @vitest-environment jsdom
import '@testing-library/jest-dom/vitest';
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const ws = '11111111-1111-4111-8111-111111111111';
const svc = '22222222-2222-4222-8222-222222222222';
const mocks = vi.hoisted(() => ({ rpc: vi.fn(), invoke: vi.fn() }));
vi.mock('@/data/supabaseClient', () => ({ supabaseClient: { rpc: mocks.rpc, functions: { invoke: mocks.invoke } } }));

import { BusinessBrainEditor } from '@/components/BusinessBrainEditor';
import { brainScore, cleanBrain, EMPTY_BRAIN, mergeSuggestions, parseBrain } from '@/services/businessBrainService';
import { briefFromBrain } from '@/components/LeadFindPanel';
import { DEFAULT_BRIEF } from '@/services/leadFinder';

const stored = (canEdit = true) => ({
  canEdit,
  profile: { businessName: 'Acme Garage', description: '', website: 'acmegarage.co.uk', industry: null, targetCustomers: '', serviceAreas: ['United Kingdom', 'Leeds'],
    openingHours: { mon: '9-5', bad: 'x' }, differentiators: [], brandVoice: '', phone: null, contactEmail: null, address: null, tone: 'loud',
    emailSignature: null, faqs: [{ q: 'MOT?', a: 'Yes' }, { q: 1 }], neverSay: [], leadSector: 'garages', leadKeywords: null, version: 3, updatedAt: '2026-12-21T10:00:00Z' },
  services: [{ id: svc, name: 'MOT', description: '', priceInformation: null }],
});

describe('Business Brain helpers', () => {
  it('reads the stored brain and drops anything malformed', () => {
    const s = parseBrain(stored());
    expect(s.canEdit).toBe(true);
    expect(s.version).toBe(3);
    expect(s.brain.tone).toBe('');
    expect(s.brain.openingHours).toEqual({ mon: '9-5' });
    expect(s.brain.faqs).toEqual([{ q: 'MOT?', a: 'Yes' }]);
    expect(s.brain.services).toEqual([{ id: svc, name: 'MOT', description: '', priceInformation: '' }]);
    expect(parseBrain({ canEdit: true, profile: null, services: [] }).brain).toEqual(EMPTY_BRAIN);
  });

  it('scores what is filled in and says what to add next', () => {
    expect(brainScore(EMPTY_BRAIN).percent).toBe(0);
    const s = brainScore({ ...EMPTY_BRAIN, businessName: 'Acme', description: 'Family-run garage in Leeds.' });
    expect(s.percent).toBe(20);
    expect(s.missing[0].label).toBe('At least one service');
  });

  it('website suggestions only fill empty boxes and add new services', () => {
    const b = { ...EMPTY_BRAIN, businessName: 'My name', services: [{ name: 'MOT', description: '', priceInformation: '' }] };
    const { brain, filled } = mergeSuggestions(b, { businessName: 'Their title', phone: '0113', services: [{ name: 'mot', description: '', priceInformation: '' }, { name: 'Tyres', description: '', priceInformation: '' }] });
    expect(brain.businessName).toBe('My name');
    expect(brain.phone).toBe('0113');
    expect(brain.services.map(s => s.name)).toEqual(['MOT', 'Tyres']);
    expect(filled).toEqual(['phone', 'services']);
  });

  it('cleans before saving: trims, drops blanks and duplicates', () => {
    const c = cleanBrain({ ...EMPTY_BRAIN, businessName: ' Acme ', serviceAreas: ['Leeds', ' ', 'Leeds'], contactEmail: 'INFO@Acme.co.uk ',
      faqs: [{ q: 'a', a: '' }, { q: ' Q ', a: ' A ' }], services: [{ name: ' ', description: '', priceInformation: '' }], openingHours: { mon: ' ', tue: ' 9-5 ' } });
    expect(c.businessName).toBe('Acme');
    expect(c.serviceAreas).toEqual(['Leeds']);
    expect(c.contactEmail).toBe('info@acme.co.uk');
    expect(c.faqs).toEqual([{ q: 'Q', a: 'A' }]);
    expect(c.services).toEqual([]);
    expect(c.openingHours).toEqual({ tue: '9-5' });
  });

  it('a new lead brief starts from Your business, skipping countries as towns', () => {
    const b = briefFromBrain(DEFAULT_BRIEF, { leadSector: 'garages', leadKeywords: 'mobile', serviceAreas: ['United Kingdom', 'Leeds'] });
    expect(b).toMatchObject({ sector: 'garages', keywords: 'mobile', area: 'Leeds' });
    expect(briefFromBrain({ ...DEFAULT_BRIEF, sector: 'roofing', area: 'York' }, { leadSector: 'garages', leadKeywords: '', serviceAreas: ['Leeds'] })).toMatchObject({ sector: 'roofing', area: 'York' });
    expect(briefFromBrain(DEFAULT_BRIEF, { leadSector: 'not-a-sector', leadKeywords: '', serviceAreas: [] }).sector).toBe('');
  });
});

describe('Your business page', () => {
  beforeEach(() => {
    mocks.rpc.mockReset(); mocks.invoke.mockReset();
  });
  afterEach(cleanup);

  it('owner fills from the website, edits and saves with the version and email option', async () => {
    mocks.rpc.mockImplementation(async (name: string) => (name === 'get_rev_business_brain' ? { data: stored(), error: null } : { data: { version: 4 }, error: null }));
    mocks.invoke.mockResolvedValue({ data: { suggestions: { phone: '0113 496 0000', address: '1 Mill Lane, Leeds', services: [{ name: 'Servicing' }] } }, error: null });
    render(<BusinessBrainEditor workspaceId={ws} />);
    expect(await screen.findByRole('heading', { name: 'Your business' })).toBeInTheDocument();
    expect(screen.getByText(/% complete/)).toBeInTheDocument();

    fireEvent.click(screen.getByRole('button', { name: 'FILL FROM MY WEBSITE' }));
    expect(await screen.findByText(/Filled in from your website: phone, address, services/)).toBeInTheDocument();
    expect(mocks.invoke).toHaveBeenCalledWith('rev-business-brain-fill', { body: { workspaceId: ws, website: 'acmegarage.co.uk' } });
    expect(screen.getByLabelText('Phone')).toHaveValue('0113 496 0000');

    fireEvent.click(screen.getByRole('tab', { name: 'HOW YOU SOUND' }));
    fireEvent.click(screen.getByText('Straight to the point'));
    fireEvent.change(screen.getByLabelText('Email sign-off'), { target: { value: 'Sam\nAcme Garage' } });
    fireEvent.click(screen.getByRole('button', { name: 'SAVE' }));

    await waitFor(() => expect(mocks.rpc).toHaveBeenCalledWith('save_rev_business_brain', expect.anything()));
    const args = mocks.rpc.mock.calls.find(c => c[0] === 'save_rev_business_brain')![1];
    expect(args).toMatchObject({ target_workspace_id: ws, apply_to_email: true, expected_version: 3 });
    expect(args.new_profile).toMatchObject({ businessName: 'Acme Garage', tone: 'direct', emailSignature: 'Sam\nAcme Garage', phone: '0113 496 0000', leadSector: 'garages' });
    expect(args.new_services).toEqual([{ id: svc, name: 'MOT', description: '', priceInformation: '' }, { name: 'Servicing', description: '', priceInformation: '' }]);
    expect(await screen.findByText(/Saved. Your emails now use/)).toBeInTheDocument();
  });

  it('team members see the page but cannot change it', async () => {
    mocks.rpc.mockResolvedValue({ data: stored(false), error: null });
    render(<BusinessBrainEditor workspaceId={ws} />);
    expect(await screen.findByText('Only owners and admins can change this page.')).toBeInTheDocument();
    expect(screen.getByLabelText('Business name')).toBeDisabled();
    expect(screen.queryByRole('button', { name: /SAVE/ })).not.toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'FILL FROM MY WEBSITE' })).not.toBeInTheDocument();
  });

  it('shows a plain message when someone else saved first', async () => {
    mocks.rpc.mockImplementation(async (name: string) => (name === 'get_rev_business_brain' ? { data: stored(), error: null } : { data: null, error: { message: 'Changed by someone else. Refresh and try again.' } }));
    render(<BusinessBrainEditor workspaceId={ws} />);
    fireEvent.change(await screen.findByLabelText('Business name'), { target: { value: 'Acme Garage Ltd' } });
    fireEvent.click(screen.getByRole('button', { name: 'SAVE' }));
    expect(await screen.findByText('Someone else just changed this page. Refresh and try again.')).toBeInTheDocument();
  });
});

import { draftInYourTone } from '@/services/preparedFollowUpDraft';
describe('REV drafts use your tone and sign-off', () => {
  const base = { workspaceId: ws, businessName: 'Acme', description: '', targetCustomers: '', serviceAreas: [], openingHours: {}, differentiators: [], brandVoice: '', createdAt: '', updatedAt: '' };
  it('keeps the original wording when no tone is set', () => {
    expect(draftInYourTone(base, 'Sam', 'Body.', 'Acme')).toBe('Hi Sam,\n\nBody.\n\nBest,\nAcme');
  });
  it('professional tone and a saved signature', () => {
    expect(draftInYourTone({ ...base, tone: 'professional', emailSignature: 'Sam Patel\nAcme Garage' }, 'there', 'Body.', 'Acme'))
      .toBe('Dear Sir or Madam,\n\nBody.\n\nKind regards,\nSam Patel\nAcme Garage');
  });
});
