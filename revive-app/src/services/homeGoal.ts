import { supabaseClient } from '@/data/supabaseClient';
import type { Lead } from '@/services/leadFinder';

/** One goal for Home: how many new customers this month. Kept in the existing goals table. */
export interface HomeGoal { id: string; target: number; startDate: string; targetDate: string }
const METRIC = 'customers_won';
const ukDate = (d: Date) => d.toLocaleDateString('en-CA', { timeZone: 'Europe/London' });

export async function loadGoal(workspaceId: string): Promise<HomeGoal | null> {
  if (!supabaseClient) throw new Error('Unavailable');
  const { data, error } = await supabaseClient.from('goals').select('id,target_value,start_date,target_date')
    .eq('workspace_id', workspaceId).eq('metric', METRIC).eq('status', 'active').gte('target_date', ukDate(new Date())).order('created_at', { ascending: false }).limit(1);
  if (error || !Array.isArray(data)) throw new Error('Unavailable');
  const g = data[0];
  return g ? { id: String(g.id), target: Number(g.target_value), startDate: String(g.start_date), targetDate: String(g.target_date) } : null;
}

/** Changes this month's goal, or starts one. */
export async function saveGoal(workspaceId: string, target: number, current: HomeGoal | null): Promise<void> {
  if (!supabaseClient) throw new Error('Unavailable');
  const title = `Win ${target} new customer${target === 1 ? '' : 's'} this month`;
  const [y, m] = ukDate(new Date()).split('-').map(Number);
  const { data, error } = current
    ? await supabaseClient.from('goals').update({ target_value: target, title, updated_at: new Date().toISOString() }).eq('workspace_id', workspaceId).eq('id', current.id).select('id')
    : await supabaseClient.from('goals').insert({ workspace_id: workspaceId, title, objective: title, metric: METRIC, target_value: target, priority: 'high', status: 'active',
      start_date: `${y}-${String(m).padStart(2, '0')}-01`, target_date: new Date(Date.UTC(y, m, 0)).toISOString().slice(0, 10) }).select('id');
  if (error || !Array.isArray(data) || data.length !== 1) throw new Error('Not saved');
}

export const wonSince = (won: Lead[], startDate: string) => won.filter(l => l.wonAt && ukDate(new Date(l.wonAt)) >= startDate).length;
