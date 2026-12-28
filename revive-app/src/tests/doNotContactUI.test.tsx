// @vitest-environment jsdom
import '@testing-library/jest-dom/vitest';
import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const ws = '11111111-1111-4111-8111-111111111111', opp = '55555555-5555-4555-8555-555555555555';
const mocks = vi.hoisted(() => ({ rpc: vi.fn() }));
vi.mock('@/data/supabaseClient', () => ({ supabaseClient: { rpc: mocks.rpc } }));
import { LeadFinder } from '@/components/LeadFinder';

const lead = { opportunityId: opp, title: 'Acme', stage: 'new', source: 'manual_lead', createdAt: '2026-12-19T05:00:00Z', nextActionAt: null,
  name: 'Acme Ltd', company: 'Acme Ltd', email: 'info@acme.test', phone: null, sourceUrl: null, kind: 'business' };
const c = (n: number) => `22222222-2222-4222-8222-22222222222${n}`;
const people = [
  { contactId: c(1), name: 'Jo Smith', company: 'Bravo Ltd', email: 'jo@bravo.test', phone: null, source: 'reply', at: '2026-12-24T09:00:00Z', said: 'No thanks' },
  { contactId: c(2), name: 'Delta Ltd', company: 'Delta Ltd', email: 'info@delta.test', phone: null, source: 'link', at: '2026-12-23T09:00:00Z', said: null },
];
let answers: Record<string, unknown>;

describe('Do not contact', () => {
  beforeEach(() => {
    answers = { list_rev_leads: [lead], list_rev_do_not_contact: people, add_rev_do_not_contact: { contactId: c(3) }, remove_rev_do_not_contact: { contactId: c(1) } };
    mocks.rpc.mockImplementation(async (name: string, args?: { which?: string }) => {
      const a = name === 'list_rev_leads' && args?.which === 'won' ? [] : answers[name];
      return a instanceof Error ? { data: null, error: { message: a.message } } : a === undefined ? { data: null, error: { message: 'x' } } : { data: a, error: null };
    });
  });
  afterEach(() => { cleanup(); vi.clearAllMocks(); });

  it('a lead goes on the list only after a second press', async () => {
    render(<LeadFinder workspaceId={ws} area="customers" canFind={false} />);
    fireEvent.click(await screen.findByRole('button', { name: 'Do not contact' }));
    expect(mocks.rpc).not.toHaveBeenCalledWith('add_rev_do_not_contact', expect.anything());
    answers.list_rev_leads = [];
    fireEvent.click(screen.getByRole('button', { name: 'YES, DO NOT CONTACT' }));
    await screen.findByText(/^No leads yet/);
    expect(screen.getByText('Acme Ltd is on your do-not-contact list. Emails have stopped.')).toBeInTheDocument();
    expect(mocks.rpc).toHaveBeenCalledWith('add_rev_do_not_contact', { target_workspace_id: ws, target_opportunity_id: opp, target_contact_id: null });
  });

  it('the list says how each person got there; only a mistake can be undone', async () => {
    render(<LeadFinder workspaceId={ws} area="customers" canFind={false} view="blocked" />);
    const list = await screen.findByRole('region', { name: 'Do not contact' });
    expect(await within(list).findByText(/Replied “no thanks” · 24 Dec 2026/)).toBeInTheDocument();
    expect(within(list).getByText('“No thanks”')).toBeInTheDocument();
    expect(within(list).getByText(/Pressed unsubscribe/)).toBeInTheDocument();
    expect(within(list).queryByRole('button', { name: 'Added by mistake: Delta Ltd' })).not.toBeInTheDocument();
    fireEvent.click(within(list).getByRole('button', { name: 'Added by mistake: Bravo Ltd' }));
    answers.list_rev_do_not_contact = [people[1]];
    fireEvent.click(within(list).getByRole('button', { name: 'YES, TAKE OFF' }));
    expect(await within(list).findByText('Bravo Ltd is off the list. Emails stay off until you start them again.')).toBeInTheDocument();
    expect(mocks.rpc).toHaveBeenCalledWith('remove_rev_do_not_contact', { target_workspace_id: ws, target_contact_id: c(1) });
  });

  it('explains a refusal, an empty list and a failed load', async () => {
    answers.remove_rev_do_not_contact = new Error('Owner or admin required');
    render(<LeadFinder workspaceId={ws} area="customers" canFind={false} view="blocked" />);
    fireEvent.click(await screen.findByRole('button', { name: 'Added by mistake: Bravo Ltd' }));
    fireEvent.click(screen.getByRole('button', { name: 'YES, TAKE OFF' }));
    expect(await screen.findByText('Only an owner or admin can take someone off the list.')).toBeInTheDocument();
    cleanup(); answers.list_rev_do_not_contact = [];
    render(<LeadFinder workspaceId={ws} area="customers" canFind={false} view="blocked" />);
    expect(await screen.findByText('Nobody is on the list.')).toBeInTheDocument();
    cleanup(); answers.list_rev_do_not_contact = new Error('down');
    render(<LeadFinder workspaceId={ws} area="customers" canFind={false} view="blocked" />);
    await waitFor(() => expect(screen.getByRole('alert')).toHaveTextContent('The list could not be loaded.'));
  });

  it('says why a lookalike is blocked, on the lead and on the list, and lets an owner say it is a different company', async () => {
    const match = { on: 'phone', name: 'Bravo Ltd', email: 'jo@bravo.test' };
    answers.list_rev_leads = [{ ...lead, isCompany: true, blocked: { source: 'match', match } }];
    answers.list_rev_do_not_contact = [...people, { contactId: c(4), name: 'Acme Ltd', company: 'Acme Ltd', email: 'info@acme.test', phone: null, source: 'match', at: '2026-12-24T10:00:00Z', said: null, match }];
    render(<LeadFinder workspaceId={ws} area="customers" canFind={false} />);
    expect(await screen.findByText(/REV won’t email them\. Same phone number as Bravo Ltd \(jo@bravo\.test\), who opted out\./)).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: 'Different company?' }));
    const list = await screen.findByRole('region', { name: 'Do not contact' });
    expect(await within(list).findByText('Same phone number as Bravo Ltd (jo@bravo.test), who opted out.')).toBeInTheDocument();
    fireEvent.click(within(list).getByRole('button', { name: 'Different company: Acme Ltd' }));
    expect(within(list).getByText('Only do this if they are a different company.')).toBeInTheDocument();
    answers.remove_rev_do_not_contact = { contactId: c(4), stillBlocked: true };
    fireEvent.click(within(list).getByRole('button', { name: 'YES, TAKE OFF' }));
    expect(await within(list).findByText(/^Acme Ltd is still on the list/)).toBeInTheDocument();
    expect(mocks.rpc).toHaveBeenCalledWith('remove_rev_do_not_contact', { target_workspace_id: ws, target_contact_id: c(4) });
  });
});
