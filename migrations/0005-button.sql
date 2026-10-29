-- Orrery 0.4.1: settings for the floating Book button. Run once on a database created before 0.4.1:
--   npx wrangler d1 execute orrery --remote --file=migrations/0005-button.sql
ALTER TABLE businesses ADD COLUMN button TEXT;
