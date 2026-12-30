// @vitest-environment jsdom
import '@testing-library/jest-dom/vitest';
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
vi.mock('@/data/supabaseClient', () => ({ supabaseClient: null }));
import { EmailSequencesPanel } from '@/components/email/EmailSequencesPanel';
import { UnsubscribePage, unsubscribeTokenFromHash } from '@/components/email/UnsubscribePage';
import { DEFAULT_SETTINGS, type EmailSequencesApi, type EmailSequencesState } from '@/services/emailSequencesClient';

const ws = '11111111-1111-4111-8111-111111111111', tok = '77777777-7777-4777-8777-777777777777';
const state = (over: Partial<EmailSequencesState> = {}): EmailSequencesState => ({ settings: DEFAULT_SETTINGS, sequences: [], enrolments: [], mailboxes: [], ...over });
const api = (s: EmailSequencesState, result: Awaited<ReturnType<EmailSequencesApi["call"]>> = { ok: true }) => ({ load: vi.fn(async (_ws: string) => s), call: vi.fn(async (_fn: Parameters<EmailSequencesApi["call"]>[0], _body: Record<string, unknown>) => result), allowSending: vi.fn(async (_ws: string, _c: string) => 'https://login.microsoftonline.com/x'), connectOutlook: vi.fn(async (_ws: string): Promise<string> => { throw new Error('refused'); }), upload: vi.fn(async (_ws: string, f: File) => ({ ok: true as const, attachment: { id: '88888888-8888-4888-8888-888888888888', name: f.name, mimeType: 'application/pdf', sizeBytes: f.size } })) });
afterEach(() => { cleanup(); vi.clearAllMocks(); });

describe('Follow-up emails panel', () => {
  it('starts off and will not switch on without a sender name and address', async () => {
    const a = api(state()); render(<EmailSequencesPanel workspaceId={ws} api={a} />);
    expect(await screen.findByRole('status')).toHaveTextContent('Sending off');
    expect(screen.getByRole('button', { name: 'Turn sending on' })).toBeDisabled();
    expect(screen.getByText('Nobody yet. Add companies from your Leads list.')).toBeInTheDocument();
  });
  it('connects a Titan mailbox and forgets the password straight away', async () => {
    const a = api(state({ titan: null }), { ok: false, code: 'login_refused' }); render(<EmailSequencesPanel workspaceId={ws} api={a} />);
    fireEvent.click(await screen.findByRole('button', { name: 'Connect Titan' }));
    const password = screen.getByLabelText('Titan password') as HTMLInputElement;
    expect(password.type).toBe('password');
    fireEvent.change(screen.getByLabelText('Titan email address'), { target: { value: 'hello@family.example' } });
    fireEvent.change(password, { target: { value: 'secret-pw' } });
    fireEvent.click(screen.getByRole('button', { name: 'Connect' }));
    expect(await screen.findByRole('alert')).toHaveTextContent('Titan refused that email or password');
    expect(a.call).toHaveBeenCalledWith('rev-email-titan-connect', { workspaceId: ws, action: 'connect', email: 'hello@family.example', password: 'secret-pw' });
    expect((screen.getByLabelText('Titan password') as HTMLInputElement).value).toBe('');
  });
  it('shows the connected Titan mailbox, its limit and a way out', async () => {
    const titan = { connectionId: tok, email: 'hello@family.example' };
    const a = api(state({ titan, settings: { ...DEFAULT_SETTINGS, senderConnectionId: tok, senderEmail: titan.email, senderStatus: 'needs_permission' } })); render(<EmailSequencesPanel workspaceId={ws} api={a} />);
    expect(await screen.findByRole('alert')).toHaveTextContent('Titan is refusing the password');
    expect(screen.queryByRole('button', { name: 'Allow sending' })).not.toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: 'Sender and limits' }));
    expect(screen.getByLabelText('Emails a day (max 50)')).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: 'Disconnect' }));
    await waitFor(() => expect(a.call).toHaveBeenCalledWith('rev-email-titan-connect', { workspaceId: ws, action: 'disconnect' }));
  });
  it('connects Yahoo with an app password, and says so plainly when Yahoo refuses', async () => {
    const a = api(state({ titan: null }), { ok: false, code: 'login_refused' }); render(<EmailSequencesPanel workspaceId={ws} api={a} />);
    fireEvent.click(await screen.findByRole('button', { name: 'Connect Yahoo' }));
    expect(screen.getByRole('link', { name: 'Yahoo account security' })).toHaveAttribute('href', 'https://login.yahoo.com/account/security');
    const type = (email: string) => { fireEvent.change(screen.getByLabelText('Yahoo email address'), { target: { value: email } }); fireEvent.change(screen.getByLabelText('Yahoo app password'), { target: { value: 'abcd efgh ijkl mnop' } }); fireEvent.click(screen.getByRole('button', { name: 'Connect' })); };
    type('jo@oak.example');
    expect(await screen.findByRole('alert')).toHaveTextContent('That is not a Yahoo address');
    expect(a.call).not.toHaveBeenCalled();
    type('jo@yahoo.co.uk');
    await waitFor(() => expect(screen.getByRole('alert')).toHaveTextContent('Use an app password made in your Yahoo account'));
    expect(a.call).toHaveBeenCalledWith('rev-email-titan-connect', { workspaceId: ws, action: 'connect', email: 'jo@yahoo.co.uk', password: 'abcd efgh ijkl mnop' });
  });
  it('holds free addresses to 20 emails a day, and leaves business Outlook at 200', async () => {
    const yahoo = { connectionId: tok, email: 'jo@yahoo.co.uk' };
    const show = async (over: Partial<EmailSequencesState>, email: string) => { render(<EmailSequencesPanel workspaceId={ws} api={api(state({ ...over, settings: { ...DEFAULT_SETTINGS, senderConnectionId: tok, senderEmail: email, senderStatus: 'ok' } }))} />); fireEvent.click(await screen.findByRole('button', { name: 'Sender and limits' })); };
    await show({ titan: yahoo }, yahoo.email);
    expect(screen.getByText('· Yahoo')).toBeInTheDocument(); expect(screen.getByLabelText('Emails a day (max 20)')).toBeInTheDocument(); cleanup();
    await show({ mailboxes: [{ connectionId: tok, email: 'jo@hotmail.co.uk' }] }, 'jo@hotmail.co.uk');
    expect(screen.getByLabelText('Emails a day (max 20)')).toBeInTheDocument(); cleanup();
    await show({ mailboxes: [{ connectionId: tok, email: 'info@oak.example' }] }, 'info@oak.example');
    expect(screen.getByLabelText('Emails a day (max 200)')).toBeInTheDocument();
  });
  it('hides Titan until its database update has been run', async () => {
    render(<EmailSequencesPanel workspaceId={ws} api={api(state())} />);
    await screen.findByRole('status');
    expect(screen.queryByRole('button', { name: 'Connect Titan' })).not.toBeInTheDocument();
  });
  it('shows a business its own emails, not the built-in sales examples', async () => {
    const own = { id: tok, name: 'Free talk: Care homes', active: false, version: 1, steps: [{ delayDays: 0, subject: 'Free talk', body: 'Hello' }] };
    const a = api(state({ sequences: [own] })); render(<EmailSequencesPanel workspaceId={ws} api={a} />);
    fireEvent.click(await screen.findByRole('button', { name: '+ New sequence' }));
    expect(screen.queryByRole('button', { name: /Get noticed|Short follow-up/ })).not.toBeInTheDocument();
    expect(screen.getByLabelText('Name')).toHaveValue('');
    expect(screen.getByLabelText('Active')).not.toBeChecked();
    expect(screen.getByLabelText('Message')).toHaveValue('');
  });
  it('saves a new sequence with the first email straight away', async () => {
    const a = api(state()); render(<EmailSequencesPanel workspaceId={ws} api={a} />);
    fireEvent.click(await screen.findByRole('button', { name: '+ Short follow-up' }));
    fireEvent.click(screen.getByRole('button', { name: 'Save sequence' }));
    await waitFor(() => expect(a.call).toHaveBeenCalledTimes(1));
    const body = a.call.mock.calls[0][1] as Record<string, unknown>;
    expect(body).toMatchObject({ workspaceId: ws, action: 'save', sequenceId: null, name: 'Follow-up', expectedVersion: 0 });
    expect((body.steps as { delayDays: number }[])[0].delayDays).toBe(0);
    expect(await screen.findByText('Sequence saved.')).toBeInTheDocument();
  });
  it('offers a ten-email collaborate template spread over two months', async () => {
    const a = api(state());
    render(<EmailSequencesPanel workspaceId={ws} api={a} />);
    fireEvent.click(await screen.findByRole('button', { name: '+ Get noticed & collaborate (10 emails)' }));
    expect(screen.getByText('Email 10 · day 60')).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: '+ Add email' })).not.toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: 'Save sequence' }));
    await waitFor(() => expect(a.call).toHaveBeenCalledTimes(1));
    const body = a.call.mock.calls[0][1] as { name: string; steps: { delayDays: number }[] };
    expect(body.name).toBe('Get noticed & collaborate');
    expect(body.steps).toHaveLength(10);
    expect(body.steps.map((s) => s.delayDays)).toEqual([0, 3, 7, 11, 16, 21, 28, 35, 45, 60]);
  });
  it('inserts a lead field where the cursor is', async () => {
    const a = api(state());
    render(<EmailSequencesPanel workspaceId={ws} api={a} />);
    fireEvent.click(await screen.findByRole('button', { name: '+ Short follow-up' }));
    const subject = screen.getAllByLabelText('Subject')[0] as HTMLInputElement;
    fireEvent.change(subject, { target: { value: 'Hello ' } });
    subject.focus(); subject.setSelectionRange(6, 6);
    fireEvent.click(screen.getAllByRole('button', { name: 'Company' })[0]);
    expect((screen.getAllByLabelText('Subject')[0] as HTMLInputElement).value).toBe('Hello {{company}}');
  });
  it('attaches a file to an email and saves it with the sequence', async () => {
    const a = api(state());
    render(<EmailSequencesPanel workspaceId={ws} api={a} />);
    fireEvent.click(await screen.findByRole('button', { name: '+ Short follow-up' }));
    const file = new File(['%PDF-1.4'], 'Brochure.pdf', { type: 'application/pdf' });
    fireEvent.change(screen.getByLabelText('Attach a file to email 1'), { target: { files: [file] } });
    expect(await screen.findByText(/Brochure\.pdf/)).toBeInTheDocument();
    expect(a.upload).toHaveBeenCalledWith(ws, file);
    fireEvent.click(screen.getByRole('button', { name: 'Save sequence' }));
    await waitFor(() => expect(a.call).toHaveBeenCalledTimes(1));
    const body = a.call.mock.calls[0][1] as { steps: { attachmentIds?: string[] }[] };
    expect(body.steps[0].attachmentIds).toEqual(['88888888-8888-4888-8888-888888888888']);
    expect(body.steps[1].attachmentIds).toBeUndefined();
  });
  it('refuses files over 2.5 MB before uploading', async () => {
    const a = api(state());
    render(<EmailSequencesPanel workspaceId={ws} api={a} />);
    fireEvent.click(await screen.findByRole('button', { name: '+ Short follow-up' }));
    const big = new File([new Uint8Array(2621441)], 'Big.pdf', { type: 'application/pdf' });
    fireEvent.change(screen.getByLabelText('Attach a file to email 1'), { target: { files: [big] } });
    expect(await screen.findByText('Files can be up to 2.5 MB in total per email.')).toBeInTheDocument();
    expect(a.upload).not.toHaveBeenCalled();
  });
  it('asks for Reconnect when replies cannot be seen yet, and says when they can', async () => {
    const box = { connectionId: tok, email: 'info@revivementors.com' };
    render(<EmailSequencesPanel workspaceId={ws} api={api(state({ mailboxes: [box], settings: { ...DEFAULT_SETTINGS, senderConnectionId: tok, senderEmail: box.email, senderStatus: 'ok', replyCheck: 'needs_permission' } }))} />);
    expect(await screen.findByText('Press Reconnect so REV can see when a lead replies and stop their emails.')).toBeInTheDocument();
    cleanup();
    render(<EmailSequencesPanel workspaceId={ws} api={api(state({ mailboxes: [box], settings: { ...DEFAULT_SETTINGS, senderConnectionId: tok, senderEmail: box.email, senderStatus: 'ok', replyCheck: 'on' } }))} />);
    expect(await screen.findByText(/Replies stop the emails automatically/)).toBeInTheDocument();
  });
  it('switches on once the sender details are there, and shows a refusal plainly', async () => {
    const a = api(state({ settings: { ...DEFAULT_SETTINGS, senderName: 'Bright Care', businessAddress: '1 High St', version: 2 } }), { ok: false, code: 'not_allowed' });
    render(<EmailSequencesPanel workspaceId={ws} api={a} />);
    fireEvent.click(await screen.findByRole('button', { name: 'Turn sending on' }));
    await waitFor(() => expect(a.call).toHaveBeenCalled());
    expect(a.call.mock.calls[0][1]).toMatchObject({ action: 'settings', enabled: true, senderName: 'Bright Care', businessAddress: '1 High St', expectedVersion: 2 });
    expect(await screen.findByRole('alert')).toHaveTextContent('Only an owner or admin can change this.');
  });
  it('lists people in a sequence and can stop one', async () => {
    const a = api(state({ enrolments: [{ id: tok, sequenceId: ws, email: 'jo@acme.co.uk', status: 'active', nextPosition: 2, nextSendAt: '2027-01-05T09:00:00Z' }, { id: ws, sequenceId: ws, email: 'sam@beta.co.uk', status: 'replied', nextPosition: 2, nextSendAt: null }] }));
    render(<EmailSequencesPanel workspaceId={ws} api={a} />);
    expect(await screen.findByText(/In a sequence \(1\)/)).toBeInTheDocument();
    expect(screen.getByText(/Replied/)).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: 'Stop' }));
    await waitFor(() => expect(a.call.mock.calls[0][1]).toEqual({ workspaceId: ws, action: 'stop', enrolmentId: tok }));
  });
});

describe('Follow-up emails: progress, spacing and signature', () => {
  const seq = { id: ws, name: 'Collab', active: true, version: 1, steps: [0, 3, 7].map((d) => ({ delayDays: d, subject: 's', body: 'b' })) };
  it('shows how far a lead has got and when the next email goes', async () => {
    const a = api(state({ sequences: [seq], enrolments: [{ id: tok, sequenceId: ws, email: 'jo@acme.co.uk', status: 'active', nextPosition: 2, nextSendAt: '2027-01-05T09:00:00Z' }] }));
    render(<EmailSequencesPanel workspaceId={ws} api={a} />);
    expect(await screen.findByText(/1 of 3 sent · email 2 on Tue 5 Jan/)).toBeInTheDocument();
  });
  it('will not save two emails on the same day', async () => {
    const a = api(state());
    render(<EmailSequencesPanel workspaceId={ws} api={a} />);
    fireEvent.click(await screen.findByRole('button', { name: '+ Short follow-up' }));
    fireEvent.change(screen.getByLabelText('Days after the first email'), { target: { value: '0' } });
    expect(screen.getByRole('button', { name: 'Save sequence' })).toBeDisabled();
  });
  it('saves a signature with the sender details', async () => {
    const a = api(state({ settings: { ...DEFAULT_SETTINGS, senderName: 'Bright Care', businessAddress: '1 High St', version: 2 } }));
    render(<EmailSequencesPanel workspaceId={ws} api={a} />);
    fireEvent.click(await screen.findByRole('button', { name: 'Sender and limits' }));
    fireEvent.change(screen.getByLabelText(/Your signature/), { target: { value: 'Jo\nhttps://bright.care' } });
    fireEvent.click(screen.getByRole('button', { name: 'Save' }));
    await waitFor(() => expect(a.call).toHaveBeenCalledTimes(2));
    expect(a.call.mock.calls[1][1]).toEqual({ workspaceId: ws, action: 'signature', signature: 'Jo\nhttps://bright.care' });
  });
});

describe('Send from mailbox', () => {
  const box = { connectionId: tok, email: 'info@revivementors.com' };
  it('offers Outlook first and Titan second when there is no mailbox', async () => {
    const a = api(state({ titan: null })); render(<EmailSequencesPanel workspaceId={ws} api={a} />);
    const outlook = await screen.findByRole('button', { name: 'Connect Outlook or Hotmail' });
    const names = screen.getAllByRole('button').map((b) => b.textContent);
    expect(names.indexOf('Connect Titan')).toBe(names.indexOf('Connect Outlook or Hotmail') + 1);
    fireEvent.click(outlook);
    expect(await screen.findByRole('alert')).toHaveTextContent('Outlook could not be opened');
    expect(a.connectOutlook).toHaveBeenCalledWith(ws);
  });
  it('says what to do next once Outlook has given permission', async () => {
    render(<EmailSequencesPanel workspaceId={ws} api={api(state({ mailboxes: [{ ...box, allowed: true }], settings: { ...DEFAULT_SETTINGS, senderConnectionId: tok, senderEmail: box.email } }))} />);
    expect(await screen.findByText('Outlook is connected. Next, turn sending on.')).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Allow sending' })).not.toBeInTheDocument();
  });
  it('saves the chosen mailbox', async () => {
    const a = api(state({ mailboxes: [box] })); render(<EmailSequencesPanel workspaceId={ws} api={a} />);
    fireEvent.change(await screen.findByRole('combobox', { name: 'Send from' }), { target: { value: tok } });
    await waitFor(() => expect(a.call.mock.calls[0][1]).toEqual({ workspaceId: ws, action: 'sender', connectionId: tok }));
  });
  it('tells the business when Outlook has not allowed sending', async () => {
    const a = api(state({ mailboxes: [box], settings: { ...DEFAULT_SETTINGS, senderConnectionId: tok, senderEmail: box.email, senderStatus: 'needs_permission' } }));
    render(<EmailSequencesPanel workspaceId={ws} api={a} />);
    expect(await screen.findByText(/hasn't allowed sending yet/)).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Allow sending' })).toBeInTheDocument();
  });
});

describe('Unsubscribe page', () => {
  it('reads only a valid token from the link', () => {
    expect(unsubscribeTokenFromHash(`#unsubscribe=${tok}`)).toBe(tok);
    expect(unsubscribeTokenFromHash('#unsubscribe=abc')).toBeNull();
  });
  it('does nothing until the button is pressed, then unsubscribes once', async () => {
    const fetcher = vi.fn(async () => new Response('{}', { status: 200 }));
    render(<UnsubscribePage token={tok} endpoint="https://x.test/functions/v1/rev-email-unsubscribe" apiKey="k" fetcher={fetcher as unknown as typeof fetch} />);
    expect(fetcher).not.toHaveBeenCalled();
    fireEvent.click(screen.getByRole('button', { name: 'Unsubscribe' }));
    expect(await screen.findByText("You're unsubscribed")).toBeInTheDocument();
    expect(fetcher).toHaveBeenCalledTimes(1);
    expect((fetcher.mock.calls[0] as unknown[])[0]).toBe(`https://x.test/functions/v1/rev-email-unsubscribe?t=${tok}`);
  });
  it('shows a plain message for a broken link', () => {
    render(<UnsubscribePage token={null} endpoint="https://x.test" apiKey={undefined} />);
    expect(screen.getByText('Link not valid')).toBeInTheDocument();
  });
});
