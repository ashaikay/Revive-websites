-- Automatic service user IDs. Runs inside a transaction and leaves nothing behind.
begin;
do $$
declare
  owner_id uuid := gen_random_uuid(); ws_a uuid := gen_random_uuid(); ws_b uuid := gen_random_uuid();
  prog_a uuid := gen_random_uuid(); prog_a2 uuid := gen_random_uuid(); prog_b uuid := gen_random_uuid();
  got text; first_id uuid;
begin
  insert into auth.users(id, email) values (owner_id, owner_id || '@example.com');
  insert into public.workspaces(id, name, slug, created_by) values (ws_a, 'A', 'auto-id-a-' || left(ws_a::text, 8), owner_id), (ws_b, 'B', 'auto-id-b-' || left(ws_b::text, 8), owner_id);
  insert into public.workspace_members(workspace_id, user_id, role, status) values (ws_a, owner_id, 'owner', 'active'), (ws_b, owner_id, 'owner', 'active');
  insert into public.programme_hub_programmes(id, workspace_id, name, timezone, created_by_user_id, updated_by_user_id) values
    (prog_a, ws_a, 'P1', 'Europe/London', owner_id, owner_id), (prog_a2, ws_a, 'P2', 'Europe/London', owner_id, owner_id), (prog_b, ws_b, 'P3', 'Europe/London', owner_id, owner_id);

  insert into public.programme_hub_participants(workspace_id, programme_id, participant_key, preferred_name, case_reference, created_by_user_id, updated_by_user_id)
    values (ws_a, prog_a, 'AUTO', 'One', 'C1', owner_id, owner_id) returning participant_key, id into got, first_id;
  assert got = 'REV-0001', got;
  -- A second programme in the same organisation carries on the same numbers.
  insert into public.programme_hub_participants(workspace_id, programme_id, participant_key, preferred_name, case_reference, created_by_user_id, updated_by_user_id)
    values (ws_a, prog_a2, 'AUTO', 'Two', 'C1', owner_id, owner_id) returning participant_key into got;
  assert got = 'REV-0002', got;
  -- Another organisation starts at 1.
  insert into public.programme_hub_participants(workspace_id, programme_id, participant_key, preferred_name, case_reference, created_by_user_id, updated_by_user_id)
    values (ws_b, prog_b, 'AUTO', 'Other', 'C1', owner_id, owner_id) returning participant_key into got;
  assert got = 'REV-0001', got;
  -- A typed ID is kept, and an automatic one skips a number already typed by hand.
  insert into public.programme_hub_participants(workspace_id, programme_id, participant_key, preferred_name, case_reference, created_by_user_id, updated_by_user_id)
    values (ws_a, prog_a, 'REV-0003', 'Typed', 'C3', owner_id, owner_id) returning participant_key into got;
  assert got = 'REV-0003', got;
  insert into public.programme_hub_participants(workspace_id, programme_id, participant_key, preferred_name, case_reference, created_by_user_id, updated_by_user_id)
    values (ws_a, prog_a, 'AUTO', 'Four', 'C4', owner_id, owner_id) returning participant_key into got;
  assert got = 'REV-0004', got;
  -- Other details can change; the number can't.
  update public.programme_hub_participants set preferred_name = 'Renamed', participant_key = 'REV-0001' where id = first_id;
  begin
    update public.programme_hub_participants set participant_key = 'SOMETHING' where id = first_id;
    raise exception 'number was changed';
  exception when others then
    assert sqlerrm = 'Service user ID cannot be changed', sqlerrm;
  end;
end $$;
rollback;
