-- REV Email Automation: allow up to 10 emails per sequence, spread over up to 90 days.
-- delay_days stays "days after the first email" (cumulative), so a 10-email sequence can run for 3 months.
alter table public.email_sequence_steps drop constraint email_sequence_steps_position_check;
alter table public.email_sequence_steps add constraint email_sequence_steps_position_check check (position between 1 and 10);
alter table public.email_sequence_steps drop constraint email_sequence_steps_delay_days_check;
alter table public.email_sequence_steps add constraint email_sequence_steps_delay_days_check check (delay_days between 0 and 90);
alter table public.email_sequence_enrolments drop constraint email_sequence_enrolments_next_position_check;
alter table public.email_sequence_enrolments add constraint email_sequence_enrolments_next_position_check check (next_position between 1 and 11);

-- Same function as 20261219080000, with the step limit raised from 5 to 10.
create or replace function public.save_rev_email_sequence(target_workspace_id uuid, initiating_user_id uuid, target_request_id uuid,
 target_sequence_id uuid, target_name text, target_active boolean, target_steps jsonb, expected_version bigint)
returns jsonb language plpgsql security definer set search_path='' as $$
declare inp jsonb; prior jsonb; seq public.email_sequences; res jsonb; step jsonb; pos int := 0; prev_delay int := -1;
begin
 if target_workspace_id is null or initiating_user_id is null or target_request_id is null or target_name is null or target_active is null
  or expected_version is null or pg_catalog.jsonb_typeof(target_steps) <> 'array' or pg_catalog.jsonb_array_length(target_steps) not between 1 and 10 then raise exception 'Valid sequence required'; end if;
 perform rev_email_private.require_manager(target_workspace_id, initiating_user_id);
 inp = pg_catalog.jsonb_build_object('id',target_sequence_id,'name',target_name,'active',target_active,'steps',target_steps,'v',expected_version);
 prior = rev_email_private.replay(target_request_id, target_workspace_id, initiating_user_id, 'sequence', inp);
 if prior is not null then return prior; end if;
 if target_sequence_id is null then
  if expected_version <> 0 then raise exception 'Sequence changed'; end if;
  insert into public.email_sequences(workspace_id, name, active, created_by_user_id) values (target_workspace_id, target_name, target_active, initiating_user_id) returning * into seq;
 else
  update public.email_sequences s set name = target_name, active = target_active, version = s.version + 1, updated_at = now()
   where s.workspace_id = target_workspace_id and s.id = target_sequence_id and s.version = expected_version returning * into seq;
  if seq.id is null then raise exception 'Sequence changed'; end if;
  delete from public.email_sequence_steps t where t.sequence_id = seq.id;
 end if;
 for step in select * from pg_catalog.jsonb_array_elements(target_steps) loop
  pos = pos + 1;
  if (step->>'delay_days')::int < prev_delay or (pos = 1 and (step->>'delay_days')::int <> 0) then raise exception 'Valid sequence required'; end if;
  prev_delay = (step->>'delay_days')::int;
  insert into public.email_sequence_steps(workspace_id, sequence_id, position, delay_days, subject, body)
   values (target_workspace_id, seq.id, pos, (step->>'delay_days')::smallint, step->>'subject', step->>'body');
 end loop;
 res = pg_catalog.jsonb_build_object('sequence_id', seq.id, 'workspace_id', seq.workspace_id, 'version', seq.version, 'steps', pos);
 insert into public.audit_log(workspace_id, actor_user_id, actor_type, action, resource_type, resource_id, metadata)
  values (target_workspace_id, initiating_user_id, 'user', 'email.sequence.saved', 'email_sequence', seq.id, pg_catalog.jsonb_build_object('steps', pos, 'active', target_active));
 insert into rev_email_private.request_log values (target_request_id, target_workspace_id, initiating_user_id, 'sequence', inp, res);
 return res;
end $$;
