-- Orrery 0.13: modules. Which parts of Orrery a page uses (memberships, orders, sponsorships), as JSON; empty means a
-- page from before modules, which keeps memberships and orders on. Invoices are on when invoice_days is set.
-- Run once on a database created before 0.13 (after 0015):
--   npx wrangler d1 execute orrery --remote --file=migrations/0016-modules.sql
ALTER TABLE businesses ADD COLUMN modules TEXT;
