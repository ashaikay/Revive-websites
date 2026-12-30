-- Upgrades and add-ons join the customer's existing REV account (Mike, 30 Dec 2026).
-- Before this, every software purchase made a new, empty account, so moving from the Taster to
-- Starter left the leads behind. Now:
--  * the owner can unlock more from inside REV; the order joins the account they are in, leads and all
--  * moving up a plan stops the old one, so nobody pays for both
--  * buying again on the website joins the same account when the email and the business name match
--  * a refund or cancellation switches off only what that order paid for
-- No price in the catalogue changes. Also contains everything from "9-clear-payment-wording.sql".
-- Safe to run more than once.
begin;

do $$ begin
  if to_regclass('rev_billing_private.purchases') is null or to_regprocedure('public.rev_purchase_plan_result(uuid,text,timestamptz,text)') is null then
    raise exception 'The earlier payment files (up to 8) must be run first';
  end if;
end $$;

alter table rev_billing_private.purchases
  add column if not exists target_workspace_id uuid references public.workspaces(id),
  add column if not exists buyer_user_id uuid references auth.users(id),
  add column if not exists setup_credit_pence integer not null default 0 check (setup_credit_pence >= 0),
  add column if not exists ended_products text[] not null default '{}';
-- One account can now have several orders.
alter table rev_billing_private.purchases drop constraint if exists purchases_workspace_id_key;
create index if not exists rev_billing_purchases_workspace on rev_billing_private.purchases (workspace_id);

-- Old monthly plans that must stop in Stripe because a newer order replaced them.
create table if not exists rev_billing_private.plan_endings (
  purchase_id uuid not null references rev_billing_private.purchases(id),
  old_purchase_id uuid not null references rev_billing_private.purchases(id),
  products text[] not null check (cardinality(products) > 0),
  status text not null default 'pending' check (status in ('pending', 'done', 'failed')),
  error text,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  primary key (purchase_id, old_purchase_id)
);
alter table rev_billing_private.plan_endings enable row level security;
revoke all on rev_billing_private.plan_endings from public, anon, authenticated;

-- true: setup already paid on the plan being replaced comes off the new setup fee.
-- false: the new plan's full setup fee is charged.
create or replace function rev_billing_private.upgrade_takes_off_paid_setup()
returns boolean language sql immutable set search_path = '' as $$ select true $$;

create or replace function rev_billing_private.plain_name(p_name text)
returns text language sql immutable set search_path = '' as $$
  select regexp_replace(lower(coalesce(p_name, '')), '[^a-z0-9]+', '', 'g');
$$;

-- Does buying p_new make p_old unnecessary? A bundle covers its parts; a bigger lead plan covers a smaller one.
create or replace function rev_billing_private.covers(p_new text, p_old text)
returns boolean language sql stable set search_path = '' as $$
  select exists (select 1 from rev_billing_private.catalogue n, rev_billing_private.catalogue o
    where n.product = p_new and o.product = p_old and n.product <> o.product
      and (o.product = any(n.bundle_of)
        or (n.group_name = o.group_name and n.lead_allowance > o.lead_allowance)));
$$;

-- What an account is paying for now: provisioned orders, minus anything a newer order replaced.
create or replace function rev_billing_private.live_products(p_workspace uuid, p_except uuid default null)
returns table (purchase_id uuid, product text, label text, modules text[], setup_pence int, monthly_pence int, lead_allowance int, bought_at timestamptz)
language sql stable set search_path = '' as $$
  select p.id, c.product, c.label, c.modules, c.setup_pence, c.monthly_pence, c.lead_allowance, p.provisioned_at
    from rev_billing_private.purchases p
    join rev_billing_private.catalogue c on c.product = any(p.products) and c.kind = 'module'
   where p.workspace_id = p_workspace and p.status = 'provisioned' and p.id is distinct from p_except
     and not (c.product = any(p.ended_products));
$$;

-- Sets the account's modules and lead allowance from everything it is paying for. Never deletes data:
-- with nothing left to pay for, access pauses and a later order opens it again.
create or replace function rev_billing_private.refresh_workspace(p_workspace uuid)
returns text language plpgsql set search_path = '' as $$
declare v_modules text[]; v_leads int; v_main uuid; v_status text;
begin
  v_modules := array(select distinct m from rev_billing_private.live_products(p_workspace) l, unnest(l.modules) m order by 1);
  if cardinality(v_modules) = 0 then
    update public.workspace_entitlements set status = 'paused', updated_at = now() where workspace_id = p_workspace;
    return 'paused';
  end if;
  select max(l.lead_allowance) into v_leads from rev_billing_private.live_products(p_workspace) l;
  if v_leads is not null and to_regclass('rev_leads_private.workspace_limits') is not null then
    execute 'insert into rev_leads_private.workspace_limits (workspace_id, monthly_leads) values ($1, $2)
             on conflict (workspace_id) do update set monthly_leads = excluded.monthly_leads, updated_at = now()'
      using p_workspace, v_leads;
  end if;
  -- The order with the biggest lead plan sets the town, country and weekly-search rules.
  select l.purchase_id into v_main from rev_billing_private.live_products(p_workspace) l
   order by l.lead_allowance desc nulls last, l.bought_at desc, l.purchase_id limit 1;
  insert into public.workspace_entitlements (workspace_id, modules, status, source, purchase_id)
  values (p_workspace, v_modules, 'active', 'stripe_purchase', v_main)
  on conflict (workspace_id) do update set modules = excluded.modules, status = 'active',
    source = excluded.source, purchase_id = excluded.purchase_id, updated_at = now();
  return 'active';
end;
$$;

-- One thing the account could add, with what is paid today; null when it would give nothing new.
create or replace function rev_billing_private.upgrade_option(p_workspace uuid, p_product text)
returns jsonb language plpgsql stable set search_path = '' as $$
declare c rev_billing_private.catalogue; v_modules text[]; v_leads int; v_replaces jsonb; v_paid int; v_credit int := 0;
begin
  select * into c from rev_billing_private.catalogue where product = p_product and kind = 'module' and on_sale and trial_days is null;
  if not found then return null; end if;
  if exists (select 1 from rev_billing_private.live_products(p_workspace) l
              where l.product = c.product or rev_billing_private.covers(l.product, c.product)) then return null; end if;
  v_modules := array(select distinct m from rev_billing_private.live_products(p_workspace) l, unnest(l.modules) m);
  -- A lead plan already opens the Customers page, so the CRM would add nothing.
  if 'growth' = any(v_modules) then v_modules := v_modules || array['customers']; end if;
  select coalesce(max(l.lead_allowance), 0) into v_leads from rev_billing_private.live_products(p_workspace) l;
  if c.modules <@ v_modules and coalesce(c.lead_allowance, 0) <= v_leads then return null; end if;
  select coalesce(jsonb_agg(jsonb_build_object('product', l.product, 'label', l.label) order by l.product), '[]'),
         coalesce(sum(l.setup_pence), 0)
    into v_replaces, v_paid
    from rev_billing_private.live_products(p_workspace) l where rev_billing_private.covers(c.product, l.product);
  if rev_billing_private.upgrade_takes_off_paid_setup() then v_credit := least(v_paid, c.setup_pence); end if;
  return jsonb_build_object('product', c.product, 'label', c.label, 'setup', c.setup_pence - v_credit, 'setupCredit', v_credit,
    'monthly', c.monthly_pence, 'today', case when c.setup_pence - v_credit > 0 then c.setup_pence - v_credit else c.monthly_pence end,
    'modules', to_jsonb(c.modules), 'leadAllowance', c.lead_allowance, 'replaces', v_replaces);
end;
$$;

-- Why this person can't buy for this account, or null when they can.
create or replace function rev_billing_private.upgrade_refusal(p_user uuid, p_workspace uuid, p_live boolean)
returns text language sql stable set search_path = '' as $$
  select case
    when not exists (select 1 from public.workspace_members m where m.workspace_id = p_workspace and m.user_id = p_user
                      and m.role = 'owner' and m.status = 'active') then 'not_owner'
    -- Accounts that were not bought online have everything already.
    when not exists (select 1 from public.workspace_entitlements e where e.workspace_id = p_workspace and e.source = 'stripe_purchase') then 'not_a_bought_account'
    -- A test card must never unlock a real customer's account, or the other way round.
    when exists (select 1 from rev_billing_private.purchases p where p.workspace_id = p_workspace
                  and (p.stripe_session like 'cs_live_%') is distinct from p_live) then 'wrong_mode'
  end;
$$;

create or replace function public.rev_workspace_upgrade_options(p_user uuid, p_workspace uuid, p_live boolean)
returns jsonb language plpgsql stable security definer set search_path = '' as $$
declare v_no text := rev_billing_private.upgrade_refusal(p_user, p_workspace, p_live);
begin
  if v_no is not null then
    return jsonb_build_object('canBuy', false, 'reason', v_no, 'current', '[]'::jsonb, 'options', '[]'::jsonb);
  end if;
  return jsonb_build_object('canBuy', true, 'reason', null,
    'current', coalesce((select jsonb_agg(jsonb_build_object('product', l.product, 'label', l.label, 'monthly', l.monthly_pence) order by l.product)
                           from rev_billing_private.live_products(p_workspace) l), '[]'::jsonb),
    'options', coalesce((select jsonb_agg(o order by (o->>'monthly')::int, o->>'product')
                           from (select rev_billing_private.upgrade_option(p_workspace, c.product) o from rev_billing_private.catalogue c) x
                          where o is not null), '[]'::jsonb));
end;
$$;

-- Starts an order for the account the signed-in owner is in. p_user comes from the verified session.
create or replace function public.rev_workspace_upgrade_start(p_request_key uuid, p_user uuid, p_workspace uuid, p_products text[], p_live boolean)
returns jsonb language plpgsql volatile security definer set search_path = '' as $$
declare v_no text := rev_billing_private.upgrade_refusal(p_user, p_workspace, p_live);
  v_email text; v_name text; v_business text; v_start jsonb; p rev_billing_private.purchases;
  v_option jsonb; v_product text; v_credit int := 0; v_credits jsonb := '{}'; v_replaces jsonb := '[]'; v_lines jsonb; v_setup int;
begin
  if v_no is not null then raise exception using errcode = '42501', message = v_no; end if;
  foreach v_product in array coalesce(p_products, '{}') loop
    v_option := rev_billing_private.upgrade_option(p_workspace, v_product);
    if v_option is null then raise exception using errcode = '22023', message = 'not_an_upgrade'; end if;
    v_credit := v_credit + (v_option->>'setupCredit')::int;
    v_credits := v_credits || jsonb_build_object(v_product, (v_option->>'setupCredit')::int);
    v_replaces := v_replaces || (v_option->'replaces');
  end loop;
  select lower(u.email) into v_email from auth.users u where u.id = p_user;
  select w.name into v_business from public.workspaces w where w.id = p_workspace;
  select x.contact_name into v_name from rev_billing_private.purchases x
   where x.workspace_id = p_workspace and x.owner_user_id = p_user order by x.created_at desc limit 1;
  select * into p from rev_billing_private.purchases where request_key = p_request_key for update;
  if found and (p.target_workspace_id is distinct from p_workspace or p.buyer_user_id is distinct from p_user) then
    raise exception using errcode = '22023', message = 'request_key_reused';
  end if;
  v_start := public.rev_purchase_start(p_request_key, v_email, coalesce(v_name, split_part(v_email, '@', 1)),
    left(coalesce(nullif(btrim(v_business), ''), 'My business'), 160), p_products, null);
  if p.id is null then
    v_setup := (v_start->>'setup')::int - v_credit;
    update rev_billing_private.purchases set target_workspace_id = p_workspace, buyer_user_id = p_user,
      setup_credit_pence = v_credit, setup_pence = v_setup,
      -- Nothing left to pay for setup: the first month is paid today instead, as with the Taster.
      first_payment_pence = case when v_setup > 0 then v_setup else monthly_pence end,
      monthly_plan_status = case when v_setup > 0 then monthly_plan_status else 'not_needed' end
     where id = (v_start->>'id')::uuid and status = 'new' and target_workspace_id is null returning * into p;
    if not found then raise exception using errcode = '22023', message = 'request_key_reused'; end if;
  elsif p.setup_credit_pence <> v_credit then
    raise exception using errcode = '22023', message = 'not_an_upgrade'; -- the account changed since; start again
  end if;
  select jsonb_agg(l || jsonb_build_object('setup', (l->>'setup')::int - coalesce((v_credits->>(l->>'product'))::int, 0)))
    into v_lines from jsonb_array_elements(v_start->'lines') l;
  return v_start || jsonb_build_object('setup', p.setup_pence, 'firstPayment', p.first_payment_pence, 'trialDays', 0,
    'lines', v_lines, 'setupCredit', p.setup_credit_pence, 'replaces', v_replaces);
end;
$$;

-- What the thank-you page shows, so it can say exactly what was paid and what happens next.
create or replace function public.rev_purchase_status(p_session text)
returns jsonb language sql stable security definer set search_path = '' as $$
  select jsonb_build_object('status', p.status, 'businessName', p.business_name,
    'hasModules', cardinality(p.modules) > 0, 'hasWebsite', p.website_total_pence > 0,
    'paidPence', p.first_payment_pence,
    'balancePence', p.website_total_pence - p.website_deposit_pence,
    'websiteBuild', exists (select 1 from rev_billing_private.catalogue c where c.product = any(p.products) and c.kind = 'website'),
    'designWork', exists (select 1 from rev_billing_private.catalogue c where c.product = any(p.products) and c.kind in ('addon', 'social')),
    'monthlyPence', p.monthly_pence,
    -- First monthly payment still to come: the plan's start date, or for a monthly-only order
    -- (first month paid today) one month after payment.
    'nextMonthly', case when p.monthly_pence = 0 then null
      when p.monthly_plan_start is not null then p.monthly_plan_start
      when p.monthly_plan_status = 'not_needed' and p.paid_at is not null then p.paid_at + interval '1 month' end)
    from rev_billing_private.purchases p where p.stripe_session = p_session;
$$;

-- p_joins is sent only by the new payment code, which also stops the replaced plan in Stripe. Until that
-- is switched on, the current live code keeps working exactly as before: one new account per order.
drop function if exists public.rev_purchase_provision(uuid, uuid);
create or replace function public.rev_purchase_provision(p_purchase uuid, p_owner uuid, p_joins boolean default false)
returns jsonb language plpgsql volatile security definer set search_path = '' as $$
declare p rev_billing_private.purchases; v_ws uuid; v_slug text; s rev_web_private.intake_settings%rowtype;
  v_contact uuid; v_opp uuid; v_web_opp uuid; v_web_items text[]; v_care_label text; v_care_monthly int; v_leads int; v_has_site boolean;
  v_joined boolean := false; v_from_site boolean := false; v_matches uuid[]; v_stopped text[] := '{}'; v_overlap text[] := '{}'; r record;
begin
  select * into p from rev_billing_private.purchases where id = p_purchase for update;
  if not found then raise exception using errcode = 'P0002', message = 'unknown_purchase'; end if;
  if p.status = 'provisioned' then
    return jsonb_build_object('purchase', p.id, 'workspace', p.workspace_id, 'created', false);
  end if;
  if p.status <> 'paid' then raise exception using errcode = '55000', message = 'not_paid'; end if;

  if cardinality(p.modules) > 0 then
    if p.target_workspace_id is not null then
      -- Bought from inside REV by the signed-in owner: always joins that account.
      if not p_joins then raise exception using errcode = '55000', message = 'needs_new_payment_code'; end if;
      if p_owner is distinct from p.buyer_user_id then
        raise exception using errcode = '42501', message = 'owner_mismatch';
      end if;
      v_ws := p.target_workspace_id; v_joined := true;
    else
      if not exists (select 1 from auth.users u where u.id = p_owner and lower(u.email) = p.email) then
        raise exception using errcode = '42501', message = 'owner_mismatch';
      end if;
      -- Bought on the website again: joins an account only when the same person already owns exactly
      -- one bought under the same business name. Anything less certain gets its own account.
      select array_agg(distinct x.workspace_id) into v_matches
        from rev_billing_private.purchases x
        join public.workspaces w on w.id = x.workspace_id
        join public.workspace_members m on m.workspace_id = w.id and m.user_id = p_owner and m.role = 'owner' and m.status = 'active'
       where p_joins and x.owner_user_id = p_owner and x.id <> p.id
         and left(x.stripe_session, 7) = left(p.stripe_session, 7)
         and rev_billing_private.plain_name(p.business_name) <> ''
         and rev_billing_private.plain_name(p.business_name) in
             (rev_billing_private.plain_name(x.business_name), rev_billing_private.plain_name(w.name));
      if cardinality(v_matches) = 1 then v_ws := v_matches[1]; v_joined := true; v_from_site := true; end if;
    end if;

    if v_joined then
      perform 1 from public.workspace_entitlements where workspace_id = v_ws for update;
      -- Already included in what they have (two tabs, or bought again): kept, and Mike is told.
      v_overlap := array(select distinct c.label from rev_billing_private.catalogue c
        join rev_billing_private.live_products(v_ws, p.id) l
          on l.product = c.product or rev_billing_private.covers(l.product, c.product)
       where c.product = any(p.products) and c.kind = 'module' order by 1);
      -- What this order replaces stops being theirs to pay for.
      for r in select l.purchase_id, array_agg(distinct l.product order by l.product) products,
                      array_agg(distinct l.label order by l.label) labels
                 from rev_billing_private.live_products(v_ws, p.id) l
                where exists (select 1 from unnest(p.products) n where rev_billing_private.covers(n, l.product))
                group by l.purchase_id loop
        update rev_billing_private.purchases set ended_products = ended_products || r.products, updated_at = now()
         where id = r.purchase_id;
        insert into rev_billing_private.plan_endings (purchase_id, old_purchase_id, products)
        values (p.id, r.purchase_id, r.products) on conflict do nothing;
        v_stopped := v_stopped || r.labels;
      end loop;
      -- Coming back after a refund: a refund alone does not end the monthly plan in Stripe, so make sure
      -- the refunded order can't keep charging next to the new one.
      for r in select x.id purchase_id, array_agg(c.product order by c.product) products
                 from rev_billing_private.purchases x
                 join rev_billing_private.catalogue c on c.product = any(x.products) and c.kind = 'module' and c.monthly_pence > 0
                where x.workspace_id = v_ws and x.id <> p.id and x.status = 'refunded' and x.stripe_subscription is not null
                  and not (c.product = any(x.ended_products))
                group by x.id loop
        update rev_billing_private.purchases set ended_products = ended_products || r.products, updated_at = now()
         where id = r.purchase_id;
        insert into rev_billing_private.plan_endings (purchase_id, old_purchase_id, products)
        values (p.id, r.purchase_id, r.products) on conflict do nothing;
      end loop;
    else
      v_slug := 'rev-' || substr(replace(p.id::text, '-', ''), 1, 12);
      insert into public.workspaces (name, slug, status, created_by) values (p.business_name, v_slug, 'active', p_owner)
      returning id into v_ws;
      insert into public.workspace_members (workspace_id, user_id, role, status) values (v_ws, p_owner, 'owner', 'active');
    end if;
  end if;

  -- Mike's REV WEB pipeline. A CRM problem never blocks the customer's account.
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
      if cardinality(p.modules) > 0 then
        insert into public.opportunities (workspace_id, contact_id, title, description, opportunity_type, stage, source,
          estimated_value, attribution, created_by_type, last_activity_at, won_at, metadata)
        values (s.workspace_id, v_contact, left(case when v_joined then 'REV upgrade: ' else 'REV purchase: ' end || p.business_name, 200),
          'Self-serve REV: ' || array_to_string(array(select c.label from rev_billing_private.catalogue c
            where c.product = any(p.products) and c.kind = 'module' order by c.product), ', ')
            || case when v_joined then '. Added to their existing account.' else '' end
            || case when cardinality(v_stopped) > 0 then ' Replaces: ' || array_to_string(v_stopped, ', ') || '.' else '' end,
          'commercial_lead', 'won', 'website_enquiry', (p.setup_pence - p.website_deposit_pence + p.monthly_pence
            - coalesce((select cp.monthly_pence from rev_billing_private.care_plans cp where cp.plan = p.care_plan), 0)) / 100.0,
          'unattributed', 'system', now(), now(),
          jsonb_build_object('purchase_id', p.id, 'monthly_pence', p.monthly_pence, 'customer_workspace', v_ws, 'stripe_mode', case when p.stripe_session like 'cs_live_%' then 'live' else 'test' end))
        returning id into v_opp;
      end if;
      v_web_items := array(select c.label from rev_billing_private.catalogue c
        where c.product = any(p.products) and c.kind <> 'module' order by c.kind, c.product);
      if cardinality(v_web_items) > 0 then
        select label, monthly_pence into v_care_label, v_care_monthly from rev_billing_private.care_plans where plan = p.care_plan;
        v_has_site := exists (select 1 from rev_billing_private.catalogue c where c.product = any(p.products) and c.kind = 'website');
        insert into public.opportunities (workspace_id, contact_id, title, description, opportunity_type, stage, source,
          estimated_value, attribution, created_by_type, last_activity_at, next_action_at, won_at, metadata)
        values (s.workspace_id, v_contact, left(case when v_has_site then 'Website build: ' else 'Design order: ' end || p.business_name, 200),
          case when p.website_total_pence > p.website_deposit_pence
            then 'Paid online: £' || to_char(p.website_deposit_pence / 100.0, 'FM999990.00') || ' (website on 50% deposit). Balance due on completion: £'
              || to_char((p.website_total_pence - p.website_deposit_pence) / 100.0, 'FM999990.00') || '. '
            else 'Paid in full online: £' || to_char(p.website_deposit_pence / 100.0, 'FM999990.00') || '. ' end
          || case when v_has_site then 'Start the build. ' else 'Start the work. ' end
          || 'Items: ' || array_to_string(v_web_items, ', ')
            || coalesce('. Care plan, charged monthly by Stripe from one month after payment: ' || v_care_label, ''),
          'commercial_lead', 'won', 'website_enquiry', p.website_total_pence / 100.0, 'unattributed', 'system',
          now(), now() + interval '1 day', now(),
          jsonb_strip_nulls(jsonb_build_object('purchase_id', p.id, 'deposit_paid_pence', p.website_deposit_pence,
            'balance_due_pence', p.website_total_pence - p.website_deposit_pence, 'care_plan', p.care_plan,
            'care_monthly_pence', v_care_monthly, 'next_action', case when v_has_site then 'Start website build' else 'Start design work' end, 'stripe_mode', case when p.stripe_session like 'cs_live_%' then 'live' else 'test' end)))
        returning id into v_web_opp;
      end if;
    end if;
  exception when others then v_opp := null; v_web_opp := null;
  end;

  update rev_billing_private.purchases set status = 'provisioned', workspace_id = v_ws,
    owner_user_id = case when v_ws is null then null else p_owner end,
    sales_opportunity_id = v_opp, website_opportunity_id = v_web_opp, provisioned_at = now(), updated_at = now()
   where id = p.id;
  if v_ws is not null then
    perform rev_billing_private.refresh_workspace(v_ws);
    insert into public.audit_log (workspace_id, actor_user_id, actor_type, action, resource_type, resource_id, metadata)
    values (v_ws, p_owner, 'system', 'workspace.purchase.provisioned', 'workspace', v_ws,
      jsonb_build_object('purchase_id', p.id, 'modules', p.modules, 'joined', v_joined, 'replaces', to_jsonb(v_stopped)));
  end if;
  return jsonb_build_object('purchase', p.id, 'workspace', v_ws, 'created', true,
    'joined', v_joined, 'fromWebsite', v_from_site, 'stopped', to_jsonb(v_stopped), 'overlap', to_jsonb(v_overlap));
end;
$$;


create or replace function public.rev_purchase_owner_lookup(p_purchase uuid)
returns jsonb language sql stable security definer set search_path = '' as $$
  select jsonb_build_object('email', p.email, 'contactName', p.contact_name, 'businessName', p.business_name,
    'status', p.status, 'workspace', p.workspace_id, 'needsWorkspace', cardinality(p.modules) > 0,
    'userId', coalesce(p.buyer_user_id, (select u.id from auth.users u where lower(u.email) = p.email order by u.created_at limit 1)))
  from rev_billing_private.purchases p where p.id = p_purchase;
$$;

-- As before, but an order never starts a monthly plan for something a newer order replaced.
create or replace function public.rev_purchase_plan_info(p_purchase uuid)
returns jsonb language plpgsql stable security definer set search_path = '' as $$
declare p rev_billing_private.purchases; v_items jsonb;
begin
  select * into p from rev_billing_private.purchases where id = p_purchase;
  if not found then return null; end if;
  v_items := coalesce((select jsonb_agg(x order by x->>'product') from (
        select jsonb_build_object('product', c.product, 'label', c.label, 'monthly', c.monthly_pence) x
          from rev_billing_private.catalogue c where c.product = any(p.products) and c.monthly_pence > 0
           and not (c.product = any(p.ended_products))
        union all
        select jsonb_build_object('product', cp.plan, 'label', cp.label || ' website care plan', 'monthly', cp.monthly_pence)
          from rev_billing_private.care_plans cp where cp.plan = p.care_plan) items), '[]'::jsonb);
  -- An order whose subscription Stripe Checkout already made (older checkouts) never gets a second plan.
  return jsonb_build_object('purchase', p.id, 'status', p.status,
    'planStatus', case when p.stripe_subscription is not null then 'created'
                       when jsonb_array_length(v_items) = 0 then 'not_needed' else p.monthly_plan_status end,
    'customer', p.stripe_customer, 'paymentIntent', p.stripe_payment_intent, 'paidAt', p.paid_at, 'items', v_items);
end;
$$;

-- The old plans this order replaced that still have to stop in Stripe.
create or replace function public.rev_purchase_plan_endings(p_purchase uuid)
returns jsonb language sql stable security definer set search_path = '' as $$
  select coalesce(jsonb_agg(jsonb_build_object('oldPurchase', o.id, 'subscription', o.stripe_subscription,
      'products', to_jsonb(e.products), 'planStatus', i->>'planStatus',
      'keeps', jsonb_array_length(i->'items')) order by o.id), '[]'::jsonb)
    from rev_billing_private.plan_endings e
    join rev_billing_private.purchases o on o.id = e.old_purchase_id
    cross join lateral (select public.rev_purchase_plan_info(o.id) i) info
   where e.purchase_id = p_purchase and e.status <> 'done';
$$;

create or replace function public.rev_purchase_plan_ending_result(p_purchase uuid, p_old_purchase uuid, p_error text)
returns jsonb language plpgsql volatile security definer set search_path = '' as $$
declare v_before text;
begin
  select status into v_before from rev_billing_private.plan_endings
   where purchase_id = p_purchase and old_purchase_id = p_old_purchase for update;
  if not found then raise exception using errcode = 'P0002', message = 'unknown_ending'; end if;
  if v_before <> 'done' then
    update rev_billing_private.plan_endings set status = case when p_error is null then 'done' else 'failed' end,
      error = left(p_error, 200), updated_at = now() where purchase_id = p_purchase and old_purchase_id = p_old_purchase;
  end if;
  return jsonb_build_object('firstFailure', p_error is not null and v_before = 'pending');
end;
$$;

-- A refund or an ended plan switches off what that order paid for; other orders on the account stay on.
create or replace function public.rev_purchase_pause(p_event_id text, p_type text, p_customer text, p_subscription text)
returns jsonb language plpgsql volatile security definer set search_path = '' as $$
declare p rev_billing_private.purchases; v_status text; v_access text;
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
  if p.workspace_id is not null then
    perform 1 from public.workspace_entitlements where workspace_id = p.workspace_id for update;
    v_access := rev_billing_private.refresh_workspace(p.workspace_id);
    insert into public.audit_log (workspace_id, actor_type, action, resource_type, resource_id, metadata)
    values (p.workspace_id, 'system', case when v_access = 'paused' then 'workspace.purchase.paused' else 'workspace.purchase.ended' end,
      'workspace', p.workspace_id, jsonb_build_object('purchase_id', p.id, 'reason', v_status));
  end if;
  return jsonb_build_object('purchase', p.id, 'action', case when v_access = 'active' then 'ended' else 'paused' end,
    'status', v_status, 'duplicate', false);
end;
$$;

revoke all on all functions in schema rev_billing_private from public, anon, authenticated;
revoke all on function public.rev_purchase_status(text), public.rev_purchase_provision(uuid,uuid,boolean), public.rev_purchase_owner_lookup(uuid),
  public.rev_purchase_plan_info(uuid), public.rev_purchase_pause(text,text,text,text), public.rev_purchase_plan_endings(uuid),
  public.rev_purchase_plan_ending_result(uuid,uuid,text), public.rev_workspace_upgrade_options(uuid,uuid,boolean),
  public.rev_workspace_upgrade_start(uuid,uuid,uuid,text[],boolean) from public, anon, authenticated;
grant execute on function public.rev_purchase_status(text), public.rev_purchase_provision(uuid,uuid,boolean), public.rev_purchase_owner_lookup(uuid),
  public.rev_purchase_plan_info(uuid), public.rev_purchase_pause(text,text,text,text), public.rev_purchase_plan_endings(uuid),
  public.rev_purchase_plan_ending_result(uuid,uuid,text), public.rev_workspace_upgrade_options(uuid,uuid,boolean),
  public.rev_workspace_upgrade_start(uuid,uuid,uuid,text[],boolean) to service_role;
notify pgrst, 'reload schema';

commit;
