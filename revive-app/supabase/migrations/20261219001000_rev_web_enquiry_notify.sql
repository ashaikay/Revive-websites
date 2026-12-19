-- REV WEB pilot: deliver website-enquiry alerts from rev_web_private.notification_outbox.
-- Server only (service_role). At most one send per alert: an uncertain outcome is
-- parked as 'unknown' for reconciliation and is never re-sent automatically.

create or replace function public.rev_web_claim_enquiry_notifications(p_limit integer default 10)
returns table (id uuid, recipient text, subject text, attempts integer, enquiry jsonb)
language plpgsql
volatile
security definer
set search_path = ''
as $$
begin
  -- A claim left in 'sending' for 10 minutes may or may not have been delivered.
  update rev_web_private.notification_outbox o
     set status = 'unknown', updated_at = now()
   where o.status = 'sending' and o.updated_at < now() - interval '10 minutes';

  return query
  with picked as (
    select o.id from rev_web_private.notification_outbox o
     where o.status = 'pending'
     order by o.created_at
     limit greatest(1, least(coalesce(p_limit, 10), 50))
     for update skip locked
  )
  update rev_web_private.notification_outbox o
     set status = 'sending', attempts = o.attempts + 1, updated_at = now()
    from picked, rev_web_private.enquiries e
   where o.id = picked.id and e.id = o.enquiry_id
  returning o.id, o.recipient, o.subject, o.attempts,
    e.payload || jsonb_build_object('reference', e.id, 'crm_status', e.status, 'received_at', e.created_at);
end;
$$;

-- outcome: 'sent' (provider accepted), 'rejected' (provider definitely refused), 'unknown'.
create or replace function public.rev_web_finish_enquiry_notification(p_id uuid, p_outcome text)
returns text
language plpgsql
volatile
security definer
set search_path = ''
as $$
declare v_status text;
begin
  if p_outcome not in ('sent', 'rejected', 'unknown') then
    raise exception using errcode = '22023', message = 'invalid_outcome';
  end if;
  update rev_web_private.notification_outbox o
     set status = case p_outcome
                    when 'sent' then 'sent'
                    when 'unknown' then 'unknown'
                    else case when o.attempts >= 3 then 'failed' else 'pending' end
                  end,
         updated_at = now()
   where o.id = p_id and o.status = 'sending'
  returning o.status into v_status;
  if v_status is null then
    raise exception using errcode = '55000', message = 'notification_not_in_flight';
  end if;
  return v_status;
end;
$$;

revoke all on function public.rev_web_claim_enquiry_notifications(integer) from public, anon, authenticated;
revoke all on function public.rev_web_finish_enquiry_notification(uuid, text) from public, anon, authenticated;
grant execute on function public.rev_web_claim_enquiry_notifications(integer) to service_role;
grant execute on function public.rev_web_finish_enquiry_notification(uuid, text) to service_role;
