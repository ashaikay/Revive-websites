-- REV Email Automation: stop a lead's emails when they reply to the business's own mailbox.
-- Every 15 minutes the runner looks at the sending mailbox's inbox (who wrote and when, never the message
-- itself: Outlook permission Mail.ReadBasic) for messages from leads who are in a sequence.
alter table public.email_sending_settings
 add column reply_check_status text check (reply_check_status is null or reply_check_status in ('on', 'needs_permission')),
 add column replies_checked_at timestamptz;

-- Who to look for, and from when (the last check, at most 14 days back).
create function public.list_rev_email_reply_watch(target_workspace_id uuid)
returns jsonb language plpgsql stable security definer set search_path='' as $$
declare since timestamptz; emails jsonb;
begin
 if target_workspace_id is null then raise exception 'Valid workspace required'; end if;
 select coalesce(pg_catalog.jsonb_agg(distinct pg_catalog.lower(e.email)), '[]'::jsonb), min(e.enrolled_at) into emails, since
  from public.email_sequence_enrolments e where e.workspace_id = target_workspace_id and e.status = 'active';
 select greatest(coalesce(s.replies_checked_at, since, now()), now() - interval '14 days') into since
  from public.email_sending_settings s where s.workspace_id = target_workspace_id;
 return pg_catalog.jsonb_build_object('since', coalesce(since, now()), 'emails', emails);
end $$;

-- Record what the check found. A reply (received after the lead was started) ends their sequence.
create function public.record_rev_email_replies(target_workspace_id uuid, target_replies jsonb, target_checked_at timestamptz, target_status text)
returns jsonb language plpgsql security definer set search_path='' as $$
declare r jsonb; n int := 0; c int; ended uuid;
begin
 if target_workspace_id is null or target_status not in ('on', 'needs_permission') or pg_catalog.jsonb_typeof(coalesce(target_replies, '[]'::jsonb)) <> 'array'
  or pg_catalog.jsonb_array_length(coalesce(target_replies, '[]'::jsonb)) > 1000 then raise exception 'Valid replies required'; end if;
 for r in select * from pg_catalog.jsonb_array_elements(coalesce(target_replies, '[]'::jsonb)) loop
  if pg_catalog.jsonb_typeof(r->'email') <> 'string' or pg_catalog.jsonb_typeof(r->'received_at') <> 'string' then raise exception 'Valid replies required'; end if;
  for ended in update public.email_sequence_enrolments e set status = 'replied', ended_at = now(), next_send_at = null, version = e.version + 1
   where e.workspace_id = target_workspace_id and e.status = 'active' and pg_catalog.lower(e.email) = pg_catalog.lower(r->>'email') and e.enrolled_at <= (r->>'received_at')::timestamptz
   returning e.id loop
   n = n + 1;
   insert into public.audit_log(workspace_id, actor_user_id, actor_type, action, resource_type, resource_id, metadata)
    values (target_workspace_id, null, 'system', 'email.sequence.replied', 'email_sequence_enrolment', ended, pg_catalog.jsonb_build_object('received_at', r->>'received_at'));
  end loop;
 end loop;
 update public.email_sending_settings s set reply_check_status = target_status,
  replies_checked_at = case when target_status = 'on' and target_checked_at is not null and target_checked_at <= now() + interval '5 minutes' then greatest(coalesce(s.replies_checked_at, target_checked_at), target_checked_at) else s.replies_checked_at end
  where s.workspace_id = target_workspace_id;
 return pg_catalog.jsonb_build_object('stopped', n);
end $$;

revoke all on function public.list_rev_email_reply_watch(uuid) from public, anon, authenticated;
revoke all on function public.record_rev_email_replies(uuid, jsonb, timestamptz, text) from public, anon, authenticated;
grant execute on function public.list_rev_email_reply_watch(uuid) to service_role;
grant execute on function public.record_rev_email_replies(uuid, jsonb, timestamptz, text) to service_role;
