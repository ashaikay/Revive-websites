import { supabaseClient } from '@/data/supabaseClient';

/** Amounts are in pence. */
export interface PlanOption { product: string; label: string; setup: number; monthly: number; today: number; modules: string[]; leadAllowance: number | null; replaces: { product: string; label: string }[] }
export interface PlanOptions { canBuy: boolean; reason: string | null; current: { product: string; label: string; monthly: number }[]; options: PlanOption[] }

/** Previews use the test copy, which only takes Stripe test cards. */
export const upgradeFunction = (host = window.location.hostname) => /^deploy-preview-\d+--rev11\.netlify\.app$/.test(host) ? 'rev-workspace-upgrade-test' : 'rev-workspace-upgrade';
const pence = (v: unknown) => Number.isSafeInteger(v) && (v as number) >= 0;

export async function loadPlanOptions(workspaceId: string): Promise<PlanOptions> {
  if (!supabaseClient) throw new Error('Unavailable');
  const { data, error } = await supabaseClient.functions.invoke(upgradeFunction(), { body: { action: 'options', workspaceId } });
  if (error || typeof data?.canBuy !== 'boolean' || !Array.isArray(data.current) || !Array.isArray(data.options)
    || !data.options.every((o: PlanOption) => typeof o?.product === 'string' && typeof o.label === 'string' && pence(o.setup) && pence(o.monthly) && pence(o.today) && Array.isArray(o.modules) && Array.isArray(o.replaces))) throw new Error('Unavailable');
  return data;
}

/** Stripe's own payment page for this workspace. The server works out the amount. */
export async function startUpgrade(workspaceId: string, product: string, requestKey: string): Promise<string> {
  if (!supabaseClient) throw new Error('Unavailable');
  const { data, error } = await supabaseClient.functions.invoke(upgradeFunction(), { body: { action: 'checkout', workspaceId, products: [product], requestKey } });
  if (error || typeof data?.url !== 'string' || !data.url.startsWith('https://checkout.stripe.com/')) throw new Error('Unavailable');
  return data.url;
}

export type UpgradeReturn = 'done' | 'cancelled' | null;
/** Reads and clears the ?rev_upgrade= that Stripe's page sends people back with. */
export function takeUpgradeReturn(): UpgradeReturn {
  const url = new URL(window.location.href), value = url.searchParams.get('rev_upgrade');
  if (value === null) return null;
  url.searchParams.delete('rev_upgrade');
  window.history.replaceState(null, '', url.pathname + url.search + url.hash);
  return value === 'done' || value === 'cancelled' ? value : null;
}
