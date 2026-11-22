-- Showcase businesses for the live demos on arok.ai/orrery (Studio Sol has its own file). demo = 1: the widget works end
-- to end, with real times, quotes and prices, but booking returns "booked" without saving, charging or emailing.
-- Safe to run again: it replaces the showcases (ids starting showcase-), never demo pages made in the app.
--   npx wrangler d1 execute orrery --remote --file=migrations/showcase-industries.sql
DELETE FROM members WHERE business_id IN (SELECT id FROM businesses WHERE id LIKE 'showcase-%' AND id != 'showcase-studio-sol');
DELETE FROM plans WHERE business_id IN (SELECT id FROM businesses WHERE id LIKE 'showcase-%' AND id != 'showcase-studio-sol');
DELETE FROM customers WHERE business_id IN (SELECT id FROM businesses WHERE id LIKE 'showcase-%' AND id != 'showcase-studio-sol');
DELETE FROM services WHERE business_id IN (SELECT id FROM businesses WHERE id LIKE 'showcase-%' AND id != 'showcase-studio-sol');
DELETE FROM staff WHERE business_id IN (SELECT id FROM businesses WHERE id LIKE 'showcase-%' AND id != 'showcase-studio-sol');
DELETE FROM hours WHERE business_id IN (SELECT id FROM businesses WHERE id LIKE 'showcase-%' AND id != 'showcase-studio-sol');
DELETE FROM locations WHERE business_id IN (SELECT id FROM businesses WHERE id LIKE 'showcase-%' AND id != 'showcase-studio-sol');
DELETE FROM businesses WHERE id LIKE 'showcase-%' AND id != 'showcase-studio-sol';

INSERT INTO businesses (id, slug, name, tz, trade, pct, refund_rule, cutoff_hours, noshow_full, theme, accent, about, lead_minutes, step_minutes, demo, geo, dpa_version, dpa_accepted_at, dpa_accepted_by, created_at)
VALUES ('showcase-northside', 'northside', 'Northside Courts', 'America/Denver', 'courts', 100, 'credit', 24, 0, 'bone', '#2b5c8a', 'Four lit hard courts for tennis and pickleball. Book an hour or three, bring up to four, or keep the same court every week.', 60, 30, 1, NULL, '2026-10-30', unixepoch(), 'showcase', unixepoch());
INSERT INTO staff (id, business_id, name, kind, capacity) VALUES
  ('showcase-northside-c1', 'showcase-northside', 'Court 1', 'resource', 1),
  ('showcase-northside-c2', 'showcase-northside', 'Court 2', 'resource', 1),
  ('showcase-northside-c3', 'showcase-northside', 'Court 3', 'resource', 1),
  ('showcase-northside-c4', 'showcase-northside', 'Court 4', 'resource', 1);
INSERT INTO services (id, business_id, name, minutes, price_cents, buffer_before, buffer_after, sort, opts) VALUES
  ('showcase-northside-court', 'showcase-northside', 'Court time', 60, 3000, 0, 0, 0, '{"who":["showcase-northside-c1","showcase-northside-c2","showcase-northside-c3","showcase-northside-c4"],"label":"Court","flexMax":180,"flexStep":30,"extraCents":1500,"partyMax":4,"repeatMax":12,"peak":[{"days":[1,2,3,4,5],"from":1020,"to":1320,"cents":4000},{"days":[0,6],"from":480,"to":1200,"cents":4000}]}');
INSERT INTO hours (business_id, weekday, opens, closes) VALUES
  ('showcase-northside', 0, 420, 1320),
  ('showcase-northside', 1, 420, 1320),
  ('showcase-northside', 2, 420, 1320),
  ('showcase-northside', 3, 420, 1320),
  ('showcase-northside', 4, 420, 1320),
  ('showcase-northside', 5, 420, 1320),
  ('showcase-northside', 6, 420, 1320);
INSERT INTO businesses (id, slug, name, tz, trade, pct, refund_rule, cutoff_hours, noshow_full, theme, accent, about, lead_minutes, step_minutes, demo, geo, dpa_version, dpa_accepted_at, dpa_accepted_by, created_at)
VALUES ('showcase-marigold', 'marigold', 'Marigold Courier', 'America/Denver', 'courier', 100, 'refund', 2, 0, 'bone', '#b0571b', 'Same-day delivery across the valley, from envelopes to armchairs. Priced by zone, weight and what it is.', 120, 30, 1, '{"zones":[{"zips":["84101","84102","84103","84111"],"cents":0,"label":"Downtown"},{"zips":["84104","84105","84106","84108","84115"],"cents":800,"label":"Inner valley"},{"zips":["84107","84109","84117","84119","84120","84121"],"cents":1800,"label":"Outer valley"}]}', '2026-10-30', unixepoch(), 'showcase', unixepoch());
INSERT INTO staff (id, business_id, name, kind, capacity) VALUES
  ('showcase-marigold-v1', 'showcase-marigold', 'Cargo van 1', 'resource', 1),
  ('showcase-marigold-v2', 'showcase-marigold', 'Cargo van 2', 'resource', 1);
INSERT INTO services (id, business_id, name, minutes, price_cents, buffer_before, buffer_after, sort, opts) VALUES
  ('showcase-marigold-deliv', 'showcase-marigold', 'Local delivery', 30, 3500, 0, 10, 0, '{"who":["showcase-marigold-v1","showcase-marigold-v2"],"label":"Van","place":"route","window":120,"driveMinutes":35,"fields":[{"label":"Weight","type":"number","unit":"lb","max":300,"quoteOver":150,"perUnitCents":25,"free":50},{"label":"What it is","type":"choice","options":[{"label":"Documents"},{"label":"Parcels"},{"label":"Furniture","cents":6000,"minutes":30},{"label":"Appliance","cents":8000,"minutes":30},{"label":"Piano","quote":true},{"label":"Hazardous materials","refuse":true},{"label":"Live animals","refuse":true}]},{"label":"Delivery","type":"choice","options":[{"label":"Scheduled window"},{"label":"Rush within 2 hours","cents":4000},{"label":"White glove with two people","cents":9000,"minutes":45}]},{"label":"Notes for the driver","type":"text","required":false}]}');
INSERT INTO hours (business_id, weekday, opens, closes) VALUES
  ('showcase-marigold', 1, 480, 1140),
  ('showcase-marigold', 2, 480, 1140),
  ('showcase-marigold', 3, 480, 1140),
  ('showcase-marigold', 4, 480, 1140),
  ('showcase-marigold', 5, 480, 1140),
  ('showcase-marigold', 6, 480, 1140);
INSERT INTO businesses (id, slug, name, tz, trade, pct, refund_rule, cutoff_hours, noshow_full, theme, accent, about, lead_minutes, step_minutes, demo, geo, dpa_version, dpa_accepted_at, dpa_accepted_by, created_at)
VALUES ('showcase-pinecone', 'pinecone', 'Pinecone Day Camp', 'America/Denver', 'camps', 50, 'credit', 168, 0, 'bone', '#3f6b33', 'Outdoor day camp for ages 6 to 11 in the foothills. Monday to Friday, 9 to 3, small groups, one theme a week.', 120, 30, 1, NULL, '2026-10-30', unixepoch(), 'showcase', unixepoch());
INSERT INTO staff (id, business_id, name, kind, capacity) VALUES
  ('showcase-pinecone-g', 'showcase-pinecone', 'Camp group', 'resource', 18);
INSERT INTO services (id, business_id, name, minutes, price_cents, buffer_before, buffer_after, sort, opts) VALUES
  ('showcase-pinecone-camp', 'showcase-pinecone', 'Summer camp week', 360, 28500, 0, 0, 0, '{"who":["showcase-pinecone-g"],"unit":"session","partyMax":4,"perPerson":true,"guardian":true,"sessions":[{"id":"s1","label":"Forest week","start":"2027-06-07","days":5,"from":540,"to":900},{"id":"s2","label":"Creek week","start":"2027-06-14","days":5,"from":540,"to":900},{"id":"s3","label":"Maker week","start":"2027-06-21","days":5,"from":540,"to":900},{"id":"s4","label":"Night-sky week","start":"2027-06-28","days":5,"from":540,"to":900}],"fields":[{"label":"Children''s first names and ages","type":"text"},{"label":"Anything the counselors should know","type":"text","required":false},{"label":"Emergency contact name and phone","type":"text"}],"waiver":"I give permission for my children to take part in camp activities, including hiking, creek play and supervised games, and I accept the risks that come with them. I will tell staff anything they need to know to keep my children safe."}');
INSERT INTO businesses (id, slug, name, tz, trade, pct, refund_rule, cutoff_hours, noshow_full, theme, accent, about, lead_minutes, step_minutes, demo, geo, dpa_version, dpa_accepted_at, dpa_accepted_by, created_at)
VALUES ('showcase-tamarack', 'tamarack', 'Tamarack Lake Cabin', 'America/Denver', 'stays', 50, 'keep', 168, 0, 'bone', '#4d5f3a', 'A two-bedroom log cabin on its own stretch of shore, twenty minutes up the canyon road. Three nights or more.', 120, 30, 1, NULL, '2026-10-30', unixepoch(), 'showcase', unixepoch());
INSERT INTO staff (id, business_id, name, kind, capacity) VALUES
  ('showcase-tamarack-cabin', 'showcase-tamarack', 'The cabin', 'resource', 1);
INSERT INTO services (id, business_id, name, minutes, price_cents, buffer_before, buffer_after, sort, opts) VALUES
  ('showcase-tamarack-stay', 'showcase-tamarack', 'Cabin stay', 60, 15000, 0, 180, 0, '{"who":["showcase-tamarack-cabin"],"unit":"night","nightsMin":3,"nightsMax":21,"checkin":960,"checkout":660,"holdCents":30000,"fees":[{"label":"Cleaning","cents":9000}],"fields":[{"label":"Guests","type":"number","max":6},{"label":"Bringing a dog","type":"check","cents":4000}],"waiver":"Quiet after 10 pm. Dogs only with the dog add-on, and no cats. The stove is used only with the screen closed. Guests are responsible for damage beyond normal wear, which can be taken from the damage hold."}');
INSERT INTO businesses (id, slug, name, tz, trade, pct, refund_rule, cutoff_hours, noshow_full, theme, accent, about, lead_minutes, step_minutes, demo, geo, dpa_version, dpa_accepted_at, dpa_accepted_by, created_at)
VALUES ('showcase-ridgeline', 'ridgeline', 'Ridgeline Rentals', 'America/Denver', 'boats', 100, 'refund', 24, 0, 'bone', '#8a4b2b', 'Six full-suspension e-bikes, tuned every morning. Two hours, four hours or a full day for less than four short rides, picked up at the trailhead lot.', 120, 60, 1, NULL, '2026-10-30', unixepoch(), 'showcase', unixepoch());
INSERT INTO staff (id, business_id, name, kind, capacity) VALUES
  ('showcase-ridgeline-bikes', 'showcase-ridgeline', 'E-bikes', 'resource', 6);
INSERT INTO services (id, business_id, name, minutes, price_cents, buffer_before, buffer_after, sort, opts) VALUES
  ('showcase-ridgeline-bike', 'showcase-ridgeline', 'E-bike rental', 120, 4500, 0, 30, 0, '{"who":["showcase-ridgeline-bikes"],"tiers":[{"minutes":120,"cents":4500},{"minutes":240,"cents":7000},{"minutes":480,"cents":11000}],"partyMax":6,"perPerson":true,"fields":[],"waiver":"I will wear the helmet provided, ride within my ability on marked trails, and return the bike in the condition I received it. I accept the risks of riding.","holdCents":25000}');
INSERT INTO hours (business_id, weekday, opens, closes) VALUES
  ('showcase-ridgeline', 0, 480, 1140),
  ('showcase-ridgeline', 1, 480, 1140),
  ('showcase-ridgeline', 2, 480, 1140),
  ('showcase-ridgeline', 3, 480, 1140),
  ('showcase-ridgeline', 4, 480, 1140),
  ('showcase-ridgeline', 5, 480, 1140),
  ('showcase-ridgeline', 6, 480, 1140);
INSERT INTO businesses (id, slug, name, tz, trade, pct, refund_rule, cutoff_hours, noshow_full, theme, accent, about, lead_minutes, step_minutes, demo, geo, dpa_version, dpa_accepted_at, dpa_accepted_by, created_at)
VALUES ('showcase-field-yoga', 'field-yoga', 'Morning Field Yoga', 'America/Denver', 'tours', 100, 'refund', 12, 0, 'bone', '#7a5a8c', 'Yoga on the lawn at Liberty Park. Bring a mat or borrow one. Sixteen places a class.', 120, 30, 1, NULL, '2026-10-30', unixepoch(), 'showcase', unixepoch());
INSERT INTO staff (id, business_id, name, kind, capacity) VALUES
  ('showcase-field-yoga-lawn', 'showcase-field-yoga', 'The lawn', 'resource', 16);
INSERT INTO services (id, business_id, name, minutes, price_cents, buffer_before, buffer_after, sort, opts) VALUES
  ('showcase-field-yoga-flow', 'showcase-field-yoga', 'Morning flow', 60, 2200, 0, 0, 0, '{"who":["showcase-field-yoga-lawn"],"starts":{"2":[420],"4":[420],"6":[480],"0":[480]},"partyMax":4,"perPerson":true,"repeatMax":8}');
INSERT INTO businesses (id, slug, name, tz, trade, pct, refund_rule, cutoff_hours, noshow_full, theme, accent, about, lead_minutes, step_minutes, demo, geo, dpa_version, dpa_accepted_at, dpa_accepted_by, created_at)
VALUES ('showcase-saltbox', 'saltbox', 'Saltbox Home Cleaning', 'America/Denver', 'cleaning', 0, 'keep', 24, 0, 'bone', '#1f5f5b', 'A crew of two, our own supplies, the whole house. Nothing is charged until the clean is done.', 120, 30, 1, '{"zones":[{"zips":["84101","84102","84103","84111"],"cents":0,"label":"No travel fee"},{"zips":["84105","84106","84108"],"cents":1500,"label":"Travel, nearby"},{"zips":["84047","84107","84117"],"cents":3000,"label":"Travel, further out"}]}', '2026-10-30', unixepoch(), 'showcase', unixepoch());
INSERT INTO staff (id, business_id, name, kind, capacity) VALUES
  ('showcase-saltbox-crew', 'showcase-saltbox', 'Crew of two', 'resource', 2);
INSERT INTO services (id, business_id, name, minutes, price_cents, buffer_before, buffer_after, sort, opts) VALUES
  ('showcase-saltbox-clean', 'showcase-saltbox', 'Home cleaning', 180, 14000, 0, 30, 0, '{"who":["showcase-saltbox-crew"],"place":"client","window":120,"repeatMax":12,"fields":[{"label":"Home size","type":"choice","options":[{"label":"1 to 2 bedrooms"},{"label":"3 bedrooms","cents":4000,"minutes":60},{"label":"4 or more bedrooms","cents":9000,"minutes":120}]},{"label":"Inside the oven","type":"check","cents":2500,"minutes":20},{"label":"Inside the fridge","type":"check","cents":2500,"minutes":20},{"label":"How the crew gets in","type":"text","required":false}]}');
INSERT INTO hours (business_id, weekday, opens, closes) VALUES
  ('showcase-saltbox', 1, 480, 1020),
  ('showcase-saltbox', 2, 480, 1020),
  ('showcase-saltbox', 3, 480, 1020),
  ('showcase-saltbox', 4, 480, 1020),
  ('showcase-saltbox', 5, 480, 1020);
INSERT INTO businesses (id, slug, name, tz, trade, pct, refund_rule, cutoff_hours, noshow_full, theme, accent, about, lead_minutes, step_minutes, demo, geo, dpa_version, dpa_accepted_at, dpa_accepted_by, created_at)
VALUES ('showcase-juniper', 'juniper', 'Juniper House Calls', 'America/Denver', 'wellness', 25, 'refund', 24, 0, 'bone', '#6b4f8a', 'Massage at home with a table, linens and quiet music brought to you. Free within the city, a small travel fee beyond.', 120, 30, 1, '{"zones":[{"zips":["84101","84102","84103","84105","84111"],"cents":0,"label":"No travel fee"},{"zips":["84106","84108","84109","84115"],"cents":1200,"label":"Travel"},{"zips":["84117","84121","84047"],"cents":2400,"label":"Travel, further"}]}', '2026-10-30', unixepoch(), 'showcase', unixepoch());
INSERT INTO staff (id, business_id, name, email, role) VALUES ('showcase-juniper-dana', 'showcase-juniper', 'Dana Reyes', 'dana@showcase.invalid', 'owner');
INSERT INTO services (id, business_id, name, minutes, price_cents, buffer_before, buffer_after, sort, opts) VALUES
  ('showcase-juniper-60', 'showcase-juniper', 'Massage at home, 60 minutes', 60, 11000, 30, 30, 0, '{"place":"client"}'),
  ('showcase-juniper-90', 'showcase-juniper', 'Massage at home, 90 minutes', 90, 15000, 30, 30, 1, '{"place":"client","fields":[{"label":"Hot stones","type":"check","cents":2000}]}');
INSERT INTO hours (business_id, weekday, opens, closes) VALUES
  ('showcase-juniper', 1, 540, 1260),
  ('showcase-juniper', 2, 540, 1260),
  ('showcase-juniper', 3, 540, 1260),
  ('showcase-juniper', 4, 540, 1260),
  ('showcase-juniper', 5, 540, 1260),
  ('showcase-juniper', 6, 540, 1260);
INSERT INTO businesses (id, slug, name, tz, trade, pct, refund_rule, cutoff_hours, noshow_full, theme, accent, about, lead_minutes, step_minutes, demo, geo, categories, dpa_version, dpa_accepted_at, dpa_accepted_by, created_at)
VALUES ('showcase-willow', 'willow', 'Willow Wellness', 'America/Denver', 'wellness', 100, 'refund', 24, 0, 'bone', '#5b7a5a', 'Consultations, coaching, massage and yoga under one roof in Sugar House. One calendar for all of it.', 120, 30, 1, NULL, '[{"name":"Consultations","blurb":"A 20-minute call to find the right fit. We call you."},{"name":"Coaching","blurb":"One to one, on Google Meet."},{"name":"Massage","blurb":"In our treatment rooms."},{"name":"Yoga","blurb":"Small classes and private sessions. Packs and waitlists."}]', '2026-10-30', unixepoch(), 'showcase', unixepoch());
INSERT INTO staff (id, business_id, name, email, role) VALUES
  ('showcase-willow-maya', 'showcase-willow', 'Maya Lin', 'maya@showcase.invalid', 'owner'),
  ('showcase-willow-theo', 'showcase-willow', 'Theo Park', 'theo@showcase.invalid', 'staff'),
  ('showcase-willow-rosa', 'showcase-willow', 'Rosa Vega', 'rosa@showcase.invalid', 'staff'),
  ('showcase-willow-priya', 'showcase-willow', 'Priya Shah', 'priya@showcase.invalid', 'staff');
INSERT INTO staff (id, business_id, name, kind, capacity) VALUES
  ('showcase-willow-room1', 'showcase-willow', 'Treatment room 1', 'resource', 1),
  ('showcase-willow-room2', 'showcase-willow', 'Treatment room 2', 'resource', 1),
  ('showcase-willow-studio', 'showcase-willow', 'Studio', 'resource', 12);
INSERT INTO services (id, business_id, name, minutes, price_cents, buffer_before, buffer_after, sort, opts) VALUES
  ('showcase-willow-consult', 'showcase-willow', 'Phone consultation', 20, 2500, 0, 10, 0, '{"who":["showcase-willow-maya"],"meet":"own","category":"Consultations"}'),
  ('showcase-willow-coach', 'showcase-willow', 'Coaching session', 50, 9500, 0, 10, 1, '{"who":["showcase-willow-maya"],"meet":"video","category":"Coaching","repeatMax":8}'),
  ('showcase-willow-m60', 'showcase-willow', 'Massage, 60 minutes', 60, 11000, 0, 15, 2, '{"who":["showcase-willow-theo","showcase-willow-rosa"],"also":["showcase-willow-room1","showcase-willow-room2"],"meet":"in_person","category":"Massage"}'),
  ('showcase-willow-m90', 'showcase-willow', 'Massage, 90 minutes', 90, 15000, 0, 15, 3, '{"who":["showcase-willow-theo","showcase-willow-rosa"],"also":["showcase-willow-room1","showcase-willow-room2"],"meet":"in_person","category":"Massage","memberCents":13500,"fields":[{"label":"Hot stones","type":"check","cents":2000}]}'),
  ('showcase-willow-yoga', 'showcase-willow', 'Yoga class', 60, 2200, 0, 0, 4, '{"who":["showcase-willow-studio"],"leader":"showcase-willow-priya","meet":"in_person","category":"Yoga","starts":{"1":[420,1050],"2":[420,1050],"3":[420,1050],"4":[420,1050],"5":[420],"6":[540]},"partyMax":3,"perPerson":true,"waitlist":true,"pack":{"count":10,"cents":18000,"days":120}}'),
  ('showcase-willow-private', 'showcase-willow', 'Private yoga', 60, 9000, 0, 15, 5, '{"who":["showcase-willow-priya"],"meet":"in_person","category":"Yoga"}'),
  ('showcase-willow-restore', 'showcase-willow', 'Members restorative evening', 75, 2500, 0, 0, 6, '{"who":["showcase-willow-studio"],"leader":"showcase-willow-priya","meet":"in_person","category":"Yoga","starts":{"0":[1020]},"partyMax":1,"membersOnly":true}');
INSERT INTO hours (business_id, weekday, opens, closes) VALUES
  ('showcase-willow', 1, 420, 1200),
  ('showcase-willow', 2, 420, 1200),
  ('showcase-willow', 3, 420, 1200),
  ('showcase-willow', 4, 420, 1200),
  ('showcase-willow', 5, 420, 1200),
  ('showcase-willow', 6, 480, 1020);
INSERT INTO plans (id, business_id, name, blurb, price_cents, interval, perks, active, sort, created_at) VALUES
  ('showcase-willow-unlimited', 'showcase-willow', 'Willow Unlimited', 'Every yoga class, the members evening, and 10% off everything else.', 12900, 'month', '{"pct":10,"visits":-1,"visitServices":["showcase-willow-yoga","showcase-willow-restore"],"aheadDays":30}', 1, 0, unixepoch()),
  ('showcase-willow-massage-club', 'showcase-willow', 'Massage club', 'One 60-minute massage every month.', 9500, 'month', '{"pct":0,"visits":1,"visitServices":["showcase-willow-m60"],"aheadDays":14}', 1, 1, unixepoch());
INSERT INTO customers (id, business_id, name, email) VALUES ('showcase-willow-demo-member', 'showcase-willow', 'Demo Member', 'demo@showcase.invalid');
INSERT INTO members (id, business_id, plan_id, customer_id, code, token, status, source, created_at) VALUES ('showcase-willow-demo', 'showcase-willow', 'showcase-willow-unlimited', 'showcase-willow-demo-member', 'DEMO2026', 'showcase-willow-demo-token', 'active', 'manual', unixepoch());
INSERT INTO businesses (id, slug, name, tz, trade, pct, refund_rule, cutoff_hours, noshow_full, theme, accent, about, lead_minutes, step_minutes, demo, geo, categories, dpa_version, dpa_accepted_at, dpa_accepted_by, created_at)
VALUES ('showcase-kestrel', 'kestrel', 'Kestrel Analytical', 'America/Denver', 'custom', 100, 'refund', 24, 0, 'bone', '#2f5d73', 'An independent testing lab. Order tests online, ship your samples, and download results when they are ready.', 120, 30, 1, NULL, '[{"name":"Testing","blurb":"Order online. No appointment needed."},{"name":"Consulting","blurb":"Talk through results with a chemist."}]', '2026-11-02', unixepoch(), 'showcase', unixepoch());
INSERT INTO staff (id, business_id, name, email, role) VALUES ('showcase-kestrel-ivy', 'showcase-kestrel', 'Dr. Ivy Shaw', 'ivy@showcase.invalid', 'owner');
INSERT INTO services (id, business_id, name, minutes, price_cents, buffer_before, buffer_after, sort, opts) VALUES
  ('showcase-kestrel-potency', 'showcase-kestrel', 'Potency panel', 60, 12000, 0, 0, 0, '{"unit":"order","category":"Testing","partyMax":20,"perPerson":true,"shareResults":true,"orderNote":"Pack each sample in its own sealed bag with a printed label, and ship cold to Kestrel Analytical, 220 Ridge Road, Salt Lake City. Results in 5 business days, or 2 with Rush.","fields":[{"label":"Turnaround","type":"choice","options":[{"label":"Standard, 5 business days"},{"label":"Rush, 2 business days","cents":4000}]},{"label":"Sample type","type":"choice","options":[{"label":"Flower"},{"label":"Concentrate"},{"label":"Edible"},{"label":"Other"}]},{"label":"Batch or lot number","type":"text","required":false}]}'),
  ('showcase-kestrel-micro', 'showcase-kestrel', 'Microbial screen', 60, 9000, 0, 0, 1, '{"unit":"order","category":"Testing","partyMax":20,"perPerson":true,"shareResults":true,"orderNote":"Ship samples cold to Kestrel Analytical, 220 Ridge Road, Salt Lake City, within 24 hours of collection.","fields":[{"label":"Batch or lot number","type":"text","required":false}]}'),
  ('showcase-kestrel-metals', 'showcase-kestrel', 'Heavy metals', 60, 15000, 0, 0, 2, '{"unit":"order","category":"Testing","partyMax":20,"perPerson":true,"membersOnly":true,"shareResults":true,"orderNote":"Ship samples to Kestrel Analytical, 220 Ridge Road, Salt Lake City."}'),
  ('showcase-kestrel-review', 'showcase-kestrel', 'Results review call', 30, 6000, 0, 10, 3, '{"meet":"video","category":"Consulting"}');
INSERT INTO hours (business_id, weekday, opens, closes) VALUES
  ('showcase-kestrel', 1, 540, 1020),
  ('showcase-kestrel', 2, 540, 1020),
  ('showcase-kestrel', 3, 540, 1020),
  ('showcase-kestrel', 4, 540, 1020),
  ('showcase-kestrel', 5, 540, 1020);
INSERT INTO plans (id, business_id, name, blurb, price_cents, interval, perks, active, sort, created_at) VALUES
  ('showcase-kestrel-partner', 'showcase-kestrel', 'Partner lab', 'Heavy metals testing, 15% off every test, and one free microbial screen a month.', 24900, 'month', '{"pct":15,"visits":1,"visitServices":["showcase-kestrel-micro"],"aheadDays":0}', 1, 0, unixepoch());
INSERT INTO customers (id, business_id, name, email) VALUES ('showcase-kestrel-demo-member', 'showcase-kestrel', 'Demo Lab', 'demo-lab@showcase.invalid');
INSERT INTO members (id, business_id, plan_id, customer_id, code, token, status, source, created_at) VALUES ('showcase-kestrel-demo', 'showcase-kestrel', 'showcase-kestrel-partner', 'showcase-kestrel-demo-member', 'LABDEMO26', 'showcase-kestrel-demo-token', 'active', 'manual', unixepoch());

