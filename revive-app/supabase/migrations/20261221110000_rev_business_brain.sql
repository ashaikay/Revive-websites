-- Business Brain: one editable "Your business" page that every REV module reads.
-- Adds contact details, tone, email signature, FAQs, "never say" rules and a default lead type
-- to business_profiles. Only owners and admins can change it, through save_rev_business_brain.
-- Team members can still read it. Saving can also copy the name, address and signature into the
-- email settings, so sequences and inbox replies sign off the same way.
begin;

alter table public.business_profiles
  add column if not exists phone text check (phone is null or char_length(phone) between 3 and 40),
  add column if not exists contact_email text check (contact_email is null or char_length(contact_email) between 3 and 254),
  add column if not exists address text check (address is null or char_length(address) between 3 and 300),
  add column if not exists tone text check (tone is null or tone in ('friendly', 'professional', 'warm', 'direct')),
  add column if not exists email_signature text check (email_signature is null or char_length(email_signature) between 1 and 1000),
  add column if not exists faqs jsonb not null default '[]'::jsonb check (pg_catalog.jsonb_typeof(faqs) = 'array' and pg_catalog.jsonb_array_length(faqs) <= 20),
  add column if not exists never_say jsonb not null default '[]'::jsonb check (pg_catalog.jsonb_typeof(never_say) = 'array' and pg_catalog.jsonb_array_length(never_say) <= 20),
  add column if not exists lead_sector text check (lead_sector is null or char_length(lead_sector) between 1 and 40),
  add column if not exists lead_keywords text check (lead_keywords is null or char_length(lead_keywords) between 1 and 60),
  add column if not exists version bigint not null default 1,
  add column if not exists updated_by_user_id uuid references auth.users(id);

-- Writes now go only through save_rev_business_brain (owner/admin). Members keep read access.
drop policy if exists business_profiles_tenant on public.business_profiles;
drop policy if exists business_services_tenant on public.business_services;
create policy business_profiles_members_read on public.business_profiles for select to authenticated using (public.is_active_workspace_member(workspace_id));
create policy business_services_members_read on public.business_services for select to authenticated using (public.is_active_workspace_member(workspace_id));
revoke insert, update, delete on public.business_profiles from anon, authenticated;
revoke insert, update, delete on public.business_services from anon, authenticated;

create schema if not exists rev_brain_private;
revoke all on schema rev_brain_private from public, anon, authenticated;

-- Can this person see the Business Brain (member with Business, REV or Leads)?
create function rev_brain_private.can_read(target_workspace_id uuid) returns boolean
language sql stable security definer set search_path = '' as $$
  select public.is_active_workspace_member(target_workspace_id)
    and (public.can_use_rev_module(target_workspace_id, 'business') or public.can_use_rev_module(target_workspace_id, 'rev') or public.can_use_rev_module(target_workspace_id, 'growth'));
$$;

-- Trimmed text, or null when empty. Raises when longer than the limit.
create function rev_brain_private.clean(value text, max_length integer) returns text
language plpgsql immutable set search_path = '' as $$
declare v text := nullif(pg_catalog.btrim(coalesce(value, '')), '');
begin
  if v is not null and char_length(v) > max_length then raise exception 'Too long'; end if;
  return v;
end $$;

-- A clean list of short strings from a JSON array (blanks dropped, duplicates removed).
create function rev_brain_private.clean_list(value jsonb, max_items integer, max_length integer) returns jsonb
language plpgsql immutable set search_path = '' as $$
declare out_list jsonb := '[]'::jsonb; item jsonb; v text;
begin
  if value is null or pg_catalog.jsonb_typeof(value) = 'null' then return out_list; end if;
  if pg_catalog.jsonb_typeof(value) <> 'array' then raise exception 'Invalid list'; end if;
  for item in select x from pg_catalog.jsonb_array_elements(value) x loop
    if pg_catalog.jsonb_typeof(item) <> 'string' then raise exception 'Invalid list'; end if;
    v := rev_brain_private.clean(item #>> '{}', max_length);
    if v is not null and not out_list @> pg_catalog.jsonb_build_array(v) then out_list := out_list || pg_catalog.jsonb_build_array(v); end if;
  end loop;
  if pg_catalog.jsonb_array_length(out_list) > max_items then raise exception 'Too many items'; end if;
  return out_list;
end $$;

-- The whole Business Brain for one business, plus whether this person can edit it.
create function public.get_rev_business_brain(target_workspace_id uuid) returns jsonb
language plpgsql stable security definer set search_path = '' as $$
declare p public.business_profiles;
begin
  if auth.uid() is null or not rev_brain_private.can_read(target_workspace_id) then raise exception 'Business Brain unavailable'; end if;
  select * into p from public.business_profiles x where x.workspace_id = target_workspace_id;
  return pg_catalog.jsonb_build_object(
    'canEdit', public.has_workspace_role(target_workspace_id, array['owner', 'admin']),
    'profile', case when p.workspace_id is null then null else pg_catalog.jsonb_build_object(
      'businessName', p.business_name, 'description', p.description, 'website', p.website, 'industry', p.industry,
      'targetCustomers', p.target_customers, 'serviceAreas', p.service_areas, 'openingHours', p.opening_hours,
      'differentiators', p.differentiators, 'brandVoice', p.brand_voice, 'phone', p.phone, 'contactEmail', p.contact_email,
      'address', p.address, 'tone', p.tone, 'emailSignature', p.email_signature, 'faqs', p.faqs, 'neverSay', p.never_say,
      'leadSector', p.lead_sector, 'leadKeywords', p.lead_keywords, 'version', p.version, 'updatedAt', p.updated_at) end,
    'services', coalesce((select pg_catalog.jsonb_agg(pg_catalog.jsonb_build_object('id', s.id, 'name', s.name,
      'description', s.description, 'priceInformation', s.price_information) order by s.name)
      from public.business_services s where s.workspace_id = target_workspace_id and s.active), '[]'::jsonb));
end $$;

-- Save the Business Brain. Owners and admins only. expected_version stops two people overwriting
-- each other (null for the first save). Services not in the list are switched off, not deleted.
create function public.save_rev_business_brain(target_workspace_id uuid, new_profile jsonb, new_services jsonb,
  apply_to_email boolean default false, expected_version bigint default null) returns jsonb
language plpgsql security definer set search_path = '' as $$
declare
  actor uuid := auth.uid(); current_row public.business_profiles; saved public.business_profiles;
  biz_name text; hours jsonb := '{}'::jsonb; faq_list jsonb := '[]'::jsonb; item jsonb; d text;
  q text; a text; kept_ids uuid[] := '{}'; sid uuid; s_name text; s_desc text; s_price text; n integer := 0;
begin
  if actor is null or not rev_brain_private.can_read(target_workspace_id) or not public.has_workspace_role(target_workspace_id, array['owner', 'admin']) then
    raise exception 'Only owners and admins can change Your business';
  end if;
  if new_profile is null or pg_catalog.jsonb_typeof(new_profile) <> 'object' or pg_column_size(new_profile) > 20000 then raise exception 'Invalid profile'; end if;
  if new_services is null or pg_catalog.jsonb_typeof(new_services) <> 'array' or pg_catalog.jsonb_array_length(new_services) > 30 then raise exception 'Invalid services'; end if;

  biz_name := rev_brain_private.clean(new_profile->>'businessName', 120);
  if biz_name is null then raise exception 'Business name required'; end if;

  -- Opening hours: { "mon": "9am-5pm", ... }, short text per day.
  if pg_catalog.jsonb_typeof(new_profile->'openingHours') = 'object' then
    foreach d in array array['mon', 'tue', 'wed', 'thu', 'fri', 'sat', 'sun'] loop
      a := rev_brain_private.clean(new_profile->'openingHours'->>d, 40);
      if a is not null then hours := hours || pg_catalog.jsonb_build_object(d, a); end if;
    end loop;
  end if;

  -- FAQs: [{ "q": "...", "a": "..." }], up to 20.
  if pg_catalog.jsonb_typeof(new_profile->'faqs') = 'array' then
    for item in select x from pg_catalog.jsonb_array_elements(new_profile->'faqs') x loop
      q := rev_brain_private.clean(item->>'q', 200); a := rev_brain_private.clean(item->>'a', 1000);
      if q is not null and a is not null then faq_list := faq_list || pg_catalog.jsonb_build_array(pg_catalog.jsonb_build_object('q', q, 'a', a)); end if;
    end loop;
    if pg_catalog.jsonb_array_length(faq_list) > 20 then raise exception 'Too many FAQs'; end if;
  end if;

  select * into current_row from public.business_profiles x where x.workspace_id = target_workspace_id for update;
  if found and expected_version is not null and current_row.version <> expected_version then raise exception 'Changed by someone else. Refresh and try again.'; end if;

  insert into public.business_profiles as p (workspace_id, business_name, description, website, industry, target_customers, service_areas,
    opening_hours, differentiators, brand_voice, phone, contact_email, address, tone, email_signature, faqs, never_say, lead_sector, lead_keywords, updated_by_user_id)
  values (target_workspace_id, biz_name,
    coalesce(rev_brain_private.clean(new_profile->>'description', 1000), ''),
    rev_brain_private.clean(new_profile->>'website', 300),
    rev_brain_private.clean(new_profile->>'industry', 80),
    coalesce(rev_brain_private.clean(new_profile->>'targetCustomers', 500), ''),
    rev_brain_private.clean_list(new_profile->'serviceAreas', 20, 80),
    hours,
    rev_brain_private.clean_list(new_profile->'differentiators', 10, 200),
    coalesce(rev_brain_private.clean(new_profile->>'brandVoice', 500), ''),
    rev_brain_private.clean(new_profile->>'phone', 40),
    pg_catalog.lower(rev_brain_private.clean(new_profile->>'contactEmail', 254)),
    rev_brain_private.clean(new_profile->>'address', 300),
    rev_brain_private.clean(new_profile->>'tone', 20),
    rev_brain_private.clean(new_profile->>'emailSignature', 1000),
    faq_list,
    rev_brain_private.clean_list(new_profile->'neverSay', 20, 120),
    rev_brain_private.clean(new_profile->>'leadSector', 40),
    rev_brain_private.clean(new_profile->>'leadKeywords', 60),
    actor)
  on conflict (workspace_id) do update set business_name = excluded.business_name, description = excluded.description, website = excluded.website,
    industry = excluded.industry, target_customers = excluded.target_customers, service_areas = excluded.service_areas,
    opening_hours = excluded.opening_hours, differentiators = excluded.differentiators, brand_voice = excluded.brand_voice,
    phone = excluded.phone, contact_email = excluded.contact_email, address = excluded.address, tone = excluded.tone,
    email_signature = excluded.email_signature, faqs = excluded.faqs, never_say = excluded.never_say,
    lead_sector = excluded.lead_sector, lead_keywords = excluded.lead_keywords,
    updated_by_user_id = actor, updated_at = now(), version = p.version + 1
  returning * into saved;

  -- Services: update the ones with an id from this business, add new ones, switch off the rest.
  for item in select x from pg_catalog.jsonb_array_elements(new_services) x loop
    if pg_catalog.jsonb_typeof(item) <> 'object' then raise exception 'Invalid services'; end if;
    s_name := rev_brain_private.clean(item->>'name', 120);
    if s_name is null then continue; end if;
    s_desc := coalesce(rev_brain_private.clean(item->>'description', 500), '');
    s_price := rev_brain_private.clean(item->>'priceInformation', 120);
    sid := null;
    if coalesce(item->>'id', '') ~* '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$' then
      update public.business_services s set name = s_name, description = s_desc, price_information = s_price, active = true
        where s.workspace_id = target_workspace_id and s.id = (item->>'id')::uuid returning s.id into sid;
    end if;
    if sid is null then
      insert into public.business_services (workspace_id, name, description, price_information, active)
        values (target_workspace_id, s_name, s_desc, s_price, true) returning id into sid;
    end if;
    kept_ids := kept_ids || sid; n := n + 1;
  end loop;
  update public.business_services s set active = false where s.workspace_id = target_workspace_id and s.active and not (s.id = any(kept_ids));

  -- Emails sign off the same way: copy the name, address and signature into the email settings.
  if apply_to_email then
    insert into public.email_sending_settings as e (workspace_id, sender_name, business_address, signature, updated_by_user_id)
      values (target_workspace_id, pg_catalog.left(saved.business_name, 80), saved.address, saved.email_signature, actor)
    on conflict (workspace_id) do update set sender_name = excluded.sender_name,
      business_address = coalesce(excluded.business_address, e.business_address), signature = excluded.signature,
      updated_by_user_id = actor, updated_at = now(), version = e.version + 1;
  end if;

  insert into public.audit_log(workspace_id, actor_user_id, actor_type, action, resource_type, resource_id, metadata)
    values (target_workspace_id, actor, 'user', 'business.brain.saved', 'workspace', target_workspace_id,
      pg_catalog.jsonb_build_object('version', saved.version, 'services', n, 'applied_to_email', coalesce(apply_to_email, false)));

  return pg_catalog.jsonb_build_object('workspaceId', target_workspace_id, 'version', saved.version, 'services', n);
end $$;

revoke all on function rev_brain_private.can_read(uuid), rev_brain_private.clean(text, integer), rev_brain_private.clean_list(jsonb, integer, integer) from public, anon, authenticated;
revoke all on function public.get_rev_business_brain(uuid), public.save_rev_business_brain(uuid, jsonb, jsonb, boolean, bigint) from public, anon;
grant execute on function public.get_rev_business_brain(uuid), public.save_rev_business_brain(uuid, jsonb, jsonb, boolean, bigint) to authenticated;

commit;
