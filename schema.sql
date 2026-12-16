-- Orrery schema (Cloudflare D1 / SQLite). Times are Unix seconds, money is integer cents.
CREATE TABLE IF NOT EXISTS businesses (
  id TEXT PRIMARY KEY,
  slug TEXT NOT NULL UNIQUE,
  name TEXT NOT NULL,
  tz TEXT NOT NULL DEFAULT 'America/Denver',
  trade TEXT NOT NULL DEFAULT 'custom',
  currency TEXT NOT NULL DEFAULT 'usd',
  theme TEXT NOT NULL DEFAULT 'bone',
  accent TEXT NOT NULL DEFAULT '#7d5a1a',
  about TEXT NOT NULL DEFAULT '',
  pct INTEGER NOT NULL DEFAULT 50,              -- percent due at booking
  refund_rule TEXT NOT NULL DEFAULT 'keep',     -- keep | refund | credit
  cutoff_hours INTEGER NOT NULL DEFAULT 24,
  noshow_full INTEGER NOT NULL DEFAULT 1,       -- 1: a no-show is charged the balance
  video INTEGER NOT NULL DEFAULT 0,             -- 1: add a Google Meet link to every booking
  call_mode TEXT NOT NULL DEFAULT 'off',        -- off | bridge (Orrery rings staff, then the client) | own (staff call from their own phone system)
  twilio_sid TEXT,                              -- the business's own Twilio account, for texts and bridged calls
  twilio_token TEXT,                            -- sealed auth token
  twilio_from TEXT,                             -- E.164 number on that account, dedicated to Orrery
  demo INTEGER NOT NULL DEFAULT 0,              -- 1: a showcase page; bookings are shown but never saved or charged
  mail_url TEXT,                                -- where booking emails go out: the Orrery plugin's endpoint on its WordPress site, or smtp://host:port; empty: not sent, page offline
  mail_secret TEXT,                             -- sealed: the plugin's shared secret, or the mailbox login as JSON
  mail_from TEXT,                               -- the address it sends as (organizer on calendar invites)
  button TEXT,                                  -- JSON: the floating Book button's label, colour, shape, size, side and icon
  lead_minutes INTEGER NOT NULL DEFAULT 120,
  window_days INTEGER NOT NULL DEFAULT 60,
  step_minutes INTEGER NOT NULL DEFAULT 15,
  stripe_account TEXT,
  stripe_ready INTEGER NOT NULL DEFAULT 0,
  country TEXT NOT NULL DEFAULT 'US',
  dpa_version TEXT,                             -- data processing agreement the owner accepted
  dpa_accepted_at INTEGER,
  dpa_accepted_by TEXT,
  geo TEXT,                                     -- JSON: base address, service radius in miles, ZIP zones with fees
  maps_key TEXT,                                -- sealed: the business's own Google Maps Platform key, for distances
  stripe_tax INTEGER NOT NULL DEFAULT 0,         -- 1: Stripe Tax on orders (set up on the business's own Stripe account)
  invoice_days INTEGER NOT NULL DEFAULT 0,      -- 0: no invoices; else invoices are due this many days out (for the services and plans allowed)
  order_feed_hash TEXT,                         -- SHA-256 (hex) of the order feed key; the key itself is shown once and never kept
  catalog_hash TEXT,                            -- SHA-256 (hex) of the catalog key (another system puts products by SKU); shown once, never kept
  draft TEXT,                                   -- JSON: unpublished page editor changes, a patch over what's live (src/editor.js)
  draft_rev INTEGER NOT NULL DEFAULT 0,         -- bumped on every draft save, so two people can't overwrite each other
  page_text TEXT,                               -- JSON: booking form text the business rewrote ({ pick: 'What can we do for you?' })
  custom_css TEXT,                              -- the business's own CSS, applied inside the widget only
  look TEXT,                                    -- JSON: { radius: 'soft' | 'round' | 'square', preset }
  invoice_look TEXT,                            -- JSON { template, memo, footer, fields: [{ name, value }] }: how invoices look (stripe.invoiceLook)
  setup_step TEXT,                               -- the setup guide: the step last opened, or done
  categories TEXT,                              -- JSON [{ name, blurb }]: the tabs on the booking page, in order
  heading TEXT NOT NULL DEFAULT 'display',      -- heading style: display (high-contrast serif) | sans | serif
  logo_v INTEGER NOT NULL DEFAULT 0,            -- version of the logo in assets (0: none), for cache busting
  cover_v INTEGER NOT NULL DEFAULT 0,           -- version of the cover photo in assets (0: none)
  sponsorships INTEGER NOT NULL DEFAULT 0,      -- 1: the sponsor page at /s/<slug> is open
  modules TEXT,                                 -- JSON { memberships, orders, sponsorships } on or off (src/modules.js); empty: memberships and orders on
  sponsor_pitch TEXT,                           -- who reads it, on the sponsor page
  marketing TEXT,                               -- JSON { on, address, ask, sync: mailchimp | hubspot, list, error } (src/crm.js)
  marketing_key TEXT,                           -- sealed: the Mailchimp API key or HubSpot private app token
  created_at INTEGER NOT NULL
);

-- Places a business works from. Staff and resources belong to one; each can have its own hours.
CREATE TABLE IF NOT EXISTS locations (
  id TEXT PRIMARY KEY,
  business_id TEXT NOT NULL REFERENCES businesses(id),
  name TEXT NOT NULL,
  address TEXT NOT NULL DEFAULT '',
  hours TEXT,                                   -- JSON { weekday: [opens, closes] }; empty: the business's hours
  tz TEXT,                                      -- IANA time zone; empty: the business's
  sort INTEGER NOT NULL DEFAULT 0
);

-- Everyone and everything that can be booked: people (kind 'person', who sign in) and resources (kind 'resource':
-- a court, a room, a van, a cabin, a fleet of six kayaks). capacity > 1 lets that many be booked at once.
CREATE TABLE IF NOT EXISTS staff (
  id TEXT PRIMARY KEY,
  business_id TEXT NOT NULL REFERENCES businesses(id),
  name TEXT NOT NULL,
  email TEXT,                                   -- people only
  kind TEXT NOT NULL DEFAULT 'person',          -- person | resource
  capacity INTEGER NOT NULL DEFAULT 1,
  location_id TEXT,
  role TEXT NOT NULL DEFAULT 'staff',           -- owner | staff
  phone TEXT,                                   -- E.164; rung for bridged calls, texted about new and cancelled bookings
  photo TEXT,                                   -- small WebP as a data URL, shown on booking pages
  login_at INTEGER,                             -- ms of the last sign-in; older links stop working (single use)
  google_token TEXT,                            -- sealed refresh token
  google_synced_at INTEGER,                     -- last successful two-way sync
  avail TEXT NOT NULL DEFAULT 'hours',          -- hours: business hours, Google busy blocks | calendar: only open time on open_cal
  open_cal TEXT,                                -- id of the "open for bookings" calendar Orrery created in their Google account
  active INTEGER NOT NULL DEFAULT 1,
  UNIQUE (business_id, email)
);

CREATE TABLE IF NOT EXISTS hours (
  business_id TEXT NOT NULL REFERENCES businesses(id),
  weekday INTEGER NOT NULL,                     -- 0 Sunday .. 6 Saturday
  opens INTEGER NOT NULL,                       -- minutes after local midnight
  closes INTEGER NOT NULL,
  PRIMARY KEY (business_id, weekday)
);

CREATE TABLE IF NOT EXISTS services (
  id TEXT PRIMARY KEY,
  business_id TEXT NOT NULL REFERENCES businesses(id),
  name TEXT NOT NULL,
  minutes INTEGER NOT NULL,
  price_cents INTEGER NOT NULL,
  buffer_before INTEGER NOT NULL DEFAULT 0,
  buffer_after INTEGER NOT NULL DEFAULT 0,
  sort INTEGER NOT NULL DEFAULT 0,
  opts TEXT,                                    -- JSON: who or what is booked, length, start times, party size, place, intake fields, nights, holds, waiver (see src/opts.js)
  active INTEGER NOT NULL DEFAULT 1
);

CREATE TABLE IF NOT EXISTS customers (
  id TEXT PRIMARY KEY,
  business_id TEXT NOT NULL REFERENCES businesses(id),
  name TEXT NOT NULL,
  email TEXT NOT NULL,
  stripe_customer TEXT,
  stripe_pm TEXT,
  credit_cents INTEGER NOT NULL DEFAULT 0,
  phone TEXT,                                   -- E.164
  sms_ok INTEGER NOT NULL DEFAULT 0,            -- 1: the client asked for text reminders
  deleted_at INTEGER,                           -- set when the client's details were deleted or expired
  created_at INTEGER,
  seen_at INTEGER,                              -- last time they or staff did something; retention for people who never booked counts from here
  source TEXT,                                  -- how they first reached the business: booking | order | membership | pack | waitlist | quote
  stage TEXT,                                   -- the pipeline, for leads: new | contacted | quoted | won | lost
  marketing INTEGER NOT NULL DEFAULT 0,         -- 1: they ticked the box for news and offers
  marketing_at INTEGER,                         -- when that last changed: proof of consent, and what sync sends next
  synced_at INTEGER,                            -- last sent to the business's Mailchimp or HubSpot; NULL: a change waits to go
  UNIQUE (business_id, email)
);

CREATE TABLE IF NOT EXISTS bookings (
  id TEXT PRIMARY KEY,
  business_id TEXT NOT NULL REFERENCES businesses(id),
  staff_id TEXT NOT NULL REFERENCES staff(id),
  service_id TEXT NOT NULL REFERENCES services(id),
  customer_id TEXT NOT NULL REFERENCES customers(id),
  start_ts INTEGER NOT NULL,
  end_ts INTEGER NOT NULL,
  status TEXT NOT NULL,                         -- held | confirmed | cancelled | completed | no_show
  hold_expires INTEGER,
  manage_token TEXT NOT NULL UNIQUE,
  checkout_session TEXT,
  payment_intent TEXT,
  gcal_event TEXT,
  meet_url TEXT,
  price_cents INTEGER NOT NULL,
  now_cents INTEGER NOT NULL,                   -- charged at booking (after credit)
  credit_used INTEGER NOT NULL DEFAULT 0,
  balance_cents INTEGER NOT NULL,
  rules TEXT NOT NULL,                          -- JSON snapshot of the money rules at booking time
  notified INTEGER NOT NULL DEFAULT 0,          -- bits: 1 day-before reminder, 2 fifteen-minute text, 4 call placed
  ics_seq INTEGER NOT NULL DEFAULT 0,           -- calendar invite SEQUENCE; goes up on every move or cancel
  qty INTEGER NOT NULL DEFAULT 1,               -- party size, people or items
  answers TEXT,                                 -- JSON: intake answers, addresses, waiver signature, guardian consent
  lines TEXT,                                   -- JSON: the price breakdown the client saw
  series_id TEXT,                               -- weekly series: the first booking's id
  also_id TEXT,                                 -- the resource booked alongside the person (a court with a coach)
  pack_id TEXT,                                 -- the class pack this booking used
  member_id TEXT,                               -- the membership that priced or paid for it
  member_visits INTEGER NOT NULL DEFAULT 0,     -- included visits it used
  hold_cents INTEGER NOT NULL DEFAULT 0,        -- damage hold placed on the card before the start
  hold_pi TEXT,
  hold_status TEXT,                             -- held | released | claimed | failed
  created_at INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS bookings_by_time ON bookings (business_id, start_ts);
CREATE INDEX IF NOT EXISTS bookings_by_status ON bookings (status, hold_expires);

-- The double-booking guard: one row per 5-minute unit and seat a booking occupies. A clash fails the insert.
-- Seats run 0 .. capacity - 1, so a fleet of six kayaks takes six bookings at once and no more.
CREATE TABLE IF NOT EXISTS occupancy (
  staff_id TEXT NOT NULL,
  unit INTEGER NOT NULL,                        -- floor(unix seconds / 300)
  seat INTEGER NOT NULL DEFAULT 0,
  booking_id TEXT NOT NULL,
  PRIMARY KEY (staff_id, unit, seat)
);

-- A business's own images (logo, cover photo) as small WebP data URLs, kept out of the businesses row.
-- Every publish from the page editor keeps the page as it went live, to restore later.
CREATE TABLE IF NOT EXISTS page_versions (
  id TEXT PRIMARY KEY,
  business_id TEXT NOT NULL,
  created_at INTEGER NOT NULL,
  by_name TEXT,
  data TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS page_versions_biz ON page_versions(business_id, created_at);

CREATE TABLE IF NOT EXISTS assets (
  business_id TEXT NOT NULL REFERENCES businesses(id),
  kind TEXT NOT NULL,                           -- logo | cover
  data TEXT NOT NULL,
  PRIMARY KEY (business_id, kind)
);

-- Class packs: a number of classes of one service bought up front, used with the code emailed at purchase.
CREATE TABLE IF NOT EXISTS packs (
  id TEXT PRIMARY KEY,
  business_id TEXT NOT NULL REFERENCES businesses(id),
  service_id TEXT NOT NULL,
  customer_id TEXT NOT NULL REFERENCES customers(id),
  code TEXT NOT NULL UNIQUE,
  total INTEGER NOT NULL,
  used INTEGER NOT NULL DEFAULT 0,
  price_cents INTEGER NOT NULL,
  expires_at INTEGER NOT NULL,
  status TEXT NOT NULL,                         -- held | active | cancelled
  checkout_session TEXT,
  payment_intent TEXT,
  created_at INTEGER NOT NULL
);

-- Discount codes for orders: a percent off, an optional number of uses and an optional last day. A use is counted when an
-- order is placed with the code, and given back if the order never reaches payment.
CREATE TABLE IF NOT EXISTS codes (
  id TEXT PRIMARY KEY,
  business_id TEXT NOT NULL REFERENCES businesses(id),
  code TEXT NOT NULL,
  pct INTEGER NOT NULL,                         -- 1 to 100
  max_uses INTEGER,                             -- NULL: no limit
  uses INTEGER NOT NULL DEFAULT 0,
  ends_at INTEGER,                              -- NULL: no last day; else the end of that day in the business's zone
  active INTEGER NOT NULL DEFAULT 1,
  created_at INTEGER NOT NULL,
  UNIQUE (business_id, code)
);

-- Waitlists for full times: the first in line is offered an opening and it is held for them until offer_until.
CREATE TABLE IF NOT EXISTS waitlist (
  id TEXT PRIMARY KEY,
  business_id TEXT NOT NULL REFERENCES businesses(id),
  service_id TEXT NOT NULL,
  start_ts INTEGER NOT NULL,
  name TEXT NOT NULL,
  email TEXT NOT NULL,
  qty INTEGER NOT NULL DEFAULT 1,
  token TEXT NOT NULL UNIQUE,
  status TEXT NOT NULL DEFAULT 'waiting',       -- waiting | offered | booked | expired | left
  staff_id TEXT,                                -- whose seat is held while offered
  offer_until INTEGER,
  created_at INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS waitlist_by_time ON waitlist (service_id, start_ts, status);

-- Time something can't be booked: a court resurfaced, a rain-out, a holiday. staff_id NULL closes everything.
CREATE TABLE IF NOT EXISTS closures (
  id TEXT PRIMARY KEY,
  business_id TEXT NOT NULL REFERENCES businesses(id),
  staff_id TEXT,
  from_ts INTEGER NOT NULL,
  to_ts INTEGER NOT NULL,
  reason TEXT NOT NULL DEFAULT ''
);
CREATE INDEX IF NOT EXISTS closures_by_business ON closures (business_id, to_ts);
CREATE INDEX IF NOT EXISTS occupancy_by_booking ON occupancy (booking_id);

CREATE TABLE IF NOT EXISTS payments (
  id TEXT PRIMARY KEY,
  booking_id TEXT NOT NULL REFERENCES bookings(id),
  kind TEXT NOT NULL,                           -- now | balance | refund | hold
  amount_cents INTEGER NOT NULL,
  status TEXT NOT NULL,                         -- pending | paid | failed | refunded | skipped
  due_ts INTEGER,
  stripe_id TEXT,
  attempts INTEGER NOT NULL DEFAULT 0,
  last_error TEXT,
  created_at INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS payments_due ON payments (status, kind, due_ts);

CREATE TABLE IF NOT EXISTS reviews (
  id TEXT PRIMARY KEY,
  business_id TEXT NOT NULL REFERENCES businesses(id),
  booking_id TEXT,
  staff_id TEXT,                                -- whose problem it is, when it's one person's (google_failed)
  kind TEXT NOT NULL,                           -- google_deleted | google_moved | balance_failed | sync_error | call_failed | mail_failed | google_failed | sponsor (booking_id: the campaign)
  message TEXT NOT NULL,
  created_at INTEGER NOT NULL,
  resolved_at INTEGER
);
CREATE INDEX IF NOT EXISTS reviews_open ON reviews (business_id, resolved_at);

-- Accountability record of exports, deletions, expiries and closures. subject is a SHA-256 of the email, never the email.
CREATE TABLE IF NOT EXISTS privacy_log (
  id TEXT PRIMARY KEY,
  business_id TEXT NOT NULL,
  kind TEXT NOT NULL,                           -- export | delete | expire | business_export | close
  subject TEXT,
  actor TEXT NOT NULL,                          -- client | staff:<id> | retention
  created_at INTEGER NOT NULL
);

-- Anonymous booking-page steps per business per day: no cookies, no identifiers, just counts.
CREATE TABLE IF NOT EXISTS funnel (
  business_id TEXT NOT NULL REFERENCES businesses(id),
  day TEXT NOT NULL,                            -- YYYY-MM-DD in UTC
  step TEXT NOT NULL,                           -- view | time | details | booked
  n INTEGER NOT NULL DEFAULT 0,
  PRIMARY KEY (business_id, day, step)
);

-- Memberships: plans a business sells (monthly or yearly through Stripe) or gives (added by hand in the app).
CREATE TABLE IF NOT EXISTS plans (
  id TEXT PRIMARY KEY,
  business_id TEXT NOT NULL REFERENCES businesses(id),
  name TEXT NOT NULL,
  blurb TEXT,
  price_cents INTEGER NOT NULL DEFAULT 0,
  interval TEXT NOT NULL DEFAULT 'month',       -- month | year | none (only added by the business)
  perks TEXT,                                   -- JSON { pct, visits (-1 unlimited), visitServices, aheadDays }
  active INTEGER NOT NULL DEFAULT 1,
  sort INTEGER NOT NULL DEFAULT 0,
  created_at INTEGER NOT NULL
);

-- A client's membership. The code (in their welcome email) and their email together unlock it on any booking form;
-- the token opens their member page (history, visits left, billing).
CREATE TABLE IF NOT EXISTS members (
  id TEXT PRIMARY KEY,
  business_id TEXT NOT NULL REFERENCES businesses(id),
  plan_id TEXT NOT NULL REFERENCES plans(id),
  customer_id TEXT NOT NULL REFERENCES customers(id),
  code TEXT NOT NULL UNIQUE,
  token TEXT NOT NULL UNIQUE,
  status TEXT NOT NULL DEFAULT 'pending',       -- pending (at Checkout) | active | past_due | cancelled
  source TEXT NOT NULL DEFAULT 'stripe',        -- stripe | manual
  checkout_session TEXT,
  invoice_id TEXT,                              -- joined by invoice: the first invoice; the membership starts when it's paid
  invoice_url TEXT,
  invoice_due INTEGER,
  stripe_sub TEXT,
  stripe_customer TEXT,
  renews_at INTEGER,                            -- next charge
  ends_at INTEGER,                              -- when access ends: cancelled at period end, or a hand-set end date
  checked_at INTEGER,                           -- last read from Stripe
  created_at INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS members_by_customer ON members(customer_id);
CREATE INDEX IF NOT EXISTS bookings_by_member ON bookings(member_id, start_ts);

-- Orders: services bought with no calendar (tests, prints, cakes). Paid at Checkout, then moved along by staff to results.
CREATE TABLE IF NOT EXISTS orders (
  id TEXT PRIMARY KEY,
  business_id TEXT NOT NULL REFERENCES businesses(id),
  service_id TEXT NOT NULL,
  customer_id TEXT NOT NULL REFERENCES customers(id),
  member_id TEXT,
  member_visits INTEGER NOT NULL DEFAULT 0,     -- included visits it used
  number TEXT NOT NULL UNIQUE,                  -- what's written on the sample and said on the phone
  qty INTEGER NOT NULL DEFAULT 1,
  answers TEXT,                                 -- JSON, like bookings
  lines TEXT,                                   -- JSON price lines
  price_cents INTEGER NOT NULL DEFAULT 0,
  tax_cents INTEGER NOT NULL DEFAULT 0,
  status TEXT NOT NULL,                         -- held | ordered | received | in_progress | ready | closed | cancelled
  checkout_session TEXT,
  payment_intent TEXT,
  invoice_id TEXT,                              -- paid by invoice: the Stripe invoice on the business's account
  invoice_url TEXT,                             -- Stripe's page where the client pays it
  invoice_due INTEGER,                          -- when it's due
  invoice_paid INTEGER,                         -- when it was paid (empty: open)
  invoice_checked INTEGER,                      -- last time the cron asked Stripe
  token TEXT NOT NULL UNIQUE,                   -- the client's private order page
  share_token TEXT UNIQUE,                      -- a public results link the client turned on
  updated_at INTEGER NOT NULL,
  created_at INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS orders_by_business ON orders(business_id, status, created_at);
CREATE INDEX IF NOT EXISTS orders_by_customer ON orders(customer_id);
CREATE INDEX IF NOT EXISTS orders_feed ON orders(business_id, updated_at, id);   -- the order feed's cursor

-- Result files on an order, kept in R2 (FILES) under key.
CREATE TABLE IF NOT EXISTS order_files (
  id TEXT PRIMARY KEY,
  order_id TEXT NOT NULL REFERENCES orders(id),
  name TEXT NOT NULL,
  type TEXT NOT NULL,
  size INTEGER NOT NULL,
  key TEXT NOT NULL,
  created_at INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS order_files_by_order ON order_files(order_id);

-- Sponsorships (0.13): see migrations/0015-sponsorships.sql.
CREATE TABLE IF NOT EXISTS sponsors (
  id TEXT PRIMARY KEY,
  business_id TEXT NOT NULL REFERENCES businesses(id),
  email TEXT NOT NULL,
  company TEXT NOT NULL DEFAULT '',
  stripe_customer TEXT,                         -- on the publisher's Stripe account, made for invoices
  login_at INTEGER,                             -- ms of the last emailed-link sign-in; older links stop working
  created_at INTEGER NOT NULL,
  UNIQUE (business_id, email)
);

CREATE TABLE IF NOT EXISTS passkeys (
  id TEXT PRIMARY KEY,                          -- the credential id, base64url
  sponsor_id TEXT NOT NULL REFERENCES sponsors(id),
  public_key TEXT NOT NULL,                     -- SPKI, base64url
  alg INTEGER NOT NULL,                         -- COSE: -7 ES256, -8 EdDSA, -257 RS256
  sign_count INTEGER NOT NULL DEFAULT 0,
  label TEXT NOT NULL DEFAULT '',
  created_at INTEGER NOT NULL,
  used_at INTEGER
);
CREATE INDEX IF NOT EXISTS passkeys_by_sponsor ON passkeys(sponsor_id);

-- Challenges and sign-in links already used, so none works twice. Kept until they would have expired anyway.
CREATE TABLE IF NOT EXISTS nonces (
  nonce TEXT PRIMARY KEY,
  exp INTEGER NOT NULL
);

CREATE TABLE IF NOT EXISTS campaigns (
  id TEXT PRIMARY KEY,
  business_id TEXT NOT NULL REFERENCES businesses(id),
  sponsor_id TEXT NOT NULL REFERENCES sponsors(id),
  type TEXT NOT NULL,                           -- primary | footer | section (src/sponsor-rates.js)
  category TEXT,                                -- the section a section sponsor presents
  start_date TEXT NOT NULL,                     -- YYYY-MM-DD, the publisher's time zone, inclusive
  end_date TEXT NOT NULL,
  days INTEGER NOT NULL,                        -- issues
  title TEXT NOT NULL,
  body TEXT NOT NULL DEFAULT '',
  link_text TEXT NOT NULL DEFAULT '',
  line TEXT NOT NULL DEFAULT '',
  url TEXT NOT NULL,
  unit_cents INTEGER NOT NULL,
  subtotal_cents INTEGER NOT NULL,
  discount_pct INTEGER NOT NULL DEFAULT 0,
  price_cents INTEGER NOT NULL,
  pay TEXT NOT NULL DEFAULT 'card',             -- card | invoice
  status TEXT NOT NULL,                         -- held | invoiced | paid | approved | rejected | cancelled | expired
  checkout_session TEXT,
  payment_intent TEXT,
  invoice_id TEXT,
  invoice_url TEXT,
  due_at INTEGER,                               -- when an unpaid invoice lets its dates go
  invoice_checked INTEGER,                      -- last time the job asked Stripe (hourly)
  note TEXT,                                    -- the publisher's reason, when rejected
  paid_at INTEGER,
  reviewed_at INTEGER,
  created_at INTEGER NOT NULL,
  updated_at INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS campaigns_by_business ON campaigns(business_id, status, start_date);
CREATE INDEX IF NOT EXISTS campaigns_by_sponsor ON campaigns(sponsor_id);

-- One row per placement per issue. The primary key is what stops two sponsors buying the same slot on the same day:
-- a campaign's rows go in one batch, and a clash fails the whole batch.
CREATE TABLE IF NOT EXISTS campaign_days (
  business_id TEXT NOT NULL,
  slot TEXT NOT NULL,                           -- primary | footer | section:<category>
  date TEXT NOT NULL,
  campaign_id TEXT NOT NULL,
  PRIMARY KEY (business_id, slot, date)
);

-- Clients (src/crm.js): what happened with each client outside bookings, and marketing email sent to a list.
CREATE TABLE IF NOT EXISTS crm_events (
  id TEXT PRIMARY KEY,
  business_id TEXT NOT NULL REFERENCES businesses(id),
  customer_id TEXT NOT NULL REFERENCES customers(id),
  kind TEXT NOT NULL,                           -- quote | email | stage | subscribed | unsubscribed | blast
  body TEXT,                                    -- JSON: what happened (the quote request, the email sent, the new stage)
  staff_id TEXT,                                -- who did it, when it was staff
  at INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS crm_events_by_customer ON crm_events(customer_id, at);
CREATE TABLE IF NOT EXISTS blasts (
  id TEXT PRIMARY KEY,
  business_id TEXT NOT NULL REFERENCES businesses(id),
  subject TEXT NOT NULL,
  body TEXT NOT NULL,
  audience TEXT NOT NULL,                       -- the Clients list filter it went to, in words
  total INTEGER NOT NULL DEFAULT 0,
  sent INTEGER NOT NULL DEFAULT 0,
  failed INTEGER NOT NULL DEFAULT 0,
  status TEXT NOT NULL DEFAULT 'sending',       -- sending | done | stopped
  staff_id TEXT,
  created_at INTEGER NOT NULL,
  done_at INTEGER
);
CREATE TABLE IF NOT EXISTS blast_to (
  blast_id TEXT NOT NULL REFERENCES blasts(id),
  customer_id TEXT NOT NULL REFERENCES customers(id),
  status TEXT NOT NULL DEFAULT 'pending',       -- pending | sent | failed | skipped (unsubscribed before their turn)
  sent_at INTEGER,
  PRIMARY KEY (blast_id, customer_id)
);
CREATE INDEX IF NOT EXISTS blast_to_pending ON blast_to(status, blast_id);
