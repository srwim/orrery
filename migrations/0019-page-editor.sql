-- Orrery 0.15: the page editor. A page's unpublished changes live in businesses.draft (a patch over what's live, so
-- edits made elsewhere are never overwritten by a stale draft); draft_rev guards against two people saving at once.
-- Text the business rewrote on its booking form, its own CSS (kept inside the widget) and its look (corners) are new
-- columns. Every publish keeps a copy of the page in page_versions, to restore later.
-- Run once on a database created before 0.15 (after 0018):
--   npx wrangler d1 execute orrery --remote --file=migrations/0019-page-editor.sql
ALTER TABLE businesses ADD COLUMN draft TEXT;
ALTER TABLE businesses ADD COLUMN draft_rev INTEGER NOT NULL DEFAULT 0;
ALTER TABLE businesses ADD COLUMN page_text TEXT;
ALTER TABLE businesses ADD COLUMN custom_css TEXT;
ALTER TABLE businesses ADD COLUMN look TEXT;
CREATE TABLE IF NOT EXISTS page_versions (
  id TEXT PRIMARY KEY,
  business_id TEXT NOT NULL,
  created_at INTEGER NOT NULL,
  by_name TEXT,
  data TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS page_versions_biz ON page_versions(business_id, created_at);
