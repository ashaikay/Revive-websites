# Revive Websites commercial launch
17 December 2026 · Step 47 · Pre-integration

## Decisions
Preserve the Premium Design Standard and existing work. Keep REV Scheduling and Annual Leave in the separate software project. No additional spending or external marketing email without approval.

| Package | Scope | From | Exact half |
|---|---|---:|---:|
| Starter | 2 pages | £349 | £174.50 |
| Business | Up to 6 pages | £699 | £349.50 |
| Growth | Up to 12 pages | £1,299 | £649.50 |
| Enterprise | Bespoke | £2,499 | £1,249.50 |

Prior handover rates for reconciliation with the builder include logo £49, flyer £29, cards £19, favicon £9, brand pack £89, booking £149 and automation from £499. Confirm inclusions before activation. Draft holds Enterprise, automation and overlapping brand items for review. Old Starter button shows £175. Draft uses exact halves. Preserve full payment option.

## Progress
Prior handover reports premium styling and an estimate builder in Revive-Websites-commercial on feature/revive-commercial-upgrade-20261217. Branch absent from connected GitHub. Earlier pricing extract contains a single-page FAQ and fixed Stripe links. Verify against local copy before edits.
Step 47 produced an isolated Node sandbox module and seven passing local tests. Run node --test checkout.test.mjs. No website changes or Stripe calls.

## Integration queue
1. Obtain commercial worktree. Compare src/revive-commercial.js and pricing copy, reconcile every option, remove stale fixed links and verify mobile layout.
2. Connect quote form to private commercial storage. Authorise customer access, rate limit and create immutable server-priced orders with unique UUIDs, selection, total, due, approved status and expires in epoch milliseconds. Use integer pence. Invalidate old sessions on replacement. Never accept client totals.
3. Inject official Stripe SDK constructor and test key on server. Implement orders.get, bindOnce (atomic single-session binding with identical retries allowed), recordOnce (transaction checking order, status, session, amount and unique event and intent, applying deposit or paid status and queueing confirmation once). Reconcile abandoned, expired, disputed and refunded orders. Handle remaining balances separately.
4. Verify return URLs and endpoint routes. Pass untouched webhook body and Stripe signature with endpoint secret. Retry transient failures. Test real sandbox signatures, retries, cancellations, double clicks, ownership and price tampering. Return page must read verified payment state.
5. Connect booking availability, prevent conflicting slots, test customer and staff notifications in isolation. Review privacy, permissions, secret handling and deployment rollback before production.
6. Verify interactive AI, automation and industry demos. Update promotional video using approved site footage. Check end-to-end staging and production configuration before enabling live payments.

## Leads and campaigns
Previous shortlist not recovered. No outreach sent. Import verified contacts, deduplicate and check suppression before campaign review. Keep personal contact details in restricted storage.

| Lead ID | Business | Source | Sector | Stage | Last contact | Next action | Approval |
|---|---|---|---|---|---|---|---|

## Step 48 update • supersedes Step 47 status
Commercial source verified at c56c5e0. Builder selection now travels in the existing quote details. The quote form fails closed when the database client is absent. Server preview checks the selected package and design choices, recalculates pence and separates care (£39/79/149 per month). Test-only checkout requires staff-approved orders. Branding overlap is rejected. AI, automation and nonstandard packages require review. No live activation.
Run node --test commercial/checkout.test.mjs from the repository root. Nine tests passed locally with a mock Stripe client. Next implement private order storage and approval, hosted endpoints, webhook reconciliation and notifications. Confirm the commercial database and hosting destination separately from REV before migration. No outreach or production changes.

## Step 48C • commercial sandbox
Local checkout and storage tests pass using Node 24, in-memory SQLite and simulated Stripe events. Run node --test commercial/*.test.mjs. Test order approval lasts one hour for initiating checkout. This does not expire a Stripe session already issued. One order per quote. Payment confirmation sets notification to pending only. No mail worker or live payments.
Server handlers are unmounted. Before integration confirm the commercial hosting target, private database schema and quotes primary key type. Use a private server connection with a fixed search path, restrict schema access and test PostgreSQL permissions and concurrency before deployment. Do not run orders.sql in the public schema. Supply authenticated staff review and customer ownership callbacks with CSRF protection and rate limits. Verify real Stripe test signatures and retry handling. Prepare session expiry, replacements, refunds and notification delivery before launch. REV remains separate.

## Social media pricing • 17 December 2026
Proposed one-off prices on the commercial branch. One edited advert £49 for self-posting, 30 daily image posts £149 or 30 daily Reels including a launch advert £299. Daily campaigns cover one Instagram or Facebook account, using client assets with approval and access before posting. No filming or ad spend. Confirm delivery time and margins before launch. Available via Design & Social or alongside a website. One campaign per estimate. No social publishing automation enabled. Fifteen automated tests passed. Browser layout verification pending.

## Lead generation • 17 December 2026
Added coming-soon interest to the commercial builder. Record requests in quote notes, standalone or with a package. No price, deposit adjustment, automatic outreach or delivery promise. Future fulfilment belongs to REV. Scheduling and Annual Leave still come first. Verify live quote storage and Telegram alert separately before promoting.

## Step 49 • commercial branch only
Header, footer and booking page now use REV WEB artwork. The existing Calendly
endpoint is unchanged. Verify its duration, availability, timezone, conflict
rules and both emails in the provider dashboard. The browser only confirms
a booking on an event from the embedded Calendly frame. The main quote form
still writes to the configured quotes table. Test with synthetic details on
an isolated Supabase project before any public deployment.

### Isolated test setup
Run Node 24 and npm install inside commercial on a private server. Keep the
database, secrets, operational files and source outside the public web root.
Use a separate test database. Create the private schema rev_commercial_test,
revoke PUBLIC privileges, set search_path to rev_commercial_test,pg_catalog
and run orders.sql there. Provide a read-only view commercial_quote_source
in the same schema over the test quotes, exposing id as text, project_details,
payment_option, selected_package, maintenance_plan and design_addons as text[].
Grant the runtime role only schema usage, view SELECT and order SELECT/INSERT/UPDATE.
Use an encrypted database connection with certificate verification.
Set REV_TEST_DB, REV_TEST_ORIGIN (dedicated HTTPS origin without trailing slash),
REV_STRIPE_TEST_KEY and REV_TEST_WEBHOOK_SECRET in the private runtime.
Run npm start behind a TLS reverse proxy. Forward /commercial/webhook unchanged
and /commercial/return and /commercial/cancel to port 8787. Disable query logging,
limit request rates and configure checkout.session.completed in Stripe test mode.
Never expose the CLI or publish its output.

Run node server.mjs review QUOTE_ID. Check the original scope, customer identity,
price and care plan manually. Then node server.mjs approve QUOTE_ID DIGEST STAFF_ID
returns an order ID. Run node server.mjs checkout ORDER_ID to generate a test
link. Treat it as private. No public order creation or email delivery is enabled.
Use only synthetic quotes. The test receipt adapter requires an idempotent test
sink and a caller. No production worker is configured.
20 simulated tests pass via node --test commercial/*.test.mjs from repo root.
Pending real provider tests, browser layout checks, database permissions, test
delivery, separate production payment implementation, refunds and deployment.


## 18 December 2026 — REV WEB demonstration transfer and software roadmap
Original Base44 demo React components, five industry datasets and styles transferred to standalone static demo pages under /demos/{roofing,garage,dental,aesthetics,care}/. Retain the sample-only form interactions, original photo credits and separate fictional branding. No Base44 SDK, live data capture, automated email, payments or backend functionality. Public production and preview build allowlists include only generated demo assets, not source or service secrets. Keep REV Scheduling and Annual Leave as the first software release priorities; Lead Generation, CRM, Email Automation, and Bookings & Reminders are in development. Interest links use existing quote types and append a note; no price, new payment or release claim. The existing website quotation/booking services are unchanged. Source and reproducible build are in commercial/demo-source. Verify local and Netlify preview interactions and URLs before production publication.

## 18 December 2026 — commercial design, pricing and portfolio
Service cards sorted £299, £349, £499, £999. Managed packages separately introduced as planned: REV Launch & Capture from £1,299 plus £79/month, REV Growth Engine from £2,499 plus £149/month, REV Business Automation Suite from £4,999 plus £299/month. Indicative until service limits and workflows are tested. No automated premium checkout or new payments. Existing builder preserved. Five demo cards centered across desktop rows, responsive mobile layout retained. Public wording now describes interactive website demos without “fictional” or “sample”; keep preview-only interactions, noindex, stock-image disclosure and non-live booking safeguards. Source and generated demo files updated together. Preserve REV separation; no outreach or extra spending.

## 18 December 2026 — approved commercial changes
Owner approved £1,299 minimum full business automation, both standalone and package add-on. The service cards now ascend £299, £349, £999, £1,299. Existing quote-only calculator uses the same base amount and £649.50 indicative 50% deposit; no server-side checkout changes or live payments enabled. Historic £499 references are superseded. Small integrations quoted separately. Partner pilot: 50/50 distributable net profit for partner-sourced contracts, no existing IP/equity transfer.

## REV WEB phone test • 19 December 2026
Branch feature/rev-web-enquiry-form-20261219 (off main). Mike approved a switched-off test
area in the live REV database ("REV WEB Pilot" workspace) and a hidden Netlify branch deploy.
The staging page's quote form calls submit_rev_web_enquiry (REV CRM) instead of the quotes
table: one contact, one website_enquiry opportunity, one alert queued for info@revivementors.com.
Repeat submissions return the same reference. Live site and quotes alert are unchanged.
Database side: feature/rev-web-enquiry-intake-20261219 (migrations, tests, alert sender).
Business Automation is £1,299 plus add-ons in the checkout catalogue (Mike, 19 Dec).
Still to verify: alert delivery to Outlook from the live project, real-phone submission.

## 21 December 2026: leads-first website copy
Mike approved the new hero: "Leads found for you. Everything else, handled." The whole site now leads with
finding leads, with websites and automation still clearly offered. New #leads section, three hero tiles,
three lead FAQs and a "Leads for My Business" quote form option (value lead_generation, free text in the database).
Prices and the package builder maths are unchanged. Lead generation is described as early access, price by quote.
The preview build was failing on main since the REV intake was added to src/script.js; preview.mjs now strips
that code, so deploy previews still save and send nothing.

## 22 December 2026: tidier package builder
Mike asked for less writing and better type. Extras are now collapsed rows that show what has been picked
(e.g. "+£49"), wording is cut by about a third, and small capital labels are gone. All prices, choices,
deposit maths and what gets sent with a quote request are unchanged. The managed packages section was removed separately in PR 52.

## 28 December 2026: simpler public website (preview only, not approved yet)
Mike asked for a clean, easy homepage with the detail on its own pages. Prices, checkout, form fields and database calls are unchanged.
- index.html: hero, three services, how it works, five demos, packages, facts, one final action.
- websites.html (package builder, care plans, social, video, FAQs), automation.html (REV tools, suite, done-for-you, AI),
  leads.html (business leads; explains the difference from selling to the public), trades.html (new), quote.html (the same
  four-step form, moved off the homepage), book.html (free Business Growth Audit = the existing 30-minute call).
- src/site-links.js sends old homepage links (#quote, #pricing, #leads and so on) to the new pages and keeps utm tags.
- commercial/site-files.mjs is the one list of pages and files used by all three builds. Add new pages there.
Do not publish until Mike approves the preview.

## 28 December 2026: consultations reach REV and Telegram (preview, not approved yet)
book.html asks for name, email, business and phone before the calendar. src/rev-book.js saves the lead through the same
enquiry route as the quote form (backup: the quotes table), then opens Calendly with name and email filled in.
When a time is picked, submit_rev_web_call_booked sends a second alert. Calendly does not tell the page the chosen time.
Go-live order: run commercial/sql/20261228170000_rev_web_call_booked.sql in Supabase, then merge.
The still-useful parts of PR 45 are included: the globe turns on phones with Reduce Motion on, and
rev-buy.html#website opens at the website step. If the SQL has not been run, the lead and first alert still work and only the "Call booked" alert is missing.
