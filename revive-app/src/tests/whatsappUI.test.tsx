// @vitest-environment jsdom
import '@testing-library/jest-dom/vitest';
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
vi.mock('@/data/supabaseClient', () => ({ supabaseClient: null }));
import { WhatsAppPanel } from '@/components/whatsapp/WhatsAppPanel';
import type { WhatsAppState } from '@/services/whatsappClient';

const ws = '11111111-1111-4111-8111-111111111111', conv = '33333333-3333-4333-8333-333333333333';
const NOW = Date.parse('2026-12-20T12:00:00Z');
const settings = { phoneNumberId: '123456789', displayNumber: '+44 7392 557662', enabled: true, monthlyLimit: 1000, version: 1 };
const chat = (lastInboundAt: string | null) => ({ id: conv, waId: '447700900123', name: 'Jo Smith', lastInboundAt, lastMessageAt: '2026-12-20T11:00:00Z', unread: 2 });
const api = (s: WhatsAppState, result: { ok: true } | { ok: false; code: string } = { ok: true }) => ({
  load: vi.fn(async () => s),
  messages: vi.fn(async () => [{ id: 'm1', direction: 'inbound' as const, body: 'Is Tuesday OK?', status: 'received', createdAt: '2026-12-20T11:00:00Z' }]),
  call: vi.fn(async (_b: Record<string, unknown>) => result),
});
afterEach(() => { cleanup(); vi.clearAllMocks(); });

describe('WhatsApp panel', () => {
  it('asks for the phone number ID first and connects it', async () => {
    const a = api({ settings: null, conversations: [] });
    render(<WhatsAppPanel workspaceId={ws} api={a} now={() => NOW} />);
    const button = await screen.findByRole('button', { name: 'Connect and turn on' });
    expect(button).toBeDisabled();
    fireEvent.change(screen.getByLabelText('Phone number ID (from Meta)'), { target: { value: '123456789' } });
    fireEvent.click(button);
    await waitFor(() => expect(a.call).toHaveBeenCalledWith({ workspaceId: ws, action: 'settings', phoneNumberId: '123456789', displayNumber: null, enabled: true, monthlyLimit: 1000, expectedVersion: 0 }));
  });
  it('opens a chat, shows the message and sends a reply within 24 hours', async () => {
    const a = api({ settings, conversations: [chat('2026-12-20T11:00:00Z')] });
    render(<WhatsAppPanel workspaceId={ws} api={a} now={() => NOW} />);
    fireEvent.click(await screen.findByRole('button', { name: /Jo Smith/ }));
    expect(await screen.findByText('Is Tuesday OK?')).toBeInTheDocument();
    expect(a.call).toHaveBeenCalledWith({ workspaceId: ws, action: 'read', conversationId: conv });
    fireEvent.change(screen.getByLabelText('Reply'), { target: { value: 'Yes, Tuesday works' } });
    fireEvent.click(screen.getByRole('button', { name: 'Send' }));
    await waitFor(() => expect(a.call).toHaveBeenCalledWith(expect.objectContaining({ action: 'send', conversationId: conv, body: 'Yes, Tuesday works' })));
  });
  it('explains the 24-hour rule instead of a reply box when it has passed', async () => {
    render(<WhatsAppPanel workspaceId={ws} api={api({ settings, conversations: [chat('2026-12-18T11:00:00Z')] })} now={() => NOW} />);
    fireEvent.click(await screen.findByRole('button', { name: /Jo Smith/ }));
    expect(await screen.findByText(/You can reply once they message again/)).toBeInTheDocument();
    expect(screen.queryByLabelText('Reply')).not.toBeInTheDocument();
  });
  it('shows a refusal plainly', async () => {
    const a = api({ settings, conversations: [chat('2026-12-20T11:00:00Z')] }, { ok: false, code: 'limit_reached' });
    render(<WhatsAppPanel workspaceId={ws} api={a} now={() => NOW} />);
    fireEvent.click(await screen.findByRole('button', { name: /Jo Smith/ }));
    fireEvent.change(await screen.findByLabelText('Reply'), { target: { value: 'Hi' } });
    fireEvent.click(screen.getByRole('button', { name: 'Send' }));
    expect(await screen.findByText("This month's WhatsApp limit is used.")).toBeInTheDocument();
  });
});
