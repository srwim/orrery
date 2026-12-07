-- Orrery 0.17: the catalog API (Setup, Connections, Catalog).
-- Run once on a database created before 0.17 (after 0020):
--   npx wrangler d1 execute orrery --remote --file=migrations/0021-catalog-key.sql
-- The SHA-256 (hex) of the page's catalog key, which lets another system put its products on the page by SKU. The key
-- itself is shown once and never kept.
ALTER TABLE businesses ADD COLUMN catalog_hash TEXT;
