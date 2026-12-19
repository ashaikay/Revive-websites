-- REV WEB pilot: alerts can go to the existing Telegram alert chat instead of Outlook.
-- Mike reads alerts in Telegram; the REV WEB Outlook mailbox is a GoDaddy Microsoft 365 account
-- the existing Graph app cannot send from (404). The chat is the server-side TELEGRAM_CHAT_ID
-- function secret, so the browser and the database never choose where an alert goes.

alter table rev_web_private.intake_settings
  add column if not exists notify_channel text not null default 'outlook'
    check (notify_channel in ('outlook', 'telegram'));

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
  return jsonb_build_object(
    'enabled', coalesce(s.notify_enabled, false) and (s.notify_channel = 'telegram' or s.notify_from is not null),
    'channel', s.notify_channel,
    'from', s.notify_from,
    'allowed', case when s.notify_to is null then '[]'::jsonb else jsonb_build_array(s.notify_to) end);
end;
$$;
revoke all on function public.rev_web_notify_config(text) from public, anon, authenticated;
grant execute on function public.rev_web_notify_config(text) to service_role;
