-- Orrery 0.18: Clients (the CRM): leads, the quote pipeline, one-to-one and marketing email, Mailchimp and HubSpot.
-- Run once on a database created before 0.18 (after 0021):
--   npx wrangler d1 execute orrery --remote --file=migrations/0022-crm.sql
ALTER TABLE customers ADD COLUMN created_at INTEGER;
ALTER TABLE customers ADD COLUMN seen_at INTEGER;      -- last time they or staff did something; retention for people who never booked counts from here
ALTER TABLE customers ADD COLUMN source TEXT;          -- how they first reached the business: booking | order | membership | pack | waitlist | quote
ALTER TABLE customers ADD COLUMN stage TEXT;           -- the pipeline, for leads: new | contacted | quoted | won | lost
ALTER TABLE customers ADD COLUMN marketing INTEGER NOT NULL DEFAULT 0;  -- 1: they ticked the box for news and offers
ALTER TABLE customers ADD COLUMN marketing_at INTEGER; -- when that last changed: proof of consent, and what sync sends next
ALTER TABLE customers ADD COLUMN synced_at INTEGER;    -- last sent to the business's Mailchimp or HubSpot; NULL: a change waits to go
ALTER TABLE businesses ADD COLUMN marketing TEXT;      -- JSON { on, address, ask, sync: mailchimp | hubspot, list, error }
ALTER TABLE businesses ADD COLUMN marketing_key TEXT;  -- sealed: the Mailchimp API key or HubSpot private app token
CREATE TABLE IF NOT EXISTS crm_events (
  id TEXT PRIMARY KEY,
  business_id TEXT NOT NULL REFERENCES businesses(id),
  customer_id TEXT NOT NULL REFERENCES customers(id),
  kind TEXT NOT NULL,                           -- quote | email | stage | subscribed | unsubscribed | blast
  body TEXT,                                    -- JSON: what happened (the quote request, the email sent, the new stage)
  staff_id TEXT,                                -- who did it, when it was staff
  at INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS crm_events_by_customer ON crm_events(customer_id, at);
CREATE TABLE IF NOT EXISTS blasts (
  id TEXT PRIMARY KEY,
  business_id TEXT NOT NULL REFERENCES businesses(id),
  subject TEXT NOT NULL,
  body TEXT NOT NULL,
  audience TEXT NOT NULL,                       -- the Clients list filter it went to, in words
  total INTEGER NOT NULL DEFAULT 0,
  sent INTEGER NOT NULL DEFAULT 0,
  failed INTEGER NOT NULL DEFAULT 0,
  status TEXT NOT NULL DEFAULT 'sending',       -- sending | done | stopped
  staff_id TEXT,
  created_at INTEGER NOT NULL,
  done_at INTEGER
);
CREATE TABLE IF NOT EXISTS blast_to (
  blast_id TEXT NOT NULL REFERENCES blasts(id),
  customer_id TEXT NOT NULL REFERENCES customers(id),
  status TEXT NOT NULL DEFAULT 'pending',       -- pending | sent | failed | skipped (unsubscribed before their turn)
  sent_at INTEGER,
  PRIMARY KEY (blast_id, customer_id)
);
CREATE INDEX IF NOT EXISTS blast_to_pending ON blast_to(status, blast_id);
