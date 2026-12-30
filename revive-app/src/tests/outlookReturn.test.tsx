// @vitest-environment jsdom
import '@testing-library/jest-dom/vitest';
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { EmailSequencesPanel } from '@/components/email/EmailSequencesPanel';
import { DEFAULT_SETTINGS, type EmailSequencesApi, type EmailSequencesState } from '@/services/emailSequencesClient';

const ws = '11111111-1111-4111-8111-111111111111', box = '33333333-3333-4333-8333-333333333333';
const left = (step: 'connect' | 'allow', createdAt = Date.now()) => window.sessionStorage.setItem('rev-outlook-email-setup', JSON.stringify({ state: 'a'.repeat(43), workspaceId: ws, connectionId: box, purpose: 'email', step, back: '/#growth/emails', createdAt }));
const api = (state: Partial<EmailSequencesState> = {}) => ({
  load: vi.fn(async () => ({ sequences: [], enrolments: [], mailboxes: [], titan: null, settings: DEFAULT_SETTINGS, ...state }) as EmailSequencesState),
  call: vi.fn(), upload: vi.fn(), allowSending: vi.fn(),
  connectOutlook: vi.fn(async () => { left('connect'); return '#microsoft'; }), // a hash address: jsdom stays on this page, as it does when a page is restored
}) as unknown as EmailSequencesApi & { connectOutlook: ReturnType<typeof vi.fn> };
const comeBack = () => act(async () => { window.dispatchEvent(Object.assign(new Event('pageshow'), { persisted: true })); });
afterEach(() => { cleanup(); window.sessionStorage.clear(); vi.useRealTimers(); });

describe('Coming back from Microsoft without finishing', () => {
  it('unpresses the button when Back restores the page, says what happened, and lets the owner try again', async () => {
    const a = api(); render(<EmailSequencesPanel workspaceId={ws} api={a} />);
    fireEvent.click(await screen.findByRole('button', { name: 'Connect Outlook or Hotmail' }));
    expect(await screen.findByRole('button', { name: 'Opening…' })).toBeDisabled();
    await comeBack();
    expect(screen.getByText("Outlook isn't connected yet.")).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Connect Titan' })).toBeEnabled();
    fireEvent.click(screen.getByRole('button', { name: 'Try Outlook again' }));
    await waitFor(() => expect(a.connectOutlook).toHaveBeenCalledTimes(2));
  });
  it('says the same when the browser loads the page again instead', async () => {
    left('connect'); render(<EmailSequencesPanel workspaceId={ws} api={api()} />);
    expect(await screen.findByRole('button', { name: 'Try Outlook again' })).toBeEnabled();
  });
  it("unpresses the button when Microsoft's page never opened", async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    render(<EmailSequencesPanel workspaceId={ws} api={api()} />);
    fireEvent.click(await screen.findByRole('button', { name: 'Connect Outlook or Hotmail' }));
    await screen.findByRole('button', { name: 'Opening…' });
    await act(async () => { await vi.advanceTimersByTimeAsync(15000); });
    expect(screen.getByRole('button', { name: 'Try Outlook again' })).toBeEnabled();
  });
  it('points to Allow sending when only the second yes is missing', async () => {
    left('allow'); render(<EmailSequencesPanel workspaceId={ws} api={api({ mailboxes: [{ connectionId: box, email: 'a@example.test' }], settings: { ...DEFAULT_SETTINGS, senderConnectionId: box, senderEmail: 'a@example.test' } })} />);
    expect(await screen.findByText("REV can't send from Outlook yet.")).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Allow sending' })).toBeEnabled();
  });
  it('shows nothing extra to someone who has not started, or who started long ago', async () => {
    left('connect', Date.now() - 700000); render(<EmailSequencesPanel workspaceId={ws} api={api()} />);
    expect(await screen.findByRole('button', { name: 'Connect Outlook or Hotmail' })).toBeEnabled();
    expect(screen.queryByText("Outlook isn't connected yet.")).toBeNull();
  });
});
