-- Orrery 0.5: staff can set their own open time in Google Calendar. Run once on a database created before 0.5:
--   npx wrangler d1 execute orrery --remote --file=migrations/0008-open-time.sql
ALTER TABLE staff ADD COLUMN avail TEXT NOT NULL DEFAULT 'hours';
ALTER TABLE staff ADD COLUMN open_cal TEXT;
ALTER TABLE reviews ADD COLUMN staff_id TEXT;
