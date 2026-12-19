import { createClient } from 'https://esm.sh/@supabase/supabase-js@2';
import { handleUnsubscribe } from './unsubscribeBoundary.ts';
// verify_jwt off: recipients are not REV users. Only the unguessable token is accepted.
Deno.serve((request) => handleUnsubscribe(request, async (token) => {
  const service = createClient(Deno.env.get('SUPABASE_URL')!, Deno.env.get('SUPABASE_SERVICE_ROLE_KEY')!, { auth: { persistSession: false, autoRefreshToken: false } });
  const { error } = await service.rpc('unsubscribe_rev_email', { target_token: token });
  return !error;
}));
