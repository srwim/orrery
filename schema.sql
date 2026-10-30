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
  created_at INTEGER NOT NULL
);

CREATE TABLE IF NOT EXISTS staff (
  id TEXT PRIMARY KEY,
  business_id TEXT NOT NULL REFERENCES businesses(id),
  name TEXT NOT NULL,
  email TEXT NOT NULL,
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
  created_at INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS bookings_by_time ON bookings (business_id, start_ts);
CREATE INDEX IF NOT EXISTS bookings_by_status ON bookings (status, hold_expires);

-- The double-booking guard: one row per 5-minute unit a booking occupies. A clash fails the insert.
CREATE TABLE IF NOT EXISTS occupancy (
  staff_id TEXT NOT NULL,
  unit INTEGER NOT NULL,                        -- floor(unix seconds / 300)
  booking_id TEXT NOT NULL,
  PRIMARY KEY (staff_id, unit)
);
CREATE INDEX IF NOT EXISTS occupancy_by_booking ON occupancy (booking_id);

CREATE TABLE IF NOT EXISTS payments (
  id TEXT PRIMARY KEY,
  booking_id TEXT NOT NULL REFERENCES bookings(id),
  kind TEXT NOT NULL,                           -- now | balance | refund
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
  kind TEXT NOT NULL,                           -- google_deleted | google_moved | balance_failed | sync_error | call_failed | mail_failed | google_failed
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
