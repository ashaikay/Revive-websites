import { createClient } from 'https://esm.sh/@supabase/supabase-js@2';
import { runSequences } from './runSequences.ts';

// Called on a schedule by the database (pg_cron + pg_net) with a shared secret. verify_jwt is off.
// SENDING GATE: REV_EMAIL_SEQUENCES_PROVIDER must be set to a connected sender. Until a business
// mailbox connection is built and approved, it stays 'off' and nothing is claimed or sent.
const timingSafeEqual = (a: string, b: string) => { if (a.length !== b.length) return false; let x = 0; for (let i = 0; i < a.length; i++) x |= a.charCodeAt(i) ^ b.charCodeAt(i); return x === 0; };
Deno.serve(async (request) => {
  const secret = Deno.env.get('REV_EMAIL_RUN_SECRET');
  if (request.method !== 'POST' || !secret || !timingSafeEqual(request.headers.get('x-rev-run-secret') ?? '', secret)) return new Response(null, { status: 403 });
  const service = createClient(Deno.env.get('SUPABASE_URL')!, Deno.env.get('SUPABASE_SERVICE_ROLE_KEY')!, { auth: { persistSession: false, autoRefreshToken: false } });
  try {
    const result = await runSequences({
      provider: Deno.env.get('REV_EMAIL_SEQUENCES_PROVIDER') ?? 'off',
      unsubscribePage: Deno.env.get('REV_EMAIL_UNSUBSCRIBE_PAGE') ?? Deno.env.get('REV_APP_URL'),
      unsubscribeOneClick: `${Deno.env.get('SUPABASE_URL')}/functions/v1/rev-email-unsubscribe`,
      sender: null, // Business mailbox sender is added with the mailbox connection step.
      claim: async (limit) => { const { data, error } = await service.rpc('claim_rev_email_sequence_sends', { target_limit: limit }); if (error) throw new Error('Claim failed'); return data; },
      record: async (sendId, outcome, messageId) => { const { error } = await service.rpc('record_rev_email_sequence_send', { target_send_id: sendId, target_outcome: outcome, target_provider_message_id: messageId }); if (error) throw new Error('Record failed'); },
    });
    console.log(JSON.stringify({ event: 'email_sequence_run', ...result }));
    return new Response(JSON.stringify(result), { status: 200, headers: { 'Content-Type': 'application/json' } });
  } catch (error) {
    console.log(JSON.stringify({ event: 'email_sequence_run_failed', errorName: error instanceof Error ? error.name : 'unknown' }));
    return new Response(JSON.stringify({ status: 'failed' }), { status: 500, headers: { 'Content-Type': 'application/json' } });
  }
});
