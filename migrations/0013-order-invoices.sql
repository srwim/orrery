-- Orrery 0.12: orders paid by invoice (plans with "Pay orders by invoice").
-- Run once on a database created before 0.12:
--   npx wrangler d1 execute orrery --remote --file=migrations/0013-order-invoices.sql
ALTER TABLE orders ADD COLUMN invoice_id TEXT;
ALTER TABLE orders ADD COLUMN invoice_url TEXT;
ALTER TABLE orders ADD COLUMN invoice_due INTEGER;
ALTER TABLE orders ADD COLUMN invoice_paid INTEGER;
ALTER TABLE orders ADD COLUMN invoice_checked INTEGER;
