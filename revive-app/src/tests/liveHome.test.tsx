// @vitest-environment jsdom
import '@testing-library/jest-dom/vitest';
import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
const ws = '11111111-1111-4111-8111-111111111111';
const m = vi.hoisted(() => ({ loadLeads: vi.fn(), loadResults: vi.fn(), loadSales: vi.fn(), loadAuto: vi.fn(), inbox: vi.fn(), loadBrain: vi.fn(), loadGoal: vi.fn(), saveGoal: vi.fn(), appointments: vi.fn(), names: vi.fn() }));
vi.mock('@/data/supabaseClient', () => ({ supabaseClient: null }));
vi.mock('@/services/leadFinder', async o => ({ ...(await o<object>()), loadLeads: m.loadLeads, loadResults: m.loadResults }));
vi.mock('@/services/sales', async o => ({ ...(await o<object>()), loadSales: m.loadSales }));
vi.mock('@/services/salesAuto', async o => ({ ...(await o<object>()), loadAuto: m.loadAuto }));
vi.mock('@/services/leadInboxClient', () => ({ leadInboxApi: { load: m.inbox } }));
vi.mock('@/services/businessBrainService', async o => ({ ...(await o<object>()), loadBrain: m.loadBrain }));
vi.mock('@/services/homeGoal', async o => ({ ...(await o<object>()), loadGoal: m.loadGoal, saveGoal: m.saveGoal }));
vi.mock('@/services/appointments', () => ({ loadAppointments: m.appointments }));
vi.mock('@/services/workspaceTeam', () => ({ loadWorkspaceStaffNames: m.names }));
import { useAppStore } from '@/hooks/useAppStore';
import { firstName, LiveHome } from '@/components/LiveHome';
import { listedPages, underBusiness } from '@/domain/workspaceNavigation';
import { SALES_GROUPS, SALES_STAGES } from '@/services/sales';

const all = ['home', 'programme', 'scheduling', 'rev', 'customers', 'growth', 'business'];
const day = (n: number) => new Date(Date.now() + n * 864e5).toISOString();
const lead = (id: string, name: string, nextActionAt: string | null, stage = 'new') => ({ opportunityId: id, title: name, name, company: name, kind: 'business', stage, nextActionAt, wonAt: null });
const page = (stages: Record<string, number>, leads: object[] = []) => ({ enabled: true, canApprove: true, total: 1, stages, industries: [], leads });
beforeEach(() => {
  m.appointments.mockResolvedValue([]); m.names.mockResolvedValue([]);
  m.loadLeads.mockImplementation(async (_w: string, which?: string) => (which === 'won' ? [{ ...lead('w', 'Won Ltd', null, 'won'), wonAt: day(0) }] : [lead('a', 'Alpha Garage', day(-2)), lead('b', 'Beta Dental', day(3), 'appointment')]));
  m.loadResults.mockResolvedValue({ current: { added: 12, won: 1 }, previous: {} });
  m.loadSales.mockImplementation(async (_w: string, f?: { stage?: string }) => page({ awaiting_approval: 2, quotation_sent: 2 }, f?.stage === 'quotation_sent' ? [{ value: 349 }, { value: null }] : []));
  m.loadAuto.mockResolvedValue(null); m.loadBrain.mockResolvedValue(null); m.loadGoal.mockResolvedValue(null); m.saveGoal.mockResolvedValue(undefined);
  m.inbox.mockResolvedValue({ conversations: [{ unread: 1 }, { unread: 0 }] });
});
afterEach(() => { cleanup(); vi.clearAllMocks(); });

it('puts the most urgent job first and links every job to the page that deals with it', async () => {
  render(<LiveHome workspaceId={ws} pages={all} />);
  const next = await screen.findByRole('region', { name: 'Do this next' });
  expect(within(next).getByRole('heading')).toHaveTextContent('1 person has replied');
  expect(within(next).getByRole('link', { name: 'Reply' })).toHaveAttribute('href', '#growth/emails');
  expect(within(next).getByText('1 lead to follow up today')).toBeInTheDocument();
  expect(within(next).getByText('2 emails need your OK')).toBeInTheDocument();
  expect(within(next).getByRole('link', { name: 'Check' })).toHaveAttribute('href', '#customers/sales');
  expect(screen.getByText('Overdue')).toBeInTheDocument();
  expect(screen.getByText(/Meeting stage/)).toBeInTheDocument();
});
it('adds up only quotes with a price and says when one has none', async () => {
  render(<LiveHome workspaceId={ws} pages={all} />);
  expect(await screen.findByText('£349')).toBeInTheDocument();
  expect(screen.getByText('1 quote has no price')).toBeInTheDocument();
});
it('leaves out what could not be loaded instead of showing zero', async () => {
  m.loadResults.mockRejectedValue(new Error('x')); m.loadSales.mockRejectedValue(new Error('x')); m.inbox.mockRejectedValue(new Error('x')); m.loadGoal.mockRejectedValue(new Error('x'));
  render(<LiveHome workspaceId={ws} pages={all} />);
  await screen.findByText('1 lead to follow up today');
  expect(screen.queryByText('Won this month')).toBeNull(); expect(screen.queryByText('Quoted, waiting')).toBeNull(); expect(screen.queryByText(/goal/i)).toBeNull();
});
it('offers a retry when the lead list fails', async () => {
  m.loadLeads.mockRejectedValueOnce(new Error('x'));
  render(<LiveHome workspaceId={ws} pages={all} />);
  fireEvent.click(await screen.findByRole('button', { name: 'Try again' }));
  await screen.findByRole('region', { name: 'Do this next' });
});
it('asks only for sections this person has', async () => {
  render(<LiveHome workspaceId={ws} pages={['home', 'customers']} />);
  await screen.findByText('1 lead to follow up today');
  for (const f of [m.loadAuto, m.inbox, m.loadBrain, m.loadGoal]) expect(f).not.toHaveBeenCalled();
});
it('sets this month’s goal and shows progress from won customers', async () => {
  render(<LiveHome workspaceId={ws} pages={all} />);
  fireEvent.click(await screen.findByRole('button', { name: 'Set this month’s goal' }));
  fireEvent.change(screen.getByLabelText('New customers you want this month'), { target: { value: '5' } });
  m.loadGoal.mockResolvedValue({ id: 'g', target: 5, startDate: day(-1).slice(0, 10), targetDate: day(9).slice(0, 10) });
  fireEvent.click(screen.getByRole('button', { name: 'Save' }));
  await waitFor(() => expect(m.saveGoal).toHaveBeenCalledWith(ws, 5, null));
  expect(await screen.findByText('1 won, 4 to go.')).toBeInTheDocument();
});
it('greets by first name, and never guesses one from a shared address', async () => {
  m.names.mockResolvedValue([{ userId: 'u1', displayName: 'Sam Example' }]);
  render(<LiveHome workspaceId={ws} pages={all} user={{ userId: 'u1', email: 'info@example.invalid' }} />);
  expect(await screen.findByRole('heading', { level: 1, name: /^Good (morning|afternoon|evening), Sam$/ })).toBeInTheDocument();
  expect(firstName(undefined, 'jo.smith11@example.invalid')).toBe('Jo');
  expect(firstName(undefined, 'info@example.invalid')).toBe('');
});
it('shows Outlook appointments, three at most, and is honest when they fail or no calendar is chosen', async () => {
  const at = (h: number) => new Date(Date.now() + h * 36e5).toISOString();
  m.appointments.mockResolvedValue([1, 2, 3, 4].map(n => ({ title: `Visit ${n}`, startAt: at(n), endAt: at(n + 1), allDay: false, place: null })));
  render(<LiveHome workspaceId={ws} pages={all} />);
  await screen.findByText('Visit 3'); expect(screen.queryByText('Visit 4')).toBeNull();
  expect(screen.getByRole('link', { name: 'See all 4' })).toHaveAttribute('href', '#scheduling'); cleanup();
  m.appointments.mockRejectedValueOnce(new Error('x')).mockResolvedValue(null);
  useAppStore.setState({ workspaces: [{ ...useAppStore.getState().workspaces[0], id: ws, name: 'Example Co' }] });
  render(<LiveHome workspaceId={ws} pages={all} />);
  await screen.findByText(/could not be loaded/); fireEvent.click(screen.getByRole('button', { name: 'Try again' }));
  await screen.findByText(/No Outlook calendar is chosen for Example Co yet/);
});
it('keeps every sales stage in exactly one simple group', () => {
  expect(SALES_GROUPS.flatMap(([, s]) => s).sort()).toEqual(SALES_STAGES.map(([v]) => v).sort());
});
it('lists Outcomes wherever it is switched on, and only there', () => {
  expect(listedPages(all)).toContain('programme');
  expect(listedPages(all.filter(p => p !== 'programme'))).toEqual(['home', 'scheduling', 'customers', 'growth', 'business']);
  expect(listedPages(['programme', 'scheduling'])).toEqual(['programme', 'scheduling']);
  expect(listedPages(['programme', 'business'])).toEqual(['programme', 'business']);
  expect(underBusiness('rev', ['rev', 'business'])).toBe(false);
});
