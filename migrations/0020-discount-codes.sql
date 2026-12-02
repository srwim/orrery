-- Orrery 0.16: discount codes for orders (Setup, Business and money).
-- Run once on a database created before 0.16 (after 0019):
--   npx wrangler d1 execute orrery --remote --file=migrations/0020-discount-codes.sql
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
