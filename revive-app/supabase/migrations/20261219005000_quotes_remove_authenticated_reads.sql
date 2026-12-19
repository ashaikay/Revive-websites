-- Website quote enquiries must not be readable by REV platform users (shared auth: REV allows sign-ups).
-- No app code reads public.quotes; owner reads via dashboard/service role are unaffected.
-- Public form inserts ("allow public inserts", anon) and the quotes-telegram-alert trigger are unchanged.
drop policy if exists "allow authenticated reads" on public.quotes;
