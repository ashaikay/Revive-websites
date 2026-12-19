-- REV WEB pilot: send the website-enquiry alert as soon as it is queued.
-- An insert into notification_outbox calls the rev-web-enquiry-notify Edge Function (pg_net,
-- after commit). The call carries a random secret kept in Vault; the function checks it through
-- rev_web_notify_config(), which also supplies the on/off switch, the sender mailbox and the
-- approved recipient. Sending stays OFF until notify_enabled is set.

alter table rev_web_private.intake_settings
  add column if not exists notify_enabled boolean not null default false,
  add column if not exists notify_from text check (notify_from is null or (length(notify_from) <= 254 and notify_from ~ '^[^\s@]+@[^\s@.]+(\.[^\s@.]+)+$')),
  add column if not exists notify_function_url text check (notify_function_url is null or notify_function_url ~ '^https://[a-z0-9]+\.supabase\.co/functions/v1/rev-web-enquiry-notify$');

do $$
begin
  if not exists (select 1 from vault.secrets where name = 'rev_web_notify_trigger') then
    perform vault.create_secret(encode(extensions.gen_random_bytes(32), 'hex'), 'rev_web_notify_trigger',
      'REV WEB: shared secret for database -> rev-web-enquiry-notify calls');
  end if;
end $$;

create or replace function public.rev_web_notify_config(p_trigger_secret text)
returns jsonb
language plpgsql
stable
security definer
set search_path = ''
as $$
declare s rev_web_private.intake_settings%rowtype; v_secret text;
begin
  select decrypted_secret into v_secret from vault.decrypted_secrets where name = 'rev_web_notify_trigger';
  if v_secret is null or p_trigger_secret is null or length(p_trigger_secret) <> length(v_secret)
     or p_trigger_secret <> v_secret then
    return null;
  end if;
  select * into s from rev_web_private.intake_settings where singleton;
  return jsonb_build_object('enabled', coalesce(s.notify_enabled, false) and s.notify_from is not null,
    'from', s.notify_from, 'allowed', case when s.notify_to is null then '[]'::jsonb else jsonb_build_array(s.notify_to) end);
end;
$$;
revoke all on function public.rev_web_notify_config(text) from public, anon, authenticated;
grant execute on function public.rev_web_notify_config(text) to service_role;

create or replace function rev_web_private.kick_notifier()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
declare s rev_web_private.intake_settings%rowtype; v_secret text;
begin
  select * into s from rev_web_private.intake_settings where singleton;
  if not found or not s.notify_enabled or s.notify_function_url is null then return null; end if;
  select decrypted_secret into v_secret from vault.decrypted_secrets where name = 'rev_web_notify_trigger';
  if v_secret is null then return null; end if;
  -- Fire and forget: if this call fails the alert simply stays pending for the next run.
  perform net.http_post(url := s.notify_function_url, body := '{}'::jsonb,
    headers := jsonb_build_object('Content-Type', 'application/json', 'x-rev-trigger-secret', v_secret),
    timeout_milliseconds := 10000);
  return null;
exception when others then
  return null; -- never block an enquiry because the alert call could not be queued
end;
$$;
revoke all on function rev_web_private.kick_notifier() from public, anon, authenticated;

drop trigger if exists rev_web_kick_notifier on rev_web_private.notification_outbox;
create trigger rev_web_kick_notifier after insert on rev_web_private.notification_outbox
  for each statement execute function rev_web_private.kick_notifier();
