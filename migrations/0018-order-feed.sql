-- Orrery 0.14: the order feed. A per-business key (only its SHA-256 hash is kept) lets another system, such as a course
-- platform, read orders for services with a SKU: GET /v1/<slug>/orders?since=<cursor>. The index serves its cursor.
-- Run once on a database created before 0.14 (after 0017):
--   npx wrangler d1 execute orrery --remote --file=migrations/0018-order-feed.sql
ALTER TABLE businesses ADD COLUMN order_feed_hash TEXT;
CREATE INDEX IF NOT EXISTS orders_feed ON orders(business_id, updated_at, id);
