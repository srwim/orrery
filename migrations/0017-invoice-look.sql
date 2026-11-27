-- Orrery 0.13: how a page's invoices look (Setup, Invoices): a Stripe invoice template, memo, footer and custom fields, as JSON.
-- Run once on a database created before this (after 0016):
--   npx wrangler d1 execute orrery --remote --file=migrations/0017-invoice-look.sql
ALTER TABLE businesses ADD COLUMN invoice_look TEXT;
