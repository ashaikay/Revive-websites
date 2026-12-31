-- Undoes 20261231120000. Emails waiting for approval go back to "stopped"; no lead, send or opt-out is touched.
begin;
select rev_email_private.swap('public.get_rev_sales_auto(uuid)', $b$a.reason, l.email_subject, l.email_body, l.version, a.evidence->>'followUp' follow_up,$b$, $a$a.reason, l.email_subject, l.email_body,$a$);
select rev_email_private.swap('public.get_rev_sales_auto(uuid)', $b$'body', z.email_body, 'at', z.at, 'version', z.version, 'later', coalesce((select pg_catalog.jsonb_agg(pg_catalog.jsonb_build_object('days', t.delay_days, 'subject', t.subject,
      'body', case when t.position = 2 and char_length(z.follow_up) between 80 and 2000 then z.follow_up else t.body end) order by t.position)
      from public.email_sequence_steps t where t.sequence_id = cfg.sequence_id and t.position > 1), '[]'::jsonb))$b$, $a$'body', z.email_body, 'at', z.at)$a$);
select rev_email_private.swap('public.get_rev_sales_auto(uuid)', $b$case z.st when 'awaiting' then 0 when 'scheduled' then 1$b$, $a$case z.st when 'scheduled' then 1$a$);
select rev_email_private.swap('public.recheck_rev_sales_auto(uuid,uuid)', $b$('needs_you','stopped','practice','awaiting')$b$, $a$('needs_you','stopped','practice')$a$);
select rev_email_private.swap('public.stop_rev_sales_auto(uuid,uuid)', $b$x.status in ('scheduled','awaiting') for update$b$, $a$x.status = 'scheduled' for update$a$);
select rev_email_private.swap('public.claim_rev_sales_auto(integer)', $b$('practice','awaiting','scheduled','stopped')$b$, $a$('practice','scheduled','stopped')$a$);
select rev_email_private.swap('public.finish_rev_sales_auto(uuid,uuid,jsonb)', $b$return case when why is not null then 'needs_you' when cfg.mode = 'on' then 'awaiting' else 'practice' end$b$, $a$return case when why is null then 'practice' else 'needs_you' end$a$);
select rev_email_private.swap('public.finish_rev_sales_auto(uuid,uuid,jsonb)', $b$set status = case when why is not null then 'needs_you' when cfg.mode = 'on' then 'awaiting' else 'practice' end$b$, $a$set status = case when why is null then 'practice' else 'needs_you' end$a$);
select rev_email_private.swap('public.finish_rev_sales_auto(uuid,uuid,jsonb)', $b$ if why is null and rev_leads_private.in_touch(target_workspace_id, o.contact_id) then why := 'in_touch'; end if;$b$, $a$ if why is null and cfg.mode = 'on' then why := rev_leads_private.schedule_sales_email(target_workspace_id, target_opportunity_id, null, 'auto'); if why is null then return 'scheduled'; end if; end if;$a$);
select rev_email_private.swap('public.claim_rev_email_sequence_sends(integer,uuid)', $b$  if e.next_position = 1 and rev_email_private.already_emailed(e.workspace_id, e.contact_id, e.id) then
   update public.email_sequence_enrolments x set status = 'stopped', ended_at = now(), next_send_at = null, version = x.version + 1 where x.id = e.id;
   continue;
  end if;
  if (select count(*) from public.email_sequence_sends d join public.email_sequence_enrolments x on x.workspace_id = d.workspace_id and x.id = d.enrolment_id
    where d.workspace_id = e.workspace_id and d.status <> 'failed' and d.claimed_at > now() - interval '7 days' and (x.contact_id = e.contact_id or x.email = e.email)) >= 2 then continue; end if;
  select * into st from public.email_sequence_steps t$b$, $a$  select * into st from public.email_sequence_steps t$a$);
select rev_email_private.swap('public.enrol_rev_email_sequence(uuid,uuid,uuid,uuid,uuid[])', $b$'reason', 'already_enrolled'); continue; end if;
  if rev_email_private.already_emailed(target_workspace_id, c.id) then skipped = skipped || pg_catalog.jsonb_build_object('opportunityId', oid, 'reason', 'already_emailed'); continue; end if;$b$, $a$'reason', 'already_enrolled'); continue; end if;$a$);
update rev_leads_private.sales_auto_leads set status = 'stopped' where status = 'awaiting';
alter table rev_leads_private.sales_auto_leads drop constraint sales_auto_leads_status_check;
alter table rev_leads_private.sales_auto_leads add constraint sales_auto_leads_status_check check (status in ('checking','practice','scheduled','needs_you','stopped','by_hand'));
drop function rev_email_private.already_emailed(uuid, uuid, uuid);
drop function rev_email_private.swap(regprocedure, text, text);
commit;
