import { createClient } from 'https://esm.sh/@supabase/supabase-js@2';
import { refusalFromDatabase } from '../_shared/emailSequenceBoundary.ts';
import { findTitanServer } from '../rev-email-sequence-run/titanMailSender.ts';
import { connectTls } from '../rev-email-sequence-run/titanConnection.ts';
import { handleTitan, saveTitan } from './connectBoundary.ts';
// verify_jwt on.
const url = Deno.env.get('SUPABASE_URL')!;
const anonKey = Deno.env.get('SUPABASE_ANON_KEY') ?? Deno.env.get('SUPABASE_PUBLISHABLE_KEY')!;
const caller = (authorization: string) => createClient(url, anonKey, { global: { headers: { Authorization: authorization } }, auth: { persistSession: false, autoRefreshToken: false } });
Deno.serve((request) => handleTitan(request, {
  allowedOrigin: Deno.env.get('REV_EMAIL_ALLOWED_ORIGINS') ?? Deno.env.get('REV_SCHEDULING_ALLOWED_ORIGINS'),
  getUserId: async (authorization) => { const { data, error } = await caller(authorization).auth.getUser(); return error ? null : data.user?.id ?? null; },
  save: (input) => {
    const service = createClient(url, Deno.env.get('SUPABASE_SERVICE_ROLE_KEY')!, { auth: { persistSession: false, autoRefreshToken: false } });
    return saveTitan(input, async (name, args) => { const { data, error } = await service.rpc(name, args); if (error) throw refusalFromDatabase(error.message); return data; },
      (email, password) => findTitanServer(email, password, connectTls, (server, result) => console.log(JSON.stringify({ event: 'titan_connect_check', server, result }))));
  },
}));
