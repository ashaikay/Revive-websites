-- Mike, 26 Dec 2026: no deposit on small extras; they are paid in full today (everything under
-- £100 that is not a website). Run together with the new buy page, so the page and checkout agree.
update rev_billing_private.catalogue set deposit_percent = 100
 where product in ('favicon','business_cards','flyer','logo','social_ad','brand_pack');
select product, label, setup_pence / 100.0 as price, deposit_percent from rev_billing_private.catalogue
 where product in ('favicon','business_cards','flyer','logo','social_ad','brand_pack') order by setup_pence;
