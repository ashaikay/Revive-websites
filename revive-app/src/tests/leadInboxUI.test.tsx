// @vitest-environment jsdom
import '@testing-library/jest-dom/vitest';
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
vi.mock('@/data/supabaseClient', () => ({ supabaseClient: null }));
import { LeadInboxPanel } from '@/components/inbox/LeadInboxPanel';
import { groupConversations, pickFreeTimes, timesText, urgentFirst, type AssistantDraft, type InboxState, type LeadInboxApi, type PrepareResult } from '@/services/leadInboxClient';

const ws = '11111111-1111-4111-8111-111111111111';
const c1 = '22222222-2222-4222-8222-222222222222', c2 = '33333333-3333-4333-8333-333333333333';
const m1 = '44444444-4444-4444-8444-444444444444';
const prepared: AssistantDraft = { kind: 'service', urgent: true, reason: 'Wants to move a booking.', nextStep: 'Check the diary.', reply: 'Hi Jo, I will check and come back to you.' };
const now = Date.now();
const iso = (minsAgo: number) => new Date(now - minsAgo * 60000).toISOString();
const state = (over: Partial<InboxState> = {}): InboxState => ({
  mailbox: 'info@revivementors.com', status: 'on', checkedAt: iso(1),
  conversations: [{ contactId: c1, name: 'Jo Smith', company: 'Acme Ltd', email: 'jo@acme.test', opportunityId: null, unread: 1, lastAt: iso(5),
    messages: [{ id: m1, direction: 'in', subject: 'Re: Quick idea', body: 'Yes, call me next week.', at: iso(5), status: 'new' }] }],
  ...over,
});
const api = (s: InboxState, reply: Awaited<ReturnType<LeadInboxApi['reply']>> = { ok: true }) => ({
  load: vi.fn(async (_w: string) => s),
  reply: vi.fn(async (_w: string, _m: string, _b: string, _r: string) => reply),
  setStatus: vi.fn(async (_w: string, _m: string, _s: 'new' | 'done') => true),
  freeTimes: vi.fn(async (_w: string) => [{ startAt: '2030-01-08T10:00:00.000Z', endAt: '2030-01-08T10:30:00.000Z' }]),
  doNotContact: vi.fn(async (_w: string, _c: string) => true),
  prepare: vi.fn(async (_w: string, _m: string): Promise<PrepareResult> => ({ ok: true, draft: prepared })),
  setAssistant: vi.fn(async (_w: string, _e: boolean) => true),
});
afterEach(() => { cleanup(); vi.clearAllMocks(); });

describe('Leads Inbox', () => {
  it('asks for Reconnect until the mailbox lets REV read replies', async () => {
    render(<LeadInboxPanel workspaceId={ws} api={api(state({ status: 'needs_permission', conversations: [] }))} />);
    expect(await screen.findByRole('alert')).toHaveTextContent('Press Reconnect');
  });
  it('shows an empty state with no replies, and a connect hint with no mailbox', async () => {
    render(<LeadInboxPanel workspaceId={ws} api={api(state({ conversations: [] }))} />);
    expect(await screen.findByText('No replies yet. When a lead writes back, it shows here.')).toBeInTheDocument();
    cleanup();
    render(<LeadInboxPanel workspaceId={ws} api={api(state({ mailbox: null, status: null, conversations: [] }))} />);
    expect(await screen.findByText('Open Outlook settings at the top of this page to connect, and replies from your leads show here.')).toBeInTheDocument();
  });
  it('opens a conversation, adds free times and sends a reply to the latest message', async () => {
    const a = api(state());
    render(<LeadInboxPanel workspaceId={ws} api={a} />);
    expect(await screen.findByText('1 new')).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: 'Open conversation with Jo Smith' }));
    expect(screen.getByText('Yes, call me next week.')).toBeInTheDocument();
    const send = screen.getByRole('button', { name: 'Send reply' });
    expect(send).toBeDisabled();
    fireEvent.click(screen.getByRole('button', { name: 'Add my free times' }));
    await waitFor(() => expect((screen.getByLabelText('Your reply') as HTMLTextAreaElement).value).toContain('Would any of these times suit you'));
    fireEvent.click(send);
    await waitFor(() => expect(a.reply).toHaveBeenCalledTimes(1));
    expect(a.reply.mock.calls[0][1]).toBe(m1);
    expect(await screen.findByText('Sent from your Outlook.')).toBeInTheDocument();
  });
  it('puts someone on the do-not-contact list after a yes, and says so once they are on it', async () => {
    const a = api(state());
    render(<LeadInboxPanel workspaceId={ws} api={a} />);
    fireEvent.click(await screen.findByRole('button', { name: 'Open conversation with Jo Smith' }));
    fireEvent.click(screen.getByRole('button', { name: 'Do not contact' }));
    expect(a.doNotContact).not.toHaveBeenCalled();
    a.load.mockResolvedValue(state({ conversations: [{ ...state().conversations[0], blocked: true }] }));
    fireEvent.click(screen.getByRole('button', { name: 'Yes, do not contact' }));
    expect(await screen.findByText('On your do-not-contact list. Follow-ups and campaigns are off.')).toBeInTheDocument();
    expect(a.doNotContact).toHaveBeenCalledWith(ws, c1);
    expect(screen.queryByRole('button', { name: 'Do not contact' })).not.toBeInTheDocument();
  });
  it('explains a refused reply and keeps the text', async () => {
    const a = api(state(), { ok: false, code: 'mailbox_unavailable' });
    render(<LeadInboxPanel workspaceId={ws} api={a} />);
    fireEvent.click(await screen.findByRole('button', { name: 'Open conversation with Jo Smith' }));
    fireEvent.change(screen.getByLabelText('Your reply'), { target: { value: 'Tuesday?' } });
    fireEvent.click(screen.getByRole('button', { name: 'Send reply' }));
    expect(await screen.findByRole('alert')).toHaveTextContent('Your Outlook needs reconnecting');
    expect((screen.getByLabelText('Your reply') as HTMLTextAreaElement).value).toBe('Tuesday?');
  });
  it('marks a conversation done', async () => {
    const a = api(state());
    render(<LeadInboxPanel workspaceId={ws} api={a} />);
    fireEvent.click(await screen.findByRole('button', { name: 'Open conversation with Jo Smith' }));
    fireEvent.click(screen.getByRole('button', { name: 'Mark done' }));
    await waitFor(() => expect(a.setStatus).toHaveBeenCalledWith(ws, m1, 'done'));
  });
});

describe('Leads Inbox helpers', () => {
  it('groups messages per person with unread first', () => {
    const row = (id: string, contact: string, mins: number, direction: 'in' | 'out', status: 'new' | 'done' | 'sent') => ({ id, contact_id: contact, opportunity_id: null, direction, subject: null, body: id, received_at: iso(mins), status, from_email: 'x@y.test', from_name: null });
    const out = groupConversations([row('a', c1, 30, 'in', 'done'), row('b', c1, 20, 'out', 'sent'), row('c', c2, 60, 'in', 'new')], [{ id: c1, name: 'Jo', company: null, email: 'jo@acme.test' }]);
    expect(out.map((c) => c.contactId)).toEqual([c2, c1]);
    expect(out[1].messages.map((m) => m.id)).toEqual(['a', 'b']);
    expect(out[0].name).toBe('x@y.test');
  });
  it('picks one free time per day, at least two hours ahead', () => {
    const d = (day: number, h: number) => ({ startAt: `2030-01-${String(day).padStart(2, '0')}T${String(h).padStart(2, '0')}:00:00.000Z`, endAt: '' });
    expect(pickFreeTimes([d(8, 10), d(8, 11), d(9, 9), d(10, 9), d(11, 9)]).map((s) => s.startAt)).toEqual([d(8, 10).startAt, d(9, 9).startAt, d(10, 9).startAt]);
    expect(pickFreeTimes([{ startAt: new Date(now + 3600_000).toISOString(), endAt: '' }])).toEqual([]);
    expect(timesText([])).toBe('');
  });
  it('says who wrote when a colleague replied', () => {
    const row = { id: m1, contact_id: c1, opportunity_id: null, direction: 'in' as const, subject: 'Re: Hi', body: 'Hello', received_at: iso(5), status: 'new' as const, from_name: 'Kim' };
    const contacts = [{ id: c1, name: 'Jo Smith', company: 'Acme Ltd', email: 'Jo@acme.test' }];
    expect(groupConversations([{ ...row, from_email: 'kim@acme.test' }], contacts)[0].messages[0].from).toBe('Kim (kim@acme.test)');
    expect(groupConversations([{ ...row, from_email: 'jo@acme.test' }], contacts)[0].messages[0].from).toBeUndefined();
  });
});

describe('Inbox assistant', () => {
  const open = async () => fireEvent.click(await screen.findByRole('button', { name: 'Open conversation with Jo Smith' }));
  const box = () => (screen.getByLabelText('Your reply') as HTMLTextAreaElement).value;
  it('is not mentioned until it is installed', async () => {
    render(<LeadInboxPanel workspaceId={ws} api={api(state({ assistant: null }))} />);
    await screen.findByText('1 new');
    expect(screen.queryByText(/assistant/i)).toBeNull();
    await open();
    expect(screen.queryByRole('button', { name: 'Prepare a reply' })).toBeNull();
  });
  it('is off until someone turns it on', async () => {
    const a = api(state({ assistant: { enabled: false } }));
    render(<LeadInboxPanel workspaceId={ws} api={a} />);
    fireEvent.click(await screen.findByRole('button', { name: 'Turn on assistant' }));
    await waitFor(() => expect(a.setAssistant).toHaveBeenCalledWith(ws, true));
    expect(a.prepare).not.toHaveBeenCalled();
  });
  it('prepares a reply to check and never sends it by itself', async () => {
    const a = api(state({ assistant: { enabled: true }, drafts: {} }));
    render(<LeadInboxPanel workspaceId={ws} api={a} />);
    await open();
    fireEvent.click(screen.getByRole('button', { name: 'Prepare a reply' }));
    await waitFor(() => expect(box()).toBe(prepared.reply));
    expect(a.prepare).toHaveBeenCalledWith(ws, m1);
    expect(a.reply).not.toHaveBeenCalled();
  });
  it('labels a waiting message and opens it with the prepared reply', async () => {
    render(<LeadInboxPanel workspaceId={ws} api={api(state({ assistant: { enabled: true }, drafts: { [m1]: prepared } }))} />);
    expect(await screen.findByText('Customer service')).toBeInTheDocument();
    expect(screen.getByText('Urgent')).toBeInTheDocument();
    await open();
    expect(box()).toBe(prepared.reply);
    expect(screen.getByText('Wants to move a booking.')).toBeInTheDocument();
  });
  it('stops at the monthly limit and says so', async () => {
    const a = api(state({ assistant: { enabled: true }, drafts: {} }));
    a.prepare.mockResolvedValue({ ok: false, code: 'limit' });
    render(<LeadInboxPanel workspaceId={ws} api={a} />);
    fireEvent.click(await screen.findByRole('button', { name: 'Prepare 1 reply' }));
    expect(await screen.findByRole('alert')).toHaveTextContent('You have used this month’s prepared replies.');
  });
  it('puts urgent messages first', () => {
    const one = state().conversations[0];
    const other = { ...one, contactId: c2, messages: [{ ...one.messages[0], id: 'other' }] };
    expect(urgentFirst([other, one], { [m1]: prepared }).map((c) => c.contactId)).toEqual([c1, c2]);
  });
});
