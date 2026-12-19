-- One basket for everything with a fixed price: REV modules (setup + monthly) and website work
-- (package, design add-ons, one social campaign) in a single Stripe payment.
-- Website work is charged as a 50% deposit today; the balance is due on completion (as on the site).
-- A care plan is recorded with the order and billed from launch, not today.
-- "From" priced work (Enterprise, AI Systems, Automation, Enhancements) stays quote first.

begin;

alter table rev_billing_private.catalogue
  add column kind text not null default 'module' check (kind in ('module','website','addon','social')),
  add column group_name text,               -- at most one product per group (one website package, one campaign)
  add column excludes text[] not null default '{}',  -- e.g. the brand pack already includes a logo
  add column deposit_percent integer not null default 100 check (deposit_percent between 1 and 100);
alter table rev_billing_private.catalogue drop constraint catalogue_modules_check;
alter table rev_billing_private.catalogue add constraint catalogue_modules_check check (
  cardinality(modules) <= 6 and modules <@ array['programme','scheduling','rev','customers','growth','business']::text[]
  and ((kind = 'module') = (cardinality(modules) > 0)));

-- Prices as shown on revivementors.com (19 Dec 2026). Website work: 50% deposit.
insert into rev_billing_private.catalogue (product, label, modules, kind, group_name, excludes, deposit_percent, setup_pence, monthly_pence, on_sale) values
  ('web_starter',  'Starter website (2 pages)',        '{}', 'website', 'website_package', '{}', 50,  34900, 0, true),
  ('web_business', 'Business website (up to 6 pages)', '{}', 'website', 'website_package', '{}', 50,  69900, 0, true),
  ('web_growth',   'Growth website (up to 12 pages)',  '{}', 'website', 'website_package', '{}', 50, 129900, 0, true),
  ('logo',           'Logo design',          '{}', 'addon', null, '{}', 50,  4900, 0, true),
  ('flyer',          'Flyer design',         '{}', 'addon', null, '{}', 50,  2900, 0, true),
  ('business_cards', 'Business cards',       '{}', 'addon', null, '{}', 50,  1900, 0, true),
  ('favicon',        'Custom favicon',       '{}', 'addon', null, '{}', 50,   900, 0, true),
  ('brand_pack',     'Brand starter pack',   '{}', 'addon', null, array['logo','flyer','business_cards','favicon'], 50, 8900, 0, true),
  ('booking',        'Booking integration',  '{}', 'addon', null, '{}', 50, 14900, 0, true),
  ('social_ad',      'One video advert',     '{}', 'social', 'social', '{}', 50,  4900, 0, true),
  ('social_posts',   '30 daily image posts', '{}', 'social', 'social', '{}', 50, 14900, 0, true),
  ('social_reels',   '30 daily Reels',       '{}', 'social', 'social', '{}', 50, 29900, 0, true)
on conflict (product) do nothing;

create table rev_billing_private.care_plans (
  plan text primary key, label text not null, monthly_pence integer not null check (monthly_pence > 0));
insert into rev_billing_private.care_plans values
  ('care_starter', 'Care Starter', 3900), ('care_growth', 'Care Growth', 7900), ('care_pro', 'Care Pro', 14900)
on conflict do nothing;
revoke all on rev_billing_private.care_plans from public, anon, authenticated;

alter table rev_billing_private.purchases
  add column website_total_pence integer not null default 0 check (website_total_pence >= 0),
  add column website_deposit_pence integer not null default 0 check (website_deposit_pence >= 0),
  add column care_plan text references rev_billing_private.care_plans(plan),
  add column website_opportunity_id uuid;
alter table rev_billing_private.purchases drop constraint purchases_products_check;
alter table rev_billing_private.purchases add constraint purchases_products_check check (cardinality(products) between 1 and 15);
alter table rev_billing_private.purchases drop constraint purchases_modules_check;
alter table rev_billing_private.purchases add constraint purchases_modules_check check (cardinality(modules) <= 6);
-- purchases_check is the first-payment rule (kept); purchases_check1 is the old "provisioned" rule.
alter table rev_billing_private.purchases drop constraint purchases_check1;
alter table rev_billing_private.purchases add constraint purchases_provisioned_check check (
  status <> 'provisioned' or (provisioned_at is not null
    and (cardinality(modules) = 0 or (workspace_id is not null and owner_user_id is not null))));

drop function public.rev_purchase_start(uuid,text,text,text,text[]);
create function public.rev_purchase_start(p_request_key uuid, p_email text, p_contact_name text,
  p_business_name text, p_products text[], p_care_plan text default null)
returns jsonb language plpgsql volatile security definer set search_path = '' as $$
declare
  v_email text := lower(btrim(coalesce(p_email,'')));
  v_name text := btrim(coalesce(p_contact_name,''));
  v_business text := btrim(coalesce(p_business_name,''));
  v_care text := nullif(p_care_plan, 'none');
  v_products text[];
  v_count int; v_mod_setup int; v_monthly int; v_web_total int; v_deposit int; v_modules text[]; v_lines jsonb;
  p rev_billing_private.purchases;
begin
  if p_request_key is null or p_products is null or cardinality(p_products) = 0 or cardinality(p_products) > 15
     or array_position(p_products, null) is not null then
    raise exception using errcode = '22023', message = 'invalid_selection';
  end if;
  v_products := array(select distinct x from unnest(p_products) x order by x);
  if cardinality(v_products) <> cardinality(p_products) then
    raise exception using errcode = '22023', message = 'invalid_selection';
  end if;
  select count(*),
         coalesce(sum(setup_pence) filter (where kind = 'module'), 0),
         coalesce(sum(monthly_pence) filter (where kind = 'module'), 0),
         coalesce(sum(setup_pence) filter (where kind <> 'module'), 0),
         coalesce(sum(setup_pence * deposit_percent / 100) filter (where kind <> 'module'), 0),
         array(select distinct m from rev_billing_private.catalogue c2, unnest(c2.modules) m
                where c2.product = any(v_products) order by 1),
         coalesce(jsonb_agg(jsonb_build_object('product', product, 'kind', kind,
           'label', case when kind = 'module' then label else label || ' - ' || deposit_percent || '% deposit' end,
           'setup', case when kind = 'module' then setup_pence else setup_pence * deposit_percent / 100 end,
           'monthly', monthly_pence) order by kind = 'module' desc, product), '[]')
    into v_count, v_mod_setup, v_monthly, v_web_total, v_deposit, v_modules, v_lines
    from rev_billing_private.catalogue where product = any(v_products) and on_sale;
  if v_count <> cardinality(v_products) or v_mod_setup + v_monthly + v_deposit <= 0 then
    raise exception using errcode = '22023', message = 'invalid_selection';
  end if;
  -- No paying twice: bundles and the brand pack can't be combined with what they already include.
  if exists (select 1 from rev_billing_private.catalogue c where c.product = any(v_products)
              and (c.bundle_of && v_products or c.excludes && v_products)) then
    raise exception using errcode = '22023', message = 'already_in_bundle';
  end if;
  -- One website package and one social campaign at most.
  if exists (select 1 from rev_billing_private.catalogue c where c.product = any(v_products) and c.group_name is not null
              group by c.group_name having count(*) > 1) then
    raise exception using errcode = '22023', message = 'one_per_group';
  end if;
  -- A care plan looks after a website, so it needs a website package in the same order.
  if v_care is not null and (not exists (select 1 from rev_billing_private.care_plans where plan = v_care)
      or not exists (select 1 from rev_billing_private.catalogue c where c.product = any(v_products) and c.kind = 'website')) then
    raise exception using errcode = '22023', message = 'invalid_care_plan';
  end if;

  perform pg_advisory_xact_lock(hashtextextended(p_request_key::text, 0));
  select * into p from rev_billing_private.purchases where request_key = p_request_key;
  if found then
    if p.email <> v_email or p.products <> v_products or p.care_plan is distinct from v_care then
      raise exception using errcode = '22023', message = 'request_key_reused';
    end if;
  else
    insert into rev_billing_private.purchases (request_key, email, contact_name, business_name, products, modules,
      setup_pence, monthly_pence, first_payment_pence, website_total_pence, website_deposit_pence, care_plan)
    values (p_request_key, v_email, v_name, v_business, v_products, v_modules, v_mod_setup + v_deposit, v_monthly,
      v_mod_setup + v_deposit + v_monthly, v_web_total, v_deposit, v_care)
    returning * into p;
  end if;
  return jsonb_build_object('id', p.id, 'status', p.status, 'email', p.email, 'businessName', p.business_name,
    'session', p.stripe_session, 'setup', p.setup_pence, 'monthly', p.monthly_pence,
    'firstPayment', p.first_payment_pence, 'lines', v_lines);
end;
$$;

-- Tells the server whether a REV login/workspace is needed (only when REV modules were bought).
create or replace function public.rev_purchase_owner_lookup(p_purchase uuid)
returns jsonb language sql stable security definer set search_path = '' as $$
  select jsonb_build_object('email', p.email, 'contactName', p.contact_name, 'businessName', p.business_name,
    'status', p.status, 'workspace', p.workspace_id, 'needsWorkspace', cardinality(p.modules) > 0,
    'userId', (select u.id from auth.users u where lower(u.email) = p.email order by u.created_at limit 1))
  from rev_billing_private.purchases p where p.id = p_purchase;
$$;

-- Fulfil once: REV workspace with the paid modules (if any) and pipeline deals:
-- "REV purchase" (won) and "Website build" (won, next action: start the build) when website work was bought.
create or replace function public.rev_purchase_provision(p_purchase uuid, p_owner uuid)
returns jsonb language plpgsql volatile security definer set search_path = '' as $$
declare p rev_billing_private.purchases; v_ws uuid; v_slug text; s rev_web_private.intake_settings%rowtype;
  v_contact uuid; v_opp uuid; v_web_opp uuid; v_web_items text[]; v_care_label text; v_care_monthly int;
begin
  select * into p from rev_billing_private.purchases where id = p_purchase for update;
  if not found then raise exception using errcode = 'P0002', message = 'unknown_purchase'; end if;
  if p.status = 'provisioned' then
    return jsonb_build_object('purchase', p.id, 'workspace', p.workspace_id, 'created', false);
  end if;
  if p.status <> 'paid' then raise exception using errcode = '55000', message = 'not_paid'; end if;

  if cardinality(p.modules) > 0 then
    if not exists (select 1 from auth.users u where u.id = p_owner and lower(u.email) = p.email) then
      raise exception using errcode = '42501', message = 'owner_mismatch';
    end if;
    v_slug := 'rev-' || substr(replace(p.id::text, '-', ''), 1, 12);
    insert into public.workspaces (name, slug, status, created_by) values (p.business_name, v_slug, 'active', p_owner)
    returning id into v_ws;
    insert into public.workspace_members (workspace_id, user_id, role, status) values (v_ws, p_owner, 'owner', 'active');
    insert into public.workspace_entitlements (workspace_id, modules, status, source, purchase_id)
    values (v_ws, p.modules, 'active', 'stripe_purchase', p.id);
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
        values (s.workspace_id, v_contact, left('REV purchase: ' || p.business_name, 200),
          'Self-serve REV: ' || array_to_string(array(select c.label from rev_billing_private.catalogue c
            where c.product = any(p.products) and c.kind = 'module' order by c.product), ', '),
          'commercial_lead', 'won', 'website_enquiry', (p.setup_pence - p.website_deposit_pence + p.monthly_pence) / 100.0,
          'unattributed', 'system', now(), now(),
          jsonb_build_object('purchase_id', p.id, 'monthly_pence', p.monthly_pence, 'customer_workspace', v_ws, 'stripe_mode', 'test'))
        returning id into v_opp;
      end if;
      v_web_items := array(select c.label from rev_billing_private.catalogue c
        where c.product = any(p.products) and c.kind <> 'module' order by c.kind, c.product);
      if cardinality(v_web_items) > 0 then
        select label, monthly_pence into v_care_label, v_care_monthly from rev_billing_private.care_plans where plan = p.care_plan;
        insert into public.opportunities (workspace_id, contact_id, title, description, opportunity_type, stage, source,
          estimated_value, attribution, created_by_type, last_activity_at, next_action_at, won_at, metadata)
        values (s.workspace_id, v_contact, left('Website build: ' || p.business_name, 200),
          'Deposit paid online. Start the build. Items: ' || array_to_string(v_web_items, ', ')
            || coalesce('. Care plan from launch: ' || v_care_label, ''),
          'commercial_lead', 'won', 'website_enquiry', p.website_total_pence / 100.0, 'unattributed', 'system',
          now(), now() + interval '1 day', now(),
          jsonb_strip_nulls(jsonb_build_object('purchase_id', p.id, 'deposit_paid_pence', p.website_deposit_pence,
            'balance_due_pence', p.website_total_pence - p.website_deposit_pence, 'care_plan', p.care_plan,
            'care_monthly_pence', v_care_monthly, 'next_action', 'Start website build', 'stripe_mode', 'test')))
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
    insert into public.audit_log (workspace_id, actor_user_id, actor_type, action, resource_type, resource_id, metadata)
    values (v_ws, p_owner, 'system', 'workspace.purchase.provisioned', 'workspace', v_ws,
      jsonb_build_object('purchase_id', p.id, 'modules', p.modules));
  end if;
  return jsonb_build_object('purchase', p.id, 'workspace', v_ws, 'created', true);
end;
$$;

create or replace function public.rev_purchase_status(p_session text)
returns jsonb language sql stable security definer set search_path = '' as $$
  select jsonb_build_object('status', p.status, 'businessName', p.business_name,
    'hasModules', cardinality(p.modules) > 0, 'hasWebsite', p.website_total_pence > 0)
    from rev_billing_private.purchases p where p.stripe_session = p_session;
$$;

revoke all on function public.rev_purchase_start(uuid,text,text,text,text[],text) from public, anon, authenticated;
grant execute on function public.rev_purchase_start(uuid,text,text,text,text[],text) to service_role;

commit;
