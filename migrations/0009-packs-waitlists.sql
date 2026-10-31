-- Orrery 0.7: a person and a resource together, time zones per location, class packs, waitlists, price tiers,
-- services led by someone, phone or video per service, booking page tabs and the business's own branding.
-- Run once on a database created before 0.7 (after 0008):
--   npx wrangler d1 execute orrery --remote --file=migrations/0009-packs-waitlists.sql
ALTER TABLE locations ADD COLUMN tz TEXT;
ALTER TABLE bookings ADD COLUMN also_id TEXT;
ALTER TABLE bookings ADD COLUMN pack_id TEXT;
ALTER TABLE businesses ADD COLUMN categories TEXT;
ALTER TABLE businesses ADD COLUMN heading TEXT NOT NULL DEFAULT 'display';
ALTER TABLE businesses ADD COLUMN logo_v INTEGER NOT NULL DEFAULT 0;
ALTER TABLE businesses ADD COLUMN cover_v INTEGER NOT NULL DEFAULT 0;
CREATE TABLE IF NOT EXISTS assets (business_id TEXT NOT NULL REFERENCES businesses(id), kind TEXT NOT NULL, data TEXT NOT NULL, PRIMARY KEY (business_id, kind));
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

