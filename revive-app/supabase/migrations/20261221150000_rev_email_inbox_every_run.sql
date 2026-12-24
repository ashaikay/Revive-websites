-- Leads Inbox and reply checks need every connected mailbox looked at on each run, not only
-- mailboxes with an email due. Sending is unchanged: each run still claims only what is due.
create or replace function public.list_rev_email_sender_workspaces()
returns jsonb language sql stable security definer set search_path = '' as $$
 select coalesce(pg_catalog.jsonb_agg(s.workspace_id), '[]'::jsonb) from public.email_sending_settings s
 join public.workspace_calendar_connections c on c.workspace_id = s.workspace_id and c.id = s.sender_connection_id
  and c.connection_status = 'connected' and c.revoked_at is null
 where s.enabled;
$$;
revoke all on function public.list_rev_email_sender_workspaces() from public, anon, authenticated;
grant execute on function public.list_rev_email_sender_workspaces() to service_role;
