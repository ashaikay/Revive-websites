-- Clear wording for every kind of order (Mike, 26 Dec 2026: "it's not a deposit here").
-- 1. The thank-you page gets what was paid, any balance, what happens next and the monthly date.
-- 2. The deal in Mike's pipeline says "Paid in full" for small extras, and "Design order" when
--    there is no website to build. Nothing else changes. Safe to run more than once.
begin;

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

create or replace function public.rev_purchase_provision(p_purchase uuid, p_owner uuid)
returns jsonb language plpgsql volatile security definer set search_path = '' as $$
declare p rev_billing_private.purchases; v_ws uuid; v_slug text; s rev_web_private.intake_settings%rowtype;
  v_contact uuid; v_opp uuid; v_web_opp uuid; v_web_items text[]; v_care_label text; v_care_monthly int; v_leads int; v_has_site boolean;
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
    insert into public.audit_log (workspace_id, actor_user_id, actor_type, action, resource_type, resource_id, metadata)
    values (v_ws, p_owner, 'system', 'workspace.purchase.provisioned', 'workspace', v_ws,
      jsonb_build_object('purchase_id', p.id, 'modules', p.modules));
  end if;
  return jsonb_build_object('purchase', p.id, 'workspace', v_ws, 'created', true);
end;
$$;

revoke all on function public.rev_purchase_status(text) from public, anon, authenticated;
grant execute on function public.rev_purchase_status(text) to service_role;

commit;
