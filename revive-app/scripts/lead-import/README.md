# REV commercial lead pilot — checkpoint 1

2026-12-18. REV WEB is the first internal pilot. This is separate from the
commercial marketing website and from the Programme Hub's employer workflows.
Review baseline: phase-5l-calendar-event-creation at 5387c33f667fef21c71b940ca5362dd46271130b.
No production migration, application deployment, provider call or message send.

## Run the offline checkpoint

From the repository root, with Node 22+:

```sh
node --test revive-app/scripts/lead-import/preview.test.mjs
node revive-app/scripts/lead-import/preview.mjs --file /private/path/register.json --workspace local-pilot
```

The actual register must remain in private storage, outside the repository.
The preview checks structure and evidence fields; it does not independently
verify evidence or establish a lawful basis for contacting an organisation.
It returns reviewable, needs_review, duplicate, suppressed or invalid. A
reviewable row is neither a database insert nor a send approval. CLI output
contains only aggregate counts. Suppression is explicitly unchecked unless a
trusted snapshot is supplied programmatically. Client-selected workspace
labels are not authentication; the future server must authorise the user and
read tenant-scoped data before preview/commit. Deduplication is conservative:
any identity match is held, not merged automatically.

## Release acceptance gates

| Capability | Current evidence / state | Required pilot acceptance |
|---|---|---|
| Lead register ingestion | Offline preview and synthetic boundary tests | Authenticated workspace import, private review screen, repeat import idempotency, provenance, RLS isolation |
| Lead discovery | Existing discovery foundation; commercial provider not validated | Approved public sources; business/legal entity identity and email verification; bounded requests, cost visibility; no unapproved paid calls |
| CRM | Existing contact/opportunity model and suppression tables | Create and track REV WEB prospect through enquiry, qualification, quote, won/lost; tenant read/write refusal tests |
| Email and follow-up | Existing supervised draft/execution and inbound foundations; live pilot not established | Test internal mailbox, exact approved payload and attachments, one send per approval, reply matching, unsubscribe/suppression, stop on reply/opt-out, bounce handling and audit |
| Bookings | Existing availability/meeting modules | Test availability, booking, cancellation, reminder and no duplicate bookings |
| Public website lead capture | Quote/Telegram success reported previously | Submit one marked internal test, verify DB record, notification and CRM attribution; no customer data exposed |
| Payments | Commercial secure dynamic Stripe work tracked separately | Test-mode server pricing, verified webhook, duplicate and tampered amount rejection, payment status; no real charges until authorised |
| AI assistant, automation and dashboards | Offered as scoped/planned solutions, not verified finished product | Approved bounded AI actions, workflow audit, manual override, measured per-workspace consumption |
| Scheduling and annual leave | Existing modules; separate initial release priority | End-to-end acceptance and access/security review before sale |
| Scale / recovery | Hosted infrastructure, capacity not established | Workspace isolation (including documents, background jobs, searches), quotas, load tests, backup recovery, operational monitoring |

Launch gate: product features are not described as proven until tested.
Email approvals and legal compliance are separate from lead qualification.
No automatic outreach or real Stripe charge from this checkpoint. Assistance
with customer-specific services remains scoped and approved.

## Next implementation slice

1. Inspect existing contacts, opportunities, contact_suppressions and
   workspace memberships/permissions; agree lead provenance and ownership.
2. Implement authenticated server-side preview using trusted snapshots;
   additive migration only if needed, with explicitly tested RLS.
3. Review and confirm selected records; write idempotently, never auto-send.
4. Connect draft and approved send pipeline; exercise with internal inboxes
   before external prospects, include verified attachments and stop rules.
5. Run the full acceptance gates before commercial product launch.
