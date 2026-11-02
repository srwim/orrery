-- Orrery 0.8: memberships (plans, members, member pricing, member-only services, included visits, booking further ahead).
-- Run once on a database created before 0.8 (after 0009):
--   npx wrangler d1 execute orrery --remote --file=migrations/0010-memberships.sql
ALTER TABLE bookings ADD COLUMN member_id TEXT;
ALTER TABLE bookings ADD COLUMN member_visits INTEGER NOT NULL DEFAULT 0;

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
  stripe_sub TEXT,
  stripe_customer TEXT,
  renews_at INTEGER,                            -- next charge
  ends_at INTEGER,                              -- when access ends: cancelled at period end, or a hand-set end date
  checked_at INTEGER,                           -- last read from Stripe
  created_at INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS members_by_customer ON members(customer_id);
CREATE INDEX IF NOT EXISTS bookings_by_member ON bookings(member_id, start_ts);
