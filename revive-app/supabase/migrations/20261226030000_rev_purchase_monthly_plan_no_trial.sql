-- No trials (Mike, 26 Dec 2026). An order with something to pay today (setup fee, deposit) and a
-- monthly part is now one normal payment that saves the card; the webhook then starts the monthly
-- plan in Stripe from the same day next month. This records whether that plan exists, so it is made
-- once, retried after a failure, and Mike is alerted. Safe to run before the new functions go live.

begin;

alter table rev_billing_private.purchases
  add column if not exists monthly_plan_status text not null default 'not_needed'
    check (monthly_plan_status in ('not_needed','pending','created','failed')),
  add column if not exists monthly_plan_start timestamptz,
  add column if not exists monthly_plan_error text;

create or replace function public.rev_purchase_start(p_request_key uuid, p_email text, p_contact_name text,
  p_business_name text, p_products text[], p_care_plan text default null)
returns jsonb language plpgsql volatile security definer set search_path = '' as $$
declare
  v_email text := lower(btrim(coalesce(p_email,'')));
  v_name text := btrim(coalesce(p_contact_name,''));
  v_business text := btrim(coalesce(p_business_name,''));
  v_care text := nullif(p_care_plan, 'none');
  v_products text[];
  v_count int; v_trial int; v_mod_setup int; v_monthly int; v_web_total int; v_deposit int; v_modules text[]; v_lines jsonb;
  v_care_label text; v_care_monthly int;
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
  select count(*), max(trial_days),
         coalesce(sum(setup_pence) filter (where kind = 'module'), 0),
         coalesce(sum(monthly_pence) filter (where kind = 'module'), 0),
         coalesce(sum(setup_pence) filter (where kind <> 'module'), 0),
         coalesce(sum(setup_pence * deposit_percent / 100) filter (where kind <> 'module'), 0),
         array(select distinct m from rev_billing_private.catalogue c2, unnest(c2.modules) m
                where c2.product = any(v_products) order by 1),
         coalesce(jsonb_agg(jsonb_build_object('product', product, 'kind', kind,
           'label', case when kind = 'module' or deposit_percent = 100 then label else label || ' - ' || deposit_percent || '% deposit' end,
           'setup', case when kind = 'module' then setup_pence else setup_pence * deposit_percent / 100 end,
           'monthly', monthly_pence) order by kind = 'module' desc, product), '[]')
    into v_count, v_trial, v_mod_setup, v_monthly, v_web_total, v_deposit, v_modules, v_lines
    from rev_billing_private.catalogue where product = any(v_products) and on_sale;
  if v_count <> cardinality(v_products) or v_mod_setup + v_monthly + v_deposit <= 0 then
    raise exception using errcode = '22023', message = 'invalid_selection';
  end if;
  -- Care plan: charged monthly by Stripe on the same subscription, first payment on day 30.
  if v_care is not null then
    select label, monthly_pence into v_care_label, v_care_monthly from rev_billing_private.care_plans where plan = v_care;
    if found then
      v_monthly := v_monthly + v_care_monthly;
      v_lines := v_lines || jsonb_build_array(jsonb_build_object('product', v_care, 'kind', 'care',
        'label', v_care_label || ' website care plan', 'setup', 0, 'monthly', v_care_monthly));
    end if;
  end if;
  -- A free trial is bought on its own, once per email address.
  if v_trial is not null then
    if cardinality(v_products) <> 1 then
      raise exception using errcode = '22023', message = 'trial_alone';
    end if;
    if exists (select 1 from rev_billing_private.purchases x where x.email = v_email and x.products && v_products
                and x.request_key <> p_request_key and x.status in ('paid','provisioned','refunded','cancelled')) then
      raise exception using errcode = '22023', message = 'trial_used';
    end if;
  end if;
  -- Days before the first monthly payment: the trial length; otherwise 30 when a setup fee or
  -- deposit is paid today; otherwise 0 (e.g. the Taster: the first month is paid today).
  v_trial := case when v_trial is not null then v_trial
                  when v_monthly > 0 and v_mod_setup + v_deposit > 0 then 30 else 0 end;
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
      setup_pence, monthly_pence, first_payment_pence, website_total_pence, website_deposit_pence, care_plan, monthly_plan_status)
    values (p_request_key, v_email, v_name, v_business, v_products, v_modules, v_mod_setup + v_deposit, v_monthly,
      v_mod_setup + v_deposit + case when v_trial > 0 then 0 else v_monthly end, v_web_total, v_deposit, v_care,
      case when v_monthly > 0 and v_mod_setup + v_deposit > 0 then 'pending' else 'not_needed' end)
    returning * into p;
  end if;
  return jsonb_build_object('id', p.id, 'status', p.status, 'email', p.email, 'businessName', p.business_name,
    'session', p.stripe_session, 'setup', p.setup_pence, 'monthly', p.monthly_pence,
    'firstPayment', p.first_payment_pence, 'trialDays', v_trial, 'lines', v_lines);
end;
$$;

create or replace function public.rev_purchase_provision(p_purchase uuid, p_owner uuid)
returns jsonb language plpgsql volatile security definer set search_path = '' as $$
declare p rev_billing_private.purchases; v_ws uuid; v_slug text; s rev_web_private.intake_settings%rowtype;
  v_contact uuid; v_opp uuid; v_web_opp uuid; v_web_items text[]; v_care_label text; v_care_monthly int; v_leads int;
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
    -- Lead allowance per plan, in the Leads tool's own per-business limits table (if installed).
    select max(c.lead_allowance) into v_leads from rev_billing_private.catalogue c where c.product = any(p.products);
    if v_leads is not null and to_regclass('rev_leads_private.workspace_limits') is not null then
      execute 'insert into rev_leads_private.workspace_limits (workspace_id, monthly_leads) values ($1, $2)
               on conflict (workspace_id) do update set monthly_leads = excluded.monthly_leads, updated_at = now()'
        using v_ws, v_leads;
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
        values (s.workspace_id, v_contact, left('REV purchase: ' || p.business_name, 200),
          'Self-serve REV: ' || array_to_string(array(select c.label from rev_billing_private.catalogue c
            where c.product = any(p.products) and c.kind = 'module' order by c.product), ', '),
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
        insert into public.opportunities (workspace_id, contact_id, title, description, opportunity_type, stage, source,
          estimated_value, attribution, created_by_type, last_activity_at, next_action_at, won_at, metadata)
        values (s.workspace_id, v_contact, left('Website build: ' || p.business_name, 200),
          'Deposit paid online. Start the build. Items: ' || array_to_string(v_web_items, ', ')
            || coalesce('. Care plan, charged monthly by Stripe from one month after payment: ' || v_care_label, ''),
          'commercial_lead', 'won', 'website_enquiry', p.website_total_pence / 100.0, 'unattributed', 'system',
          now(), now() + interval '1 day', now(),
          jsonb_strip_nulls(jsonb_build_object('purchase_id', p.id, 'deposit_paid_pence', p.website_deposit_pence,
            'balance_due_pence', p.website_total_pence - p.website_deposit_pence, 'care_plan', p.care_plan,
            'care_monthly_pence', v_care_monthly, 'next_action', 'Start website build', 'stripe_mode', case when p.stripe_session like 'cs_live_%' then 'live' else 'test' end)))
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

-- What the webhook needs to start the monthly plan.
create or replace function public.rev_purchase_plan_info(p_purchase uuid)
returns jsonb language plpgsql stable security definer set search_path = '' as $$
declare p rev_billing_private.purchases;
begin
  select * into p from rev_billing_private.purchases where id = p_purchase;
  if not found then return null; end if;
  -- An order whose subscription Stripe Checkout already made (older checkouts) never gets a second plan.
  return jsonb_build_object('purchase', p.id, 'status', p.status,
    'planStatus', case when p.stripe_subscription is not null then 'created' else p.monthly_plan_status end,
    'customer', p.stripe_customer, 'paymentIntent', p.stripe_payment_intent, 'paidAt', p.paid_at,
    'items', coalesce((select jsonb_agg(x order by x->>'product') from (
        select jsonb_build_object('product', c.product, 'label', c.label, 'monthly', c.monthly_pence) x
          from rev_billing_private.catalogue c where c.product = any(p.products) and c.monthly_pence > 0
        union all
        select jsonb_build_object('product', cp.plan, 'label', cp.label || ' website care plan', 'monthly', cp.monthly_pence)
          from rev_billing_private.care_plans cp where cp.plan = p.care_plan) items), '[]'::jsonb));
end;
$$;

-- Records the plan (or why it failed). firstFailure is true only the first time, for a single alert.
create or replace function public.rev_purchase_plan_result(p_purchase uuid, p_subscription text, p_start timestamptz, p_error text)
returns jsonb language plpgsql volatile security definer set search_path = '' as $$
declare p rev_billing_private.purchases;
begin
  select * into p from rev_billing_private.purchases where id = p_purchase for update;
  if not found then raise exception using errcode = 'P0002', message = 'unknown_purchase'; end if;
  if p.monthly_plan_status = 'created' then
    return jsonb_build_object('purchase', p.id, 'planStatus', 'created', 'firstFailure', false);
  end if;
  if p_subscription is not null then
    update rev_billing_private.purchases set monthly_plan_status = 'created', stripe_subscription = p_subscription,
      monthly_plan_start = p_start, monthly_plan_error = null, updated_at = now() where id = p.id;
    return jsonb_build_object('purchase', p.id, 'planStatus', 'created', 'firstFailure', false);
  end if;
  update rev_billing_private.purchases set monthly_plan_status = 'failed', monthly_plan_error = left(p_error, 200),
    updated_at = now() where id = p.id;
  return jsonb_build_object('purchase', p.id, 'planStatus', 'failed', 'firstFailure', p.monthly_plan_status <> 'failed');
end;
$$;

revoke all on function public.rev_purchase_plan_info(uuid), public.rev_purchase_plan_result(uuid, text, timestamptz, text)
  from public, anon, authenticated;
grant execute on function public.rev_purchase_plan_info(uuid), public.rev_purchase_plan_result(uuid, text, timestamptz, text)
  to service_role;

commit;
