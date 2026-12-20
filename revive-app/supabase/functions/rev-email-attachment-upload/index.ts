import { createClient } from 'https://esm.sh/@supabase/supabase-js@2';
import { handleAttachmentUpload, sha256Hex } from './attachmentUploadBoundary.ts';

const url = Deno.env.get('SUPABASE_URL')!;
const anon = Deno.env.get('SUPABASE_ANON_KEY') ?? Deno.env.get('SUPABASE_PUBLISHABLE_KEY')!;
const service = createClient(url, Deno.env.get('SUPABASE_SERVICE_ROLE_KEY')!, { auth: { persistSession: false, autoRefreshToken: false } });
const caller = (authorization: string) => createClient(url, anon, { global: { headers: { Authorization: authorization } }, auth: { persistSession: false, autoRefreshToken: false } });

Deno.serve((request) => handleAttachmentUpload(request, {
  allowedOrigin: Deno.env.get('REV_EMAIL_ALLOWED_ORIGINS') ?? Deno.env.get('REV_SCHEDULING_ALLOWED_ORIGINS'),
  getUserId: async (authorization) => { const { data, error } = await caller(authorization).auth.getUser(); return error ? null : data.user?.id ?? null; },
  // Owner or admin with Growth; the database checks the same again when saving.
  canManage: async (authorization, workspaceId, userId) => { const { data, error } = await caller(authorization).from('workspace_members').select('role,status').eq('workspace_id', workspaceId).eq('user_id', userId).maybeSingle(); return !error && data?.status === 'active' && ['owner', 'admin'].includes(data.role); },
  store: async (path, bytes, mimeType, expectedHash) => {
    const bucket = service.storage.from('rev-email-attachments');
    const { error } = await bucket.upload(path, bytes, { contentType: mimeType, upsert: false });
    if (!error) return;
    // A retry of the same upload: fine only if the stored file is identical.
    const { data: existing, error: downloadError } = await bucket.download(path);
    if (downloadError || !existing) throw new Error('Storage unavailable');
    if (await sha256Hex(new Uint8Array(await existing.arrayBuffer())) !== expectedHash) throw new Error('Stored file differs');
  },
  save: async (input) => { const { data, error } = await service.rpc('save_rev_email_attachment', input); if (error || !data) throw new Error('Attachment unavailable'); return data; },
}));
