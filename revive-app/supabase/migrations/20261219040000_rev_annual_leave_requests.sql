-- Leave requests (steps 3 and 4). A linked worker asks for whole days off; an owner or admin
-- approves (which books it through the existing record_rev_annual_leave rules: allowance,
-- bank holidays, working pattern, assignment and overlap checks) or declines with a reason.
-- A request uses no allowance until approved. Nothing is cancelled or reassigned automatically.
begin;

create table public.annual_leave_requests (
 id uuid primary key default gen_random_uuid(),
 workspace_id uuid not null references public.workspaces(id),
 worker_id uuid not null,
 requested_by_user_id uuid not null,
 first_date date not null,
 last_date date not null,
 note text check(note is null or (char_length(note) between 1 and 300 and note=btrim(note))),
 status text not null default 'requested' check(status in ('requested','approved','declined','withdrawn')),
 decided_by_user_id uuid,
 decided_at timestamptz,
 decline_reason text check(decline_reason is null or (char_length(decline_reason) between 1 and 300 and decline_reason=btrim(decline_reason))),
 absence_id uuid,
 version bigint not null default 1 check(version>=1),
 created_at timestamptz not null default now(),
 updated_at timestamptz not null default now(),
 check(last_date>=first_date and last_date-first_date<=60),
 check((status='requested')=(decided_at is null)),
 check((status='approved')=(absence_id is not null)),
 check((status='declined')=(decline_reason is not null)),
 unique(workspace_id,id),
 foreign key(workspace_id,worker_id) references public.scheduling_workers(workspace_id,id)
);
create index annual_leave_requests_open on public.annual_leave_requests(workspace_id,status,first_date);
alter table public.annual_leave_requests enable row level security;
revoke all on public.annual_leave_requests from public,anon,authenticated;
grant select on public.annual_leave_requests to authenticated;
grant all on public.annual_leave_requests to service_role;
create policy rev_module_access_guard on public.annual_leave_requests as restrictive for all to authenticated
 using (public.can_use_rev_module(workspace_id,'scheduling')) with check (public.can_use_rev_module(workspace_id,'scheduling'));
create policy annual_leave_requests_managers_read on public.annual_leave_requests for select to authenticated
 using (public.has_workspace_role(workspace_id,array['owner','admin']));
create policy annual_leave_requests_self_read on public.annual_leave_requests for select to authenticated
 using (worker_id=public.my_rev_scheduling_worker_id(workspace_id));

create table rev_scheduling_private.annual_leave_request_requests (
 request_id uuid primary key,
 workspace_id uuid not null references public.workspaces(id),
 actor_user_id uuid not null,
 input jsonb not null,
 result jsonb not null,
 created_at timestamptz not null default now()
);
revoke all on rev_scheduling_private.annual_leave_request_requests from public,anon,authenticated,service_role;

create function rev_scheduling_private.leave_request_result(r public.annual_leave_requests) returns jsonb
language sql immutable set search_path='' as $$
 select pg_catalog.jsonb_build_object('request_id',r.id,'workspace_id',r.workspace_id,'worker_id',r.worker_id,'first_date',r.first_date,'last_date',r.last_date,
  'note',r.note,'status',r.status,'decline_reason',r.decline_reason,'absence_id',r.absence_id,'version',r.version);
$$;

-- Worker asks for leave (or withdraws an open request). Service role only; actor from the session.
create function public.submit_rev_annual_leave_request(
 target_workspace_id uuid,initiating_user_id uuid,target_request_id uuid,target_action text,
 target_leave_request_id uuid,target_first_date date,target_last_date date,target_note text,expected_version bigint
) returns jsonb language plpgsql security definer set search_path='' as $$
declare previous rev_scheduling_private.annual_leave_request_requests; own_worker uuid; saved public.annual_leave_requests; request_input jsonb; result jsonb;
begin
 if target_workspace_id is null or initiating_user_id is null or target_request_id is null or target_action not in ('request','withdraw') or expected_version is null
  or (target_action='request' and (target_leave_request_id is not null or expected_version<>0 or target_first_date is null or target_last_date is null
   or target_last_date<target_first_date or target_last_date-target_first_date>60 or (target_note is not null and (char_length(target_note) not between 1 and 300 or target_note<>btrim(target_note)))))
  or (target_action='withdraw' and (target_leave_request_id is null or expected_version<1))
 then raise exception 'Valid leave request required'; end if;
 perform pg_catalog.pg_advisory_xact_lock(pg_catalog.hashtextextended(target_request_id::text,0));
 perform 1 from public.workspaces w where w.id=target_workspace_id for update;
 if not found then raise exception 'Workspace unavailable'; end if;
 select l.worker_id into own_worker from public.scheduling_worker_logins l
  join public.workspace_members m on m.workspace_id=l.workspace_id and m.user_id=l.user_id and m.status='active'
  join public.scheduling_workers w on w.workspace_id=l.workspace_id and w.id=l.worker_id and w.active
  where l.workspace_id=target_workspace_id and l.user_id=initiating_user_id
  and public.has_rev_module_access(target_workspace_id,initiating_user_id,'scheduling');
 if own_worker is null then raise exception 'Linked worker login required'; end if;
 request_input=pg_catalog.jsonb_build_object('action',target_action,'leave_request_id',target_leave_request_id,'first_date',target_first_date,'last_date',target_last_date,'note',target_note,'expected_version',expected_version);
 select r.* into previous from rev_scheduling_private.annual_leave_request_requests r where r.request_id=target_request_id;
 if found then
  if previous.workspace_id<>target_workspace_id or previous.actor_user_id<>initiating_user_id or previous.input<>request_input then raise exception 'Leave request unavailable'; end if;
  return previous.result;
 end if;
 if target_action='request' then
  if target_first_date<(now() at time zone 'Europe/London')::date then raise exception 'Leave dates must be in the future'; end if;
  if exists(select 1 from public.annual_leave_requests r where r.workspace_id=target_workspace_id and r.worker_id=own_worker and r.status in ('requested','approved')
   and r.first_date<=target_last_date and target_first_date<=r.last_date) then raise exception 'Leave already requested for those dates'; end if;
  insert into public.annual_leave_requests(workspace_id,worker_id,requested_by_user_id,first_date,last_date,note)
   values(target_workspace_id,own_worker,initiating_user_id,target_first_date,target_last_date,target_note) returning * into saved;
 else
  update public.annual_leave_requests r set status='withdrawn',decided_at=now(),version=r.version+1,updated_at=now()
   where r.workspace_id=target_workspace_id and r.id=target_leave_request_id and r.worker_id=own_worker and r.status='requested' and r.version=expected_version
   returning r.* into saved;
  if saved.id is null then raise exception 'Leave request unavailable or changed'; end if;
 end if;
 result=rev_scheduling_private.leave_request_result(saved);
 insert into public.audit_log(workspace_id,actor_user_id,actor_type,action,resource_type,resource_id,metadata)
  values(target_workspace_id,initiating_user_id,'user','annual_leave.request.'||case when target_action='request' then 'created' else 'withdrawn' end,'annual_leave_request',saved.id,
   pg_catalog.jsonb_build_object('request_id',target_request_id,'version',saved.version));
 insert into rev_scheduling_private.annual_leave_request_requests(request_id,workspace_id,actor_user_id,input,result)
  values(target_request_id,target_workspace_id,initiating_user_id,request_input,result);
 return result;
end $$;
revoke all on function public.submit_rev_annual_leave_request(uuid,uuid,uuid,text,uuid,date,date,text,bigint) from public,anon,authenticated;
grant execute on function public.submit_rev_annual_leave_request(uuid,uuid,uuid,text,uuid,date,date,text,bigint) to service_role;

-- Owner/admin approves (books through record_rev_annual_leave in the same transaction) or declines.
create function public.decide_rev_annual_leave_request(
 target_workspace_id uuid,initiating_user_id uuid,target_request_id uuid,target_leave_request_id uuid,
 target_decision text,target_decline_reason text,expected_version bigint
) returns jsonb language plpgsql security definer set search_path='' as $$
declare previous rev_scheduling_private.annual_leave_request_requests; leave_request public.annual_leave_requests; saved public.annual_leave_requests;
 pattern public.scheduling_worker_patterns; request_input jsonb; result jsonb; recorded jsonb; expected_accounts jsonb;
begin
 if target_workspace_id is null or initiating_user_id is null or target_request_id is null or target_leave_request_id is null or expected_version is null or expected_version<1
  or target_decision not in ('approve','decline')
  or (target_decision='approve' and target_decline_reason is not null)
  or (target_decision='decline' and (target_decline_reason is null or char_length(target_decline_reason) not between 1 and 300 or target_decline_reason<>btrim(target_decline_reason)))
 then raise exception 'Valid leave decision required'; end if;
 perform pg_catalog.pg_advisory_xact_lock(pg_catalog.hashtextextended(target_request_id::text,0));
 perform 1 from public.workspaces w where w.id=target_workspace_id for update;
 if not found then raise exception 'Workspace unavailable'; end if;
 perform 1 from public.workspace_members m where m.workspace_id=target_workspace_id and m.user_id=initiating_user_id and m.status='active' and m.role in ('owner','admin') for share;
 if not found then raise exception 'Active owner or admin required'; end if;
 request_input=pg_catalog.jsonb_build_object('leave_request_id',target_leave_request_id,'decision',target_decision,'decline_reason',target_decline_reason,'expected_version',expected_version);
 select r.* into previous from rev_scheduling_private.annual_leave_request_requests r where r.request_id=target_request_id;
 if found then
  if previous.workspace_id<>target_workspace_id or previous.actor_user_id<>initiating_user_id or previous.input<>request_input then raise exception 'Leave request unavailable'; end if;
  return previous.result;
 end if;
 select r.* into leave_request from public.annual_leave_requests r where r.workspace_id=target_workspace_id and r.id=target_leave_request_id for update;
 if not found or leave_request.status<>'requested' or leave_request.version<>expected_version then raise exception 'Leave request unavailable or changed'; end if;
 if target_decision='approve' then
  select * into pattern from public.scheduling_worker_patterns p where p.workspace_id=target_workspace_id and p.worker_id=leave_request.worker_id;
  if not found then raise exception 'Working pattern unavailable'; end if;
  select pg_catalog.jsonb_agg(pg_catalog.jsonb_build_object('account_id',a.id,'version',a.version) order by a.id) into expected_accounts
   from public.annual_leave_accounts a where a.workspace_id=target_workspace_id and a.worker_id=leave_request.worker_id
   and a.leave_year_start<=leave_request.last_date and leave_request.first_date<a.leave_year_end_exclusive;
  if expected_accounts is null then raise exception 'Annual leave account unavailable'; end if;
  -- The existing booking rules decide everything else (allowance, bank holidays, shifts, overlaps).
  recorded=public.record_rev_annual_leave(target_workspace_id,initiating_user_id,target_request_id,leave_request.worker_id,
   (leave_request.first_date::timestamp at time zone pattern.timezone),((leave_request.last_date+1)::timestamp at time zone pattern.timezone),expected_accounts);
  update public.annual_leave_requests r set status='approved',decided_by_user_id=initiating_user_id,decided_at=now(),absence_id=(recorded->>'absence_id')::uuid,version=r.version+1,updated_at=now()
   where r.workspace_id=target_workspace_id and r.id=target_leave_request_id returning r.* into saved;
 else
  update public.annual_leave_requests r set status='declined',decided_by_user_id=initiating_user_id,decided_at=now(),decline_reason=target_decline_reason,version=r.version+1,updated_at=now()
   where r.workspace_id=target_workspace_id and r.id=target_leave_request_id returning r.* into saved;
 end if;
 result=rev_scheduling_private.leave_request_result(saved);
 insert into public.audit_log(workspace_id,actor_user_id,actor_type,action,resource_type,resource_id,metadata)
  values(target_workspace_id,initiating_user_id,'user','annual_leave.request.'||case when target_decision='approve' then 'approved' else 'declined' end,'annual_leave_request',saved.id,
   pg_catalog.jsonb_build_object('request_id',target_request_id,'version',saved.version,'absence_id',saved.absence_id));
 insert into rev_scheduling_private.annual_leave_request_requests(request_id,workspace_id,actor_user_id,input,result)
  values(target_request_id,target_workspace_id,initiating_user_id,request_input,result);
 return result;
end $$;
revoke all on function public.decide_rev_annual_leave_request(uuid,uuid,uuid,uuid,text,text,bigint) from public,anon,authenticated;
grant execute on function public.decide_rev_annual_leave_request(uuid,uuid,uuid,uuid,text,text,bigint) to service_role;

commit;
