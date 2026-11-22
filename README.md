# Orrery 0.11

AROK.AI's booking engine: appointments, classes, rooms, stays, deliveries, memberships and orders, with privacy tooling for clients and businesses. One Cloudflare Worker serves the booking pages, the booking API, the staff app and two scheduled jobs (every minute and every 5 minutes). Data lives in D1, order result files in R2. Payments are direct charges on each business's own Stripe account with AROK.AI's 1% fee.

## What works

- **Booking widget** (`src/widget.client.js`, `src/widget.css`): one script for Orrery's hosted page, inline on any site, or as a floating button. It renders in a shadow root that resets everything the host page would pass in, then reads the page it sits on: the body font and text colour from the longest nearby paragraph (not the builder module holding it), the background from its ancestors, and the business's accent, falling back to the page's link colour when the accent would not show. Text must reach 4.5:1 and the accent 3:1 against the background, or safe defaults take over; over a photo or gradient it brings its own surface. So it reads well on light, dark and photo-backed themes without custom CSS. In it:
  - *What you pay, and when*: a live timeline of today's payment, the last moment to cancel (or a plain warning when the time is already inside the window) and the balance date, with the due-today figure counting to its new value.
  - *A week strip* showing how open each day is, times grouped into morning, afternoon and evening, and staff as faces (photo or initials).
  - *The visitor's own time zone* when it differs, defaulting to theirs for phone and video sessions and to the business's for in-person visits.
  - *Speed*: one request returns a week of times (one occupancy query and one Google free/busy read per person), the next week is fetched ahead, and skeletons stand in while loading.
  - *Recovery*: if a time is taken while someone is deciding, the three nearest open times appear right there.
  - *Motion* on state changes only, and none at all for visitors who ask for reduced motion.
- **Booking page** at `/b/<slug>`: the widget, plus server-rendered services, hours and payment rules with schema.org JSON-LD for search engines.
- **On any site**: `<a href="https://orrery.arok.ai/b/<slug>" data-orrery>Book</a>` or `<div data-orrery="<slug>"></div>`, plus `<script src="https://orrery.arok.ai/embed.js" defer></script>`. Add `data-orrery="button"` to a link for a floating Book button that opens a side panel (a bottom sheet on phones). Its label, colour, shape, size, corner and icon are set in Setup, Book button (with a live preview), so changes reach the business's site without touching its code. Without JavaScript the link still works. The API under `/v1/` allows any origin.
- **Confirmation page**: the date in large type, how the session happens, the plan as a timeline, and *Add to your calendar*, *Google Calendar* and *Change or cancel*.
- **Staff photos**: Setup, Team; resized in the browser to a 256px WebP, stored in D1 and served from `/p/<staff>`.
- **Booking page numbers**: Today shows the last 30 days (opened, picked a time, started details, booked), counted per day with no cookies or visitor details.
- **Showcase businesses**: `demo = 1` makes a business's widget work end to end while saving, charging and emailing nothing. `migrations/showcase-studio-sol.sql` creates the Studio Sol showcase that the product site's demo page loads. Reloading the showcases replaces only businesses whose id starts `showcase-`, so demo pages made in the app survive every deploy.
- **Money rules**: a percentage due at booking; that payment is non-refundable, refunded, or kept as credit when the client cancels before a cutoff; the balance is charged to the saved card when the appointment ends; optional no-show charge. The client sees every amount and rule before paying, on the receipt email and on their manage-booking page (`/m/<token>`).
- **No double bookings**: each booking writes one row per 5-minute unit into `occupancy` with a primary key on (staff, unit), in the same D1 batch as the booking. A clash fails the whole batch.
- **Industries**: Setup's trade picker has twenty presets (`src/presets.js`), from courts, studios, pet care and cabins to couriers, moving, boats, venues and camps. Choosing one sets its money rules; "Add the examples" creates editable services and resources.
- **People and resources**: the `staff` table holds both (`kind` person or resource). A resource has a `capacity`, and occupancy rows carry a seat, so six kayaks or eighteen camp places are booked by several parties until full. Each service says what it books (Setup, service options, "Who or what it books").
- **Service options** (`services.opts`, normalised in `src/opts.js`, edited as plain lines in Setup): length the client chooses, set start times, arrival windows, party size and per-person prices, peak prices, place (here, at the client's address, pickup to dropoff), questions that price or limit a booking (`Weight | number | lb | max 300 | quote over 150 | $0.25 per lb over 50`), fixed fees, nights (minimum, check-in and check-out, cleaning time as the buffer after), sessions on set dates, weekly repeats, damage holds, waivers, and parent or guardian consent.
- **Places** (`src/place.js`): the business's own Google Maps Platform key (Routes API, sealed) gives distance and drive time; otherwise ZIP zones. A delivery's block includes the drive there and back. Answers outside the rules (over a weight, a piano, outside the zones) become "Ask for a quote", emailed to the owner from the business's own address.
- **Nights**: a calendar of free dates per cabin or kennel block, a range valid when one is free every night. **Damage holds**: authorised on the saved card a day before, released two days after the end (or within the card's ~7-day limit), and claimable in part from Today. With nothing due now, Checkout runs in setup mode to save the card.
- **Locations**: each with an address, optional hours and its own time zone; people and resources belong to one or to all; the widget asks where first. Times, emails and invites for a location use its zone.
- **A person and a resource together** (service options, "Also needs one of"): a massage that needs a therapist and a free treatment room, a lesson that needs a coach and a court. Only times when both are free are offered, both are blocked, and the room or court is shared with every other service that uses it.
- **Several kinds of booking on one page**: each service sits under a tab the business names and orders (Setup, Services, "Tabs on your booking page", with an optional line under each), says whether it happens in person, on Google Meet or by phone (the form asks for a phone number only where needed), and can be led by a teacher who is then busy at its class times for everything else.
- **Class packs and waitlists**: a pack (say 10 classes for $180, used within 120 days) is bought through Checkout and emailed as a code; a booking with the code costs nothing, takes classes atomically and gives them back when cancelled in time. A full class offers a waitlist; when a place opens, the first in line is emailed and the place is held for them for 2 hours, then offered to the next.
- **Orders with no calendar** (`src/orders.js`; a service's options, "Booked by: Ordered"; the Orders page): bought like a shopping cart, with quantity, questions, member prices and included visits, and paid in full at Checkout whatever the deposit rule (Stripe Tax optional, per business, in Setup, Connections). The client's order page (`/o/<token>`) shows the steps, what to do next, labels to print (one per item, with a QR code that opens the order in the app for staff to mark it received) and, once results are ready, the files to download; a service can let clients make a public results link (`/r/<token>`), which they turn off any time. Staff move orders along from the Orders board (ordered, received, in progress, results ready, closed) and the client is emailed at each step. Result files (PDF, images, CSV, text or Excel, up to 25 MB) live in the R2 bucket `orrery-files` and are always served as downloads. Clients cancel online before work starts under the business's refund rule; staff can cancel later with a full refund. The 5-minute job confirms orders paid by people who never came back from Checkout and drops ones abandoned there. QR codes come from qrcode-generator (MIT), vendored in `src/vendor/qrcode.js`.
- **Memberships** (`src/members.js`; Setup, Memberships; the Members page): plans paid monthly or yearly through Stripe Checkout in subscription mode on the business's own account (AROK.AI's 1% as `application_fee_percent` on each invoice), or added by the business with no billing and an optional end date. A plan can give a percent off, included visits a month for chosen services (or unlimited; they reset on the 1st in the business's time zone, come back when cancelled in time, stay used when cancelled late), members-only services, and days of booking further ahead; a service can also have its own member price. Members get a code by email; on any booking form, "Member? Add your code" checks it (the form remembers it on that device), and booking needs the code and the member's own email together. Their member page (`/b/<slug>/member?t=...`) shows the plan, visits left, the code and every booking with the business, with Stripe's own billing page for card, invoices and cancelling. No webhooks: the 5-minute job reads each Stripe membership back when it is due to renew and once a day otherwise (renewals, failed payments as "payment failed" while Stripe retries, cancellations made in Stripe's page).
- **Membership levels** (0.11): each plan can take a percent off by tab, on top of member prices ("Testing 20%": $220 member, $176 for that plan), in Setup, Memberships, "Discounts by tab". A service can be limited to chosen plans, and marked hidden: it, its tab and any resource only it uses stay out of the public booking form and page until a member whose plan can book it adds their code (`memberExtras` in `src/pages.js`, returned by `/v1/<slug>/member`). Questions can be limited to plans too (`| for Corporate`), and a choice can add a percent after member pricing (`Priority +30%`).
- **Forms and price lists** (0.11): question types `multi` (tick any; each choice can carry a price and a member price: `ISO 22196 +$278 member $195`) and `long` (a paragraph); `## Section` lines put headings between questions; `| note ...` adds a line of help; a check marked `required` must be ticked; up to 40 questions. A service with "Show the filled form before it's sent" turns the button into Preview: the client sees the form as the business will receive it, with the price, then Edit, Print or Submit. The Kestrel Analytical demo uses all of it: a Sample Evaluation Request priced from a 32-line price list, Individual, Laboratory and Corporate plans, a hidden Verification tab with a checklist per test method (included for Laboratory and Corporate), a Corporate-only webinar, and the Annual Seminar with 100 seats and a discount for each level.
- **Members-only content on WordPress** (plugin 1.4): `[orrery_access plans="Laboratory, Corporate"]...[/orrery_access]`, or no `plans` for any membership. Visitors sign in on the block with their member code and email; the plugin confirms it with `/v1/<slug>/member?code=&email=` and remembers the plan in an HMAC-signed cookie (30 days, re-checked every 12 hours; an ended membership signs them out). Content is rendered on the server only for members, and pages with the block send no-cache headers and set `DONOTCACHEPAGE`. Plans can also leave out services' member prices (Setup, Memberships: "Services' member prices don't apply to this plan"), as Kestrel's Individual plan does.
- **Prices by length**: lengths with their own prices (2 hours $45, 4 hours $70, a full day $110) instead of a straight per-hour rate.
- **Branding**: the business's logo, a cover image and a heading style (Setup, Your brand) lead on the booking page, confirmation and manage pages, and the side panel. Images are resized in the browser and served from `/a/<slug>/logo` and `/a/<slug>/cover`. Orrery's only mark is a "Bookings by Orrery" link to arok.ai/orrery at the foot of each booking window and page; the business's own site footer is never touched.
- **Close time**: close a resource, a person or everything for part of a day or the whole day; bookings in it stay, are refunded, or become credit, and clients are emailed the reason.
- **Google Calendar, two-way, per staff member**, in one of two modes, chosen by each person on Today (or by the owner in Setup, Team). *Hours*: business hours, minus anything busy in Google. *Open time*: Orrery creates a "<business>: open for bookings" calendar in their Google account (scope `calendar.app.created`) and only its events are bookable, with the main calendar still blocking. If Google can't be read, hours staff stay bookable on Orrery's own bookings and open-time staff aren't bookable at all; after 30 minutes without a sync, Needs review says so (with a Reconnect button for the person it belongs to) and clears itself when sync resumes; Today and Setup show when each calendar last synced. Also: confirmed bookings become events (with a Google Meet link when the business turns on video); moves made in Google apply when the new time is free; deletions go to Needs review.
- **Setup guide** (`src/wizard.js`, `/app/start`, owners only): one question per screen from sign-up to a live booking page. Your business (name, the owner's own name, kind of business with its money rules, time zone guessed from the browser), What you offer (the trade's examples ticked and editable, plus your own), Where it happens (skipped when every service books a room or goes out), Hours (and Google Calendar), Who gets booked (people and rooms), Payments (in full, a deposit, or nothing up front; the cancellation window and rule; Stripe), Emails, Extras (cards into Setup for the trade), and Go live (what is left with Fix links, then the link and embed code). Back and Skip for now on every step; progress is kept in `businesses.setup_step`; sign-up lands in it; Today and Setup show Continue setup until the page is live; Stripe onboarding and Google sign-in come back to the step they left (`next=`).
- **Staff app** at `/app`: email sign-in links, Today (next two weeks, Needs review with one-click fixes), Setup (trade presets, money rules, services, hours, team, Stripe and Google connections, embed snippet, Open the setup guide).
- **One person, many pages** (only for emails in `MULTI_PAGE_EMAILS`, `wrangler.toml`; everyone else gets a 404 on these routes and sees none of it): an owner adds a page from the app menu, New page (`/app/pages/new`): a name, a web address (same rules as sign-up; a typed address that's taken is refused), live or demo, the Terms and DPA for that page (version, time and email recorded), and optionally Stripe, email, Twilio, time zone, currency, country and brand colours copied from the page they're on. It becomes its own business with its own owner row, weekday hours, services, bookings and `/b/<slug>`, and opens in the setup guide. The menu lists every page the email is active on; choosing one (`POST /app/switch/<businessId>`) re-issues the session for that person's row there, without touching `login_at`, so a sign-in link already sent still works. Signing in lands on the page last signed in to. Pages share nothing at booking time: the same person can be booked at the same hour on two pages. With copied Twilio, incoming calls to the number still reach only the page it was first connected on, and disconnecting Twilio or closing either page releases the number for both.
- **Impact** (`src/impact.js`, public at `/impact` and `/v1/impact`): measured counts from Orrery's own tables (real US-dollar businesses only) and GitHub's public release counters for AROK, turned into low, expected and high estimates of staff time and cost saved, no-shows prevented and revenue recovered, each assumption with its source. Nothing identifies a person or a business, and business-derived figures stay hidden until 3 businesses contribute. AROK sends no telemetry.
- **Every 5 minutes**: settle abandoned holds, charge balances that are due, read Google changes, delete expired client details.
- **Every minute**: day-before reminders (email, plus a text if the client asked), a text 15 minutes before, and bridged phone calls.
- **Phone sessions** (Setup, Sessions happen): in person, Google Meet, or by phone. *Orrery rings you*: at the start time Orrery calls the staff member's mobile from the business's Twilio number; they press 1 and the client is dialled, both seeing the business number. If the client doesn't pick up, they get a text to call back, and calling the business number during their session connects them to the staff member. Without a Twilio number connected, a service set to Orrery-connected calls falls back to staff calling the client themselves. *Your own phone system*: the client's number goes in the event, emails and Today as a `tel:` link that RingCentral, Zoom Phone, Dialpad or OpenPhone pick up. Calls are not recorded.
- **Texts and staff alerts**: with Twilio connected, clients can opt in to text reminders on the booking form (STOP ends them), and staff get a text when they are booked or a client cancels.
- **Calendar invites**: confirmation, move and cancel emails carry an `.ics` invite with one UID per booking and a rising sequence, so the client's own calendar updates; the manage page has *Add to your calendar*.
- **Client data rights** at `/d/<slug>`, linked from every booking page and manage page: the client enters their email, gets a one-hour link, and can download everything Orrery holds about them for that business as JSON or delete it. Deletion removes name, email, saved card (the Stripe customer is deleted), review notes and the video link, and rewrites their Google events; amounts stay for the books. It is refused while an upcoming booking or an unpaid balance remains. Both the client and the owner get an email.
- **Owner tools** in Setup, Data and privacy: download the whole business as JSON (Google tokens excluded), find a client by email and download, correct or delete their data, and close the account, which revokes Google access and deletes every row.
- **Retention**: client details are deleted 3 years after their last appointment, or 30 days after a booking that was never completed (`RETAIN_*` in `src/privacy.js`). D1 Time Travel keeps 30 days of history, so backups age out on the same clock.
- **DPA acceptance**: sign-up requires accepting the Data Processing Agreement; the version, time and person are stored. Booking pages stay closed until an owner has accepted, so 0.1 accounts see a banner asking them to.
- **Privacy log**: exports, deletions, expiries and closures are recorded with a SHA-256 of the email, never the email itself.
- **No third-party requests on booking pages**: the typefaces (SIL Open Font License, `src/fonts/OFL.txt`) are served from `/static/fonts/`.

## Deploy

**From GitHub (the usual way):** Actions, Deploy, Run workflow. It runs the tests, then `deploy.ps1`, and fails loudly if either does. Target `production` (the default, from `main` only) deploys orrery.arok.ai and the product site; target `staging` deploys the staging copy from whichever branch is picked. One-time setup, in the repository's Settings, Secrets and variables, Actions:

- `CLOUDFLARE_API_TOKEN`: in the Cloudflare dashboard, My Profile, API Tokens, Create Token, the **Edit Cloudflare Workers** template; add **Account, D1, Edit**; limit it to the one account and the arok.ai zone.
- `CLOUDFLARE_ACCOUNT_ID`: the Account ID shown on the Workers & Pages overview.

**From a computer:** from the repo folder in PowerShell, `powershell -ExecutionPolicy Bypass -File .\deploy.ps1` (add `-Staging` for the staging copy). Either way the script is safe to run any number of times; each step skips what is already done:

1. Checks Node.js and the Cloudflare sign-in (opens a browser if needed), using a pinned Wrangler version.
2. Finds the `orrery` database, or creates it in the US jurisdiction, and writes its id into `wrangler.toml`.
3. On a new database, creates the tables from `schema.sql`; on an existing one, runs each numbered migration only if the column it adds is missing. Migrations only add, so the code before and after both work against the updated database, and the database is updated before the new code goes live.
4. Reloads the showcase businesses (`migrations/showcase-*.sql`); real businesses are untouched.
5. Creates the R2 bucket `orrery-files` if it is missing.
6. Deploys the worker (live everywhere within seconds, no downtime).
7. Creates `SIGNING_KEY` once, never shown; loads any other secrets from `orrery-secrets.json` or `orrery-secrets.txt` in the folder and deletes the file; lists any still missing.
8. Deploys the product site (`site/`) to arok.ai/orrery (production only; see Product site).
9. Fetches the live version, two showcase booking pages and the product site, and prints a green "Live:" line for each.

**What's live:** `https://orrery.arok.ai/version` answers `{ "version", "commit" }`. The Deploy workflow writes the commit into `src/version.js` (release zips made with `git archive` carry it too); the script's last step compares the live commit with its own and says so.

**Staging:** `https://orrery-staging.arok.ai` is a second copy (`[env.staging]` in `wrangler.toml`): its own worker, database (`orrery-staging`), files and secrets, with the showcase businesses and no real ones. Deploy there first when a release touches payments, the database or the booking form, then deploy production. It creates everything it needs on the first run. Its secrets are separate, and only `SIGNING_KEY` is made for you: run `deploy.ps1 -Staging` once from a computer with an `orrery-secrets.json` holding a Stripe **test-mode** key, the Google client and `WP_MAIL_SECRET`, and add `https://orrery-staging.arok.ai/oauth/google/callback` to the Google client's redirect addresses. Until then staging shows booking pages but cannot email, charge or sync. `test/site.test.mjs` fails if staging ever shares production's address, database or files.

**Rolling back:** `npx wrangler rollback` restores the previous worker version (safe after a migration, since migrations only add columns). D1 Time Travel restores the database to any moment in the last 30 days (`npx wrangler d1 time-travel restore orrery --timestamp=...`), which also undoes real bookings made since.

**By hand**, the same thing:

1. `npm install`, then `npx wrangler login`.
2. `npx wrangler d1 create orrery --jurisdiction=us` (the jurisdiction can only be set at creation; it keeps data in the US to match the privacy policy and DPA); put the id in `wrangler.toml`; `npx wrangler d1 execute orrery --remote --file=schema.sql`.
3. Secrets: `npx wrangler secret put` for each of
   - `SIGNING_KEY`: a long random string. It signs sign-in links and seals Google tokens; changing it signs everyone out and disconnects every calendar.
   - `STRIPE_SECRET_KEY`: a restricted live key on the AROK.AI platform account (below).
   - `GOOGLE_CLIENT_ID`, `GOOGLE_CLIENT_SECRET`.
   - `WP_MAIL_SECRET`: the shared secret from arok.ai's WordPress (the Orrery page in its admin menu). Without it, emails are only written to the log.
4. `npx wrangler deploy`. The route in `wrangler.toml` claims `orrery.arok.ai` as a custom domain.
5. Go to `https://orrery.arok.ai/app/login`, tick the DPA box, enter your email and a business name, and follow the emailed link.

### Stripe restricted key

A separate restricted key from Aperture's, on the same platform account and Connect setup:

- Platform permissions: Accounts write, Account Links write.
- Connect permissions: Checkout Sessions write, PaymentIntents write, Refunds write, Customers write (write is needed to delete a client's saved card), Subscriptions write and Customer portal write (memberships).

Stripe's error message names any permission that is still missing.

### Google Cloud

In the existing project: enable the Google Calendar API; add `https://orrery.arok.ai/oauth/google/callback` as a redirect URI on the web OAuth client; add the scopes `calendar.events.owned`, `calendar.freebusy` and `calendar.app.created` under Data Access. Google rates `calendar.freebusy` and `calendar.app.created` non-sensitive and `calendar.events.owned` sensitive (no security assessment). The app is published to production with its branding verified; verification of the sensitive scope was submitted on November 5, 2026 with a demo video. Until it is approved, people connecting see Google's "unverified app" notice and choose Advanced, then Go to Orrery, and the app is capped at 100 users. The privacy policy's "Google user data" section carries the Limited Use statement Google requires.

### Email

Every business sends from its own address, one of two ways, chosen in Setup, Connections, Email:

- **WordPress**: the Orrery plugin (`wordpress/orrery`, served as `https://arok.ai/orrery/orrery-wordpress.zip`) hands each message to `wp_mail`, so the site's existing mail setup does the sending. The same plugin puts the booking page on the site: `[orrery]` for the widget, `[orrery button]` for a Book button, `tab="Yoga"` to start on a tab, `label="..."` for the link text, and a floating Book button on every page or every page without the form. Its Orrery page (top-level in the WordPress admin menu, plus a Dashboard box and toolbar links) leads to the app: Open the Orrery app, deep links to Today, Services, Hours, Team, Brand and Book button, and the sign-up route. It shows what's done (connected, live, booking placed) and what's left, builds shortcodes with the business's own tabs, and reports when the last booking email went out or why it failed (times and the mail error only, no client details). Connect opens the app's Setup, Email with the site filled in; sign-in returns there after the emailed link. Once connected, Orrery tells the plugin its booking page address, so nothing else is typed in.
- **Any other site: SMTP** (`src/smtp.js`, Workers TCP sockets). The business enters its mail server, port (465 TLS, or 587/2525 with STARTTLS; port 25 is blocked on Workers), login and send-as address. Orrery sends a test to the owner and saves nothing unless it goes through; the login is sealed with `SIGNING_KEY`. Plain-text SMTP is never used; `SMTP_PLAIN` exists only for the test suite and must never be set in production.
- For WordPress, Orrery checks both, learns the address the site sends as (it becomes the organizer on calendar invites), seals the secret, and sends a test. Every email about that business's bookings, including data-request links, goes out from its own site and address. There is no fallback: until a site is connected the booking page stays offline (Setup and Today list what's missing), and if sending fails later nothing goes out from anywhere else; the business gets one Needs review item until it reconnects.
- **Orrery's own account emails** (sign-in links, sign-up confirmations, "you were added to the team") come from arok.ai. Install the Orrery plugin there, send a test from its Orrery page, and set its secret as `WP_MAIL_SECRET`. `WP_MAIL_URL` in `wrangler.toml` points at `https://arok.ai/wp-json/orrery/v1/mail`.

For reliable delivery, a site should use an SMTP plugin (WP Mail SMTP or similar) with a real mailbox, covered by its domain's SPF and DKIM. arok.ai is on HostGator with DNS on Cloudflare: create the mailbox (for example bookings@arok.ai) in cPanel and copy cPanel's DKIM record (Email Deliverability) into Cloudflare DNS by hand. The privacy policy and DPA list HostGator (Newfold Digital, Inc.) for Orrery's account emails; a business's own site is its own arrangement.

Every request is signed (HMAC-SHA256 over the timestamp and body), must be under 5 minutes old, and can't be replayed. A site with Cloudflare bot protection or a security plugin that blocks the REST API needs to allow `/wp-json/orrery/v1/`.

Set up a `privacy@arok.ai` inbox: the privacy policy and DPA name it.

### Twilio, per business

Each business brings its own Twilio account (like the maps key): Setup, Connections asks for the Account SID, Auth Token and a number on that account. Orrery checks the number, points its incoming calls at `/voice/in/<business>`, and seals the token. Use a number dedicated to Orrery. US texting needs the business's brand and campaign registered with Twilio (A2P 10DLC) before texts deliver; calls work without it. Every webhook checks Twilio's signature with that business's token, and session webhooks also carry a signed booking token. Not for HIPAA-covered therapy: Orrery has no BAA chain.

### Upgrading to 0.10

Run `migrations/0012-setup-guide.sql` on a database created before 0.10 (`deploy.ps1` does it when the column is missing). It marks existing businesses as done with the setup guide, so it opens only for new sign-ups. Nothing else to set: `/impact` reads the existing tables and GitHub's public API.

### Upgrading to 0.9

Run `migrations/0011-orders.sql` on a database created before 0.9 and create the R2 bucket (`npx wrangler r2 bucket create orrery-files`); `deploy.ps1` does both when needed. Then deploy and run `migrations/showcase-industries.sql` again for the Kestrel Analytical demo. For Stripe Tax, a business sets up Stripe Tax on its own Stripe account first.

### Upgrading to 0.8

Run `migrations/0010-memberships.sql` on a database created before 0.8 (`deploy.ps1` does it when the columns are missing), deploy, and run `migrations/showcase-industries.sql` again: Willow Wellness now has two plans and the demo member code DEMO2026. Add Subscriptions write and Customer portal write to the Stripe restricted key.

### Upgrading to 0.7

On a database created before 0.5, run `migrations/0007-business-mail.sql`, `0008-open-time.sql` and `0009-packs-waitlists.sql` in that order; before 0.7, just 0009. A database created from today's `schema.sql` needs none of them. Then deploy, and run `migrations/showcase-industries.sql` again for the demos (it now includes Willow Wellness).

### Upgrading to 0.4.2

`npx wrangler d1 execute orrery --remote --file=migrations/0006-review.sql`, then deploy. Deploying also creates the two rate limits in `wrangler.toml` (10 holds a minute and 5 emailed links a minute per visitor IP).

### Upgrading to 0.4.1

`npx wrangler d1 execute orrery --remote --file=migrations/0005-button.sql`, then deploy.

### Upgrading to 0.4

`npx wrangler d1 execute orrery --remote --file=migrations/0004-polish.sql`, deploy, then `npx wrangler d1 execute orrery --remote --file=migrations/showcase-studio-sol.sql` for the live demo. Upload the site after that: its Studio Sol page swaps the static demo for the live widget once `orrery.arok.ai/embed.js` answers, and keeps the static demo if it doesn't.

### Upgrading to 0.3

`npx wrangler d1 execute orrery --remote --file=migrations/0003-calls.sql`, then deploy. `wrangler.toml` now has two crons (every minute and every 5 minutes); deploying sets both.

### Upgrading a 0.1 database

`npx wrangler d1 execute orrery --remote --file=migrations/0002-privacy.sql`, then deploy, then sign in and accept the DPA in Setup. Until you do, booking pages say the business is still setting up. Raise the Stripe key's Customers permission to write.

### Legal pages

The privacy policy, DPA and Terms of Service live on the product site (`https://arok.ai/orrery/privacy.html`, `dpa.html`, `terms.html`), linked from booking pages, the data page and sign-up. Sign-up accepts the Terms and the DPA together; the account records the version, time and person. Have counsel review all three before businesses outside testing sign up.

## How updates reach people

| What | How it ships | Who has to act | Reaches people in |
|---|---|---|---|
| Worker: booking pages, the app, the API, the scheduled jobs | The Deploy workflow (`deploy.ps1`) | AROK.AI | Seconds |
| Booking form on businesses' sites (`/embed.js`, its CSS, `/v1/`) | Served by the worker | Nobody: every site loads it fresh | 5 minutes (its cache time) |
| Database | Numbered migrations, run by `deploy.ps1` before the new code | AROK.AI | With the deploy |
| WordPress plugin | WordPress.org once approved: push a `plugin-<version>` tag; until then `site/orrery-wordpress.zip` by upload | Each site owner (or auto-updates, if they turn them on) | Days to never |
| Product site (`site/`) | With every production deploy, served by Cloudflare | AROK.AI | Seconds |

Rules that keep this safe:

- **Migrations only add** (columns, tables, indexes), so the code before and after a deploy both work against the database, and a code rollback never needs a database rollback. A new numbered migration must be added to `deploy.ps1` with the column it adds; `test/site.test.mjs` fails if it isn't.
- **The widget and `/v1/` change together but are cached apart.** A visitor can run a 5-minute-old `embed.js` against the new API, so API changes are additive: new fields and routes, never renamed or removed ones in the same release.
- **The plugin is a thin connector.** It loads `embed.js` and relays email; everything a client sees comes from the worker. Sites update the plugin on their own schedule, so the worker keeps answering every plugin version in use: `/wp-json/orrery/v1/mail` and `/hello` only gain optional fields.
- **Logs are kept** (`[observability]` in `wrangler.toml`): errors and each stage of the scheduled jobs are in the Cloudflare dashboard under Workers & Pages, orrery, Logs. Each stage of the 5-minute job is isolated, so one failure is logged and the rest still run.
- **Site assets are stamped.** After changing `site/orrery.css` or `site/app.js`, run `npm run site`; it rewrites the `?v=` on every page so browsers and Cloudflare fetch the new file. The test suite fails if it was forgotten. The same suite checks that `site/orrery-wordpress.zip` matches `wordpress/orrery`.
- **Tests run on every push** (`.github/workflows/test.yml`), and again before every deploy; the same run checks that `deploy.ps1` parses.
- **Staging first for risky releases** (above). Staging and production share nothing but the code.

## Tests

`npm test` runs 125 tests, including `test/site.test.mjs` (the release guards above), `test/guide.test.mjs` (the setup guide from sign-up to Go live: every step's save, Skip and Back, resuming where the owner left off, steps that appear and disappear with the services, Stripe and Google returning to their step, owners only), `test/impact.test.mjs` (the formula worked by hand, every assumption sourced with its range in order, real businesses only and money kept net of refunds, installers versus update downloads on GitHub, figures withheld below 3 businesses and unreachable sources reported rather than guessed, and the page escaping everything), `test/orders.test.mjs` (ordering with no calendar through a fake Checkout, Stripe Tax, the order page and QR labels, the Orders board, result files in a local R2 and their downloads, results held back until ready, public results links, cancelling under the refund rule and by staff, member prices and included orders, the job that confirms or drops held orders, and exports and deletion), `test/members.test.mjs` (plans in the app, joining through a fake Stripe subscription Checkout, the code by email, member prices, members-only services, included visits by month and across a weekly series, cancelling in time and late, booking further ahead, the member page and its history, the billing portal, renewals, failed payments and cancellations read back from Stripe, members added by hand, and exports, deletion and closing), `test/wordpress.test.mjs` (the WordPress plugin under PHP: connecting, shortcodes and tabs, the floating button, email status without client details, the admin screens), `test/combined.test.mjs` (a real browser checking the widget on a dark, page-builder-styled theme and over a photo, and a wellness studio that mixes everything: a therapist and a room together, a class leader, phone, video and in person per service, tabs, class packs, waitlist offers and their expiry, packs and waitlists in exports and deletion, prices by length, a location in another time zone, branding, and a real browser loading the widget on a business's page to check the credit sits inside each window), `test/industries.test.mjs` (courts, series, capacity, delivery with zones and with a Maps key, client addresses, nights and damage holds, setup-mode Checkout, sessions, locations, close time, every preset applied from Setup, service options, export and deletion of booking details, and the showcase demos): the time, availability and money logic, and an end-to-end run of the real worker on the Workers runtime (Miniflare) with a local D1 and fake Stripe, Google and email servers. They cover a booking from page to paid confirmation, a two-request race for the last slot, an early cancellation refund, an off-session balance charge and a declined card, Google moves and deletions, an abandoned hold, sign-in, setup presets, the cross-site check on staff forms, client export and deletion with its blocker, the owner's export, lookup, deletion and account closure, retention expiry, the DPA gate and self-hosted fonts; and phone sessions end to end against a fake Twilio: connecting an account, the phone field, invites, staff texts, one call and one 15-minute text per booking however often the job runs, forged webhook signatures refused, press 1 to connect, a missed client and the call-back route, day-before reminders, and cancel invites; and the widget API: CORS, the week view agreeing with the single-day view, anonymous step counts, staff photos, showcase mode and the served script; and SMTP sending against a local mail server (AUTH LOGIN and PLAIN, the invite attachment, header injection, a refused login). Unit tests cover invite folding and escaping, phone number parsing and the signature check.

## Not yet built

Planned next, in order (see `site/roadmap.html`): forms (intake and questionnaires on services, sent before the visit, Ninja Forms import); price tables by membership tier; company accounts and invoicing; verification forms and certificates.

Also not built: rental-software sync (iCal, Hostaway, Hospitable); membership trials, pauses, family memberships and changing plans mid-period (members cancel and rejoin; the business can do the rest in Stripe); Mapbox (Google Maps Platform only for now); kilometres; peak prices on price tiers; recurring discounts; Google Calendar for resources; client self-reschedule; correcting a client's details from the client side (owners can edit them).

## Product site

`site/` is the static site at `https://arok.ai/orrery/`: the product page, the roadmap, the demo booking pages, the privacy policy, DPA, Terms of Service and `llms.txt`. It has no build step and loads nothing from other domains.

Cloudflare serves it: `wrangler.site.toml` is a worker with no code (`orrery-site`), only the files, on the routes `arok.ai/orrery` and `arok.ai/orrery/*` (and `www`). Everything else on arok.ai still goes to the web host. `deploy.ps1` copies `site/` into `.site/orrery` and deploys it with every production deploy, so the site and the app never drift. Files are served exactly as named (`privacy.html` stays `privacy.html`, the addresses Google and WordPress.org hold), `/orrery/` serves `index.html`, anything missing gets `404.html`, and browsers revalidate on every visit, so nothing is stale. Requests for static files are free and unlimited on Cloudflare's free plan.

To go back to the web host: delete the `orrery-site` worker in the Cloudflare dashboard; requests reach the host's copy of the folder again (leave that copy in place as the fallback; it only goes stale).

## WordPress plugin

`wordpress/orrery` is plugin 1.3.0, submitted to the WordPress.org directory on November 6, 2026 under the slug `orrery` (account srwim). `readme.txt` follows the directory's format, including the External services section; `wordpress/assets` holds the directory banner and icons, which go in the SVN `assets` folder after approval. Until approval, sites install `site/orrery-wordpress.zip` by upload; afterwards, updates come from WordPress.org (installed copies already use the `orrery` folder, so they pick them up). Plugin Check runs clean.

To release, once the plugin is approved: bump `Version` and `ORRERY_VERSION` in `orrery.php` and `Stable tag` in `readme.txt`, add a changelog entry, rebuild `site/orrery-wordpress.zip`, commit, then `git tag plugin-1.3.1 && git push origin plugin-1.3.1`. `.github/workflows/plugin.yml` refuses a tag that disagrees with those four places, then commits `wordpress/orrery` to SVN `trunk` and `tags/<version>` and `wordpress/assets` to the directory's assets. It needs the repository secrets `SVN_USERNAME` (srwim) and `SVN_PASSWORD` (the SVN password from the WordPress.org profile, Account & Security; not the account password). The first release after approval can be the same tag: `plugin-1.3.0`.
