// @vitest-environment jsdom
import '@testing-library/jest-dom/vitest';
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
vi.mock('@/data/supabaseClient', () => ({ supabaseClient: null }));
import { EmailCampaignsPanel } from '@/components/email/EmailCampaignsPanel';
import { personalise, sendingDays, type Campaign, type CampaignsState, type EmailCampaignsApi } from '@/services/emailCampaignsClient';

const ws = '11111111-1111-4111-8111-111111111111', cid = '55555555-5555-4555-8555-555555555555';
const settings = { ready: true, senderEmail: 'info@revivementors.com', senderName: 'Revive Mentors', businessAddress: '1 High St, Leeds', signature: 'Mike', campaignDailyLimit: 300, sendFromHour: 9, sendUntilHour: 17, steps: { mailbox: true, allowed: true, details: true, on: true } };
const state = (over: Partial<CampaignsState> = {}): CampaignsState => ({ campaigns: [], settings, files: [], ...over });
const preview = { will_send: 128, skipped: { suppressed: 2, not_company: 1, in_sequence: 0 }, sample: [{ email: 'jo@acme.co.uk', contact_name: 'Jo Bloggs', company: 'Acme Ltd', opener: null }, { email: 'sam@bright.co.uk', contact_name: 'Bright Care Ltd', company: 'Bright Care Ltd', opener: null }] };
const api = (s: CampaignsState) => {
  const call = vi.fn(async (body: Record<string, unknown>) => {
    if (body.action === 'save') return { ok: true as const, data: { campaign_id: cid, version: 1 } };
    if (body.action === 'preview') return { ok: true as const, data: preview };
    if (body.action === 'people') return { ok: true as const, data: { people: [
      { contact_id: 'c1', email: 'jo@acme.co.uk', contact_name: 'Jo Bloggs', company: 'Acme Ltd', reason: null, customer: false, score: 82, business: true },
      { contact_id: 'c2', email: 'sam@bright.co.uk', contact_name: 'Sam', company: 'Bright Care Ltd', reason: null, customer: false, score: 75, business: true },
      { contact_id: 'c3', email: 'pat@gmail.com', contact_name: 'Pat', company: null, reason: 'not_company', customer: false, score: 90, business: false }] } };
    if (body.action === 'start') return { ok: true as const, data: { recipients: 128 } };
    if (body.action === 'test') return { ok: true as const, data: { to: 'info@revivementors.com' } };
    return { ok: true as const, data: {} };
  });
  return { load: vi.fn(async () => s), call, upload: vi.fn() } as unknown as EmailCampaignsApi & { call: typeof call };
};
afterEach(() => { cleanup(); vi.clearAllMocks(); });
const sending: Campaign = { id: cid, name: 'January offer', subject: 'Hi', body: 'Hello', attachmentIds: [], audience: { groups: ['leads'], stages: [], skipInSequence: true, list: 'all', kind: 'any', contactIds: [] }, status: 'sending', version: 2,
  sendAfter: '2026-01-01T09:00:00Z', startedAt: '2026-01-01T09:00:00Z', finishedAt: null, createdAt: '2026-01-01T09:00:00Z', total: 100, waiting: 60, sent: 38, failed: 2, blocked: 0, replied: 4, unsubscribed: 1, testsWaiting: 0, skipped: {} };

describe('Email campaigns panel', () => {
  it('write, pick who, check the personalised preview, then send after a confirm', async () => {
    const a = api(state()); render(<EmailCampaignsPanel workspaceId={ws} api={a} />);
    fireEvent.click(await screen.findByRole('button', { name: '+ New campaign' }));
    fireEvent.change(screen.getByLabelText(/Campaign name/), { target: { value: 'January offer' } });
    fireEvent.click(screen.getByRole('button', { name: 'Offer' }));
    fireEvent.click(screen.getByRole('button', { name: 'Next: who gets it' }));
    await waitFor(() => expect(a.call).toHaveBeenCalledWith(expect.objectContaining({ action: 'save', campaignId: null, name: 'January offer', expectedVersion: 0, audience: { groups: ['leads'], stages: [], skipInSequence: true, list: 'all', kind: 'any', contactIds: [] } })));
    expect(await screen.findByText(/people will get it/)).toHaveTextContent('128');
    expect(screen.getByText(/Left out/)).toHaveTextContent('2 unsubscribed or blocked · 1 not a company (UK rules)');
    fireEvent.click(screen.getByRole('button', { name: /Everyone/ }));
    await waitFor(() => expect(a.call).toHaveBeenCalledWith(expect.objectContaining({ action: 'preview', audience: { groups: ['leads', 'customers'], stages: [], skipInSequence: true, list: 'all', kind: 'any', contactIds: [] } })));
    fireEvent.click(screen.getByRole('button', { name: 'Next: check & send' }));
    const mail = await screen.findByLabelText('Email preview');
    expect(mail).toHaveTextContent('Something for Acme Ltd'); expect(mail).toHaveTextContent('Hi Jo,'); expect(mail).toHaveTextContent('jo@acme.co.uk (only them)'); expect(mail).toHaveTextContent('Unsubscribe');
    fireEvent.click(screen.getByRole('button', { name: 'Next person' }));
    expect(screen.getByLabelText('Email preview')).toHaveTextContent('Hi there,');
    expect(screen.getByText(/Takes about|Done the same day/)).toHaveTextContent('Done the same day.');
    fireEvent.click(screen.getByRole('button', { name: 'Send to 128 people' }));
    expect(a.call).not.toHaveBeenCalledWith(expect.objectContaining({ action: 'start' }));
    fireEvent.click(screen.getByRole('button', { name: 'Yes, send' }));
    await waitFor(() => expect(a.call).toHaveBeenCalledWith(expect.objectContaining({ action: 'start', campaignId: cid, sendAfter: null, expectedVersion: 1 })));
    expect(await screen.findByText(/Sending: 128 people/)).toBeInTheDocument();
  });
  it('a test goes to your own mailbox', async () => {
    const a = api(state()); render(<EmailCampaignsPanel workspaceId={ws} api={a} />);
    fireEvent.click(await screen.findByRole('button', { name: '+ New campaign' }));
    fireEvent.change(screen.getByLabelText(/Campaign name/), { target: { value: 'X' } });
    fireEvent.click(screen.getByRole('button', { name: 'Check-in' }));
    fireEvent.click(screen.getByRole('button', { name: 'Next: who gets it' }));
    fireEvent.click(await screen.findByRole('button', { name: 'Next: check & send' }));
    fireEvent.click(await screen.findByRole('button', { name: 'Send me a test' }));
    expect((await screen.findAllByText(/Test on its way to info@revivementors.com/)).length).toBeGreaterThan(0);
  });
  it('cannot send until sending is ready', async () => {
    const a = api(state({ settings: { ...settings, ready: false, senderEmail: null, steps: { mailbox: false, allowed: false, details: true, on: true } } })); render(<EmailCampaignsPanel workspaceId={ws} api={a} />);
    expect(await screen.findByText(/To send, finish these/)).toBeInTheDocument();
    expect(screen.getByText(/Connect your Outlook/)).toHaveTextContent('Connect your Outlook (REV page)');
    fireEvent.click(screen.getByRole('button', { name: '+ New campaign' }));
    fireEvent.change(screen.getByLabelText(/Campaign name/), { target: { value: 'X' } });
    fireEvent.click(screen.getByRole('button', { name: 'News' }));
    fireEvent.click(screen.getByRole('button', { name: 'Next: who gets it' }));
    fireEvent.click(await screen.findByRole('button', { name: 'Next: check & send' }));
    expect(await screen.findByRole('button', { name: 'Send to 128 people' })).toBeDisabled();
    expect(screen.getByText(/To send, finish these/)).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Send me a test' })).toBeDisabled();
  });
  it('shows progress and numbers; Stop asks first', async () => {
    const a = api(state({ campaigns: [sending] })); render(<EmailCampaignsPanel workspaceId={ws} api={a} />);
    expect(await screen.findByRole('progressbar')).toHaveAttribute('aria-valuenow', '40');
    expect(screen.getByText(/of 100 sent/)).toHaveTextContent('38 of 100 sent'); expect(screen.getByText(/not delivered/)).toHaveTextContent('2 not delivered');
    fireEvent.click(screen.getByRole('button', { name: 'Stop' }));
    expect(a.call).not.toHaveBeenCalled();
    fireEvent.click(screen.getByRole('button', { name: 'Yes, stop' }));
    await waitFor(() => expect(a.call).toHaveBeenCalledWith({ workspaceId: ws, action: 'cancel', campaignId: cid }));
  });
});
describe('campaign helpers', () => {
  it('personalises like the sender and estimates days', () => {
    expect(personalise('Hi {{first_name}}, {{company}}', { contact_name: 'Acme Ltd', company: 'Acme Ltd', opener: null })).toBe('Hi there, Acme Ltd');
    expect(personalise('{{opener}}\n\nHi', { contact_name: 'Jo', company: null, opener: null })).toBe('Hi');
    expect(sendingDays(300, 300, 9, 17)).toBe(1); expect(sendingDays(900, 300, 9, 17)).toBe(3); expect(sendingDays(50, 30, 9, 17)).toBe(2);
  });
  it('one tap picks a ready-made list, and people can be unticked', async () => {
    const a = api(state()); render(<EmailCampaignsPanel workspaceId={ws} api={a} />);
    fireEvent.click(await screen.findByRole('button', { name: '+ New campaign' }));
    fireEvent.change(screen.getByLabelText(/Campaign name/), { target: { value: 'Top' } });
    fireEvent.click(screen.getByRole('button', { name: 'Offer' }));
    fireEvent.click(screen.getByRole('button', { name: 'Next: who gets it' }));
    fireEvent.click(await screen.findByRole('button', { name: /Top leads/ }));
    await waitFor(() => expect(a.call).toHaveBeenCalledWith(expect.objectContaining({ action: 'preview', audience: expect.objectContaining({ groups: ['leads'], list: 'top' }) })));
    fireEvent.click(screen.getByRole('button', { name: 'Individuals' }));
    expect(screen.getByText(/individuals can only get marketing emails if they're your customers/)).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: 'Businesses' }));
    fireEvent.click(screen.getByRole('button', { name: /See who/ }));
    await waitFor(() => expect(a.call).toHaveBeenCalledWith(expect.objectContaining({ action: 'people', audience: expect.objectContaining({ list: 'top', kind: 'business' }) })));
    expect(await screen.findByLabelText('Send to Pat')).toBeDisabled();
    expect(screen.getByText(/Individual lead \(UK rules\)/)).toBeInTheDocument();
    fireEvent.click(screen.getByLabelText('Send to Jo Bloggs'));
    await waitFor(() => expect(a.call).toHaveBeenCalledWith(expect.objectContaining({ action: 'preview', audience: expect.objectContaining({ list: 'picked', contactIds: ['c2'] }) })));
    expect(screen.getByLabelText('Send to Jo Bloggs')).not.toBeChecked(); expect(screen.getByLabelText('Send to Sam')).toBeChecked();
    expect(screen.getByText(/Your own pick:/).parentElement).toHaveTextContent('1 ticked');
    fireEvent.click(screen.getByRole('button', { name: 'Undo my changes' }));
    await waitFor(() => expect(screen.getByRole('button', { name: /Top leads/ })).toHaveAttribute('aria-pressed', 'true'));
  });
});
