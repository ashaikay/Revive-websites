-- Mike, 26 Dec 2026: no free trials. The 9-day Lead Gen trial is taken off sale, so the checkout
-- refuses it even from an old link. Nobody had bought it. Nothing is deleted.
update rev_billing_private.catalogue set on_sale = false where product = 'lead_trial';
select product, on_sale from rev_billing_private.catalogue where product = 'lead_trial';
