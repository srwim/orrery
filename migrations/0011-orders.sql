-- Orrery 0.9: orders with no calendar, result files, sample labels, share links, Stripe Tax on orders.
-- Run once on a database created before 0.9 (after 0010):
--   npx wrangler d1 execute orrery --remote --file=migrations/0011-orders.sql
ALTER TABLE businesses ADD COLUMN stripe_tax INTEGER NOT NULL DEFAULT 0;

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
  token TEXT NOT NULL UNIQUE,                   -- the client's private order page
  share_token TEXT UNIQUE,                      -- a public results link the client turned on
  updated_at INTEGER NOT NULL,
  created_at INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS orders_by_business ON orders(business_id, status, created_at);
CREATE INDEX IF NOT EXISTS orders_by_customer ON orders(customer_id);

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
