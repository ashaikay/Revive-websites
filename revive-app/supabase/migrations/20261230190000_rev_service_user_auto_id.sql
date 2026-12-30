-- Every new service user gets the next ID in their organisation: REV-0001, REV-0002...
-- The app sends 'AUTO'; an ID typed by an older copy of the app is kept as typed.
-- Numbers are never reused, and a REV number can't be edited once given.
create table rev_programme_hub_private.participant_id_counters (
  workspace_id uuid primary key references public.workspaces(id) on delete cascade,
  last_number bigint not null default 0 check (last_number >= 0)
);
alter table rev_programme_hub_private.participant_id_counters enable row level security;
revoke all on rev_programme_hub_private.participant_id_counters from public, anon, authenticated;

create function rev_programme_hub_private.assign_participant_id()
returns trigger language plpgsql security definer set search_path = ''
as $$
declare next_number bigint;
begin
  if tg_op = 'UPDATE' then
    if old.participant_key ~ '^REV-[0-9]{4,}$' and new.participant_key is distinct from old.participant_key then
      raise exception 'Service user ID cannot be changed';
    end if;
    return new;
  end if;
  if new.participant_key <> 'AUTO' then return new; end if;
  loop
    insert into rev_programme_hub_private.participant_id_counters as c (workspace_id, last_number)
      values (new.workspace_id, 1)
      on conflict (workspace_id) do update set last_number = c.last_number + 1
      returning c.last_number into next_number;
    new.participant_key := 'REV-' || case when next_number < 10000
      then pg_catalog.lpad(next_number::text, 4, '0') else next_number::text end;
    exit when not exists (
      select 1 from public.programme_hub_participants p
      where p.workspace_id = new.workspace_id and p.participant_key = new.participant_key
    );
  end loop;
  return new;
end;
$$;
revoke all on function rev_programme_hub_private.assign_participant_id() from public, anon, authenticated;

create trigger programme_hub_participant_auto_id
  before insert or update of participant_key on public.programme_hub_participants
  for each row execute function rev_programme_hub_private.assign_participant_id();
