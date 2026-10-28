-- Orrery 0.2 privacy update. Run once on a database created from the 0.1 schema:
-- npx wrangler d1 execute orrery --remote --file=migrations/0002-privacy.sql
-- (A database created from the current schema.sql already has these.)
ALTER TABLE businesses ADD COLUMN dpa_version TEXT;
ALTER TABLE businesses ADD COLUMN dpa_accepted_at INTEGER;
ALTER TABLE businesses ADD COLUMN dpa_accepted_by TEXT;
ALTER TABLE customers ADD COLUMN deleted_at INTEGER;
CREATE TABLE IF NOT EXISTS privacy_log (
  id TEXT PRIMARY KEY,
  business_id TEXT NOT NULL,
  kind TEXT NOT NULL,
  subject TEXT,
  actor TEXT NOT NULL,
  created_at INTEGER NOT NULL
);
