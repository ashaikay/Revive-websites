-- REV self-serve purchase (Stripe TEST MODE first).
-- A customer picks REV modules on the website, pays a setup fee plus the first month, and on a
-- verified Stripe payment REV creates their own workspace, makes them its owner and switches on
-- only the modules they paid for.
-- Rules: the browser never sets a price; each Stripe event counts once; one purchase makes at most
-- one workspace; a refund or cancelled subscription pauses access and never deletes data.
-- Everything here is callable only by the server (service_role), never by the browser.

begin;

create schema if not exists rev_billing_private;
revoke all on schema rev_billing_private from public, anon, authenticated;

-- What can be bought. Prices are in pence and live here so they can be changed with SQL.
-- `modules` are the REV app areas it opens (Annual Leave lives inside Scheduling; Email Automation
-- and Bookings share the REV area). `bundle_of` lists products a bundle already includes, so a
-- customer can't pay twice for the same thing.
create table rev_billing_private.catalogue (
  product text primary key check (product ~ '^[a-z_]{2,40}$'),
  label text not null check (length(label) between 2 and 80),
  modules text[] not null check (cardinality(modules) between 1 and 6
    and modules <@ array['programme','scheduling','rev','customers','growth','business']::text[]),
  bundle_of text[] not null default '{}',
  setup_pence integer not null check (setup_pence >= 0 and setup_pence <= 1000000),
  monthly_pence integer not null check (monthly_pence >= 0 and monthly_pence <= 1000000),
  on_sale boolean not null default false,
  updated_at timestamptz not null default now()
);

-- Founding-customer prices agreed with Mike on 19 Dec 2026 (flat per business, up to 15 staff).
insert into rev_billing_private.catalogue (product, label, modules, bundle_of, setup_pence, monthly_pence, on_sale) values
  ('scheduling',       'REV Scheduling',              array['scheduling'], '{}',  9900, 3500, true),
  ('annual_leave',     'REV Annual Leave',            array['scheduling'], '{}',  4900, 1500, true),
  ('team',             'REV Team (Scheduling + Annual Leave)', array['scheduling'],
     array['scheduling','annual_leave'], 12900, 4500, true),
  ('crm',              'REV CRM',                     array['customers'],  '{}',  9900, 2500, true),
  ('bookings',         'REV Bookings & Reminders',    array['rev'],        '{}',  9900, 2500, true),
  ('email_automation', 'REV Email Automation',        array['rev'],        '{}', 14900, 3900, true),
  ('lead_generation',  'REV Lead Generation',         array['growth'],     '{}', 19900, 5900, true),
  ('suite',            'REV Complete Suite',          array['scheduling','customers','rev','growth'],
     array['scheduling','annual_leave','team','crm','bookings','email_automation','lead_generation'], 49900, 12900, true)
on conflict (product) do nothing;

create table rev_billing_private.purchases (
  id uuid primary key default gen_random_uuid(),
  request_key uuid not null unique,          -- from the browser, so a double tap reuses one purchase
  email text not null check (length(email) <= 254 and email ~ '^[^\s@]+@[^\s@.]+(\.[^\s@.]+)+$'),
  contact_name text not null check (length(contact_name) between 1 and 120),
  business_name text not null check (length(business_name) between 1 and 160),
  products text[] not null check (cardinality(products) between 1 and 10),
  modules text[] not null check (cardinality(modules) between 1 and 6),
  setup_pence integer not null check (setup_pence >= 0),
  monthly_pence integer not null check (monthly_pence >= 0),
  first_payment_pence integer not null check (first_payment_pence > 0 and first_payment_pence = setup_pence + monthly_pence),
  status text not null default 'new' check (status in
    ('new','checkout','awaiting_payment','paid','provisioned','failed','expired','refunded','cancelled')),
  stripe_session text unique,
  stripe_customer text,
  stripe_subscription text unique,
  stripe_payment_intent text unique,
  workspace_id uuid unique references public.workspaces(id),
  owner_user_id uuid references auth.users(id),
  sales_opportunity_id uuid,
  failure_code text,
  created_at timestamptz not null default now(),
  paid_at timestamptz,
  provisioned_at timestamptz,
  updated_at timestamptz not null default now(),
  check ((status = 'provisioned') = (workspace_id is not null and owner_user_id is not null and provisioned_at is not null)
         or status in ('refunded','cancelled'))
);
create index rev_billing_purchases_customer on rev_billing_private.purchases (stripe_customer);

-- Every Stripe event id is stored once, so a repeated event never changes anything twice.
create table rev_billing_private.stripe_events (
  event_id text primary key check (event_id ~ '^evt_[A-Za-z0-9_]+$'),
  event_type text not null,
  purchase_id uuid references rev_billing_private.purchases(id),
  outcome text not null,
  received_at timestamptz not null default now()
);

revoke all on all tables in schema rev_billing_private from public, anon, authenticated;

-- What a workspace has paid for. No row = an existing workspace (pilot, test, FatherLegacy):
-- behaviour is unchanged. With a row, everyone in the workspace, owners included, sees only
-- these modules, and nothing at all while the row is paused.
create table public.workspace_entitlements (
  workspace_id uuid primary key references public.workspaces(id) on delete cascade,
  modules text[] not null check (modules <@ array['programme','scheduling','rev','customers','growth','business']::text[]
    and array_position(modules, null) is null),
  status text not null default 'active' check (status in ('active','paused')),
  source text not null default 'stripe_purchase',
  purchase_id uuid unique references rev_billing_private.purchases(id),
  updated_at timestamptz not null default now()
);
alter table public.workspace_entitlements enable row level security;
revoke all on public.workspace_entitlements from public, anon, authenticated;
grant all on public.workspace_entitlements to service_role;

create function public.rev_workspace_entitled_modules(target_workspace_id uuid)
returns text[] language sql stable security definer set search_path = '' as $$
  select coalesce(
    (select case when e.status = 'active' then e.modules else array[]::text[] end
       from public.workspace_entitlements e where e.workspace_id = target_workspace_id),
    array['programme','scheduling','rev','customers','growth','business']::text[]);
$$;
revoke all on function public.rev_workspace_entitled_modules(uuid) from public, anon, authenticated;
grant execute on function public.rev_workspace_entitled_modules(uuid) to service_role;

-- Same rule as before, plus: the module must be one the workspace is entitled to.
create or replace function public.has_rev_module_access(target_workspace_id uuid, target_user_id uuid, target_module text)
returns boolean language sql stable security definer set search_path='' as $$
 select target_module = any(array['programme','scheduling','rev','customers','growth','business'])
 and target_module = any(public.rev_workspace_entitled_modules(target_workspace_id))
 and exists(
 select 1 from public.workspace_members m join public.workspaces w on w.id=m.workspace_id
 left join public.workspace_module_access a on a.workspace_id=m.workspace_id and a.user_id=m.user_id
 where m.workspace_id=target_workspace_id and m.user_id=target_user_id and m.status='active' and w.status='active'
 and (m.role in ('owner','admin') or a.user_id is null or target_module=any(a.modules)));
$$;

-- Same as before, but the modules shown are limited to what the workspace is entitled to.
create or replace function public.get_rev_workspace_module_access(target_workspace_id uuid, target_user_id uuid default null)
returns jsonb language plpgsql stable security definer set search_path='' as $$
declare actor uuid:=auth.uid(); subject uuid:=coalesce(target_user_id,auth.uid()); row_value public.workspace_module_access; member_role text; member_status text; entitled text[]; shown text[];
begin
 if not exists(select 1 from public.workspace_members m join public.workspaces w on w.id=m.workspace_id where m.workspace_id=target_workspace_id and m.user_id=actor and m.status='active' and w.status='active') or (subject<>actor and not public.has_workspace_role(target_workspace_id,array['owner','admin'])) then raise exception 'Access unavailable' using errcode='42501'; end if;
 select role,status into member_role,member_status from public.workspace_members where workspace_id=target_workspace_id and user_id=subject;
 if not found then raise exception 'Member unavailable' using errcode='42501'; end if;
 select * into row_value from public.workspace_module_access where workspace_id=target_workspace_id and user_id=subject;
 entitled := public.rev_workspace_entitled_modules(target_workspace_id);
 shown := case when member_role in ('owner','admin') or row_value.user_id is null then array['programme','scheduling','rev','customers','growth','business'] else row_value.modules end;
 shown := array(select m from unnest(shown) m where m = any(entitled));
 return jsonb_build_object('workspaceId',target_workspace_id,'userId',subject,'modules',shown,'version',coalesce(row_value.version,0),'managed',member_role in ('owner','admin'));
end;
$$;

-- 1. Start a purchase. The server works out the price from the catalogue.
--    The same request_key with the same details returns the same purchase.
create function public.rev_purchase_start(p_request_key uuid, p_email text, p_contact_name text,
  p_business_name text, p_products text[])
returns jsonb language plpgsql volatile security definer set search_path = '' as $$
declare
  v_email text := lower(btrim(coalesce(p_email,'')));
  v_name text := btrim(coalesce(p_contact_name,''));
  v_business text := btrim(coalesce(p_business_name,''));
  v_products text[];
  v_count int; v_setup int; v_monthly int; v_modules text[]; v_lines jsonb;
  p rev_billing_private.purchases;
begin
  if p_request_key is null or p_products is null or cardinality(p_products) = 0 or cardinality(p_products) > 10
     or array_position(p_products, null) is not null then
    raise exception using errcode = '22023', message = 'invalid_selection';
  end if;
  v_products := array(select distinct x from unnest(p_products) x order by x);
  if cardinality(v_products) <> cardinality(p_products) then
    raise exception using errcode = '22023', message = 'invalid_selection';
  end if;
  select count(*), coalesce(sum(setup_pence),0), coalesce(sum(monthly_pence),0),
         array(select distinct m from rev_billing_private.catalogue c2, unnest(c2.modules) m
                where c2.product = any(v_products) order by 1),
         coalesce(jsonb_agg(jsonb_build_object('product',product,'label',label,'setup',setup_pence,'monthly',monthly_pence) order by product),'[]')
    into v_count, v_setup, v_monthly, v_modules, v_lines
    from rev_billing_private.catalogue where product = any(v_products) and on_sale;
  if v_count <> cardinality(v_products) or v_setup + v_monthly <= 0 then
    raise exception using errcode = '22023', message = 'invalid_selection';
  end if;
  -- A bundle can't be bought together with anything it already includes.
  if exists (select 1 from rev_billing_private.catalogue c where c.product = any(v_products) and c.bundle_of && v_products) then
    raise exception using errcode = '22023', message = 'already_in_bundle';
  end if;

  perform pg_advisory_xact_lock(hashtextextended(p_request_key::text, 0));
  select * into p from rev_billing_private.purchases where request_key = p_request_key;
  if found then
    if p.email <> v_email or p.products <> v_products then
      raise exception using errcode = '22023', message = 'request_key_reused';
    end if;
  else
    insert into rev_billing_private.purchases (request_key, email, contact_name, business_name, products, modules,
      setup_pence, monthly_pence, first_payment_pence)
    values (p_request_key, v_email, v_name, v_business, v_products, v_modules, v_setup, v_monthly, v_setup + v_monthly)
    returning * into p;
  end if;
  return jsonb_build_object('id', p.id, 'status', p.status, 'email', p.email, 'businessName', p.business_name,
    'session', p.stripe_session, 'setup', p.setup_pence, 'monthly', p.monthly_pence,
    'firstPayment', p.first_payment_pence, 'lines', v_lines);
end;
$$;

-- 2. Bind the one Stripe Checkout session to the purchase (same session again is fine).
create function public.rev_purchase_bind_session(p_purchase uuid, p_session text, p_amount integer)
returns jsonb language plpgsql volatile security definer set search_path = '' as $$
declare p rev_billing_private.purchases;
begin
  select * into p from rev_billing_private.purchases where id = p_purchase for update;
  if not found or p_session !~ '^cs_test_[A-Za-z0-9_]+$' or p_amount <> p.first_payment_pence then
    raise exception using errcode = '22023', message = 'session_mismatch';
  end if;
  if p.stripe_session is null and p.status = 'new' then
    update rev_billing_private.purchases set stripe_session = p_session, status = 'checkout', updated_at = now()
     where id = p.id;
  elsif p.stripe_session is distinct from p_session then
    raise exception using errcode = '40001', message = 'session_already_bound';
  end if;
  return jsonb_build_object('id', p.id, 'session', p_session);
end;
$$;

-- 3. Apply a verified Stripe Checkout event. Returns what the server should do next.
--    'provision' is returned again for a repeated event while a paid purchase still lacks its
--    workspace, so an interrupted run is finished by Stripe's retry.
create function public.rev_purchase_apply_checkout_event(p_event_id text, p_type text, p_session text,
  p_payment_status text, p_amount integer, p_currency text, p_customer text, p_subscription text,
  p_payment_intent text)
returns jsonb language plpgsql volatile security definer set search_path = '' as $$
declare p rev_billing_private.purchases; v_new boolean; v_outcome text := 'ignored';
begin
  select * into p from rev_billing_private.purchases where stripe_session = p_session for update;
  if not found then
    raise exception using errcode = 'P0002', message = 'unknown_session';
  end if;
  insert into rev_billing_private.stripe_events (event_id, event_type, purchase_id, outcome)
  values (p_event_id, p_type, p.id, 'received') on conflict (event_id) do nothing;
  v_new := found;
  if not v_new then
    return jsonb_build_object('purchase', p.id, 'action', case when p.status = 'paid' then 'provision' else 'none' end,
      'status', p.status, 'duplicate', true);
  end if;

  if p_type in ('checkout.session.completed','checkout.session.async_payment_succeeded') then
    if p_amount is distinct from p.first_payment_pence or p_currency is distinct from 'gbp' then
      update rev_billing_private.purchases set failure_code = 'amount_mismatch', updated_at = now() where id = p.id;
      update rev_billing_private.stripe_events set outcome = 'amount_mismatch' where event_id = p_event_id;
      return jsonb_build_object('purchase', p.id, 'action', 'review', 'status', p.status, 'duplicate', false);
    end if;
    if p_type = 'checkout.session.completed' and p_payment_status = 'unpaid' then
      if p.status = 'checkout' then
        update rev_billing_private.purchases set status = 'awaiting_payment', stripe_customer = p_customer,
          stripe_subscription = p_subscription, updated_at = now() where id = p.id;
        v_outcome := 'awaiting_payment';
      end if;
    elsif p_payment_status in ('paid','no_payment_required') or p_type = 'checkout.session.async_payment_succeeded' then
      if p.status in ('checkout','awaiting_payment','failed','expired') then
        update rev_billing_private.purchases set status = 'paid', paid_at = now(), failure_code = null,
          stripe_customer = coalesce(p_customer, stripe_customer),
          stripe_subscription = coalesce(p_subscription, stripe_subscription),
          stripe_payment_intent = coalesce(p_payment_intent, stripe_payment_intent), updated_at = now()
         where id = p.id returning * into p;
        v_outcome := 'paid';
      end if;
    end if;
  elsif p_type = 'checkout.session.async_payment_failed' then
    if p.status in ('checkout','awaiting_payment') then
      update rev_billing_private.purchases set status = 'failed', failure_code = 'payment_failed', updated_at = now()
       where id = p.id returning * into p;
      v_outcome := 'failed';
    end if;
  elsif p_type = 'checkout.session.expired' then
    if p.status = 'checkout' then
      update rev_billing_private.purchases set status = 'expired', updated_at = now() where id = p.id returning * into p;
      v_outcome := 'expired';
    end if;
  end if;
  update rev_billing_private.stripe_events set outcome = v_outcome where event_id = p_event_id;
  return jsonb_build_object('purchase', p.id, 'action', case when p.status = 'paid' then 'provision' else 'none' end,
    'status', p.status, 'duplicate', false);
end;
$$;

-- Finds an existing REV login for this purchase's email (so a customer who already has one is reused).
create function public.rev_purchase_owner_lookup(p_purchase uuid)
returns jsonb language sql stable security definer set search_path = '' as $$
  select jsonb_build_object('email', p.email, 'contactName', p.contact_name, 'businessName', p.business_name,
    'status', p.status, 'workspace', p.workspace_id,
    'userId', (select u.id from auth.users u where lower(u.email) = p.email order by u.created_at limit 1))
  from rev_billing_private.purchases p where p.id = p_purchase;
$$;

-- 4. Create the customer's workspace once: owner membership, paid modules, and a "won" deal in
--    the REV WEB sales pipeline. Safe to call again: it returns the same workspace.
create function public.rev_purchase_provision(p_purchase uuid, p_owner uuid)
returns jsonb language plpgsql volatile security definer set search_path = '' as $$
declare p rev_billing_private.purchases; v_ws uuid; v_slug text; s rev_web_private.intake_settings%rowtype;
  v_contact uuid; v_opp uuid;
begin
  select * into p from rev_billing_private.purchases where id = p_purchase for update;
  if not found then raise exception using errcode = 'P0002', message = 'unknown_purchase'; end if;
  if p.status = 'provisioned' then
    return jsonb_build_object('purchase', p.id, 'workspace', p.workspace_id, 'created', false);
  end if;
  if p.status <> 'paid' then raise exception using errcode = '55000', message = 'not_paid'; end if;
  if not exists (select 1 from auth.users u where u.id = p_owner and lower(u.email) = p.email) then
    raise exception using errcode = '42501', message = 'owner_mismatch';
  end if;

  v_slug := 'rev-' || substr(replace(p.id::text, '-', ''), 1, 12);
  insert into public.workspaces (name, slug, status, created_by) values (p.business_name, v_slug, 'active', p_owner)
  returning id into v_ws;
  insert into public.workspace_members (workspace_id, user_id, role, status) values (v_ws, p_owner, 'owner', 'active');
  insert into public.workspace_entitlements (workspace_id, modules, status, source, purchase_id)
  values (v_ws, p.modules, 'active', 'stripe_purchase', p.id);

  -- Record the sale in Mike's REV WEB pipeline. A CRM problem never blocks the customer's account.
  begin
    select * into s from rev_web_private.intake_settings limit 1;
    if found then
      select id into v_contact from public.contacts where workspace_id = s.workspace_id and lower(email) = p.email
       order by created_at limit 1;
      if v_contact is null then
        insert into public.contacts (workspace_id, lifecycle, name, company, email, source, last_interaction_at)
        values (s.workspace_id, 'lead', p.contact_name, p.business_name, p.email, 'website_enquiry', now())
        returning id into v_contact;
      end if;
      insert into public.opportunities (workspace_id, contact_id, title, description, opportunity_type, stage, source,
        estimated_value, attribution, created_by_type, last_activity_at, won_at, metadata)
      values (s.workspace_id, v_contact, left('REV purchase: ' || p.business_name, 200),
        'Self-serve purchase: ' || array_to_string(p.products, ', '), 'commercial_lead', 'won', 'website_enquiry',
        p.first_payment_pence / 100.0, 'unattributed', 'system', now(), now(),
        jsonb_build_object('purchase_id', p.id, 'setup_pence', p.setup_pence, 'monthly_pence', p.monthly_pence,
          'customer_workspace', v_ws, 'stripe_mode', 'test'))
      returning id into v_opp;
    end if;
  exception when others then v_opp := null;
  end;

  update rev_billing_private.purchases set status = 'provisioned', workspace_id = v_ws, owner_user_id = p_owner,
    sales_opportunity_id = v_opp, provisioned_at = now(), updated_at = now() where id = p.id;
  insert into public.audit_log (workspace_id, actor_user_id, actor_type, action, resource_type, resource_id, metadata)
  values (v_ws, p_owner, 'system', 'workspace.purchase.provisioned', 'workspace', v_ws,
    jsonb_build_object('purchase_id', p.id, 'modules', p.modules));
  return jsonb_build_object('purchase', p.id, 'workspace', v_ws, 'created', true);
end;
$$;

-- 5. A full refund or an ended subscription pauses the workspace's modules. Nothing is deleted.
create function public.rev_purchase_pause(p_event_id text, p_type text, p_customer text, p_subscription text)
returns jsonb language plpgsql volatile security definer set search_path = '' as $$
declare p rev_billing_private.purchases; v_status text;
begin
  select * into p from rev_billing_private.purchases
   where (p_subscription is not null and stripe_subscription = p_subscription)
      or (p_subscription is null and p_customer is not null and stripe_customer = p_customer)
   order by created_at desc limit 1 for update;
  if not found then return jsonb_build_object('action', 'none', 'reason', 'unknown'); end if;
  insert into rev_billing_private.stripe_events (event_id, event_type, purchase_id, outcome)
  values (p_event_id, p_type, p.id, 'paused') on conflict (event_id) do nothing;
  if not found then return jsonb_build_object('purchase', p.id, 'action', 'none', 'duplicate', true); end if;
  v_status := case when p_type = 'charge.refunded' then 'refunded' else 'cancelled' end;
  update rev_billing_private.purchases set status = v_status, updated_at = now() where id = p.id;
  update public.workspace_entitlements set status = 'paused', updated_at = now() where purchase_id = p.id;
  if p.workspace_id is not null then
    insert into public.audit_log (workspace_id, actor_type, action, resource_type, resource_id, metadata)
    values (p.workspace_id, 'system', 'workspace.purchase.paused', 'workspace', p.workspace_id,
      jsonb_build_object('purchase_id', p.id, 'reason', v_status));
  end if;
  return jsonb_build_object('purchase', p.id, 'action', 'paused', 'status', v_status, 'duplicate', false);
end;
$$;

-- Return page: shows only the status for a session id the customer already holds.
create function public.rev_purchase_status(p_session text)
returns jsonb language sql stable security definer set search_path = '' as $$
  select jsonb_build_object('status', p.status, 'businessName', p.business_name)
    from rev_billing_private.purchases p where p.stripe_session = p_session;
$$;

revoke all on function public.rev_purchase_start(uuid,text,text,text,text[]),
  public.rev_purchase_bind_session(uuid,text,integer),
  public.rev_purchase_apply_checkout_event(text,text,text,text,integer,text,text,text,text),
  public.rev_purchase_owner_lookup(uuid), public.rev_purchase_provision(uuid,uuid),
  public.rev_purchase_pause(text,text,text,text), public.rev_purchase_status(text)
  from public, anon, authenticated;
grant execute on function public.rev_purchase_start(uuid,text,text,text,text[]),
  public.rev_purchase_bind_session(uuid,text,integer),
  public.rev_purchase_apply_checkout_event(text,text,text,text,integer,text,text,text,text),
  public.rev_purchase_owner_lookup(uuid), public.rev_purchase_provision(uuid,uuid),
  public.rev_purchase_pause(text,text,text,text), public.rev_purchase_status(text)
  to service_role;

commit;
