-- Orrery 0.5: open time from Google, resources and capacity, locations, places and delivery, nights, holds, waivers,
-- weekly series and closures. Run once on a database created before 0.5:
--   npx wrangler d1 execute orrery --remote --file=migrations/0008-open-time.sql
PRAGMA defer_foreign_keys = true;

CREATE TABLE staff_new (
  id TEXT PRIMARY KEY, business_id TEXT NOT NULL REFERENCES businesses(id), name TEXT NOT NULL, email TEXT,
  kind TEXT NOT NULL DEFAULT 'person', capacity INTEGER NOT NULL DEFAULT 1, location_id TEXT,
  role TEXT NOT NULL DEFAULT 'staff', phone TEXT, photo TEXT, login_at INTEGER, google_token TEXT, google_synced_at INTEGER,
  avail TEXT NOT NULL DEFAULT 'hours', open_cal TEXT, active INTEGER NOT NULL DEFAULT 1, UNIQUE (business_id, email)
);
INSERT INTO staff_new (id, business_id, name, email, role, phone, photo, login_at, google_token, google_synced_at, active)
  SELECT id, business_id, name, email, role, phone, photo, login_at, google_token, google_synced_at, active FROM staff;
DROP TABLE staff;
ALTER TABLE staff_new RENAME TO staff;

CREATE TABLE occupancy_new (staff_id TEXT NOT NULL, unit INTEGER NOT NULL, seat INTEGER NOT NULL DEFAULT 0, booking_id TEXT NOT NULL, PRIMARY KEY (staff_id, unit, seat));
INSERT INTO occupancy_new (staff_id, unit, booking_id) SELECT staff_id, unit, booking_id FROM occupancy;
DROP TABLE occupancy;
ALTER TABLE occupancy_new RENAME TO occupancy;
CREATE INDEX IF NOT EXISTS occupancy_by_booking ON occupancy (booking_id);

CREATE TABLE IF NOT EXISTS locations (id TEXT PRIMARY KEY, business_id TEXT NOT NULL REFERENCES businesses(id), name TEXT NOT NULL, address TEXT NOT NULL DEFAULT '', hours TEXT, sort INTEGER NOT NULL DEFAULT 0);
CREATE TABLE IF NOT EXISTS closures (id TEXT PRIMARY KEY, business_id TEXT NOT NULL REFERENCES businesses(id), staff_id TEXT, from_ts INTEGER NOT NULL, to_ts INTEGER NOT NULL, reason TEXT NOT NULL DEFAULT '');
CREATE INDEX IF NOT EXISTS closures_by_business ON closures (business_id, to_ts);

ALTER TABLE businesses ADD COLUMN geo TEXT;
ALTER TABLE businesses ADD COLUMN maps_key TEXT;
ALTER TABLE services ADD COLUMN opts TEXT;
ALTER TABLE bookings ADD COLUMN qty INTEGER NOT NULL DEFAULT 1;
ALTER TABLE bookings ADD COLUMN answers TEXT;
ALTER TABLE bookings ADD COLUMN lines TEXT;
ALTER TABLE bookings ADD COLUMN series_id TEXT;
ALTER TABLE bookings ADD COLUMN hold_cents INTEGER NOT NULL DEFAULT 0;
ALTER TABLE bookings ADD COLUMN hold_pi TEXT;
ALTER TABLE bookings ADD COLUMN hold_status TEXT;
ALTER TABLE reviews ADD COLUMN staff_id TEXT;
