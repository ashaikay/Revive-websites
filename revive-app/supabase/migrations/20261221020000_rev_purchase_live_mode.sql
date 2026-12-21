-- Ready for real payments. The edge functions decide test or live (REV_STRIPE_MODE) and never mix
-- them; the database now accepts a live Checkout session and records which mode paid on the deals.

begin;

create or replace function public.rev_purchase_bind_session(p_purchase uuid, p_session text, p_amount integer)
returns jsonb language plpgsql volatile security definer set search_path = '' as $$
declare p rev_billing_private.purchases;
begin
  select * into p from rev_billing_private.purchases where id = p_purchase for update;
  if not found or p_session !~ '^cs_(test|live)_[A-Za-z0-9_]+$' or p_amount <> p.first_payment_pence then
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
            || coalesce('. Care plan from launch: ' || v_care_label, ''),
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

commit;
