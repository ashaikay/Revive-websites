import { createClient } from 'https://esm.sh/@supabase/supabase-js@2';
import { handleEnrol } from './enrolBoundary.ts';
import { refusalFromDatabase } from '../_shared/emailSequenceBoundary.ts';
const url = Deno.env.get('SUPABASE_URL')!;
const anonKey = Deno.env.get('SUPABASE_ANON_KEY') ?? Deno.env.get('SUPABASE_PUBLISHABLE_KEY')!;
const caller = (authorization: string) => createClient(url, anonKey, { global: { headers: { Authorization: authorization } }, auth: { persistSession: false, autoRefreshToken: false } });
Deno.serve((request) => handleEnrol(request, {
  // Leads pages call this too, so the Leads allow-list counts as well.
  allowedOrigin: [Deno.env.get('REV_EMAIL_ALLOWED_ORIGINS') ?? Deno.env.get('REV_SCHEDULING_ALLOWED_ORIGINS'), Deno.env.get('REV_LEAD_FINDER_ALLOWED_ORIGINS')]
    .filter(Boolean).join(',') || undefined,
  getUserId: async (authorization) => { const { data, error } = await caller(authorization).auth.getUser(); return error ? null : data.user?.id ?? null; },
  save: async (input) => {
    const service = createClient(url, Deno.env.get('SUPABASE_SERVICE_ROLE_KEY')!, { auth: { persistSession: false, autoRefreshToken: false } });
    const { data, error } = await service.rpc('enrol_rev_email_sequence', input);
    if (error) throw refusalFromDatabase(error.message);
    return data;
  },
}));
