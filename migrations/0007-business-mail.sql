-- Orrery 0.4.3: each business can send its emails from its own WordPress site. Run once on a database created before 0.4.3:
--   npx wrangler d1 execute orrery --remote --file=migrations/0007-business-mail.sql
ALTER TABLE businesses ADD COLUMN mail_url TEXT;
ALTER TABLE businesses ADD COLUMN mail_secret TEXT;
ALTER TABLE businesses ADD COLUMN mail_from TEXT;
