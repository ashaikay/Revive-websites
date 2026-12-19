# REV WEB website enquiry intake (staging)

`public.submit_rev_web_enquiry(idempotency_key uuid, enquiry jsonb)` turns one website
enquiry into exactly one contact + one `website_enquiry` opportunity + one pending
internal notification, in the workspace set in `rev_web_private.intake_settings`.

- Closed by default: no settings row or `enabled = false` returns `intake_unavailable`.
- The browser can't choose the workspace, recipient, stage or price. Unknown fields are refused.
- Same idempotency key, or the same content on the same UTC day, returns the original
  reference with `duplicate: true`. Parallel taps are serialised with advisory locks.
- If the CRM write fails, the enquiry is still stored as `capture_failed` and the alert
  subject starts `ACTION NEEDED`, so it can be recovered by hand.
- Does not touch `public.quotes` or its alert workflow.

Not built yet: the worker that delivers `rev_web_private.notification_outbox` to the
approved Outlook mailbox, rate limiting beyond the honeypot, and the website form change.

## Verify locally

```sh
cd revive-app
npx --yes supabase@2.117.0 start        # applies all migrations to an isolated local DB
docker exec -i supabase_db_revive-app psql -U postgres -d postgres -v ON_ERROR_STOP=1 \
  < supabase/tests/20261219000000_rev_web_enquiry_intake_test.sql
```
