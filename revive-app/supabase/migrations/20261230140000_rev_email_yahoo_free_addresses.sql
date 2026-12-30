-- Yahoo mailboxes, and a gentle daily limit for free addresses (Hotmail, Outlook.com, Yahoo).
-- Business Outlook and Titan mailboxes are not changed. Safe to run twice.
begin;

alter table public.email_titan_mailboxes drop constraint if exists email_titan_mailboxes_server_check;
alter table public.email_titan_mailboxes add constraint email_titan_mailboxes_server_check check (server in ('global', 'eu', 'godaddy', 'yahoo'));

-- The same function as before, with Yahoo allowed.
create or replace function public.save_rev_titan_mailbox(target_workspace_id uuid, initiating_user_id uuid, target_email text, target_server text, target_password text) returns jsonb
language plpgsql security definer set search_path='' as $$
declare em text := pg_catalog.lower(pg_catalog.btrim(target_email)); t public.email_titan_mailboxes; same boolean;
begin
 if target_workspace_id is null or initiating_user_id is null or em is null or em !~ '^[^@\s<>"]+@[^@\s<>"]+\.[^@\s<>"]+$' or char_length(em) > 320
  or target_server is null or target_server not in ('global', 'eu', 'godaddy', 'yahoo') or target_password is null or char_length(target_password) not between 1 and 256 then raise exception 'Valid settings required'; end if;
 perform rev_email_private.require_manager(target_workspace_id, initiating_user_id);
 perform pg_catalog.pg_advisory_xact_lock(pg_catalog.hashtextextended('titan-connect:' || target_workspace_id::text, 0));
 select * into t from public.email_titan_mailboxes x where x.workspace_id = target_workspace_id for update;
 if found then
  perform vault.update_secret(t.secret_id, target_password);
  update public.email_titan_mailboxes x set email = em, server = target_server, connected_by_user_id = initiating_user_id, updated_at = now() where x.id = t.id returning * into t;
 else
  insert into public.email_titan_mailboxes(workspace_id, email, server, secret_id, connected_by_user_id)
   values (target_workspace_id, em, target_server, vault.create_secret(target_password, 'rev_titan_' || gen_random_uuid()::text, 'REV Titan mailbox'), initiating_user_id) returning * into t;
 end if;
 select coalesce(pg_catalog.lower(s.sender_email) = em, false) into same from public.email_sending_settings s where s.workspace_id = target_workspace_id;
 insert into public.email_sending_settings as s (workspace_id, sender_connection_id, sender_email, sender_status, updated_by_user_id, inbox_checked_at, replies_checked_at)
  values (target_workspace_id, t.id, em, 'ok', initiating_user_id, now(), now())
  on conflict (workspace_id) do update set sender_connection_id = excluded.sender_connection_id, sender_email = excluded.sender_email, sender_status = 'ok',
   -- A newly connected mailbox is read from now on, never its older messages.
   inbox_checked_at = case when same then s.inbox_checked_at else now() end, replies_checked_at = case when same then s.replies_checked_at else now() end,
   updated_by_user_id = excluded.updated_by_user_id, updated_at = now(), version = s.version + 1;
 insert into public.audit_log(workspace_id, actor_user_id, actor_type, action, resource_type, resource_id, metadata)
  values (target_workspace_id, initiating_user_id, 'user', 'email.sender.set', 'workspace', target_workspace_id, pg_catalog.jsonb_build_object('mailbox', em, 'provider', case when target_server = 'yahoo' then 'yahoo' else 'titan' end));
 return pg_catalog.jsonb_build_object('workspace_id', target_workspace_id, 'sender_email', em);
end $$;

revoke all on function public.save_rev_titan_mailbox(uuid, uuid, text, text, text) from public, anon, authenticated;
grant execute on function public.save_rev_titan_mailbox(uuid, uuid, text, text, text) to service_role;

-- Free personal addresses. Microsoft and Yahoo don't publish a sending limit for these, so REV stays low.
create or replace function rev_email_private.is_free_address(email text) returns boolean
language sql immutable set search_path='' as $$
 select coalesce(email ~* '@((hotmail|outlook|live|yahoo)\.[a-z]{2,3}(\.[a-z]{2})?|msn\.com|ymail\.com|rocketmail\.com)$', false)
$$;

-- As before for Titan (50 a day), and 20 a day for a free address, however it is connected.
create or replace function rev_email_private.titan_limits() returns trigger
language plpgsql security definer set search_path='' as $$
declare most int;
begin
 if new.sender_connection_id is null then return new; end if;
 if rev_email_private.is_free_address(new.sender_email) then most = 20;
 elsif exists (select 1 from public.email_titan_mailboxes t where t.workspace_id = new.workspace_id and t.id = new.sender_connection_id) then most = 50;
 end if;
 if most is not null then new.daily_limit = least(new.daily_limit, most); new.campaign_daily_limit = least(new.campaign_daily_limit, most); end if;
 return new;
end $$;

revoke all on function rev_email_private.is_free_address(text) from public, anon, authenticated;
revoke all on function rev_email_private.titan_limits() from public, anon, authenticated;

commit;
notify pgrst, 'reload schema';
