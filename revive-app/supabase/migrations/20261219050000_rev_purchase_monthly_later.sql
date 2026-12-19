-- Mike (19 Dec): take only setup fees and the website deposit today. The first monthly payment
-- is taken 30 days later (Stripe subscription trial), so the first payment no longer includes a month.

begin;

alter table rev_billing_private.purchases drop constraint purchases_check;
-- Earlier test purchases included the first month; new ones do not.
alter table rev_billing_private.purchases add constraint purchases_first_payment_check check (
  first_payment_pence = setup_pence or first_payment_pence = setup_pence + monthly_pence);

create or replace function public.rev_purchase_start(p_request_key uuid, p_email text, p_contact_name text,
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
      v_mod_setup + v_deposit, v_web_total, v_deposit, v_care)
    returning * into p;
  end if;
  return jsonb_build_object('id', p.id, 'status', p.status, 'email', p.email, 'businessName', p.business_name,
    'session', p.stripe_session, 'setup', p.setup_pence, 'monthly', p.monthly_pence,
    'firstPayment', p.first_payment_pence, 'lines', v_lines);
end;
$$;

commit;
