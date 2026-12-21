-- Local check for the Business Brain migration. Run against a local database only:
--   docker exec -i supabase_db_revive-app psql -U postgres -q < supabase/tests/business_brain_local_check.sql
-- Everything runs in one transaction and is rolled back.
\set ON_ERROR_STOP 0
begin;
insert into auth.users(id, email) values ('aaaaaaaa-0000-4000-8000-000000000001','owner@test.invalid'),('aaaaaaaa-0000-4000-8000-000000000002','member@test.invalid'),('aaaaaaaa-0000-4000-8000-000000000003','other@test.invalid');
insert into public.workspaces(id, name, slug, created_by) values ('bbbbbbbb-0000-4000-8000-000000000001','Acme','acme-brain-test','aaaaaaaa-0000-4000-8000-000000000001'),('bbbbbbbb-0000-4000-8000-000000000002','Other','other-brain-test','aaaaaaaa-0000-4000-8000-000000000003');
insert into public.workspace_members(workspace_id,user_id,role,status) values
 ('bbbbbbbb-0000-4000-8000-000000000001','aaaaaaaa-0000-4000-8000-000000000001','owner','active'),
 ('bbbbbbbb-0000-4000-8000-000000000001','aaaaaaaa-0000-4000-8000-000000000002','member','active'),
 ('bbbbbbbb-0000-4000-8000-000000000002','aaaaaaaa-0000-4000-8000-000000000003','owner','active');
set local role authenticated;
-- owner saves
select set_config('request.jwt.claims','{"sub":"aaaaaaaa-0000-4000-8000-000000000001","role":"authenticated"}',true);
select public.save_rev_business_brain('bbbbbbbb-0000-4000-8000-000000000001',
 '{"businessName":"  Acme Garage ","description":"MOTs and repairs in Leeds","serviceAreas":["Leeds"," ","Leeds","Bradford"],"tone":"friendly","emailSignature":"Sam\nAcme","address":"1 Mill Lane, Leeds","faqs":[{"q":"Do you do MOTs?","a":"Yes"},{"q":"","a":"x"}],"openingHours":{"mon":"9-5","xyz":"bad"},"leadSector":"garages"}',
 '[{"name":"MOT"},{"name":"Servicing","priceInformation":"from £99"},{"name":"  "}]', true, null) as first_save;
select public.get_rev_business_brain('bbbbbbbb-0000-4000-8000-000000000001')->'profile'->>'businessName' as name,
       public.get_rev_business_brain('bbbbbbbb-0000-4000-8000-000000000001')->'profile'->'serviceAreas' as areas,
       public.get_rev_business_brain('bbbbbbbb-0000-4000-8000-000000000001')->'profile'->'faqs' as faqs,
       public.get_rev_business_brain('bbbbbbbb-0000-4000-8000-000000000001')->'profile'->'openingHours' as hours,
       jsonb_array_length(public.get_rev_business_brain('bbbbbbbb-0000-4000-8000-000000000001')->'services') as n_services;
-- stale version refused
savepoint s1; select public.save_rev_business_brain('bbbbbbbb-0000-4000-8000-000000000001','{"businessName":"X"}','[]',false,99); rollback to s1;
-- drop one service (switched off, not deleted)
select public.save_rev_business_brain('bbbbbbbb-0000-4000-8000-000000000001','{"businessName":"Acme Garage","tone":"direct"}',
  (select jsonb_build_array(jsonb_build_object('id',id,'name','MOT test')) from public.business_services where name='MOT'), false, 1) as second_save;
select name, active from public.business_services order by name;
-- bad tone refused
savepoint s2; select public.save_rev_business_brain('bbbbbbbb-0000-4000-8000-000000000001','{"businessName":"X","tone":"angry"}','[]',false,null); rollback to s2;
-- member can read, cannot save, cannot write directly
select set_config('request.jwt.claims','{"sub":"aaaaaaaa-0000-4000-8000-000000000002","role":"authenticated"}',true);
select (public.get_rev_business_brain('bbbbbbbb-0000-4000-8000-000000000001')->>'canEdit') as member_can_edit;
select count(*) as member_sees_profile from public.business_profiles;
savepoint s3; select public.save_rev_business_brain('bbbbbbbb-0000-4000-8000-000000000001','{"businessName":"Hacked"}','[]',false,null); rollback to s3;
savepoint s4; update public.business_profiles set business_name='Hacked'; rollback to s4;
savepoint s5; insert into public.business_services(workspace_id,name) values ('bbbbbbbb-0000-4000-8000-000000000001','x'); rollback to s5;
-- other business owner: cannot read Acme
select set_config('request.jwt.claims','{"sub":"aaaaaaaa-0000-4000-8000-000000000003","role":"authenticated"}',true);
savepoint s6; select public.get_rev_business_brain('bbbbbbbb-0000-4000-8000-000000000001'); rollback to s6;
select count(*) as other_sees_profiles from public.business_profiles;
reset role;
select sender_name, business_address, signature from public.email_sending_settings;
select action, metadata from public.audit_log where action='business.brain.saved';
rollback;
