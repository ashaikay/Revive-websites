-- REV WEB pilot: a second enquiry from the same email on the same London day is a repeat.
-- Found in the 19 Dec phone test: a re-typed form made a second lead and a second alert.
-- The repeat is kept (status 'repeat', linked to the first) and its message is appended to
-- the first lead. No new opportunity, no new alert.

alter table rev_web_private.enquiries add column if not exists repeat_of uuid references rev_web_private.enquiries(id);
alter table rev_web_private.enquiries drop constraint if exists enquiries_status_check;
alter table rev_web_private.enquiries add constraint enquiries_status_check
  check (status in ('captured', 'capture_failed', 'recovered', 'repeat'));
alter table rev_web_private.enquiries drop constraint if exists enquiries_check;
alter table rev_web_private.enquiries add constraint enquiries_check check (
  (status = 'captured' and contact_id is not null and opportunity_id is not null)
  or (status = 'capture_failed' and contact_id is null and opportunity_id is null)
  or (status = 'repeat' and repeat_of is not null)
  or status = 'recovered');
-- A repeat shares its content hash with nothing new, but the same-day content index must not
-- block a repeat whose content matches an earlier repeat; repeats are excluded from it.
drop index if exists rev_web_private.rev_web_enquiries_content_day;
create unique index if not exists rev_web_enquiries_content_day
  on rev_web_private.enquiries (workspace_id, content_hash, ((created_at at time zone 'UTC')::date))
  where status <> 'repeat';

create or replace function public.submit_rev_web_enquiry(p_idempotency_key uuid, p_enquiry jsonb)
returns jsonb
language plpgsql
volatile
security definer
set search_path = ''
as $$
declare
  s rev_web_private.intake_settings%rowtype;
  v_name text; v_email text; v_phone text; v_business text; v_sector text; v_message text; v_package text;
  v_hash text; v_payload jsonb;
  v_existing rev_web_private.enquiries%rowtype;
  v_enquiry_id uuid; v_contact_id uuid; v_opportunity_id uuid; v_status text := 'captured'; v_failure text;
  v_sectors constant text[] := array['roofing','garage','dental','aesthetics','home_care','trades','other'];
begin
  if p_idempotency_key is null or p_enquiry is null or jsonb_typeof(p_enquiry) <> 'object'
     or pg_column_size(p_enquiry) > 16384 then
    raise exception using errcode = '22023', message = 'invalid_enquiry';
  end if;
  if exists (select 1 from jsonb_object_keys(p_enquiry) k
             where k not in ('name','email','phone','business','sector','message','package','website')) then
    raise exception using errcode = '22023', message = 'invalid_enquiry';
  end if;
  -- Honeypot: real visitors never fill the hidden "website" field.
  if coalesce(p_enquiry->>'website', '') <> '' then
    raise exception using errcode = '22023', message = 'invalid_enquiry';
  end if;

  v_name     := nullif(btrim(p_enquiry->>'name'), '');
  v_email    := lower(nullif(btrim(p_enquiry->>'email'), ''));
  v_phone    := nullif(btrim(p_enquiry->>'phone'), '');
  v_business := nullif(btrim(p_enquiry->>'business'), '');
  v_sector   := coalesce(nullif(btrim(p_enquiry->>'sector'), ''), 'other');
  v_message  := nullif(btrim(p_enquiry->>'message'), '');
  v_package  := nullif(btrim(p_enquiry->>'package'), '');
  if v_name is null or length(v_name) > 120
     or v_email is null or length(v_email) > 254 or v_email !~ '^[^\s@]+@[^\s@.]+(\.[^\s@.]+)+$'
     or (v_phone is not null and (length(v_phone) > 40 or v_phone !~ '^[0-9 +()-]+$'))
     or (v_business is not null and length(v_business) > 160)
     or not (v_sector = any (v_sectors))
     or (v_message is not null and length(v_message) > 2000)
     or (v_package is not null and v_package not in ('starter','business','growth','enterprise')) then
    raise exception using errcode = '22023', message = 'invalid_enquiry';
  end if;

  select * into s from rev_web_private.intake_settings where singleton;
  if not found or not s.enabled then
    raise exception using errcode = '55000', message = 'intake_unavailable';
  end if;

  v_payload := jsonb_strip_nulls(jsonb_build_object('name', v_name, 'email', v_email, 'phone', v_phone,
    'business', v_business, 'sector', v_sector, 'message', v_message, 'package', v_package));
  v_hash := encode(extensions.digest(v_payload::text, 'sha256'), 'hex');

  -- Serialise identical submissions so two taps cannot both create a lead.
  perform pg_advisory_xact_lock(hashtextextended(s.workspace_id::text || v_hash, 0));
  perform pg_advisory_xact_lock(hashtextextended(p_idempotency_key::text, 0));

  select * into v_existing from rev_web_private.enquiries where idempotency_key = p_idempotency_key;
  if found then
    if v_existing.content_hash <> v_hash then
      raise exception using errcode = '22023', message = 'idempotency_key_reused';
    end if;
    return jsonb_build_object('reference', v_existing.id, 'status', v_existing.status, 'duplicate', true);
  end if;
  select * into v_existing from rev_web_private.enquiries
   where workspace_id = s.workspace_id and content_hash = v_hash
     and (created_at at time zone 'UTC')::date = (now() at time zone 'UTC')::date;
  if found then
    return jsonb_build_object('reference', v_existing.id, 'status', v_existing.status, 'duplicate', true);
  end if;

  -- Same email again on the same London day: a repeat, not a new lead. Keep the extra
  -- details on the first lead; no second opportunity and no second alert.
  perform pg_advisory_xact_lock(hashtextextended(s.workspace_id::text || 'email:' || v_email, 0));
  select * into v_existing from rev_web_private.enquiries
   where workspace_id = s.workspace_id and lower(payload->>'email') = v_email
     and status in ('captured', 'capture_failed')
     and (created_at at time zone 'Europe/London')::date = (now() at time zone 'Europe/London')::date
   order by created_at limit 1;
  if found then
    insert into rev_web_private.enquiries (workspace_id, idempotency_key, content_hash, status, payload,
      contact_id, opportunity_id, repeat_of)
    values (s.workspace_id, p_idempotency_key, v_hash, 'repeat', v_payload,
      v_existing.contact_id, v_existing.opportunity_id, v_existing.id);
    if v_existing.opportunity_id is not null then
      update public.opportunities
         set description = left(coalesce(description, '') || E'\n\n--- Repeat enquiry ' ||
               to_char(now() at time zone 'Europe/London', 'DD Mon HH24:MI') || E' ---\n' ||
               coalesce(v_message, '(no message)'), 8000),
             last_activity_at = now(), updated_at = now()
       where id = v_existing.opportunity_id;
    end if;
    return jsonb_build_object('reference', v_existing.id, 'status', v_existing.status, 'duplicate', true);
  end if;

  -- CRM write in a sub-transaction: if it fails, the enquiry is still kept for manual recovery.
  begin
    select id into v_contact_id from public.contacts
     where workspace_id = s.workspace_id and lower(email) = v_email
     order by created_at limit 1;
    if v_contact_id is null then
      insert into public.contacts (workspace_id, lifecycle, name, company, email, phone, source, last_interaction_at)
      values (s.workspace_id, 'lead', v_name, v_business, v_email, v_phone, 'website_enquiry', now())
      returning id into v_contact_id;
    else
      update public.contacts set last_interaction_at = now(), updated_at = now() where id = v_contact_id;
    end if;
    insert into public.opportunities (workspace_id, contact_id, title, description, opportunity_type, stage,
      source, attribution, created_by_type, last_activity_at, next_action_at, metadata)
    values (s.workspace_id, v_contact_id, left('Website enquiry: ' || coalesce(v_business, v_name), 200), v_message,
      'commercial_lead', 'new', 'website_enquiry', 'unattributed', 'system', now(), now() + interval '1 day',
      jsonb_strip_nulls(jsonb_build_object('channel', 'revivementors.com', 'sector', v_sector, 'package', v_package,
        'verification', 'unverified')))
    returning id into v_opportunity_id;
  exception when others then
    v_status := 'capture_failed';
    v_failure := sqlstate;
    v_contact_id := null; v_opportunity_id := null;
  end;

  insert into rev_web_private.enquiries (workspace_id, idempotency_key, content_hash, status, failure_code,
    payload, contact_id, opportunity_id)
  values (s.workspace_id, p_idempotency_key, v_hash, v_status, v_failure, v_payload, v_contact_id, v_opportunity_id)
  returning id into v_enquiry_id;

  insert into rev_web_private.notification_outbox (enquiry_id, recipient, subject)
  values (v_enquiry_id, s.notify_to,
    case when v_status = 'captured' then 'New website enquiry: ' else 'ACTION NEEDED, enquiry not in CRM: ' end
      || left(coalesce(v_business, v_name), 120));

  if v_status = 'captured' then
    insert into public.audit_log (workspace_id, actor_type, action, resource_type, resource_id, metadata)
    values (s.workspace_id, 'system', 'website_enquiry.captured', 'opportunity', v_opportunity_id,
      jsonb_build_object('enquiry_id', v_enquiry_id));
  end if;

  return jsonb_build_object('reference', v_enquiry_id, 'status', v_status, 'duplicate', false);
end;
$$;

revoke all on function public.submit_rev_web_enquiry(uuid, jsonb) from public;
grant execute on function public.submit_rev_web_enquiry(uuid, jsonb) to anon, authenticated;
