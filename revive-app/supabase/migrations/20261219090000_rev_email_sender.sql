-- Email Automation: send follow-up emails from the business's own connected Outlook mailbox.
-- Reuses the Outlook connection (workspace_calendar_connections + its vault-stored refresh token).
-- The owner/admin picks which connected mailbox sends; the sender needs Mail.Send consent,
-- which the Outlook connect screen asks for when the business allows sending.
begin;

alter table public.email_sending_settings
 add column sender_connection_id uuid,
 add column sender_email text check (sender_email is null or char_length(sender_email) between 3 and 320),
 add column sender_status text check (sender_status is null or sender_status in ('ok','needs_permission'));

-- Pick the mailbox that sends (must be a connected Outlook account in this workspace).
create function public.set_rev_email_sender(target_workspace_id uuid, initiating_user_id uuid, target_connection_id uuid)
returns jsonb language plpgsql security definer set search_path='' as $$
declare conn public.workspace_calendar_connections; saved public.email_sending_settings;
begin
 if target_workspace_id is null or initiating_user_id is null or target_connection_id is null then raise exception 'Valid settings required'; end if;
 perform rev_email_private.require_manager(target_workspace_id, initiating_user_id);
 select * into conn from public.workspace_calendar_connections c where c.workspace_id = target_workspace_id and c.id = target_connection_id
  and c.provider_key = 'microsoft_graph' and c.connection_status = 'connected' and c.revoked_at is null and c.provider_account_reference is not null;
 if not found then raise exception 'Mailbox unavailable'; end if;
 insert into public.email_sending_settings as s (workspace_id, sender_connection_id, sender_email, sender_status, updated_by_user_id)
  values (target_workspace_id, conn.id, conn.provider_account_reference, null, initiating_user_id)
  on conflict (workspace_id) do update set sender_connection_id = excluded.sender_connection_id, sender_email = excluded.sender_email,
   sender_status = null, updated_by_user_id = excluded.updated_by_user_id, updated_at = now(), version = s.version + 1
  returning * into saved;
 insert into public.audit_log(workspace_id, actor_user_id, actor_type, action, resource_type, resource_id, metadata)
  values (target_workspace_id, initiating_user_id, 'user', 'email.sender.set', 'workspace', target_workspace_id, pg_catalog.jsonb_build_object('mailbox', conn.provider_account_reference));
 return pg_catalog.jsonb_build_object('workspace_id', saved.workspace_id, 'sender_email', saved.sender_email, 'version', saved.version);
end $$;

-- Workspaces with sending on, a mailbox chosen and something due. Used by the scheduled sender.
create function public.list_rev_email_sender_workspaces()
returns jsonb language sql stable security definer set search_path='' as $$
 select coalesce(pg_catalog.jsonb_agg(s.workspace_id), '[]'::jsonb) from public.email_sending_settings s
 join public.workspace_calendar_connections c on c.workspace_id = s.workspace_id and c.id = s.sender_connection_id
  and c.connection_status = 'connected' and c.revoked_at is null
 where s.enabled and exists (select 1 from public.email_sequence_enrolments e where e.workspace_id = s.workspace_id and e.status = 'active' and e.next_send_at <= now());
$$;

-- The sender's refresh token (from the existing Outlook connection's vault secret).
create function public.load_rev_email_sender_credential(target_workspace_id uuid)
returns table(connection_id uuid, credential_reference uuid, refresh_token text, revision bigint, sender_email text)
language plpgsql security definer set search_path='' as $$
declare s public.email_sending_settings; c public.workspace_calendar_connections;
begin
 select * into s from public.email_sending_settings x where x.workspace_id = target_workspace_id and x.enabled and x.sender_connection_id is not null;
 if not found then raise exception 'Sender unavailable'; end if;
 select * into c from public.workspace_calendar_connections x where x.workspace_id = target_workspace_id and x.id = s.sender_connection_id
  and x.connection_status = 'connected' and x.revoked_at is null and x.credential_reference is not null;
 if not found then raise exception 'Sender unavailable'; end if;
 return query select c.id, c.credential_reference::uuid, l.refresh_token, l.revision, c.provider_account_reference
  from public.load_rev_calendar_credential(target_workspace_id, c.id, c.credential_reference::uuid) l;
end $$;

-- Store a rotated refresh token for the sender (optimistic revision check).
create function public.rotate_rev_email_sender_credential(target_workspace_id uuid, target_connection_id uuid, target_credential_reference uuid, expected_revision bigint, refresh_token text)
returns table(credential_reference uuid, revision bigint)
language plpgsql security definer set search_path='' as $$
declare c public.workspace_calendar_connections;
begin
 select x.* into c from public.workspace_calendar_connections x join public.email_sending_settings s on s.workspace_id = x.workspace_id and s.sender_connection_id = x.id
  where x.workspace_id = target_workspace_id and x.id = target_connection_id and x.credential_reference = target_credential_reference::text and x.connection_status = 'connected';
 if not found then raise exception 'Sender unavailable'; end if;
 return query select r.credential_reference, r.revision from public.store_rev_calendar_credential(target_workspace_id, target_connection_id, c.authorized_by_user_id, refresh_token, expected_revision) r;
end $$;

-- Shown to the business when the mailbox needs "send email" permission.
create function public.set_rev_email_sender_status(target_workspace_id uuid, target_status text)
returns void language plpgsql security definer set search_path='' as $$
begin
 if target_status not in ('ok','needs_permission') then raise exception 'Valid status required'; end if;
 update public.email_sending_settings s set sender_status = target_status where s.workspace_id = target_workspace_id and s.sender_status is distinct from target_status;
end $$;

-- The scheduled job proves itself with a secret kept only in the vault (name 'rev_email_run_secret').
create function public.verify_rev_email_run_secret(candidate text)
returns boolean language sql stable security definer set search_path='' as $$
 select candidate is not null and pg_catalog.length(candidate) >= 32 and exists (
  select 1 from vault.decrypted_secrets s where s.name = 'rev_email_run_secret' and s.decrypted_secret = candidate);
$$;
revoke all on function public.verify_rev_email_run_secret(text) from public, anon, authenticated;
grant execute on function public.verify_rev_email_run_secret(text) to service_role;

revoke all on function public.set_rev_email_sender(uuid,uuid,uuid) from public, anon, authenticated;
revoke all on function public.list_rev_email_sender_workspaces() from public, anon, authenticated;
revoke all on function public.load_rev_email_sender_credential(uuid) from public, anon, authenticated;
revoke all on function public.rotate_rev_email_sender_credential(uuid,uuid,uuid,bigint,text) from public, anon, authenticated;
revoke all on function public.set_rev_email_sender_status(uuid,text) from public, anon, authenticated;
grant execute on function public.set_rev_email_sender(uuid,uuid,uuid) to service_role;
grant execute on function public.list_rev_email_sender_workspaces() to service_role;
grant execute on function public.load_rev_email_sender_credential(uuid) to service_role;
grant execute on function public.rotate_rev_email_sender_credential(uuid,uuid,uuid,bigint,text) to service_role;
grant execute on function public.set_rev_email_sender_status(uuid,text) to service_role;

commit;
