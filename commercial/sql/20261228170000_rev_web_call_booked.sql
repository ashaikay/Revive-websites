-- REV WEB: a second Telegram alert when a website visitor picks a time for their audit call.
-- Run once in the Supabase SQL editor of the REV project, before the matching website change
-- goes live. Adds to the existing website enquiry route. Deletes nothing. Safe to run twice.
begin;

-- One "enquiry" alert and one "call_booked" alert per enquiry (it was one alert per enquiry).
alter table rev_web_private.notification_outbox
  add column if not exists kind text not null default 'enquiry';
alter table rev_web_private.notification_outbox drop constraint if exists notification_outbox_kind_check;
alter table rev_web_private.notification_outbox add constraint notification_outbox_kind_check
  check (kind in ('enquiry', 'call_booked'));
alter table rev_web_private.notification_outbox drop constraint if exists notification_outbox_enquiry_id_key;
create unique index if not exists notification_outbox_enquiry_kind
  on rev_web_private.notification_outbox (enquiry_id, kind);

-- The page passes the private reference it got when the visitor left their details.
-- The visitor cannot choose the text, the recipient or the workspace, and can trigger one alert only.
create or replace function public.submit_rev_web_call_booked(p_reference uuid)
returns jsonb
language plpgsql
volatile
security definer
set search_path = ''
as $$
declare
  s rev_web_private.intake_settings%rowtype;
  e rev_web_private.enquiries%rowtype;
  v_outbox_id uuid;
begin
  select * into s from rev_web_private.intake_settings where singleton;
  if not found or not s.enabled then
    raise exception using errcode = '55000', message = 'intake_unavailable';
  end if;

  select * into e from rev_web_private.enquiries
   where id = p_reference and workspace_id = s.workspace_id and created_at > now() - interval '2 days';
  if not found then
    raise exception using errcode = '22023', message = 'invalid_reference';
  end if;

  insert into rev_web_private.notification_outbox (enquiry_id, recipient, subject, kind)
  values (e.id, s.notify_to,
    'Call booked, see your calendar for the time: ' || left(coalesce(e.payload->>'business', e.payload->>'name'), 120),
    'call_booked')
  on conflict (enquiry_id, kind) do nothing
  returning id into v_outbox_id;

  if v_outbox_id is not null and e.opportunity_id is not null then
    update public.opportunities
       set description = left(coalesce(description, '') || E'\n\n--- ' ||
             to_char(now() at time zone 'Europe/London', 'DD Mon HH24:MI') || E' ---\nBooked an audit call in Calendly.', 8000),
           last_activity_at = now(), updated_at = now()
     where id = e.opportunity_id;
  end if;

  return jsonb_build_object('booked', true, 'duplicate', v_outbox_id is null);
end;
$$;

revoke all on function public.submit_rev_web_call_booked(uuid) from public;
grant execute on function public.submit_rev_web_call_booked(uuid) to anon, authenticated;

insert into supabase_migrations.schema_migrations (version, name)
values ('20261228170000', 'rev_web_call_booked') on conflict do nothing;
commit;
select 'Done: booked calls will now send a Telegram alert' as result;
