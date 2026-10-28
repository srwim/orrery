# Orrery 0.1

AROK.AI's booking engine, first release: appointments. One Cloudflare Worker serves the booking pages, the booking API, the staff app and a job that runs every 5 minutes. Data lives in D1. Payments are direct charges on each business's own Stripe account with AROK.AI's 1% fee.

## What works

- **Booking page** at `/b/<slug>`: server-rendered services, prices, hours and payment rules with schema.org JSON-LD; pick a service, day, time and person; pay the due-now part in Stripe Checkout.
- **Embed** on any site: `<a href="https://orrery.arok.ai/b/<slug>" data-orrery>Book</a>` plus `<script src="https://orrery.arok.ai/embed.js" defer></script>`. Without JavaScript it stays a link.
- **Money rules**: a percentage due at booking; that payment is non-refundable, refunded, or kept as credit when the client cancels before a cutoff; the balance is charged to the saved card when the appointment ends; optional no-show charge. The client sees every amount and rule before paying, on the receipt email and on their manage-booking page (`/m/<token>`).
- **No double bookings**: each booking writes one row per 5-minute unit into `occupancy` with a primary key on (staff, unit), in the same D1 batch as the booking. A clash fails the whole batch.
- **Google Calendar, per staff member**: busy times block slots; confirmed bookings become events (with a Google Meet link when the business turns on video); moves made in Google apply when the new time is free; deletions go to Needs review.
- **Staff app** at `/app`: email sign-in links, Today (next two weeks, Needs review with one-click fixes), Setup (trade presets, money rules, services, hours, team, Stripe and Google connections, embed snippet).
- **Every 5 minutes**: settle abandoned holds, charge balances that are due, read Google changes.

## Deploy

1. `npm install`, then `npx wrangler login`.
2. `npx wrangler d1 create orrery`; put the id in `wrangler.toml`; `npx wrangler d1 execute orrery --remote --file=schema.sql`.
3. Secrets: `npx wrangler secret put` for each of
   - `SIGNING_KEY`: a long random string. It signs sign-in links and seals Google tokens; changing it signs everyone out and disconnects every calendar.
   - `STRIPE_SECRET_KEY`: a restricted live key on the AROK.AI platform account (below).
   - `GOOGLE_CLIENT_ID`, `GOOGLE_CLIENT_SECRET`.
   - `RESEND_API_KEY`: without it, emails are only written to the log.
4. `npx wrangler deploy`. The route in `wrangler.toml` claims `orrery.arok.ai` as a custom domain.
5. Go to `https://orrery.arok.ai/app/login`, enter your email and a business name, and follow the emailed link.

### Stripe restricted key

A separate restricted key from Aperture's, on the same platform account and Connect setup:

- Platform permissions: Accounts write, Account Links write.
- Connect permissions: Checkout Sessions write, PaymentIntents write, Refunds write, Customers read.

Stripe's error message names any permission that is still missing.

### Google Cloud

In the existing project: enable the Google Calendar API; add `https://orrery.arok.ai/oauth/google/callback` as a redirect URI on the web OAuth client; add the scopes `calendar.events.owned` and `calendar.freebusy` to the consent screen. Until Google verifies the app, only accounts listed as test users can connect (up to 100).

### Email

Verify `arok.ai` as a sending domain in Resend; the sender is `MAIL_FROM` in `wrangler.toml`.

## Tests

`npm test` runs 18 tests: the time, availability and money logic, and an end-to-end run of the real worker on the Workers runtime (Miniflare) with a local D1 and fake Stripe, Google and email servers. They cover a booking from page to paid confirmation, a two-request race for the last slot, an early cancellation refund, an off-session balance charge and a declined card, Google moves and deletions, an abandoned hold, sign-in, setup presets and the cross-site check on staff forms.

## Choices made in 0.1

- **Own Stripe key instead of calling the Connect worker.** Connect's source isn't in a repository this build could reach, and live Aperture payments stay untouched. Orrery uses the same platform account, the same connected-account settings and the same 1% fee.
- **No webhooks yet.** Payments are confirmed on the Checkout return page, with the 5-minute job as the backstop for clients who close the tab.
- **Google by polling.** Changes are read every 5 minutes instead of through push channels that expire; free/busy is read live when times are shown.
- **One calendar per staff member.** Events go on their primary calendar, marked with a private property so Orrery only reads its own.

## Not in 0.1

Nightly stays, hourly rentals, classes, mobile services, damage holds, add-ons, rental-software sync, client self-reschedule, per-staff hours, SMS, the WordPress plugin, rate limiting, and data export and deletion for clients. Export, deletion, a privacy policy and a data processing addendum must ship before businesses outside testing use it.
