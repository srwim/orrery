-- Orrery 0.4: staff photos, showcase pages and anonymous step counts. Run once on a database created before 0.4:
--   npx wrangler d1 execute orrery --remote --file=migrations/0004-polish.sql
ALTER TABLE businesses ADD COLUMN demo INTEGER NOT NULL DEFAULT 0;
ALTER TABLE staff ADD COLUMN photo TEXT;
CREATE TABLE IF NOT EXISTS funnel (
  business_id TEXT NOT NULL REFERENCES businesses(id),
  day TEXT NOT NULL,
  step TEXT NOT NULL,
  n INTEGER NOT NULL DEFAULT 0,
  PRIMARY KEY (business_id, day, step)
);
