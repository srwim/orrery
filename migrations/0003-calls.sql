-- Orrery 0.3: phone sessions, text reminders and calendar invites. Run once on a database created before 0.3:
--   npx wrangler d1 execute orrery --remote --file=migrations/0003-calls.sql
ALTER TABLE businesses ADD COLUMN call_mode TEXT NOT NULL DEFAULT 'off';
ALTER TABLE businesses ADD COLUMN twilio_sid TEXT;
ALTER TABLE businesses ADD COLUMN twilio_token TEXT;
ALTER TABLE businesses ADD COLUMN twilio_from TEXT;
ALTER TABLE staff ADD COLUMN phone TEXT;
ALTER TABLE customers ADD COLUMN phone TEXT;
ALTER TABLE customers ADD COLUMN sms_ok INTEGER NOT NULL DEFAULT 0;
ALTER TABLE bookings ADD COLUMN notified INTEGER NOT NULL DEFAULT 0;
ALTER TABLE bookings ADD COLUMN ics_seq INTEGER NOT NULL DEFAULT 0;
