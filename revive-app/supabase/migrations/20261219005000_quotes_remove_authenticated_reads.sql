-- Website quote enquiries must not be readable by REV platform users (shared auth: REV allows sign-ups).
-- No app code reads public.quotes; owner reads via dashboard/service role are unaffected.
-- Public form inserts ("allow public inserts", anon) and the quotes-telegram-alert trigger are unchanged.
-- The table belongs to the website and is absent from fresh test databases, so skip it there.
do $$ begin
  if to_regclass('public.quotes') is not null then
    drop policy if exists "allow authenticated reads" on public.quotes;
  end if;
end $$;
