// Review-only pilot. Do not deploy until the local Supabase acceptance gate passes.
import { createClient } from 'npm:@supabase/supabase-js@2';
import { handleCommercialLeadPreview } from './boundary.mjs';

const url = Deno.env.get('SUPABASE_URL');
const key = Deno.env.get('SUPABASE_ANON_KEY') ?? Deno.env.get('SUPABASE_PUBLISHABLE_KEY');
const allowedOrigins = (Deno.env.get('REV_COMMERCIAL_LEAD_PREVIEW_ALLOWED_ORIGINS') ?? '')
  .split(',').map(v => v.trim()).filter(v => v.length > 0);
const PAGE = 250;
const LIMIT = 4000;
Deno.serve(async request => {
  // The deployment gate is deliberately disabled until reviewed.
  if (Deno.env.get('REV_COMMERCIAL_LEAD_PREVIEW_ENABLED') !== 'true' || !url || !key) {
    return new Response(JSON.stringify({ error: 'Preview disabled.' }), {
      status: 503, headers: { 'Content-Type': 'application/json', 'Cache-Control': 'no-store' },
    });
  }
  const caller = (authorization: string) => createClient(url, key, {
    global: { headers: { Authorization: authorization } },
    auth: { persistSession: false, autoRefreshToken: false },
  });
  // Only caller-scoped reads. No service role, privileged write, or provider.
  // Read with a stable sort and require a consistent exact count. A later write
  // must recheck suppression/deduplication transactionally; this is advisory.
  async function readRows(authorization: string, w: string, table: 'contacts' | 'contact_suppressions',
      columns: string, orderBy: string) {
    const client = caller(authorization);
    const rows: Record<string, unknown>[] = [];
    let expected: number | null = null;
    for (let offset = 0; offset <= LIMIT; offset += PAGE) {
      const { data, error, count } = await client.from(table).select(columns, { count: 'exact' })
        .eq('workspace_id', w).order(orderBy, { ascending: true }).range(offset, offset + PAGE - 1);
      if (error || !data || count === null || count > LIMIT || (expected !== null && count !== expected)) throw Error('Incomplete snapshot');
      expected = count;
      rows.push(...data as unknown as Record<string, unknown>[]);
      if (rows.length === count) return rows;
      if (rows.length > count || data.length !== PAGE) throw Error('Incomplete snapshot');
    }
    throw Error('Snapshot too large');
  }
  return handleCommercialLeadPreview(request, {
    allowedOrigins,
    async getUserId(authorization: string) {
      const { data, error } = await caller(authorization).auth.getUser();
      return error ? null : data.user?.id ?? null;
    },
    async getMembership(authorization: string, w: string, userId: string) {
      const { data, error } = await caller(authorization).from('workspace_members')
        .select('workspace_id,user_id,role,status').eq('workspace_id', w).eq('user_id', userId).maybeSingle();
      if (error) throw Error('Membership unavailable');
      return data;
    },
    async loadSnapshot(authorization: string, w: string) {
      const [contacts, suppressions] = await Promise.all([
        readRows(authorization, w, 'contacts', 'id,workspace_id,name,company,email', 'id'),
        readRows(authorization, w, 'contact_suppressions', 'workspace_id,contact_id,reason', 'contact_id'),
      ]);
      return { workspaceId: w, complete: true, contacts, suppressions };
    },
  });
});
