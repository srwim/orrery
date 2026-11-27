-- Orrery 0.12.1: invoices are switched on per business, with days to pay; memberships can be joined by invoice.
-- Run once on a database created before 0.12.1:
--   npx wrangler d1 execute orrery --remote --file=migrations/0014-invoice-settings.sql
ALTER TABLE businesses ADD COLUMN invoice_days INTEGER NOT NULL DEFAULT 0;
ALTER TABLE members ADD COLUMN invoice_id TEXT;
ALTER TABLE members ADD COLUMN invoice_url TEXT;
ALTER TABLE members ADD COLUMN invoice_due INTEGER;
