-- Lead Generation tiers (Mike, 21 Dec 2026). Replaces Lead Generation £199 + £59/month.
--   Starter: £199 setup + £149/month, 100 leads a month, one country (product id kept: lead_generation)
--   Pro:     £299 setup + £249/month, 300 leads a month, up to 5 countries, weekly auto-find + follow-ups
-- Only one tier per order. Done-for-you lead generation stays quote first.

begin;

update rev_billing_private.catalogue
   set label = 'REV Lead Gen Starter (100 leads a month)', setup_pence = 19900, monthly_pence = 14900, group_name = 'lead_gen'
 where product = 'lead_generation';

insert into rev_billing_private.catalogue (product, label, modules, kind, group_name, setup_pence, monthly_pence, on_sale)
values ('lead_pro', 'REV Lead Gen Pro (300 leads a month)', array['growth'], 'module', 'lead_gen', 29900, 24900, true)
on conflict (product) do update set label = excluded.label, modules = excluded.modules, group_name = excluded.group_name,
  setup_pence = excluded.setup_pence, monthly_pence = excluded.monthly_pence, on_sale = true;

-- The Complete Suite already includes lead generation, so it can't be combined with either tier.
update rev_billing_private.catalogue
   set bundle_of = array(select distinct x from unnest(bundle_of || array['lead_pro']) x order by 1)
 where product = 'suite';

commit;

-- Mike (21 Dec): Complete Suite rises to £300 a month (setup unchanged at £499).
update rev_billing_private.catalogue set monthly_pence = 30000 where product = 'suite';
