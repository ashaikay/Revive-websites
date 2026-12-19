-- Staff logins for Scheduling (step 1 + read side of step 2).
-- A manager links a Scheduling worker record to one active workspace member's login.
-- The linked member can then read ONLY their own worker record, assignments, the jobs they are
-- assigned to, their own time off and their own leave balance. No write paths for workers here.
-- Additive only: existing tables, functions and manager policies are unchanged.
begin;

create table public.scheduling_worker_logins (
 workspace_id uuid not null,
 worker_id uuid not null,
 user_id uuid not null,
 version bigint not null default 1 check(version>=1),
 linked_by_user_id uuid not null,
 created_at timestamptz not null default now(),
 updated_at timestamptz not null default now(),
 primary key(workspace_id,worker_id),
 unique(workspace_id,user_id),
 foreign key(workspace_id,worker_id) references public.scheduling_workers(workspace_id,id),
 foreign key(workspace_id,user_id) references public.workspace_members(workspace_id,user_id) on delete cascade
);
alter table public.scheduling_worker_logins enable row level security;
revoke all on public.scheduling_worker_logins from public,anon,authenticated;
grant select on public.scheduling_worker_logins to authenticated;
grant all on public.scheduling_worker_logins to service_role;
create policy rev_module_access_guard on public.scheduling_worker_logins as restrictive for all to authenticated
 using (public.can_use_rev_module(workspace_id,'scheduling')) with check (public.can_use_rev_module(workspace_id,'scheduling'));
create policy scheduling_worker_logins_managers_read on public.scheduling_worker_logins for select to authenticated
 using (public.can_manage_rev_scheduling(workspace_id));
create policy scheduling_worker_logins_self_read on public.scheduling_worker_logins for select to authenticated
 using (user_id=auth.uid());

create table rev_scheduling_private.worker_login_requests (
 request_id uuid primary key,
 workspace_id uuid not null references public.workspaces(id),
 actor_user_id uuid not null,
 input jsonb not null,
 result jsonb not null,
 created_at timestamptz not null default now()
);
revoke all on rev_scheduling_private.worker_login_requests from public,anon,authenticated,service_role;

-- The worker record linked to the signed-in member, only while that membership is active.
create function public.my_rev_scheduling_worker_id(target_workspace_id uuid)
returns uuid language sql stable security definer set search_path='' as $$
 select l.worker_id from public.scheduling_worker_logins l
 join public.workspace_members m on m.workspace_id=l.workspace_id and m.user_id=l.user_id and m.status='active'
 where l.workspace_id=target_workspace_id and l.user_id=auth.uid();
$$;
revoke all on function public.my_rev_scheduling_worker_id(uuid) from public,anon;
grant execute on function public.my_rev_scheduling_worker_id(uuid) to authenticated;

-- Link (target_user_id set) or unlink (target_user_id null). Service role only; the trusted
-- function verifies the caller's session and passes initiating_user_id.
create function public.save_rev_scheduling_worker_login(
 target_workspace_id uuid,initiating_user_id uuid,target_request_id uuid,target_worker_id uuid,target_user_id uuid,expected_version bigint
) returns jsonb language plpgsql security definer set search_path='' as $$
declare previous rev_scheduling_private.worker_login_requests; current_link public.scheduling_worker_logins; saved public.scheduling_worker_logins;
 request_input jsonb; result jsonb; worker_active boolean;
begin
 if target_workspace_id is null or initiating_user_id is null or target_request_id is null or target_worker_id is null
  or expected_version is null or expected_version<0 then raise exception 'Valid worker login details required'; end if;
 perform pg_catalog.pg_advisory_xact_lock(pg_catalog.hashtextextended(target_request_id::text,0));
 perform 1 from public.workspaces w where w.id=target_workspace_id for update;
 if not found then raise exception 'Workspace unavailable'; end if;
 if not public.has_rev_scheduling_management(target_workspace_id,initiating_user_id) then raise exception 'Scheduling management required'; end if;
 request_input=pg_catalog.jsonb_build_object('worker_id',target_worker_id,'user_id',target_user_id,'expected_version',expected_version);
 select r.* into previous from rev_scheduling_private.worker_login_requests r where r.request_id=target_request_id;
 if found then
  if previous.workspace_id<>target_workspace_id or previous.actor_user_id<>initiating_user_id or previous.input<>request_input then raise exception 'Worker login request unavailable'; end if;
  return previous.result;
 end if;
 select w.active into worker_active from public.scheduling_workers w where w.workspace_id=target_workspace_id and w.id=target_worker_id for update;
 if not found then raise exception 'Worker unavailable or changed'; end if;
 select l.* into current_link from public.scheduling_worker_logins l where l.workspace_id=target_workspace_id and l.worker_id=target_worker_id for update;
 if coalesce(current_link.version,0)<>expected_version then raise exception 'Worker unavailable or changed'; end if;
 if target_user_id is null then
  if current_link.worker_id is null then raise exception 'Worker unavailable or changed'; end if;
  delete from public.scheduling_worker_logins l where l.workspace_id=target_workspace_id and l.worker_id=target_worker_id;
  result=pg_catalog.jsonb_build_object('worker_id',target_worker_id,'workspace_id',target_workspace_id,'user_id',null,'version',0);
 else
  if not worker_active then raise exception 'Worker archived'; end if;
  perform 1 from public.workspace_members m where m.workspace_id=target_workspace_id and m.user_id=target_user_id and m.status='active' for share;
  if not found then raise exception 'Staff member unavailable'; end if;
  perform 1 from public.scheduling_worker_logins l where l.workspace_id=target_workspace_id and l.user_id=target_user_id and l.worker_id<>target_worker_id;
  if found then raise exception 'Login already linked to another worker'; end if;
  if current_link.worker_id is null then
   insert into public.scheduling_worker_logins(workspace_id,worker_id,user_id,linked_by_user_id)
    values(target_workspace_id,target_worker_id,target_user_id,initiating_user_id) returning * into saved;
  else
   update public.scheduling_worker_logins l set user_id=target_user_id,version=l.version+1,linked_by_user_id=initiating_user_id,updated_at=now()
    where l.workspace_id=target_workspace_id and l.worker_id=target_worker_id returning l.* into saved;
  end if;
  result=pg_catalog.jsonb_build_object('worker_id',saved.worker_id,'workspace_id',saved.workspace_id,'user_id',saved.user_id,'version',saved.version);
 end if;
 insert into public.audit_log(workspace_id,actor_user_id,actor_type,action,resource_type,resource_id,metadata)
  values(target_workspace_id,initiating_user_id,'user',case when target_user_id is null then 'scheduling.worker.login_unlinked' else 'scheduling.worker.login_linked' end,
   'scheduling_worker',target_worker_id,pg_catalog.jsonb_build_object('request_id',target_request_id,'previous_version',expected_version,'linked_user_id',target_user_id));
 insert into rev_scheduling_private.worker_login_requests(request_id,workspace_id,actor_user_id,input,result)
  values(target_request_id,target_workspace_id,initiating_user_id,request_input,result);
 return result;
end $$;
revoke all on function public.save_rev_scheduling_worker_login(uuid,uuid,uuid,uuid,uuid,bigint) from public,anon,authenticated;
grant execute on function public.save_rev_scheduling_worker_login(uuid,uuid,uuid,uuid,uuid,bigint) to service_role;

-- Worker self-read: own rows only. The restrictive module guard still requires Scheduling access.
create policy scheduling_workers_self_read on public.scheduling_workers for select to authenticated
 using (id=public.my_rev_scheduling_worker_id(workspace_id));
create policy scheduling_assignments_self_read on public.scheduling_assignments for select to authenticated
 using (worker_id=public.my_rev_scheduling_worker_id(workspace_id));
create policy scheduling_jobs_assigned_self_read on public.scheduling_jobs for select to authenticated
 using (exists(select 1 from public.scheduling_assignments a where a.workspace_id=scheduling_jobs.workspace_id and a.job_id=scheduling_jobs.id
  and a.status='active' and a.worker_id=public.my_rev_scheduling_worker_id(scheduling_jobs.workspace_id)));
create policy worker_unavailability_self_read on public.scheduling_worker_unavailability for select to authenticated
 using (worker_id=public.my_rev_scheduling_worker_id(workspace_id));
create policy scheduling_patterns_self_read on public.scheduling_worker_patterns for select to authenticated
 using (worker_id=public.my_rev_scheduling_worker_id(workspace_id));
create policy annual_leave_accounts_self_read on public.annual_leave_accounts for select to authenticated
 using (worker_id=public.my_rev_scheduling_worker_id(workspace_id));
create policy annual_leave_absences_self_read on public.annual_leave_absences for select to authenticated
 using (worker_id=public.my_rev_scheduling_worker_id(workspace_id));

commit;
