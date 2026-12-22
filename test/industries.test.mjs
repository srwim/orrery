// End-to-end for resources, capacity, locations, places, nights, holds, sessions, series, waivers and closures:
// the real worker on workerd with a local D1, fake Stripe, a fake Google Routes API and a business's own mail site.
import test, { before, after } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { createHmac } from 'node:crypto';
import { Miniflare } from 'miniflare';
import { seal } from '../src/util.js';
import { zonedTs, addDays, local } from '../src/time.js';
import { PRESETS } from '../src/presets.js';

const TZ = 'America/Denver', KEY = 'test-signing-key-0123456789', ORIGIN = 'http://orrery.test';
const fake = { stripe: [], mail: [], routes: [], paid: new Set(), setup: new Set(), n: 0 };
const jsonRes = (d, s = 200) => new Response(JSON.stringify(d), { status: s, headers: { 'content-type': 'application/json' } });

async function outbound(req) {
  const u = new URL(req.url), body = req.method === 'GET' ? null : await req.text();
  if (u.host === 'stripe.test') {
    const f = body ? Object.fromEntries(new URLSearchParams(body)) : null, p = u.pathname;
    fake.stripe.push({ method: req.method, path: p, body: f });
    if (p === '/v1/checkout/sessions') { const id = `cs_${++fake.n}`; if (f.mode === 'setup') fake.setup.add(id); return jsonRes({ id, url: `https://checkout.test/${id}` }); }
    if (p.startsWith('/v1/checkout/sessions/') && !p.endsWith('/expire')) {
      const id = p.split('/').pop();
      if (fake.setup.has(id)) return jsonRes({ id, mode: 'setup', status: fake.paid.has(id) ? 'complete' : 'open', customer: 'cus_1', setup_intent: { payment_method: 'pm_1' } });
      return jsonRes({ id, mode: 'payment', payment_status: fake.paid.has(id) ? 'paid' : 'unpaid', customer: 'cus_1', payment_intent: { id: `pi_${id}`, payment_method: 'pm_1' } });
    }
    if (p.endsWith('/expire')) return jsonRes({});
    if (p === '/v1/payment_intents') return jsonRes({ id: `pi_${f.capture_method === 'manual' ? 'hold' : 'bal'}_${++fake.n}`, status: f.capture_method === 'manual' ? 'requires_capture' : 'succeeded' });
    if (/\/v1\/payment_intents\/.+\/(capture|cancel)$/.test(p)) return jsonRes({ id: p.split('/')[3], status: p.endsWith('capture') ? 'succeeded' : 'canceled' });
    if (p === '/v1/refunds') return jsonRes({ id: 're_1' });
  }
  if (u.host === 'routes.test') {
    const b = JSON.parse(body); fake.routes.push({ key: req.headers.get('x-goog-api-key'), from: b.origin.address, to: b.destination.address });
    return jsonRes({ routes: [{ distanceMeters: 20117, duration: '1500s' }] }); // 12.5 miles, 25 minutes
  }
  if (u.host === 'mail.test') {
    const ts = req.headers.get('x-orrery-timestamp'), sig = req.headers.get('x-orrery-signature');
    if (sig !== createHmac('sha256', 'wp-mail-secret').update(`${ts}.${body}`).digest('hex')) return jsonRes({}, 401);
    fake.mail.push(JSON.parse(body)); return jsonRes({ sent: true });
  }
  return new Response('unexpected outbound ' + req.url, { status: 599 });
}

let mf, db, D;
const at = (m, day = 0) => zonedTs(addDays(D, day), m, TZ);
const get = (path, init) => mf.dispatchFetch(ORIGIN + path, init);
const getJ = async (path) => (await get(path)).json();
const post = (slug, what, data) => mf.dispatchFetch(`${ORIGIN}/v1/${slug}/${what}`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(data) }).then((r) => r.json());
const row = (sql, ...b) => db.prepare(sql).bind(...b).first();
const rows = async (sql, ...b) => (await db.prepare(sql).bind(...b).all()).results;
const who = { name: 'Jess Arden', email: 'jess@example.com' };
const pay = async (slug, redirect) => { const id = redirect.split('/').pop(); fake.paid.add(id); const b = await row('SELECT id FROM bookings WHERE checkout_session = ? ORDER BY start_ts LIMIT 1', id); await get(`/b/${slug}/done?b=${b.id}`); return b.id; };
const cron = async () => (await mf.getWorker()).scheduled({ cron: '* * * * *', scheduledTime: new Date(Date.UTC(2026, 0, 1, 0, 2)) });
const opts = (o) => JSON.stringify(o);

before(async () => {
  mf = new Miniflare({
    modules: true, scriptPath: 'src/worker.js', modulesRoot: '.',
    modulesRules: [{ type: 'Text', include: ['**/*.client.js', '**/*.css'] }, { type: 'ESModule', include: ['**/*.js'] }, { type: 'Data', include: ['**/*.woff2'] }],
    compatibilityDate: '2026-09-01', d1Databases: ['DB'], outboundService: outbound,
    bindings: { SIGNING_KEY: KEY, STRIPE_SECRET_KEY: 'rk_test', STRIPE_API: 'http://stripe.test', ROUTES_API: 'http://routes.test/v2', FEE_BPS: '100', BASE_URL: ORIGIN, MAIL_FROM: 'Orrery <b@arok.ai>', WP_MAIL_URL: 'http://mail.test/wp-json/orrery/v1/mail', WP_MAIL_SECRET: 'wp-mail-secret' }
  });
  db = await mf.getD1Database('DB');
  for (const s of readFileSync('schema.sql', 'utf8').replace(/--.*$/gm, '').split(';').map((x) => x.trim()).filter(Boolean)) await db.prepare(s).run();
  D = addDays(local(Math.floor(Date.now() / 1000), TZ).date, 10);
  const mail = await seal(KEY, 'wp-mail-secret'), biz = (id, slug, name, extra = '') => db.prepare(`INSERT INTO businesses (id, slug, name, tz, pct, refund_rule, cutoff_hours, stripe_account, stripe_ready, dpa_version, dpa_accepted_at, mail_url, mail_secret, mail_from, step_minutes, lead_minutes, created_at${extra ? ', geo' : ''}) VALUES (?, ?, ?, ?, 100, 'credit', 24, 'acct_1', 1, '2026-10-30', 1, 'http://mail.test/wp-json/orrery/v1/mail', ?, 'hello@x.test', 30, 60, 0${extra ? ', ?' : ''})`).bind(...[id, slug, name, TZ, mail, ...(extra ? [extra] : [])]);
  const res = (id, b, name, cap = 1, loc = null) => db.prepare("INSERT INTO staff (id, business_id, name, kind, capacity, location_id) VALUES (?, ?, ?, 'resource', ?, ?)").bind(id, b, name, cap, loc);
  const svc = (id, b, name, minutes, cents, o, after = 0) => db.prepare('INSERT INTO services (id, business_id, name, minutes, price_cents, buffer_after, opts) VALUES (?, ?, ?, ?, ?, ?, ?)').bind(id, b, name, minutes, cents, after, opts(o));
  const hours = (b, o, c) => [0, 1, 2, 3, 4, 5, 6].map((d) => db.prepare('INSERT INTO hours (business_id, weekday, opens, closes) VALUES (?, ?, ?, ?)').bind(b, d, o, c));
  const wd = local(at(720), TZ).weekday;
  await db.batch([
    biz('bN', 'northside', 'Northside Courts', JSON.stringify({ zones: [{ zips: ['84102'], cents: 0, label: 'In town' }, { zips: ['84106'], cents: 1500, label: 'Nearby' }] })),
    db.prepare("INSERT INTO staff (id, business_id, name, email, role) VALUES ('own', 'bN', 'Rae', 'rae@northside.test', 'owner')"),
    res('c1', 'bN', 'Court 1'), res('c2', 'bN', 'Court 2'), res('kay', 'bN', 'Kayaks', 6), res('van', 'bN', 'Cargo van'), res('cab1', 'bN', 'Lakeside cabin'), res('cab2', 'bN', 'Pine cabin'), res('grp', 'bN', 'Camp group', 3),
    svc('court', 'bN', 'Court time', 60, 3000, { who: ['c1', 'c2'], label: 'Court', flexMax: 180, flexStep: 30, extraCents: 1500, partyMax: 4, repeatMax: 4, peak: [{ days: [wd], from: 1020, to: 1320, cents: 4000 }] }),
    svc('kayak', 'bN', 'Kayak rental', 120, 4500, { who: ['kay'], partyMax: 6, perPerson: true, waiver: 'I will wear the life jacket.' }),
    svc('deliv', 'bN', 'Local delivery', 30, 3500, { who: ['van'], place: 'route', mileCents: 175, driveMinutes: 30, fields: [{ label: 'Weight', type: 'number', unit: 'lb', max: 300, quoteOver: 150, perUnitCents: 25, free: 50 }, { label: 'What it is', type: 'choice', options: [{ label: 'Parcels' }, { label: 'Furniture', cents: 6000, minutes: 30 }, { label: 'Hazardous', refuse: true }] }] }, 10),
    svc('stay', 'bN', 'Cabin stay', 60, 18000, { who: ['cab1', 'cab2'], unit: 'night', nightsMin: 2, checkin: 960, checkout: 660, holdCents: 30000 }, 180),
    svc('camp', 'bN', 'Camp week', 360, 28500, { who: ['grp'], unit: 'session', partyMax: 3, perPerson: true, guardian: true, sessions: [{ id: 's1', label: 'Week 1', start: addDays(D, 20), days: 5, from: 540, to: 900 }] }),
    svc('clean', 'bN', 'Home cleaning', 180, 14000, { place: 'client', window: 120 }),
    ...hours('bN', 420, 1320),
    biz('bL', 'twoplaces', 'Two Places'),
    db.prepare("INSERT INTO locations (id, business_id, name, address, hours) VALUES ('L1', 'bL', 'Downtown', '1 Main St', ?), ('L2', 'bL', 'Eastside', '9 East Ave', NULL)").bind(JSON.stringify(Object.fromEntries([0, 1, 2, 3, 4, 5, 6].map((d) => [d, [540, 720]])))),
    res('r1', 'bL', 'Room downtown', 1, 'L1'), res('r2', 'bL', 'Room east', 1, 'L2'),
    svc('room', 'bL', 'Room hour', 60, 2000, { who: ['r1', 'r2'] }),
    ...hours('bL', 480, 1080)
  ]);
});
after(() => mf.dispose());

test('courts: a chosen length and party, peak prices, and two courts fill one time; the third is turned away', async () => {
  const q = await post('northside', 'quote', { service: 'court', len: 90, qty: 4 });
  assert.equal(q.total, 4500);
  assert.equal(q.len, 90);
  assert.equal((await post('northside', 'quote', { service: 'court', len: 90, start: at(1080) })).total, 5500); // 6 pm is peak
  const w = await getJ(`/v1/northside/week?service=court&from=${D}&len=90&qty=4`);
  assert.ok(w.days[0].slots.some((s) => s.start === at(600) && s.staff.length === 2));
  const one = await post('northside', 'hold', { service: 'court', start: at(600), len: 90, qty: 4, ...who });
  const two = await post('northside', 'hold', { service: 'court', start: at(600), len: 90, ...who, email: 'b@example.com' });
  assert.ok(one.redirect && two.redirect);
  assert.equal((await post('northside', 'hold', { service: 'court', start: at(630), len: 60, ...who, email: 'c@example.com' })).taken, true);
  const b = await row("SELECT * FROM bookings WHERE service_id = 'court' AND customer_id IN (SELECT id FROM customers WHERE email = 'jess@example.com')");
  assert.equal(b.end_ts - b.start_ts, 90 * 60);
  assert.equal(b.qty, 4);
  assert.equal(b.price_cents, 4500);
  assert.notEqual(b.staff_id, (await row("SELECT staff_id FROM bookings WHERE service_id = 'court' AND customer_id IN (SELECT id FROM customers WHERE email = 'b@example.com')")).staff_id);
  assert.equal((await row('SELECT COUNT(*) AS n FROM occupancy WHERE booking_id = ?', b.id)).n, 18);
});

test('a weekly series: one payment for every week, each booked on the same court, one email listing them', async () => {
  const r = await post('northside', 'hold', { service: 'court', start: at(840, 1), repeat: 3, staff: 'c1', ...who, email: 'weekly@example.com' });
  assert.ok(r.redirect, JSON.stringify(r));
  const cs = fake.stripe.filter((x) => x.path === '/v1/checkout/sessions').at(-1);
  assert.equal(cs.body['line_items[0][price_data][unit_amount]'], '9000');
  await pay('northside', r.redirect);
  const series = await rows("SELECT * FROM bookings WHERE customer_id IN (SELECT id FROM customers WHERE email = 'weekly@example.com') ORDER BY start_ts");
  assert.deepEqual(series.map((b) => b.status), ['confirmed', 'confirmed', 'confirmed']);
  assert.deepEqual(series.map((b) => b.start_ts), [at(840, 1), at(840, 8), at(840, 15)]);
  assert.ok(series.every((b) => b.staff_id === 'c1' && b.series_id === series[0].id));
  const mails = fake.mail.filter((m) => m.to[0] === 'weekly@example.com');
  assert.equal(mails.length, 1);
  assert.match(mails[0].text, /Every week, 3 times/);
  // A week already taken stops the whole series, with nothing written.
  await post('northside', 'hold', { service: 'court', start: at(840, 15), staff: 'c2', ...who, email: 'blocker@example.com' });
  const blocked = await post('northside', 'hold', { service: 'court', start: at(840, 1), repeat: 3, ...who, email: 'late@example.com' });
  assert.match(blocked.error, /already taken/);
  assert.equal(await row("SELECT id FROM bookings WHERE customer_id IN (SELECT id FROM customers WHERE email = 'late@example.com')"), null);
});

test('capacity: six kayaks take parties of 4 and 2, then nobody; the waiver is required and kept', async () => {
  const w = { service: 'kayak', start: at(600, 2), ...who };
  assert.match((await post('northside', 'hold', { ...w, qty: 4 })).error, /sign the waiver/);
  const a = await post('northside', 'hold', { ...w, qty: 4, waiver: 'Jess Arden' });
  assert.ok(a.redirect, JSON.stringify(a));
  assert.equal(fake.stripe.filter((x) => x.path === '/v1/checkout/sessions').at(-1).body['line_items[0][price_data][unit_amount]'], '18000');
  assert.equal((await post('northside', 'hold', { ...w, qty: 3, email: 'x@example.com', waiver: 'Xi Xu' })).taken, true);
  assert.ok((await post('northside', 'hold', { ...w, qty: 2, email: 'y@example.com', waiver: 'Y Y' })).redirect);
  assert.equal((await post('northside', 'hold', { ...w, qty: 1, email: 'z@example.com', waiver: 'Z Z' })).taken, true);
  const seats = await rows("SELECT DISTINCT o.seat FROM occupancy o JOIN bookings b ON b.id = o.booking_id WHERE b.service_id = 'kayak' ORDER BY seat");
  assert.deepEqual(seats.map((s) => s.seat), [0, 1, 2, 3, 4, 5]);
  const signed = JSON.parse((await row("SELECT answers FROM bookings WHERE service_id = 'kayak' AND qty = 4")).answers).waiver;
  assert.equal(signed.name, 'Jess Arden');
  assert.equal(signed.text, 'I will wear the life jacket.');
});

test('delivery: ZIP zones without a Maps key, payload limits, refusals and quotes, the drive blocking the van', async () => {
  const base = { service: 'deliv', pickup: '1 Main St, Salt Lake City, UT 84102', dropoff: '9 Elm St, Salt Lake City, UT 84106' };
  const q = await post('northside', 'quote', { ...base, answers: { weight: 90, what_it_is: 'Furniture' } });
  assert.deepEqual(q.lines.map((l) => [l.label, l.cents]), [['Local delivery', 3500], ['Weight over 50 lb: 40 lb', 1000], ['What it is: Furniture', 6000], ['Zones, ZIP 84102 to 84106', 1500]]);
  assert.equal(q.len, 30 + 30 + 30); // handling, furniture, the drive
  assert.equal(q.ret, 30);
  assert.match((await post('northside', 'quote', { ...base, answers: { weight: 10, what_it_is: 'Hazardous' } })).error, /not something we can take/);
  assert.equal((await post('northside', 'quote', { ...base, answers: { weight: 200, what_it_is: 'Parcels' } })).quote, true);
  const far = await post('northside', 'quote', { ...base, dropoff: '1 Far Rd, Ogden, UT 84401', answers: { weight: 10, what_it_is: 'Parcels' } });
  assert.equal(far.quote, true);
  assert.match(far.error, /outside our service area/);
  const r = await post('northside', 'hold', { ...base, start: at(600, 3), answers: { weight: 90, what_it_is: 'Furniture' }, ...who });
  assert.ok(r.redirect, JSON.stringify(r));
  const b = await row("SELECT * FROM bookings WHERE service_id = 'deliv'");
  assert.equal(b.price_cents, 12000);
  assert.equal(b.end_ts - b.start_ts, 90 * 60);
  const occ = await row('SELECT MIN(unit) AS a, MAX(unit) AS z FROM occupancy WHERE booking_id = ?', b.id);
  assert.equal((occ.z + 1 - occ.a) * 5, 90 + 30 + 10); // the drive back and the buffer block the van too
  const a = JSON.parse(b.answers);
  assert.equal(a.pickup, base.pickup);
  assert.deepEqual(a.fields, [{ label: 'Weight', value: '90 lb' }, { label: 'What it is', value: 'Furniture' }]);
  assert.equal((await post('northside', 'hold', { ...base, start: at(660, 3), answers: { weight: 10, what_it_is: 'Parcels' }, ...who, email: 'q@example.com' })).taken, true);
  // Ask for a quote: the business hears from its own site, with the client as reply-to.
  const n = fake.mail.length;
  assert.deepEqual(await post('northside', 'ask', { ...base, answers: { weight: 200, what_it_is: 'Parcels' }, name: 'Kim', email: 'kim@example.com' }), { ok: true });
  const sent = fake.mail.slice(n);
  assert.equal(sent[0].to[0], 'rae@northside.test');
  assert.equal(sent[0].reply_to, 'kim@example.com');
  assert.match(sent[0].text, /Weight: 200 lb[\s\S]*Pickup: 1 Main St/);
});

test('delivery with the business\'s own Google Maps key: miles priced, drive time from the route, key sent only to Google', async () => {
  await db.prepare('UPDATE businesses SET maps_key = ? WHERE id = ?').bind(await seal(KEY, 'AIzaTESTKEY0000000000000000000000000'), 'bN').run();
  const q = await post('northside', 'quote', { service: 'deliv', pickup: 'A St', dropoff: 'B St', answers: { weight: 10, what_it_is: 'Parcels' } });
  assert.deepEqual(q.lines.map((l) => l.cents), [3500, 2188]); // 12.5 mi at $1.75
  assert.equal(q.miles, 12.5);
  assert.equal(q.len, 30 + 25);
  assert.equal(q.ret, 25);
  assert.equal(fake.routes.at(-1).key, 'AIzaTESTKEY0000000000000000000000000');
  await db.prepare('UPDATE businesses SET maps_key = NULL WHERE id = ?').bind('bN').run();
});

test('at the client\'s address: a zone fee, an arrival window on the slot', async () => {
  const q = await post('northside', 'quote', { service: 'clean', address: '5 Oak St, SLC, UT 84106' });
  assert.equal(q.total, 15500);
  assert.match((await post('northside', 'quote', { service: 'clean', address: '' })).error, /Add the address/);
  const r = await post('northside', 'hold', { service: 'clean', start: at(540, 4), address: '5 Oak St, SLC, UT 84106', ...who });
  assert.ok(r.redirect, JSON.stringify(r));
  const b = await row("SELECT * FROM bookings WHERE service_id = 'clean'");
  assert.equal(b.end_ts - b.start_ts, (120 + 180) * 60);
  assert.equal(JSON.parse(b.answers).address, '5 Oak St, SLC, UT 84106');
});

test('nights: a calendar of free cabins, two cabins for one range, then none; minimum stay; the damage hold is placed, claimed and released', async () => {
  const cal = await getJ(`/v1/northside/nights?service=stay&from=${addDays(D, 5)}&days=7`);
  assert.equal(cal.days.length, 7);
  assert.deepEqual(cal.days[0].free, ['cab1', 'cab2']);
  assert.equal(cal.days[0].in, zonedTs(addDays(D, 5), 960, TZ));
  const stay = { service: 'stay', checkin: addDays(D, 5), nights: 3, ...who };
  assert.match((await post('northside', 'hold', { ...stay, nights: 1 })).error, /at least 2 nights/);
  const a = await post('northside', 'hold', stay);
  assert.ok(a.redirect, JSON.stringify(a));
  const cs = fake.stripe.filter((x) => x.path === '/v1/checkout/sessions').at(-1);
  assert.equal(cs.body['line_items[0][price_data][unit_amount]'], '54000');
  assert.equal(cs.body['payment_intent_data[setup_future_usage]'], 'off_session'); // the card is kept for the hold
  assert.ok((await post('northside', 'hold', { ...stay, checkin: addDays(D, 6), nights: 2, email: 'b@example.com' })).redirect);
  assert.equal((await post('northside', 'hold', { ...stay, checkin: addDays(D, 7), nights: 2, email: 'c@example.com' })).taken, true);
  const after = await getJ(`/v1/northside/nights?service=stay&from=${addDays(D, 5)}&days=4`);
  assert.deepEqual(after.days.map((d) => d.free.length), [1, 0, 0, 2]); // both check out on the 4th morning, cleaned by 4 pm
  await pay('northside', a.redirect);
  const b = await row("SELECT * FROM bookings WHERE service_id = 'stay' AND status = 'confirmed'");
  assert.equal(b.start_ts, zonedTs(addDays(D, 5), 960, TZ));
  assert.equal(b.end_ts, zonedTs(addDays(D, 8), 660, TZ));
  assert.equal(b.hold_cents, 30000);
  // The day before arrival the hold goes on the card; staff take part of it; the rest is released.
  await db.prepare('UPDATE bookings SET start_ts = ? WHERE id = ?').bind(Math.floor(Date.now() / 1000) + 3600, b.id).run();
  await cron();
  const held = await row('SELECT hold_status, hold_pi FROM bookings WHERE id = ?', b.id);
  assert.equal(held.hold_status, 'held');
  const auth = fake.stripe.find((x) => x.path === '/v1/payment_intents' && x.body.capture_method === 'manual');
  assert.equal(auth.body.amount, '30000');
  assert.equal(auth.body.off_session, 'true');
  const cookie = await signIn('rae@northside.test');
  const today = await (await get('/app', { headers: { cookie } })).text();
  assert.match(today, /\$300\.00 hold on card/);
  const claim = await mf.dispatchFetch(`${ORIGIN}/app/booking/${b.id}/claim`, { method: 'POST', redirect: 'manual', headers: { cookie, origin: ORIGIN }, body: new URLSearchParams({ amount: '120' }) });
  assert.match(decodeURIComponent(claim.headers.get('location')), /Took \$120\.00 from the hold/);
  const cap = fake.stripe.find((x) => x.path.endsWith('/capture'));
  assert.equal(cap.body.amount_to_capture, '12000');
  assert.equal(cap.body.application_fee_amount, '120');
  assert.equal((await row("SELECT hold_status FROM bookings WHERE id = ?", b.id)).hold_status, 'claimed');
  assert.ok(await row("SELECT id FROM payments WHERE booking_id = ? AND kind = 'hold' AND amount_cents = 12000", b.id));
});

test('a stay with nothing due now still saves the card for the hold (Checkout in setup mode)', async () => {
  await db.prepare("UPDATE businesses SET pct = 0 WHERE id = 'bN'").run();
  const r = await post('northside', 'hold', { service: 'stay', checkin: addDays(D, 30), nights: 2, ...who, email: 'setup@example.com' });
  assert.ok(r.redirect, JSON.stringify(r));
  assert.equal(fake.stripe.filter((x) => x.path === '/v1/checkout/sessions').at(-1).body.mode, 'setup');
  await pay('northside', r.redirect);
  const b = await row("SELECT b.status, c.stripe_pm FROM bookings b JOIN customers c ON c.id = b.customer_id WHERE c.email = 'setup@example.com'");
  assert.deepEqual([b.status, b.stripe_pm], ['confirmed', 'pm_1']);
  await db.prepare("UPDATE businesses SET pct = 100 WHERE id = 'bN'").run();
});

test('sessions: places left, a guardian confirms, a family takes two of three places, the session fills', async () => {
  const list = await getJ('/v1/northside/sessions?service=camp');
  assert.equal(list.sessions[0].spots, 3);
  const camp = { service: 'camp', session: 's1', qty: 2, ...who };
  assert.match((await post('northside', 'hold', camp)).error, /parent or guardian/);
  const r = await post('northside', 'hold', { ...camp, guardian: true });
  assert.ok(r.redirect, JSON.stringify(r));
  assert.equal(fake.stripe.filter((x) => x.path === '/v1/checkout/sessions').at(-1).body['line_items[0][price_data][unit_amount]'], '57000');
  assert.equal((await getJ('/v1/northside/sessions?service=camp')).sessions[0].spots, 1);
  assert.match((await post('northside', 'hold', { ...camp, guardian: true, email: 'b@example.com' })).error, /just filled up/);
  const b = await row("SELECT * FROM bookings WHERE service_id = 'camp'");
  assert.equal(JSON.parse(b.answers).guardian.name, 'Jess Arden');
  assert.equal((await row('SELECT COUNT(*) AS n FROM occupancy WHERE booking_id = ?', b.id)).n, 2 * 5 * 6 * 12); // two places, five days, 9 to 3
});

test('locations: each with its own rooms and hours; the booking page asks where first', async () => {
  const cfg = await getJ('/v1/twoplaces/config');
  assert.deepEqual(cfg.locations.map((l) => l.name), ['Downtown', 'Eastside']);
  const down = await getJ(`/v1/twoplaces/week?service=room&from=${D}&loc=L1`);
  const east = await getJ(`/v1/twoplaces/week?service=room&from=${D}&loc=L2`);
  assert.ok(down.days[0].slots.every((s) => s.staff.join() === 'r1' && s.start >= at(540) && s.start + 3600 <= at(720))); // downtown's own 9 to 12
  assert.ok(east.days[0].slots.every((s) => s.staff.join() === 'r2'));
  assert.ok(east.days[0].slots.some((s) => s.start === at(480))); // east keeps the business's 8 to 6
  const r = await post('twoplaces', 'hold', { service: 'room', start: at(600), location: 'L1', ...who });
  assert.ok(r.redirect);
  assert.match(JSON.parse((await row("SELECT answers FROM bookings WHERE business_id = 'bL'")).answers).location, /Downtown, 1 Main St/);
});

test('close time: a rain-out turns a court\'s bookings into credit, tells each client, and blocks the day', async () => {
  const r = await post('northside', 'hold', { service: 'court', start: at(600, 9), staff: 'c2', ...who, email: 'rain@example.com' });
  await pay('northside', r.redirect);
  const cookie = await signIn('rae@northside.test');
  const res = await mf.dispatchFetch(`${ORIGIN}/app/close-time`, { method: 'POST', redirect: 'manual', headers: { cookie, origin: ORIGIN }, body: new URLSearchParams({ what: 'c2', date: addDays(D, 9), bookings: 'credit', reason: 'Rain-out' }) });
  assert.match(decodeURIComponent(res.headers.get('location')), /1 of 1 booking in that time turned into credit/);
  const c = await row("SELECT credit_cents FROM customers WHERE email = 'rain@example.com'");
  assert.equal(c.credit_cents, 3000);
  assert.match(fake.mail.filter((m) => m.to[0] === 'rain@example.com').at(-1).text, /cancelled \(Rain-out\)[\s\S]*saved as credit/);
  const w = await getJ(`/v1/northside/week?service=court&from=${addDays(D, 9)}`);
  assert.ok(w.days[0].slots.every((s) => !s.staff.includes('c2')));
  assert.ok(w.days[0].slots.some((s) => s.staff.includes('c1')));
});

test('every industry preset sets up from Setup in one click, and its booking page answers', async () => {
  const cookie = await signIn('rae@northside.test');
  for (const key of Object.keys(PRESETS)) {
    await db.prepare("UPDATE businesses SET trade = ? WHERE id = 'bN'").bind(key === 'custom' ? 'hair' : 'custom').run(); // a different trade, so this one's preset applies
    const form = { name: 'Northside Courts', slug: 'northside', trade: key, tz: TZ, theme: 'bone', accent: '#2f5d50', lead_minutes: '60', window_days: '60', step_minutes: '30' };
    await mf.dispatchFetch(`${ORIGIN}/app/setup/business`, { method: 'POST', redirect: 'manual', headers: { cookie, origin: ORIGIN }, body: new URLSearchParams(form) });
    const before = (await row("SELECT COUNT(*) AS n FROM services WHERE business_id = 'bN' AND active = 1")).n;
    const added = await mf.dispatchFetch(`${ORIGIN}/app/setup/examples`, { method: 'POST', redirect: 'manual', headers: { cookie, origin: ORIGIN } });
    assert.equal(added.status, 303, key);
    assert.equal((await row("SELECT COUNT(*) AS n FROM services WHERE business_id = 'bN' AND active = 1")).n - before, PRESETS[key].services.length, key);
    assert.equal((await row("SELECT pct FROM businesses WHERE id = 'bN'")).pct, PRESETS[key].pct, key);
  }
  const cfg = await getJ('/v1/northside/config');
  for (const s of cfg.services) {
    assert.ok(s.who.length, `${s.name} books someone`);
    const path = s.unit === 'night' ? `/v1/northside/nights?service=${s.id}&from=${D}` : s.unit === 'session' ? `/v1/northside/sessions?service=${s.id}` : `/v1/northside/week?service=${s.id}&from=${D}`;
    assert.equal((await get(path)).status, 200, s.name);
  }
  const setup = await (await get('/app/setup', { headers: { cookie } })).text();
  assert.match(setup, /Courts, rooms and equipment[\s\S]*Close time[\s\S]*Locations[\s\S]*Travel and delivery/, 'resources with Services; the rest under Schedule');
  assert.equal((setup.match(/href="\/app\/page#svc=/g) || []).length, cfg.services.length, 'each service links to its settings in the page editor');
});

test('service options in Setup: plain lines are saved and shown back; a mistake is named and nothing changes', async () => {
  const cookie = await signIn('rae@northside.test');
  const send = (data) => mf.dispatchFetch(`${ORIGIN}/app/setup/service/deliv/opts`, { method: 'POST', redirect: 'manual', headers: { cookie, origin: ORIGIN }, body: new URLSearchParams(data) });
  const good = await send({ who_van: 'on', unit: 'slot', place: 'route', mile: '2.25', partyMax: '1', window: '60', fields: 'Weight | number | lb | max 200\nFragile | check | +$15', peak: 'Sat-Sun 8 am to 6 pm $45', starts: '' });
  assert.match(decodeURIComponent(good.headers.get('location')), /options saved/);
  const o = JSON.parse((await row("SELECT opts FROM services WHERE id = 'deliv'")).opts);
  assert.deepEqual([o.who, o.place, o.mileCents, o.window, o.fields.length, o.peak[0].cents], [['van'], 'route', 225, 60, 2, 4500]);
  const bad = await send({ who_van: 'on', unit: 'slot', place: 'route', fields: 'Weight | heavy' });
  assert.match(decodeURIComponent(bad.headers.get('location')), /Questions: write/);
  assert.equal(JSON.parse((await row("SELECT opts FROM services WHERE id = 'deliv'")).opts).fields.length, 2);
});

async function signIn(email) {
  await mf.dispatchFetch(`${ORIGIN}/app/login`, { method: 'POST', body: new URLSearchParams({ email }), headers: { origin: ORIGIN } });
  const link = fake.mail.filter((m) => m.to[0] === email && /sign-in link/.test(m.subject)).at(-1);
  const res = await get(new URL(/https?:\/\/\S+/.exec(link.text)[0]).pathname + new URL(/https?:\/\/\S+/.exec(link.text)[0]).search, { redirect: 'manual' });
  return res.headers.get('set-cookie').split(';')[0];
}

test('a client\'s export carries their booking details; deleting them clears addresses, answers and signatures, keeps the amounts', async () => {
  const c = await row("SELECT id FROM customers WHERE email = 'jess@example.com' AND business_id = 'bN'");
  const deliv = await row("SELECT id FROM bookings WHERE service_id = 'deliv' AND customer_id = ?", c.id);
  await db.prepare("UPDATE bookings SET status = 'completed', end_ts = 1 WHERE customer_id = ?").bind(c.id).run(); // nothing upcoming, nothing owed
  await db.prepare("UPDATE payments SET status = 'paid' WHERE booking_id IN (SELECT id FROM bookings WHERE customer_id = ?)").bind(c.id).run();
  const cookie = await signIn('rae@northside.test');
  const exp = await (await get(`/app/client/${c.id}/export`, { headers: { cookie } })).json();
  const d = exp.bookings.find((b) => b.id === deliv.id);
  assert.equal(d.details.pickup, '1 Main St, Salt Lake City, UT 84102');
  assert.ok(d.price_lines.length >= 3);
  const del = await mf.dispatchFetch(`${ORIGIN}/app/client/${c.id}/delete`, { method: 'POST', redirect: 'manual', headers: { cookie, origin: ORIGIN }, body: new URLSearchParams({ sure: 'on' }) });
  assert.equal(del.status, 303);
  const after = await rows('SELECT answers, price_cents FROM bookings WHERE customer_id = ?', c.id);
  assert.ok(after.every((b) => !b.answers || b.answers === '{"deleted":true}'));
  assert.ok(!after.some((b) => /Main St|Jess Arden|life jacket/.test(b.answers || '')));
  assert.ok(after.some((b) => b.price_cents === 12000)); // amounts stay for the business's accounts
});

test('the showcase demos load (twice, safely), are ready, and answer without saving anything', async () => {
  const sql = readFileSync('migrations/showcase-industries.sql', 'utf8').replace(/--.*$/gm, '').split(';').map((x) => x.trim()).filter(Boolean);
  await db.prepare("UPDATE businesses SET slug = 'northside-test' WHERE id = 'bN'").run(); // the test business borrowed a demo's address
  for (let i = 0; i < 2; i++) for (const s of sql) await db.prepare(s).run();
  for (const slug of ['northside', 'marigold', 'pinecone', 'tamarack', 'ridgeline', 'field-yoga', 'saltbox', 'juniper', 'willow']) {
    const cfg = await getJ(`/v1/${slug}/config`);
    assert.ok(cfg.ready && cfg.demo, slug);
    const s = cfg.services[0];
    const path = s.unit === 'night' ? `/v1/${slug}/nights?service=${s.id}&from=${D}` : s.unit === 'session' ? `/v1/${slug}/sessions?service=${s.id}` : `/v1/${slug}/week?service=${s.id}&from=${D}&len=${s.minutes}`;
    const r = await getJ(path);
    assert.ok((r.days && r.days.some((d) => (d.slots || d.free).length)) || r.sessions?.some((x) => x.spots), `${slug} has openings`);
  }
  const n = (await row('SELECT COUNT(*) AS n FROM bookings')).n;
  assert.deepEqual(await post('northside', 'hold', { service: 'showcase-northside-court', start: at(600), ...who }), { demo: true });
  assert.deepEqual(await post('marigold', 'ask', { service: 'showcase-marigold-deliv', name: 'Kim', email: 'kim@example.com' }), { demo: true });
  assert.equal((await row('SELECT COUNT(*) AS n FROM bookings')).n, n);
  const q = await post('marigold', 'quote', { service: 'showcase-marigold-deliv', pickup: '1 Main, SLC, UT 84101', dropoff: '2 Elm, SLC, UT 84106', answers: { weight: 80, what_it_is: 'Furniture', delivery: 'Rush within 2 hours' } });
  assert.equal(q.total, 3500 + 750 + 6000 + 4000 + 800);
  // Ridgeline: a full day costs less than four two-hour rides.
  assert.equal((await post('ridgeline', 'quote', { service: 'showcase-ridgeline-bike', len: 480 })).total, 11000);
  // Willow: four tabs on one calendar; the massage needs a therapist and a room, yoga sells packs and keeps a waitlist.
  const w = await getJ('/v1/willow/config');
  assert.deepEqual(w.categories.map((c) => c.name), ['Consultations', 'Coaching', 'Massage', 'Yoga']);
  const by = Object.fromEntries(w.services.map((s) => [s.id.replace('showcase-willow-', ''), s]));
  assert.equal(by.consult.phone, 'required');
  assert.match(by.coach.sessionText, /Google Meet/);
  assert.deepEqual([by.yoga.waitlist, by.yoga.pack.count], [true, 10]);
  const m = await getJ(`/v1/willow/week?service=showcase-willow-m60&from=${D}`);
  assert.ok(m.days.some((d) => d.slots.length), 'massage has openings with a free therapist and a free room');
  assert.deepEqual(await post('willow', 'pack', { service: 'showcase-willow-yoga', name: 'Kim', email: 'kim@example.com' }), { demo: true });
  assert.equal((await row('SELECT COUNT(*) AS n FROM packs')).n, 0);
  // Willow's demo member code shows member pricing; the members-only evening is locked without it.
  assert.deepEqual((await getJ('/v1/willow/config')).plans.map((p) => p.name), ['Willow Unlimited', 'Massage club']);
  assert.equal((await getJ('/v1/willow/member?code=demo2026')).left, -1);
  const inc = await post('willow', 'quote', { service: 'showcase-willow-yoga', memberCode: 'DEMO2026' });
  assert.deepEqual([inc.total, inc.memberVisits], [0, 1]);
  assert.match((await post('willow', 'quote', { service: 'showcase-willow-restore' })).error, /Members only/);
  assert.deepEqual(await post('willow', 'join', { plan: 'showcase-willow-unlimited', name: 'Kim', email: 'kim@example.com' }), { demo: true });
  // Kestrel: three membership levels with their own prices and discounts by tab, and hidden tabs a member's code reveals.
  const k = await getJ('/v1/kestrel/config');
  assert.equal(k.ready, true);
  assert.deepEqual(k.categories.map((c) => c.name), ['Testing', 'Certification', 'Compliance', 'Seminar'], 'hidden tabs stay out of the public config');
  assert.ok(!k.services.some((s) => /verify|webinar/.test(s.id)));
  assert.deepEqual(k.plans.map((p) => [p.name, p.price, p.interval]), [['Individual', 45000, 'year'], ['Laboratory', 75000, 'year'], ['Corporate', 145000, 'year']], 'Liaison is added by hand, not sold');
  // (a plan's own description may name them: Corporate's does, like a pricing page)
  assert.doesNotMatch(await (await get('/b/kestrel')).text(), /showcase-kestrel-(webinar|verify)|Verify how your lab|For Corporate members\./, 'nor on the booking page');
  const [ind, lab, corp] = await Promise.all(['memberdemo26', 'LABDEMO26', 'CORPDEMO26'].map((c) => getJ(`/v1/kestrel/member?code=${c}`)));
  assert.deepEqual([ind.services.length, ind.categories.map((c) => c.name)], [0, []]);
  // Verification is a tab with a sub-tab per method; each sub-tab names its parent.
  const subs = ['ISO 22196', 'AATCC TM100', 'ASTM E2149', 'ASTM E3160', 'JIS L1902', 'ISO 20743', 'JIS Z2801'];
  assert.deepEqual([lab.services.length, lab.categories.map((c) => c.name)], [7, ['Verification', ...subs]]);
  assert.deepEqual([corp.services.length, corp.categories.map((c) => c.name)], [8, ['Verification', ...subs, 'Training']]);
  assert.ok(lab.categories.slice(1).every((c) => c.parent === 'Verification'));
  assert.ok(!k.staff.some((x) => x.name === 'Webinar seats'), 'a resource only hidden services use comes with them');
  assert.deepEqual([lab.staff, corp.staff.map((x) => [x.name, x.capacity])], [[], [['Webinar seats', 1000]]]);
  // The Sample Evaluation Request: tests ticked from the price list, member prices, Corporate's 20% off those, and priority +30% for Corporate only.
  const serFields = k.services.find((s) => s.id === 'showcase-kestrel-ser').fields, fid = (l) => serFields.find((x) => x.label.startsWith(l)).id;
  assert.equal(new Set(serFields.map((x) => x.id)).size, serFields.length);
  const ser = { [fid('Company')]: 'Acme Textiles', [fid('Address')]: '1 Mill St', [fid('Tests')]: ['AATCC TM100-2019', 'ISO 22196:2011'], [fid('Antimicrobial')]: 'Silver chloride', [fid('Global')]: ['US EPA'],
    [fid('Application method')]: 'Pad', [fid('Intended addition')]: '0.5%', [fid('Substrate')]: '100% polyester', [fid('Intended end-use')]: 'Athletic socks', [fid('Samples')]: '#1 Control\n#2 Treated' };
  const sq = (extra, code) => post('kestrel', 'quote', { service: 'showcase-kestrel-ser', answers: { ...ser, ...extra }, memberCode: code });
  assert.equal((await sq({})).total, 31500 + 27800, 'list prices');
  assert.equal((await sq({}, 'MEMBERDEMO26')).total, 31500 + 27800, 'Individual: no member prices on tests');
  assert.equal((await sq({}, 'LABDEMO26')).total, 41500);
  assert.equal((await sq({}, 'CORPDEMO26')).total, 33200, '$220 member, 20% off: $176');
  assert.equal((await sq({ [fid('Priority')]: 'Priority' }, 'CORPDEMO26')).total, 33200 + 9960, 'priority adds 30% to what Corporate pays');
  assert.equal((await sq({ [fid('Priority')]: 'Priority' }, 'LABDEMO26')).total, 41500, 'priority is a Corporate question');
  assert.equal((await sq({ [fid('Durability')]: 10 }, 'LABDEMO26')).total, 41500 + 1450, 'member price per wash');
  assert.match((await sq({ [fid('Tests')]: [] })).incomplete, /Choose tests/);
  assert.deepEqual(await post('kestrel', 'order', { service: 'showcase-kestrel-ser', answers: ser, name: 'Kim', email: 'kim@example.com' }), { demo: true });
  // A service with its own member price: the tab's discount comes off that price ($395 list, $275 member, $220 Corporate).
  const coc = (code) => post('kestrel', 'quote', { service: 'showcase-kestrel-coc', answers: { company_name: 'Acme', product_or_article: 'Socks', claim_to_certify: 'Reduces odor' }, memberCode: code });
  assert.deepEqual(await Promise.all([undefined, 'MEMBERDEMO26', 'LABDEMO26', 'CORPDEMO26'].map(async (c) => (await coc(c)).total)), [39500, 39500, 27500, 22000]);
  assert.deepEqual([ind.prices, lab.prices], [false, true]);
  // Verification: its own form (no sample), hidden, free for Laboratory and up; the double-check must be ticked.
  const v = lab.services.find((s) => s.id === 'showcase-kestrel-verify-iso-22196-2011');
  for (const x of lab.services) assert.equal(new Set(x.fields.map((y) => y.id)).size, x.fields.length, `${x.name}: every question keeps its own answer`);
  assert.deepEqual(lab.services.map((x) => x.name).sort(), ['AATCC TM100-2019', 'ASTM E2149-20', 'ASTM E3160-18', 'ISO 20743:2021', 'ISO 22196:2011', 'JIS L1902:2015', 'JIS Z2801:2012']);
  assert.equal(new Set(v.fields.map((x) => x.id)).size, v.fields.length, 'every question keeps its own answer');
  const filled = Object.fromEntries(v.fields.map((x) => [x.id, x.type === 'choice' ? x.options[0].label : x.type === 'multi' ? [x.options[0].label] : x.type === 'number' ? 12 : x.type === 'check' ? true : 'KA']));
  const vq = (answers, code) => post('kestrel', 'quote', { service: v.id, answers, memberCode: code });
  assert.match((await vq(filled)).error, /Members only/);
  assert.match((await vq(filled, 'MEMBERDEMO26')).error, /Not included in Individual/);
  assert.ok(lab.services.every((x) => x.form && x.price === 0 && x.category !== 'Testing'), 'a form, not a sample order or an add-on to one');
  for (const code of ['LABDEMO26', 'CORPDEMO26']) { const r = await vq(filled, code); assert.deepEqual([r.error, r.incomplete, r.total, r.memberVisits], [null, null, 0, 0], code); }
  assert.deepEqual([lab.invoiceDays, corp.invoiceDays, ind.invoiceDays], [30, 30, 0], 'Laboratory and up may pay orders by invoice');
  const tick = v.fields.find((x) => x.type === 'check').id;
  assert.match((await vq({ ...filled, [tick]: false }, 'LABDEMO26')).incomplete, /Tick "I have double-checked/);
  // The Annual Seminar: 100 seats on March 1; members save 10, 15 or 20%.
  const sem = (code) => post('kestrel', 'quote', { service: 'showcase-kestrel-seminar', qty: 2, answers: { guest_names: 'Kim\nLee' }, memberCode: code });
  assert.deepEqual(await Promise.all([undefined, 'MEMBERDEMO26', 'LABDEMO26', 'CORPDEMO26'].map(async (c) => (await sem(c)).total)), [53000, 47700, 45050, 42400]);
  const ss = await getJ('/v1/kestrel/sessions?service=showcase-kestrel-seminar');
  assert.deepEqual(ss.sessions.map((x) => [x.label, x.spots]), [['Annual Seminar 2027, The H Hotel, Midland, Michigan', 100]]);
  // The Annual Training Webinar: Corporate only, included.
  const web = (code) => post('kestrel', 'quote', { service: 'showcase-kestrel-webinar', answers: { attendee_names_and_emails: 'Kim, kim@example.com' }, memberCode: code });
  assert.deepEqual([(await web('CORPDEMO26')).total, (await web('CORPDEMO26')).memberVisits], [0, 1]);
  assert.match((await web('LABDEMO26')).error, /Not included in Laboratory/);
});
