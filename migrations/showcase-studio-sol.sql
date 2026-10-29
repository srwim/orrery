-- Showcase business for the Studio Sol demo on arok.ai/orrery. demo = 1: the widget works end to end,
-- but holds return "booked" without saving anything, charging anything or sending email.
--   npx wrangler d1 execute orrery --remote --file=migrations/showcase-studio-sol.sql
INSERT INTO businesses (id, slug, name, tz, trade, pct, refund_rule, cutoff_hours, noshow_full, theme, accent, about, lead_minutes, demo, dpa_version, dpa_accepted_at, dpa_accepted_by, created_at)
VALUES ('showcase-studio-sol', 'studio-sol', 'Studio Sol', 'America/Denver', 'hair', 50, 'credit', 24, 1, 'bone', '#2f5d50',
  'A small studio with two chairs and no rush. Mara does colour, Theo does cuts and beards.', 120, 1, '2026-10-28', unixepoch(), 'showcase', unixepoch());
INSERT INTO staff (id, business_id, name, email, role) VALUES
  ('showcase-mara', 'showcase-studio-sol', 'Mara', 'mara@showcase.invalid', 'owner'),
  ('showcase-theo', 'showcase-studio-sol', 'Theo', 'theo@showcase.invalid', 'staff');
INSERT INTO services (id, business_id, name, minutes, price_cents, buffer_after, sort) VALUES
  ('showcase-cut', 'showcase-studio-sol', 'Cut', 60, 6500, 15, 0),
  ('showcase-colour', 'showcase-studio-sol', 'Cut and colour', 150, 12000, 15, 1),
  ('showcase-highlights', 'showcase-studio-sol', 'Highlights', 180, 19000, 15, 2);
INSERT INTO hours (business_id, weekday, opens, closes) VALUES
  ('showcase-studio-sol', 2, 540, 1080), ('showcase-studio-sol', 3, 540, 1080), ('showcase-studio-sol', 4, 540, 1080),
  ('showcase-studio-sol', 5, 540, 1080), ('showcase-studio-sol', 6, 540, 1080);
