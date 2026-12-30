-- Lead plans (Growth) have an emails screen, but could not read their own Outlook connection,
-- so Microsoft sign-in stopped before it started. Owners and admins only, as before.
do $$ declare t text; begin
 foreach t in array array['workspace_calendar_connections','workspace_calendars'] loop
  execute format($p$alter policy rev_module_access_guard on public.%I
   using (public.can_use_rev_module(workspace_id,'rev') or public.can_use_rev_module(workspace_id,'scheduling') or public.can_use_rev_module(workspace_id,'growth'))
   with check (public.can_use_rev_module(workspace_id,'rev') or public.can_use_rev_module(workspace_id,'scheduling') or public.can_use_rev_module(workspace_id,'growth'))$p$, t);
 end loop;
end $$;
