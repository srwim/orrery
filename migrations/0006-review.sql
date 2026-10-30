-- Orrery 0.4.2: single-use sign-in links. Run once on a database created before 0.4.2:
--   npx wrangler d1 execute orrery --remote --file=migrations/0006-review.sql
ALTER TABLE staff ADD COLUMN login_at INTEGER;
