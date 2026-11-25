-- Orrery 0.13: sponsorships. A publisher (a newsletter such as NEXUS) sells placements by the issue; sponsors sign
-- in with an emailed link or a passkey, write their copy, pick dates and pay; the publisher approves before it runs.
-- Run once on a database created before 0.13 (after 0014):
--   npx wrangler d1 execute orrery --remote --file=migrations/0015-sponsorships.sql
ALTER TABLE businesses ADD COLUMN sponsorships INTEGER NOT NULL DEFAULT 0;  -- 1: the sponsor page at /s/<slug> is open
ALTER TABLE businesses ADD COLUMN sponsor_pitch TEXT;                       -- who reads it, on the sponsor page

CREATE TABLE IF NOT EXISTS sponsors (
  id TEXT PRIMARY KEY,
  business_id TEXT NOT NULL REFERENCES businesses(id),
  email TEXT NOT NULL,
  company TEXT NOT NULL DEFAULT '',
  stripe_customer TEXT,                         -- on the publisher's Stripe account, made for invoices
  login_at INTEGER,                             -- ms of the last emailed-link sign-in; older links stop working
  created_at INTEGER NOT NULL,
  UNIQUE (business_id, email)
);

CREATE TABLE IF NOT EXISTS passkeys (
  id TEXT PRIMARY KEY,                          -- the credential id, base64url
  sponsor_id TEXT NOT NULL REFERENCES sponsors(id),
  public_key TEXT NOT NULL,                     -- SPKI, base64url
  alg INTEGER NOT NULL,                         -- COSE: -7 ES256, -8 EdDSA, -257 RS256
  sign_count INTEGER NOT NULL DEFAULT 0,
  label TEXT NOT NULL DEFAULT '',
  created_at INTEGER NOT NULL,
  used_at INTEGER
);
CREATE INDEX IF NOT EXISTS passkeys_by_sponsor ON passkeys(sponsor_id);

-- Challenges and sign-in links already used, so none works twice. Kept until they would have expired anyway.
CREATE TABLE IF NOT EXISTS nonces (
  nonce TEXT PRIMARY KEY,
  exp INTEGER NOT NULL
);

CREATE TABLE IF NOT EXISTS campaigns (
  id TEXT PRIMARY KEY,
  business_id TEXT NOT NULL REFERENCES businesses(id),
  sponsor_id TEXT NOT NULL REFERENCES sponsors(id),
  type TEXT NOT NULL,                           -- primary | footer | section (src/sponsor-rates.js)
  category TEXT,                                -- the section a section sponsor presents
  start_date TEXT NOT NULL,                     -- YYYY-MM-DD, the publisher's time zone, inclusive
  end_date TEXT NOT NULL,
  days INTEGER NOT NULL,                        -- issues
  title TEXT NOT NULL,
  body TEXT NOT NULL DEFAULT '',
  link_text TEXT NOT NULL DEFAULT '',
  line TEXT NOT NULL DEFAULT '',
  url TEXT NOT NULL,
  unit_cents INTEGER NOT NULL,
  subtotal_cents INTEGER NOT NULL,
  discount_pct INTEGER NOT NULL DEFAULT 0,
  price_cents INTEGER NOT NULL,
  pay TEXT NOT NULL DEFAULT 'card',             -- card | invoice
  status TEXT NOT NULL,                         -- held | invoiced | paid | approved | rejected | cancelled | expired
  checkout_session TEXT,
  payment_intent TEXT,
  invoice_id TEXT,
  invoice_url TEXT,
  due_at INTEGER,                               -- when an unpaid invoice lets its dates go
  invoice_checked INTEGER,                      -- last time the job asked Stripe (hourly)
  note TEXT,                                    -- the publisher's reason, when rejected
  paid_at INTEGER,
  reviewed_at INTEGER,
  created_at INTEGER NOT NULL,
  updated_at INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS campaigns_by_business ON campaigns(business_id, status, start_date);
CREATE INDEX IF NOT EXISTS campaigns_by_sponsor ON campaigns(sponsor_id);

-- One row per placement per issue. The primary key is what stops two sponsors buying the same slot on the same day:
-- a campaign's rows go in one batch, and a clash fails the whole batch.
CREATE TABLE IF NOT EXISTS campaign_days (
  business_id TEXT NOT NULL,
  slot TEXT NOT NULL,                           -- primary | footer | section:<category>
  date TEXT NOT NULL,
  campaign_id TEXT NOT NULL,
  PRIMARY KEY (business_id, slot, date)
);
