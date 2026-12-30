-- Reply alerts: once each, only for businesses added by hand, never for someone who opted out. Leaves nothing behind.
begin;
do $$
declare boss uuid := gen_random_uuid(); ws uuid := gen_random_uuid(); c uuid := gen_random_uuid(); d uuid := gen_random_uuid(); got jsonb;
begin
 insert into auth.users(id, email) values (boss, boss || '@example.com');
 insert into public.workspaces(id, name, slug, created_by) values (ws, 'Reply test', 'reply-' || left(ws::text, 8), boss);
 insert into public.contacts(id, workspace_id, lifecycle, name, company, source) values (c, ws, 'lead', 'Sam', 'Alpha Roofing', 'manual'), (d, ws, 'lead', 'Jo', 'Beta', 'manual');
 insert into public.lead_inbox_messages(workspace_id, contact_id, direction, provider_message_id, from_email, subject, body, received_at, status) values (ws, c, 'in', 'm1', 'sam@example.com', 'Re: Hi', 'Yes, check it please', now(), 'new'), (ws, d, 'in', 'm2', 'jo@example.com', 'Re: Hi', 'Hello', now(), 'new');
 insert into public.contact_suppressions(workspace_id, contact_id, reason, source) values (ws, d, 'unsubscribed', 'reply') on conflict do nothing;
 assert not exists (select 1 from jsonb_array_elements(public.claim_rev_reply_alerts()) x where x->>'business' = 'Alpha Roofing'), 'not added, never reported';
 insert into rev_leads_private.approval_alerts(workspace_id, enabled) values (ws, true);
 got := public.claim_rev_reply_alerts();
 if extract(hour from now() at time zone 'Europe/London') between 7 and 20 then
  assert jsonb_array_length(got) = 1 and got->0->>'business' = 'Alpha Roofing' and got->0->>'body' = 'Yes, check it please', got::text;
  assert public.claim_rev_reply_alerts() = '[]'::jsonb, 'only once';
  perform public.release_rev_reply_alert((got->0->>'messageId')::uuid); assert jsonb_array_length(public.claim_rev_reply_alerts()) = 1, 'a refused message is tried again';
 else assert got = '[]'::jsonb; end if;
 assert not has_function_privilege('authenticated', 'public.claim_rev_reply_alerts()', 'execute') and not has_function_privilege('anon', 'public.release_rev_reply_alert(uuid)', 'execute');
end $$;
rollback;
