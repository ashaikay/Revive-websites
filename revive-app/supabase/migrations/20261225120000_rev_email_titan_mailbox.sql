-- REV emails from a Titan mailbox (SMTP and IMAP), next to Outlook.
-- The owner or admin types the mailbox password into REV themselves. It is kept in the vault only: no screen, log
-- or member query can read it back, and it is deleted when they disconnect or choose another mailbox.
-- Every other rule (opt-outs, quiet days, bounces, colleagues, limits) is shared with Outlook and unchanged.
-- Needs 20261225090000 (quiet days, bounces, colleagues). Safe to run twice.
begin;

-- One Titan mailbox per business. Its id is used as email_sending_settings.sender_connection_id.
create table if not exists public.email_titan_mailboxes (
 id uuid primary key default gen_random_uuid(),
 workspace_id uuid not null unique references public.workspaces(id) on delete cascade,
 email text not null check (char_length(email) between 3 and 320 and email = lower(email)),
 server text not null check (server in ('global', 'eu')),
 secret_id uuid not null,
 connected_by_user_id uuid not null references auth.users(id),
 created_at timestamptz not null default now(),
 updated_at timestamptz not null default now()
);
alter table public.email_titan_mailboxes enable row level security;
drop policy if exists rev_module_access_guard on public.email_titan_mailboxes;
create policy rev_module_access_guard on public.email_titan_mailboxes as restrictive for all to authenticated
 using (public.can_use_rev_module(workspace_id, 'growth')) with check (public.can_use_rev_module(workspace_id, 'growth'));
drop policy if exists members_read on public.email_titan_mailboxes;
create policy members_read on public.email_titan_mailboxes for select to authenticated using (public.is_active_workspace_member(workspace_id));
revoke all on public.email_titan_mailboxes from public, anon, authenticated;
grant select (id, workspace_id, email, created_at) on public.email_titan_mailboxes to authenticated;

-- The password goes when the mailbox goes, including when a business is deleted.
create or replace function rev_email_private.forget_titan_password() returns trigger
language plpgsql security definer set search_path='' as $$
begin
 delete from vault.secrets s where s.id = old.secret_id;
 return null;
end $$;
drop trigger if exists titan_mailbox_forget_password on public.email_titan_mailboxes;
create trigger titan_mailbox_forget_password after delete on public.email_titan_mailboxes for each row execute function rev_email_private.forget_titan_password();

-- Choosing another mailbox to send from (Outlook) removes the Titan one.
create or replace function rev_email_private.drop_unused_titan() returns trigger
language plpgsql security definer set search_path='' as $$
begin
 delete from public.email_titan_mailboxes t where t.workspace_id = new.workspace_id and t.id is distinct from new.sender_connection_id;
 return null;
end $$;
drop trigger if exists email_settings_drop_unused_titan on public.email_sending_settings;
create trigger email_settings_drop_unused_titan after update of sender_connection_id on public.email_sending_settings for each row
 when (new.sender_connection_id is distinct from old.sender_connection_id) execute function rev_email_private.drop_unused_titan();

-- Titan stops a mailbox that sends more than 50 emails an hour (its smallest plans). 50 a day keeps well inside that.
create or replace function rev_email_private.titan_limits() returns trigger
language plpgsql security definer set search_path='' as $$
begin
 if new.sender_connection_id is not null and exists (select 1 from public.email_titan_mailboxes t where t.workspace_id = new.workspace_id and t.id = new.sender_connection_id) then
  new.daily_limit = least(new.daily_limit, 50); new.campaign_daily_limit = least(new.campaign_daily_limit, 50);
 end if;
 return new;
end $$;
drop trigger if exists email_settings_titan_limits on public.email_sending_settings;
create trigger email_settings_titan_limits before insert or update on public.email_sending_settings for each row execute function rev_email_private.titan_limits();

-- Before a password is tried: is this person allowed, and have they tried too often? At most 10 tries an hour per business.
create or replace function public.begin_rev_titan_connect(target_workspace_id uuid, initiating_user_id uuid) returns jsonb
language plpgsql security definer set search_path='' as $$
declare n int;
begin
 if target_workspace_id is null or initiating_user_id is null then raise exception 'Valid settings required'; end if;
 perform rev_email_private.require_manager(target_workspace_id, initiating_user_id);
 perform pg_catalog.pg_advisory_xact_lock(pg_catalog.hashtextextended('titan-connect:' || target_workspace_id::text, 0));
 select count(*) into n from public.audit_log a where a.workspace_id = target_workspace_id and a.action = 'email.titan.attempt' and a.timestamp > now() - interval '1 hour';
 if n >= 10 then raise exception 'Too many attempts'; end if;
 insert into public.audit_log(workspace_id, actor_user_id, actor_type, action, resource_type, resource_id, metadata)
  values (target_workspace_id, initiating_user_id, 'user', 'email.titan.attempt', 'workspace', target_workspace_id, '{}'::jsonb);
 return pg_catalog.jsonb_build_object('ok', true);
end $$;

-- Save a mailbox whose password has just worked, and make it the sender.
create or replace function public.save_rev_titan_mailbox(target_workspace_id uuid, initiating_user_id uuid, target_email text, target_server text, target_password text) returns jsonb
language plpgsql security definer set search_path='' as $$
declare em text := pg_catalog.lower(pg_catalog.btrim(target_email)); t public.email_titan_mailboxes; same boolean;
begin
 if target_workspace_id is null or initiating_user_id is null or em is null or em !~ '^[^@\s<>"]+@[^@\s<>"]+\.[^@\s<>"]+$' or char_length(em) > 320
  or target_server is null or target_server not in ('global', 'eu') or target_password is null or char_length(target_password) not between 1 and 256 then raise exception 'Valid settings required'; end if;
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
  values (target_workspace_id, initiating_user_id, 'user', 'email.sender.set', 'workspace', target_workspace_id, pg_catalog.jsonb_build_object('mailbox', em, 'provider', 'titan'));
 return pg_catalog.jsonb_build_object('workspace_id', target_workspace_id, 'sender_email', em);
end $$;

-- Disconnect: the password is deleted and sending goes off.
create or replace function public.disconnect_rev_titan_mailbox(target_workspace_id uuid, initiating_user_id uuid) returns jsonb
language plpgsql security definer set search_path='' as $$
declare t public.email_titan_mailboxes;
begin
 if target_workspace_id is null or initiating_user_id is null then raise exception 'Valid settings required'; end if;
 perform rev_email_private.require_manager(target_workspace_id, initiating_user_id);
 delete from public.email_titan_mailboxes x where x.workspace_id = target_workspace_id returning * into t;
 if not found then raise exception 'Mailbox unavailable'; end if;
 update public.email_sending_settings s set enabled = false, sender_connection_id = null, sender_email = null, sender_status = null, inbox_status = null, reply_check_status = null,
  updated_by_user_id = initiating_user_id, updated_at = now(), version = s.version + 1 where s.workspace_id = target_workspace_id and s.sender_connection_id = t.id;
 insert into public.audit_log(workspace_id, actor_user_id, actor_type, action, resource_type, resource_id, metadata)
  values (target_workspace_id, initiating_user_id, 'user', 'email.sender.removed', 'workspace', target_workspace_id, pg_catalog.jsonb_build_object('mailbox', t.email, 'provider', 'titan'));
 return pg_catalog.jsonb_build_object('disconnected', true);
end $$;

-- For the runner and Inbox replies. Null when this business doesn't send from Titan. Like Outlook, it works only
-- while the person who connected it is still an owner or admin.
create or replace function public.load_rev_titan_sender(target_workspace_id uuid) returns jsonb
language sql stable security definer set search_path='' as $$
 select pg_catalog.jsonb_build_object('email', t.email, 'server', t.server, 'password', v.decrypted_secret, 'sender_name', s.sender_name,
   'allowed', exists (select 1 from public.workspace_members m where m.workspace_id = t.workspace_id and m.user_id = t.connected_by_user_id and m.status = 'active' and m.role in ('owner','admin')))
 from public.email_sending_settings s join public.email_titan_mailboxes t on t.workspace_id = s.workspace_id and t.id = s.sender_connection_id
 join vault.decrypted_secrets v on v.id = t.secret_id
 where s.workspace_id = target_workspace_id and s.enabled
$$;

-- Privacy: a Titan mailbox may also hold private messages, so REV first looks only at who each message is from, and
-- asks here which of those senders are its own leads, or colleagues at a company it emailed. Only those are opened.
create or replace function public.match_rev_lead_senders(target_workspace_id uuid, target_senders jsonb) returns jsonb
language plpgsql stable security definer set search_path='' as $$
declare own text; out jsonb;
begin
 if target_workspace_id is null or pg_catalog.jsonb_typeof(target_senders) is distinct from 'array' or pg_catalog.jsonb_array_length(target_senders) > 5000 then raise exception 'Valid senders required'; end if;
 select pg_catalog.lower(s.sender_email) into own from public.email_sending_settings s where s.workspace_id = target_workspace_id;
 select coalesce(pg_catalog.jsonb_agg(q.em), '[]'::jsonb) into out from (select distinct pg_catalog.lower(x) em from pg_catalog.jsonb_array_elements_text(target_senders) x) q
  where q.em is distinct from own and (exists (select 1 from public.contacts c where c.workspace_id = target_workspace_id and pg_catalog.lower(c.email) = q.em)
   or rev_email_private.contact_for_colleague(target_workspace_id, q.em, own, now()) is not null);
 return out;
end $$;

-- The runner visits businesses that send from Titan too. Outlook is unchanged.
create or replace function public.list_rev_email_sender_workspaces()
returns jsonb language sql stable security definer set search_path = '' as $$
 select coalesce(pg_catalog.jsonb_agg(s.workspace_id), '[]'::jsonb) from public.email_sending_settings s
 where s.enabled and (exists (select 1 from public.workspace_calendar_connections c where c.workspace_id = s.workspace_id and c.id = s.sender_connection_id
   and c.connection_status = 'connected' and c.revoked_at is null)
  or exists (select 1 from public.email_titan_mailboxes t where t.workspace_id = s.workspace_id and t.id = s.sender_connection_id));
$$;

revoke all on function rev_email_private.forget_titan_password() from public, anon, authenticated;
revoke all on function rev_email_private.drop_unused_titan() from public, anon, authenticated;
revoke all on function rev_email_private.titan_limits() from public, anon, authenticated;
revoke all on function public.begin_rev_titan_connect(uuid, uuid) from public, anon, authenticated;
revoke all on function public.save_rev_titan_mailbox(uuid, uuid, text, text, text) from public, anon, authenticated;
revoke all on function public.disconnect_rev_titan_mailbox(uuid, uuid) from public, anon, authenticated;
revoke all on function public.load_rev_titan_sender(uuid) from public, anon, authenticated;
revoke all on function public.match_rev_lead_senders(uuid, jsonb) from public, anon, authenticated;
revoke all on function public.list_rev_email_sender_workspaces() from public, anon, authenticated;
grant execute on function public.begin_rev_titan_connect(uuid, uuid) to service_role;
grant execute on function public.save_rev_titan_mailbox(uuid, uuid, text, text, text) to service_role;
grant execute on function public.disconnect_rev_titan_mailbox(uuid, uuid) to service_role;
grant execute on function public.load_rev_titan_sender(uuid) to service_role;
grant execute on function public.match_rev_lead_senders(uuid, jsonb) to service_role;
grant execute on function public.list_rev_email_sender_workspaces() to service_role;

commit;
notify pgrst, 'reload schema';
