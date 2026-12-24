import { createClient } from 'https://esm.sh/@supabase/supabase-js@2';
import Anthropic from 'https://esm.sh/@anthropic-ai/sdk@1.25.0';
import { SequenceRefusal } from '../_shared/emailSequenceBoundary.ts';
import { draftSchema, handleInboxAssist, prepareReply, type AssistContext } from './inboxAssist.ts';

// verify_jwt on. Prepares a reply for a person to check; it has no way to send one.
// GATE: does nothing unless REV_INBOX_ASSISTANT=on and ANTHROPIC_API_KEY is set, and the business has switched it on.
const url = Deno.env.get('SUPABASE_URL')!;
const anon = Deno.env.get('SUPABASE_ANON_KEY') ?? Deno.env.get('SUPABASE_PUBLISHABLE_KEY')!;
const service = createClient(url, Deno.env.get('SUPABASE_SERVICE_ROLE_KEY')!, { auth: { persistSession: false, autoRefreshToken: false } });
const caller = (authorization: string) => createClient(url, anon, { global: { headers: { Authorization: authorization } }, auth: { persistSession: false, autoRefreshToken: false } });
const apiKey = Deno.env.get('ANTHROPIC_API_KEY')?.trim() ?? '';
const enabled = Deno.env.get('REV_INBOX_ASSISTANT') === 'on' && apiKey !== '';
const model = Deno.env.get('REV_INBOX_ASSISTANT_MODEL')?.trim() || 'claude-opus-5-6';
const refusals: Record<string, string> = {
  'Growth access required': 'not_allowed', 'Assistant off': 'off', 'Message not found': 'stale', 'Business details required': 'business_required',
  'Already preparing': 'busy', 'Monthly limit reached': 'limit',
};
const rpc = async (name: string, args: Record<string, unknown>) => {
  const { data, error } = await service.rpc(name, args);
  if (error) { const code = refusals[error.message]; throw code ? new SequenceRefusal(code) : new Error(name + ' failed'); }
  return data;
};

Deno.serve((request) => handleInboxAssist(request, {
  allowedOrigin: Deno.env.get('REV_EMAIL_ALLOWED_ORIGINS') ?? Deno.env.get('REV_SCHEDULING_ALLOWED_ORIGINS'),
  getUserId: async (authorization) => { const { data, error } = await caller(authorization).auth.getUser(); return error ? null : data.user?.id ?? null; },
  save: async (input) => {
    if (!enabled) throw new SequenceRefusal('off');
    try {
      return await prepareReply(input, {
        begin: (i) => rpc('begin_rev_inbox_assist', { target_workspace_id: i.workspaceId, initiating_user_id: i.userId, target_message_id: i.messageId }) as Promise<AssistContext>,
        ask: async (system, prompt) => {
          // One retry at most: a person is waiting, and every try can cost money.
          const client = new Anthropic({ apiKey, timeout: 45_000, maxRetries: 1 });
          const response = await client.beta.messages.create({
            model, max_tokens: 4000, system, messages: [{ role: 'user', content: prompt }],
            output_config: { effort: 'low', format: { type: 'json_schema', schema: draftSchema } },
            betas: ['server-side-fallback-2026-07-01'], fallbacks: 'default',
          });
          if (response.stop_reason !== 'end_turn') throw new Error('No usable draft');
          const text = response.content.map((block: { type: string; text?: string }) => (block.type === 'text' ? block.text ?? '' : '')).join('');
          return { value: JSON.parse(text), model: response.model, inputTokens: response.usage.input_tokens, outputTokens: response.usage.output_tokens };
        },
        finish: async (workspaceId, draftId, result) => { await rpc('finish_rev_inbox_assist', { target_workspace_id: workspaceId, target_draft_id: draftId, target_result: result }); },
      });
    } catch (error) {
      if (error instanceof SequenceRefusal) throw error;
      // Name and status only: never the customer's words.
      console.log(JSON.stringify({ event: 'inbox_assist_failed', errorName: error instanceof Error ? error.name : 'unknown', status: error instanceof Anthropic.APIError ? (error as { status?: number }).status : undefined }));
      throw new SequenceRefusal('failed');
    }
  },
}));
