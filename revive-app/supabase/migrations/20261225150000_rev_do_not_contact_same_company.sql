-- REV do-not-contact: the same company added again.
-- When someone opts out, REV remembers their email address, email domain, website, phone, company number and company name.
-- Any other lead or customer that shares one of these is put on the list too, with the reason shown.
-- An owner or admin can say "different company", and that answer is remembered.
-- Kept apart on purpose: addresses and websites shared by many organisations (Gmail, BT, nhs.net, Facebook), and
-- companies with the same name but different company numbers. A dead address (bounce) never blocks anyone else.
-- Needs 20261225090000. Safe to run twice.
begin;

alter table public.contact_suppressions add column if not exists matched_contact_id uuid;
alter table public.contact_suppressions add column if not exists matched_on text;
alter table public.contact_suppressions drop constraint if exists contact_suppressions_source_check;
alter table public.contact_suppressions add constraint contact_suppressions_source_check check (source is null or source in ('link','reply','button','bounce','match'));
alter table public.contact_suppressions drop constraint if exists contact_suppressions_match_check;
alter table public.contact_suppressions add constraint contact_suppressions_match_check
 check ((source is not distinct from 'match') = (matched_contact_id is not null) and (matched_contact_id is null) = (matched_on is null));

-- What we remember about each person or company that opted out. Old details stay when their record is edited.
create table if not exists rev_email_private.opt_out_keys (
 workspace_id uuid not null, contact_id uuid not null,
 kind text not null check (kind in ('email','number','domain','phone','name')), value text not null,
 primary key (workspace_id, kind, value, contact_id),
 foreign key (workspace_id, contact_id) references public.contact_suppressions(workspace_id, contact_id) on delete cascade
);
create index if not exists opt_out_keys_contact on rev_email_private.opt_out_keys(workspace_id, contact_id);
-- "Different company": this contact is not to be blocked because of that one.
create table if not exists rev_email_private.opt_out_not_same (
 workspace_id uuid not null, contact_id uuid not null, opted_out_contact_id uuid not null, decided_by_user_id uuid, decided_at timestamptz not null default now(),
 primary key (workspace_id, contact_id, opted_out_contact_id),
 foreign key (workspace_id, contact_id) references public.contacts(workspace_id, id) on delete cascade,
 foreign key (workspace_id, opted_out_contact_id) references public.contacts(workspace_id, id) on delete cascade
);
alter table rev_email_private.opt_out_keys enable row level security;
alter table rev_email_private.opt_out_not_same enable row level security;
revoke all on rev_email_private.opt_out_keys, rev_email_private.opt_out_not_same from public, anon, authenticated;

-- Email providers, website builders, social pages and directories: sharing one says nothing about being the same company.
create or replace function rev_email_private.is_shared_domain(dom text) returns boolean
language sql immutable set search_path='' as $$
 select coalesce(dom, '') !~ '\.' or dom in ('gov.uk','ac.uk','sch.uk') or dom ~ ('^(gmail|googlemail|outlook|hotmail|live|msn|yahoo|ymail|rocketmail|icloud|me|mac|aol|gmx|mail|email|zoho|proton|protonmail|pm|fastmail|tutanota|yandex|'
   || 'btinternet|btopenworld|btconnect|sky|virginmedia|virgin|talktalk|talk21|ntlworld|blueyonder|tiscali|plus|plusnet|fsmail|freeserve|lineone|o2|orange|eircom|nhs)\.(com|co\.uk|net|org|me|ie|uk|fr|de|eu)$')
  or dom ~ ('(^|\.)(facebook|fb|instagram|linkedin|twitter|x|tiktok|youtube|google|goo|yell|yelp|checkatrade|trustpilot|tripadvisor|just-eat|deliveroo|ubereats|etsy|ebay|amazon|linktr|carehome|bookatable|treatwell|fresha|booksy|bit|thomsonlocal|freeindex)\.(com|co\.uk|net|org|me|ee|gl|ly|uk)$')
  or dom ~ '(^|\.)(wixsite|wix|weebly|wordpress|blogspot|squarespace|godaddysites|webnode|jimdosite|jimdofree|business\.site|myshopify|webflow|netlify|github|square)\.(com|io|app|co\.uk|page|site)$' or dom ~ '\.business\.site$'
$$;

-- "https://www.acme.co.uk/about" -> acme.co.uk, and "Hill & Sons Ltd" -> hillandsons.
create or replace function rev_email_private.site_host(url text) returns text language sql immutable set search_path='' as $$
 select pg_catalog.regexp_replace(pg_catalog.regexp_replace(pg_catalog.lower(pg_catalog.btrim(coalesce(url, ''))), '^https?://(www\.)?|^www\.', ''), '[/:?#].*$', '')
$$;
create or replace function rev_email_private.name_key(n text) returns text language sql immutable set search_path='' as $$
 select rev_leads_private.company_key(pg_catalog.regexp_replace(n, '\s*[&+]\s*', ' and ', 'g'))
$$;

-- The details that identify one contact. as_list = for remembering an opt-out; otherwise for checking someone new,
-- where a business name typed in the person's name box is checked too.
create or replace function rev_email_private.contact_keys(ws uuid, target_contact_id uuid, as_list boolean) returns table(kind text, value text)
language sql stable security definer set search_path='' as $$
 with c as (select nullif(pg_catalog.lower(pg_catalog.btrim(k.email)), '') em, k.phone, nullif(pg_catalog.btrim(k.company), '') company, nullif(pg_catalog.btrim(k.name), '') nm
   from public.contacts k where k.workspace_id = ws and k.id = target_contact_id),
 o as (select nullif(pg_catalog.upper(pg_catalog.btrim(x.metadata->>'company_number')), '') num,
    rev_email_private.site_host(x.metadata->>'website') site
   from public.opportunities x where x.workspace_id = ws and x.contact_id = target_contact_id),
 own as (select pg_catalog.split_part(pg_catalog.lower(pg_catalog.btrim(s.sender_email)), '@', 2) d from public.email_sending_settings s where s.workspace_id = ws and s.sender_email is not null),
 doms as (select pg_catalog.split_part(c.em, '@', 2) d from c where c.em is not null union select o.site from o),
 names as (select c.company n from c where c.company is not null
   union select c.nm from c where c.nm is not null and (not as_list or (c.company is null and c.nm ~* '\m(ltd|limited|plc|llp)\M\.?\s*$'))),
 nkeys as (select rev_email_private.name_key(n) k from names)
 select 'email', c.em from c where c.em is not null
 union select 'number', o.num from o where o.num is not null
 union select 'domain', d.d from doms d where not rev_email_private.is_shared_domain(d.d) and d.d not in (select own.d from own)
 union select 'phone', rev_leads_private.phone_key(c.phone) from c
  where char_length(pg_catalog.regexp_replace(coalesce(c.phone, ''), '[^0-9]', '', 'g')) >= 10 and rev_leads_private.phone_key(c.phone) !~ '^(.)\1+$'
 -- Very short or everyday names are not enough on their own.
 union select 'name', n.k from nkeys n where char_length(n.k) >= 4
  and n.k !~ '^(business|bakery|bakeries|cafe|coffeeshop|restaurant|pub|garage|salon|hairdressers|barbers|dentist|dentalpractice|surgery|medicalcentre|healthcentre|hospital|carehome|nursinghome|school|nursery|church|gym|hotel|shop|takeaway|cleaners|builders|plumber|plumbers|electrician|reception|manager|owner|info|admin|sales|office|unknown|test|none)$'
$$;

-- Check one contact against everyone who opted out, and set, keep or lift the "same company" block.
create or replace function rev_email_private.check_same_company(ws uuid, target_contact_id uuid) returns void
language plpgsql security definer set search_path='' as $$
declare s public.contact_suppressions; m record; src public.contact_suppressions;
begin
 if not exists (select 1 from rev_email_private.opt_out_keys k where k.workspace_id = ws) then return; end if;
 select * into s from public.contact_suppressions x where x.workspace_id = ws and x.contact_id = target_contact_id;
 -- Already on the list in their own right (a bounce is only about the address, so carry on).
 if found and coalesce(s.source, 'link') not in ('match','bounce') then return; end if;
 select k.contact_id, k.kind into m from rev_email_private.contact_keys(ws, target_contact_id, false) mine
  join rev_email_private.opt_out_keys k on k.workspace_id = ws and k.kind = mine.kind and k.value = mine.value and k.contact_id <> target_contact_id
  where (k.kind = 'email' or not exists (select 1 from rev_email_private.opt_out_not_same n where n.workspace_id = ws and n.contact_id = target_contact_id and n.opted_out_contact_id = k.contact_id))
   -- Same name, but both have a company number and the numbers differ: two companies.
   and not (k.kind = 'name' and exists (select 1 from rev_email_private.opt_out_keys a where a.workspace_id = ws and a.contact_id = k.contact_id and a.kind = 'number')
    and exists (select 1 from rev_email_private.contact_keys(ws, target_contact_id, false) b where b.kind = 'number')
    and not exists (select 1 from rev_email_private.contact_keys(ws, target_contact_id, false) b join rev_email_private.opt_out_keys a on a.kind = 'number' and a.value = b.value
     where b.kind = 'number' and a.workspace_id = ws and a.contact_id = k.contact_id))
  order by pg_catalog.array_position(array['email','number','domain','phone','name'], k.kind), k.contact_id limit 1;
 if not found then
  delete from public.contact_suppressions x where x.workspace_id = ws and x.contact_id = target_contact_id and x.source = 'match';
  return;
 end if;
 if m.kind = 'email' then
  -- The very same address: they opted out themselves, whatever the record is called.
  select * into src from public.contact_suppressions x where x.workspace_id = ws and x.contact_id = m.contact_id;
  insert into public.contact_suppressions as x (workspace_id, contact_id, reason, source, recorded_at) values (ws, target_contact_id, src.reason, src.source, src.recorded_at)
   on conflict (workspace_id, contact_id) do update set reason = excluded.reason, source = excluded.source, recorded_at = excluded.recorded_at, matched_contact_id = null, matched_on = null;
 else
  if s.source = 'match' and s.matched_contact_id = m.contact_id and s.matched_on = m.kind then return; end if;
  insert into public.contact_suppressions as x (workspace_id, contact_id, reason, source, matched_contact_id, matched_on) values (ws, target_contact_id, 'do_not_contact', 'match', m.contact_id, m.kind)
   on conflict (workspace_id, contact_id) do update set reason = excluded.reason, source = excluded.source, recorded_at = case when x.source = 'match' then x.recorded_at else excluded.recorded_at end,
    matched_contact_id = excluded.matched_contact_id, matched_on = excluded.matched_on;
 end if;
 update public.email_sequence_enrolments e set status = 'unsubscribed', ended_at = now(), next_send_at = null, version = e.version + 1
  where e.workspace_id = ws and e.contact_id = target_contact_id and e.status = 'active';
 update public.email_campaign_recipients r set status = 'skipped', skip_reason = 'suppressed', finished_at = now()
  where r.workspace_id = ws and r.contact_id = target_contact_id and r.status = 'queued' and not r.is_test;
 insert into public.audit_log(workspace_id, actor_user_id, actor_type, action, resource_type, resource_id, metadata)
  values (ws, null, 'system', 'contact.same_company_blocked', 'contact', target_contact_id, pg_catalog.jsonb_build_object('matched_contact_id', m.contact_id, 'matched_on', m.kind));
end $$;

-- Remember an opted-out contact's details and check everyone else in the business against them.
create or replace function rev_email_private.remember_opt_out(ws uuid, target_contact_id uuid) returns void
language plpgsql security definer set search_path='' as $$
declare k uuid; n int; ems text[]; doms text[]; phs text[]; nms text[]; nums text[];
begin
 insert into rev_email_private.opt_out_keys(workspace_id, contact_id, kind, value)
  select ws, target_contact_id, x.kind, x.value from rev_email_private.contact_keys(ws, target_contact_id, true) x on conflict do nothing;
 get diagnostics n = row_count;
 if n = 0 then return; end if;
 -- A quick first pass over everyone; check_same_company then decides.
 select coalesce(pg_catalog.array_agg(b.value) filter (where b.kind = 'email'), '{}'), coalesce(pg_catalog.array_agg(b.value) filter (where b.kind = 'domain'), '{}'), coalesce(pg_catalog.array_agg(b.value) filter (where b.kind = 'phone'), '{}'),
   coalesce(pg_catalog.array_agg(b.value) filter (where b.kind = 'name'), '{}'), coalesce(pg_catalog.array_agg(b.value) filter (where b.kind = 'number'), '{}')
  into ems, doms, phs, nms, nums from rev_email_private.opt_out_keys b where b.workspace_id = ws and b.contact_id = target_contact_id;
 for k in select c.id from public.contacts c where c.workspace_id = ws and c.id <> target_contact_id and (
    pg_catalog.lower(pg_catalog.btrim(c.email)) = any(ems) or pg_catalog.split_part(pg_catalog.lower(pg_catalog.btrim(c.email)), '@', 2) = any(doms)
    or (phs <> '{}' and rev_leads_private.phone_key(c.phone) = any(phs))
    or (nms <> '{}' and (rev_email_private.name_key(c.company) = any(nms) or rev_email_private.name_key(c.name) = any(nms))))
   union select o.contact_id from public.opportunities o where o.workspace_id = ws and o.contact_id <> target_contact_id
    and (pg_catalog.upper(pg_catalog.btrim(o.metadata->>'company_number')) = any(nums) or (o.metadata ? 'website' and rev_email_private.site_host(o.metadata->>'website') = any(doms))) loop
  perform rev_email_private.check_same_company(ws, k);
 end loop;
end $$;

-- A lead added or edited anywhere in REV is checked at once.
create or replace function rev_email_private.same_company_on_change() returns trigger
language plpgsql security definer set search_path='' as $$
declare k uuid;
begin
 k = case when tg_table_name = 'contacts' then (pg_catalog.to_jsonb(new)->>'id')::uuid else (pg_catalog.to_jsonb(new)->>'contact_id')::uuid end;
 if k is null then return null; end if;
 if exists (select 1 from rev_email_private.opt_out_keys x where x.workspace_id = new.workspace_id and x.contact_id = k) then
  perform rev_email_private.remember_opt_out(new.workspace_id, k);
 else
  perform rev_email_private.check_same_company(new.workspace_id, k);
 end if;
 return null;
end $$;
drop trigger if exists contact_same_company_insert on public.contacts;
create trigger contact_same_company_insert after insert on public.contacts for each row execute function rev_email_private.same_company_on_change();
-- Named to run after contact_new_email_clears_bounce.
drop trigger if exists contact_same_company_update on public.contacts;
create trigger contact_same_company_update after update of email, phone, company, name on public.contacts for each row
 when (new.email is distinct from old.email or new.phone is distinct from old.phone or new.company is distinct from old.company or new.name is distinct from old.name)
 execute function rev_email_private.same_company_on_change();
drop trigger if exists opportunity_same_company_insert on public.opportunities;
create trigger opportunity_same_company_insert after insert on public.opportunities for each row
 when (new.metadata ? 'company_number' or new.metadata ? 'website') execute function rev_email_private.same_company_on_change();
drop trigger if exists opportunity_same_company_update on public.opportunities;
create trigger opportunity_same_company_update after update of metadata on public.opportunities for each row
 when (new.metadata->>'company_number' is distinct from old.metadata->>'company_number' or new.metadata->>'website' is distinct from old.metadata->>'website')
 execute function rev_email_private.same_company_on_change();

-- Opting out: unchanged, except that their own word replaces a "same company" block, and their details are remembered.
create or replace function rev_email_private.opt_out(ws uuid, target_contact_id uuid, how text, actor uuid) returns integer
language plpgsql security definer set search_path='' as $$
declare em text; ids uuid[]; k uuid; added int := 0; n int;
begin
 select nullif(pg_catalog.lower(pg_catalog.btrim(c.email)), '') into em from public.contacts c where c.workspace_id = ws and c.id = target_contact_id;
 if not found then raise exception 'Contact not found'; end if;
 select pg_catalog.array_agg(c.id) into ids from public.contacts c where c.workspace_id = ws
  and (c.id = target_contact_id or (em is not null and pg_catalog.lower(pg_catalog.btrim(c.email)) = em));
 foreach k in array ids loop
  -- Their own word outranks ours: link, then reply, then button. The first date is kept once they have opted out.
  insert into public.contact_suppressions as x (workspace_id, contact_id, reason, source)
   values (ws, k, case when how = 'link' then 'unsubscribed' else 'do_not_contact' end, how)
   on conflict (workspace_id, contact_id) do update set reason = excluded.reason, source = excluded.source, matched_contact_id = null, matched_on = null,
    recorded_at = case when x.reason in ('unsubscribed','do_not_contact') and x.source is distinct from 'match' then x.recorded_at else excluded.recorded_at end
   where x.reason not in ('unsubscribed','do_not_contact') or x.source = 'match'
    or (x.source = 'button' and excluded.source in ('reply','link')) or (x.source = 'reply' and excluded.source = 'link');
  get diagnostics n = row_count;
  if n > 0 then
   added = added + 1;
   insert into public.audit_log(workspace_id, actor_user_id, actor_type, action, resource_type, resource_id, metadata)
    values (ws, actor, case when actor is null then 'system' else 'user' end, 'contact.opted_out', 'contact', k, pg_catalog.jsonb_build_object('how', how));
  end if;
 end loop;
 update public.email_sequence_enrolments e set status = 'unsubscribed', ended_at = now(), next_send_at = null, version = e.version + 1
  where e.workspace_id = ws and e.contact_id = any(ids) and e.status = 'active';
 update public.email_campaign_recipients r set status = 'skipped', skip_reason = 'suppressed', finished_at = now()
  where r.workspace_id = ws and r.contact_id = any(ids) and r.status = 'queued';
 if how <> 'link' then
  update public.opportunities o set stage = 'lost', lost_at = now(), next_action_at = null, updated_at = now(), last_activity_at = now()
   where o.workspace_id = ws and o.contact_id = any(ids) and o.opportunity_type = 'commercial_lead' and o.stage not in ('won','lost');
 end if;
 foreach k in array ids loop perform rev_email_private.remember_opt_out(ws, k); end loop;
 return added;
end $$;

-- Taking someone off the list. New: "different company" on a match, and taking off the original also frees the matches it caused.
create or replace function public.remove_rev_do_not_contact(target_workspace_id uuid, target_contact_id uuid) returns jsonb
language plpgsql security definer set search_path='' as $$
declare actor uuid := auth.uid(); s public.contact_suppressions; em text; k uuid; freed uuid[]; gone uuid[] := '{}';
begin
 if actor is null or not rev_leads_private.can_work_leads(target_workspace_id, actor) then raise exception 'Owner or admin required'; end if;
 select * into s from public.contact_suppressions x where x.workspace_id = target_workspace_id and x.contact_id = target_contact_id for update;
 if not found then raise exception 'Contact not found'; end if;
 if s.source is null or s.source not in ('reply','button','bounce','match') then raise exception 'They opted out'; end if;
 if s.source = 'match' then
  -- Not the same company as any opted-out one it matches today.
  insert into rev_email_private.opt_out_not_same(workspace_id, contact_id, opted_out_contact_id, decided_by_user_id)
   select distinct target_workspace_id, target_contact_id, b.contact_id, actor from rev_email_private.contact_keys(target_workspace_id, target_contact_id, false) a
    join rev_email_private.opt_out_keys b on b.workspace_id = target_workspace_id and b.kind = a.kind and b.value = a.value and b.contact_id <> target_contact_id and a.kind <> 'email' on conflict do nothing;
  delete from public.contact_suppressions x where x.workspace_id = target_workspace_id and x.contact_id = target_contact_id;
  insert into public.audit_log(workspace_id, actor_user_id, actor_type, action, resource_type, resource_id, metadata)
   values (target_workspace_id, actor, 'user', 'contact.opt_out_removed', 'contact', target_contact_id, pg_catalog.jsonb_build_object('was', 'match', 'since', s.recorded_at, 'matched_contact_id', s.matched_contact_id, 'matched_on', s.matched_on));
  return pg_catalog.jsonb_build_object('contactId', target_contact_id);
 end if;
 select nullif(pg_catalog.lower(pg_catalog.btrim(c.email)), '') into em from public.contacts c where c.workspace_id = target_workspace_id and c.id = target_contact_id;
 for k in delete from public.contact_suppressions x using public.contacts c
   where x.workspace_id = target_workspace_id and c.workspace_id = x.workspace_id and c.id = x.contact_id and x.source in ('reply','button','bounce')
    and (c.id = target_contact_id or (em is not null and pg_catalog.lower(pg_catalog.btrim(c.email)) = em)) returning x.contact_id loop
  gone = gone || k;
  -- Reopen only the lead this entry closed (same moment), ready to call tomorrow. Emails stay off until someone starts them.
  update public.opportunities o set stage = 'contacted', lost_at = null, next_action_at = now() + interval '1 day', updated_at = now()
   where o.workspace_id = target_workspace_id and o.contact_id = k and o.stage = 'lost' and o.lost_at = s.recorded_at;
  insert into public.audit_log(workspace_id, actor_user_id, actor_type, action, resource_type, resource_id, metadata)
   values (target_workspace_id, actor, 'user', 'contact.opt_out_removed', 'contact', k, pg_catalog.jsonb_build_object('was', s.source, 'since', s.recorded_at));
 end loop;
 -- Their matches: check again, in case another opted-out company still covers them. The same goes for the ones just taken off.
 select coalesce(pg_catalog.array_agg(x.contact_id), '{}') into freed from public.contact_suppressions x where x.workspace_id = target_workspace_id and x.source = 'match' and x.matched_contact_id = any(gone);
 delete from public.contact_suppressions x where x.workspace_id = target_workspace_id and x.contact_id = any(freed);
 foreach k in array freed || gone loop perform rev_email_private.check_same_company(target_workspace_id, k); end loop;
 return pg_catalog.jsonb_build_object('contactId', target_contact_id,
  'stillBlocked', exists (select 1 from public.contact_suppressions x where x.workspace_id = target_workspace_id and x.contact_id = target_contact_id));
end $$;

-- Why someone is blocked, in the words the screens need.
create or replace function rev_email_private.match_info(s public.contact_suppressions) returns jsonb
language sql stable security definer set search_path='' as $$
 select case when s.source = 'match' then (select pg_catalog.jsonb_build_object('on', s.matched_on, 'name', coalesce(nullif(pg_catalog.btrim(c.company), ''), c.name), 'email', c.email)
  from public.contacts c where c.workspace_id = s.workspace_id and c.id = s.matched_contact_id) end
$$;

create or replace function public.list_rev_do_not_contact(target_workspace_id uuid) returns jsonb
language plpgsql stable security definer set search_path='' as $$
declare actor uuid := auth.uid();
begin
 if actor is null or target_workspace_id is null or not public.is_active_workspace_member(target_workspace_id)
  or not (public.has_rev_module_access(target_workspace_id, actor, 'growth') or public.has_rev_module_access(target_workspace_id, actor, 'customers')) then raise exception 'Leads access required'; end if;
 return coalesce((select pg_catalog.jsonb_agg(q.x) from (
  select pg_catalog.jsonb_build_object('contactId', c.id, 'name', c.name, 'company', c.company, 'email', c.email, 'phone', c.phone,
   'reason', s.reason, 'source', s.source, 'at', s.recorded_at, 'match', rev_email_private.match_info(s),
   'said', case when s.source = 'reply' then (select pg_catalog.left(coalesce(nullif(m.body, ''), m.subject), 200) from public.lead_inbox_messages m
     where m.workspace_id = s.workspace_id and m.contact_id = s.contact_id and m.direction = 'in' and rev_email_private.is_opt_out(m.subject, m.body)
     order by m.received_at desc limit 1) end) x
   from public.contact_suppressions s join public.contacts c on c.workspace_id = s.workspace_id and c.id = s.contact_id
  where s.workspace_id = target_workspace_id order by s.recorded_at desc, c.id limit 1000) q), '[]'::jsonb);
end $$;

-- Your leads: unchanged, plus whether each one is on the list and why.
create or replace function public.list_rev_leads(target_workspace_id uuid, which text default 'open') returns jsonb
language plpgsql stable security definer set search_path = '' as $$
begin
  if not rev_leads_private.can_work_leads(target_workspace_id, auth.uid()) then raise exception 'Lead finder unavailable'; end if;
  if which not in ('open', 'won') then raise exception 'Invalid list'; end if;
  return coalesce((select pg_catalog.jsonb_agg(x order by coalesce(x->>'wonAt', '') desc, x->>'createdAt' desc) from (
    select pg_catalog.jsonb_build_object('opportunityId', o.id, 'title', o.title, 'stage', o.stage, 'source', o.source,
      'createdAt', o.created_at, 'nextActionAt', o.next_action_at, 'wonAt', o.won_at, 'name', c.name, 'company', c.company,
      'email', c.email, 'phone', c.phone, 'sourceUrl', o.metadata->>'source_url', 'website', o.metadata->>'website',
      'qualityScore', (o.metadata->>'quality_score')::int, 'note', o.description,
      'lastOutcome', o.metadata->>'last_outcome', 'lastOutcomeAt', o.metadata->>'last_outcome_at',
      'attempts', coalesce((o.metadata->>'no_answer_count')::int, 0),
      'isCompany', (o.metadata ? 'company_number' or coalesce(o.metadata->>'is_company', '') = 'true'),
      'companyNumber', o.metadata->>'company_number', 'opener', o.metadata->>'opener',
      'blocked', (select pg_catalog.jsonb_build_object('source', s.source, 'match', rev_email_private.match_info(s)) from public.contact_suppressions s where s.workspace_id = c.workspace_id and s.contact_id = c.id),
      'kind', coalesce(o.metadata->>'lead_kind', case when c.company is null then 'person' else 'business' end)) x
      from public.opportunities o join public.contacts c on c.workspace_id = o.workspace_id and c.id = o.contact_id
     where o.workspace_id = target_workspace_id and o.opportunity_type = 'commercial_lead'
       and case when which = 'won' then o.stage = 'won' else o.stage not in ('won', 'lost') end
     order by o.won_at desc nulls last, o.created_at desc limit 300) q), '[]'::jsonb);
end;
$$;

-- Everyone already on the list: remember their details now.
do $$ declare s record; begin
 for s in select x.workspace_id, x.contact_id from public.contact_suppressions x where x.reason in ('unsubscribed','do_not_contact') and x.source is distinct from 'match' loop
  perform rev_email_private.remember_opt_out(s.workspace_id, s.contact_id);
 end loop;
end $$;

revoke all on function rev_email_private.is_shared_domain(text) from public, anon, authenticated;
revoke all on function rev_email_private.site_host(text) from public, anon, authenticated;
revoke all on function rev_email_private.name_key(text) from public, anon, authenticated;
revoke all on function rev_email_private.contact_keys(uuid, uuid, boolean) from public, anon, authenticated;
revoke all on function rev_email_private.check_same_company(uuid, uuid) from public, anon, authenticated;
revoke all on function rev_email_private.remember_opt_out(uuid, uuid) from public, anon, authenticated;
revoke all on function rev_email_private.same_company_on_change() from public, anon, authenticated;
revoke all on function rev_email_private.match_info(public.contact_suppressions) from public, anon, authenticated;

commit;
notify pgrst, 'reload schema';
