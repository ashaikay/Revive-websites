-- 1. A business gets one first email, ever: not again after a stop, from another sequence, a second import, or another address at the same firm.
--    Checked when a lead is added and again just before sending. At most two emails to one business in seven days.
-- 2. Autopilot asks first. "On" now writes the email and waits; nothing is scheduled until the owner approves that exact email.
-- Changes no saved data. To undo: supabase/rollbacks/20261231120000_undo.sql
begin;

/** Has any other sequence or campaign already written to this business? Same address, company number, own domain or phone. */
create or replace function rev_email_private.already_emailed(ws uuid, target_contact_id uuid, ignore_enrolment_id uuid default null) returns boolean
language sql stable security definer set search_path='' as $$
 with mine as (select k.kind, k.value from rev_email_private.contact_keys(ws, target_contact_id, false) k where k.kind <> 'name'),
 them as (
  select e.contact_id, e.email from public.email_sequence_sends d join public.email_sequence_enrolments e on e.workspace_id = d.workspace_id and e.id = d.enrolment_id
   where d.workspace_id = ws and d.status <> 'failed' and e.id is distinct from ignore_enrolment_id
  union select r.contact_id, r.email from public.email_campaign_recipients r where r.workspace_id = ws and not r.is_test and r.status in ('claimed','sent','unknown'))
 select exists (select 1 from them t where t.contact_id = target_contact_id
   or exists (select 1 from mine m where m.kind = 'email' and m.value = pg_catalog.lower(pg_catalog.btrim(t.email)))
   or exists (select 1 from rev_email_private.contact_keys(ws, t.contact_id, false) k join mine m on m.kind = k.kind and m.value = k.value)) $$;
revoke all on function rev_email_private.already_emailed(uuid, uuid, uuid) from public, anon, authenticated;

create or replace function rev_email_private.swap(fn regprocedure, was text, becomes text) returns void language plpgsql security definer set search_path='' as $$
declare d text := pg_catalog.replace(pg_catalog.pg_get_functiondef(fn), chr(13), '');
begin
 if (char_length(d) - char_length(pg_catalog.replace(d, was, ''))) / char_length(was) <> 1 then raise exception 'Expected once in %: %', fn, was; end if;
 execute pg_catalog.replace(d, was, becomes);
end $$;
revoke all on function rev_email_private.swap(regprocedure, text, text) from public, anon, authenticated;

select rev_email_private.swap('public.enrol_rev_email_sequence(uuid,uuid,uuid,uuid,uuid[])', $a$'reason', 'already_enrolled'); continue; end if;$a$,
 $b$'reason', 'already_enrolled'); continue; end if;
  if rev_email_private.already_emailed(target_workspace_id, c.id) then skipped = skipped || pg_catalog.jsonb_build_object('opportunityId', oid, 'reason', 'already_emailed'); continue; end if;$b$);

select rev_email_private.swap('public.claim_rev_email_sequence_sends(integer,uuid)', $a$  select * into st from public.email_sequence_steps t$a$,
 $b$  if e.next_position = 1 and rev_email_private.already_emailed(e.workspace_id, e.contact_id, e.id) then
   update public.email_sequence_enrolments x set status = 'stopped', ended_at = now(), next_send_at = null, version = x.version + 1 where x.id = e.id;
   continue;
  end if;
  if (select count(*) from public.email_sequence_sends d join public.email_sequence_enrolments x on x.workspace_id = d.workspace_id and x.id = d.enrolment_id
    where d.workspace_id = e.workspace_id and d.status <> 'failed' and d.claimed_at > now() - interval '7 days' and (x.contact_id = e.contact_id or x.email = e.email)) >= 2 then continue; end if;
  select * into st from public.email_sequence_steps t$b$);

alter table rev_leads_private.sales_auto_leads drop constraint sales_auto_leads_status_check;
alter table rev_leads_private.sales_auto_leads add constraint sales_auto_leads_status_check check (status in ('checking','practice','awaiting','scheduled','needs_you','stopped','by_hand'));

select rev_email_private.swap('public.finish_rev_sales_auto(uuid,uuid,jsonb)',
 $a$ if why is null and cfg.mode = 'on' then why := rev_leads_private.schedule_sales_email(target_workspace_id, target_opportunity_id, null, 'auto'); if why is null then return 'scheduled'; end if; end if;$a$,
 $b$ if why is null and rev_leads_private.in_touch(target_workspace_id, o.contact_id) then why := 'in_touch'; end if;$b$);
select rev_email_private.swap('public.finish_rev_sales_auto(uuid,uuid,jsonb)', $a$set status = case when why is null then 'practice' else 'needs_you' end$a$,
 $b$set status = case when why is not null then 'needs_you' when cfg.mode = 'on' then 'awaiting' else 'practice' end$b$);
select rev_email_private.swap('public.finish_rev_sales_auto(uuid,uuid,jsonb)', $a$return case when why is null then 'practice' else 'needs_you' end$a$,
 $b$return case when why is not null then 'needs_you' when cfg.mode = 'on' then 'awaiting' else 'practice' end$b$);
select rev_email_private.swap('public.claim_rev_sales_auto(integer)', $a$('practice','scheduled','stopped')$a$, $b$('practice','awaiting','scheduled','stopped')$b$);
select rev_email_private.swap('public.stop_rev_sales_auto(uuid,uuid)', $a$x.status = 'scheduled' for update$a$, $b$x.status in ('scheduled','awaiting') for update$b$);
select rev_email_private.swap('public.recheck_rev_sales_auto(uuid,uuid)', $a$('needs_you','stopped','practice')$a$, $b$('needs_you','stopped','practice','awaiting')$b$);

-- The approval screen needs the exact version and every follow-up that would go after it.
select rev_email_private.swap('public.get_rev_sales_auto(uuid)', $a$case z.st when 'scheduled' then 1$a$, $b$case z.st when 'awaiting' then 0 when 'scheduled' then 1$b$);
select rev_email_private.swap('public.get_rev_sales_auto(uuid)', $a$'body', z.email_body, 'at', z.at)$a$,
 $b$'body', z.email_body, 'at', z.at, 'version', z.version, 'later', coalesce((select pg_catalog.jsonb_agg(pg_catalog.jsonb_build_object('days', t.delay_days, 'subject', t.subject,
      'body', case when t.position = 2 and char_length(z.follow_up) between 80 and 2000 then z.follow_up else t.body end) order by t.position)
      from public.email_sequence_steps t where t.sequence_id = cfg.sequence_id and t.position > 1), '[]'::jsonb))$b$);
select rev_email_private.swap('public.get_rev_sales_auto(uuid)', $a$a.reason, l.email_subject, l.email_body,$a$, $b$a.reason, l.email_subject, l.email_body, l.version, a.evidence->>'followUp' follow_up,$b$);
commit;
