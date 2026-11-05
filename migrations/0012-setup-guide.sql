-- Orrery 0.10: the setup guide remembers where the owner left off.
-- Run once on a database created before 0.10 (after 0011):
--   npx wrangler d1 execute orrery --remote --file=migrations/0012-setup-guide.sql
-- Businesses already set up are marked done, so the guide opens for new sign-ups only.
ALTER TABLE businesses ADD COLUMN setup_step TEXT;
UPDATE businesses SET setup_step = 'done';
