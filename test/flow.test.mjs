// End-to-end: the real worker on workerd with a local D1, and fake Stripe, Google and email servers.
import test, { before, after } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { createHmac } from 'node:crypto';
import { createServer } from 'node:net';
import { Miniflare } from 'miniflare';
import { seal } from '../src/util.js';
import { zonedTs, addDays, local } from '../src/time.js';

const TZ = 'America/Denver', KEY = 'test-signing-key-0123456789';
const fake = { stripe: [], google: [], mail: [], bizMail: [], twilio: [], paid: new Set(), decline: false, gEvents: [], busyA: [], openA: [], openErr: false, fbDown: false, n: 0 };
const jsonRes = (d, s = 200) => new Response(JSON.stringify(d), { status: s, headers: { 'content-type': 'application/json' } });

async function outbound(req) {
  const u = new URL(req.url), body = req.method === 'GET' ? null : await req.text();
  if (u.host === 'stripe.test') {
    fake.stripe.push({ method: req.method, path: u.pathname, body: body ? Object.fromEntries(new URLSearchParams(body)) : null, account: req.headers.get('stripe-account'), idem: req.headers.get('idempotency-key') });
    const p = u.pathname;
    if (p === '/v1/accounts' ) return jsonRes({ id: 'acct_new' });
    if (p === '/v1/account_links') return jsonRes({ url: 'https://connect.test/onboard' });
    if (p.startsWith('/v1/accounts/')) return jsonRes({ charges_enabled: true, capabilities: { card_payments: 'active' } });
    if (p === '/v1/checkout/sessions') { const id = `cs_${++fake.n}`; return jsonRes({ id, url: `https://checkout.test/${id}` }); }
    if (p.startsWith('/v1/checkout/sessions/')) { const id = p.split('/').pop(); return jsonRes({ id, payment_status: fake.paid.has(id) ? 'paid' : 'unpaid', customer: 'cus_1', payment_intent: { id: `pi_${id}`, payment_method: 'pm_1' } }); }
    if (p === '/v1/payment_intents') return fake.decline ? jsonRes({ error: { message: 'Your card was declined.', code: 'card_declined' } }, 402) : jsonRes({ id: `pi_bal_${++fake.n}`, status: 'succeeded' });
    if (p === '/v1/refunds') { await new Promise((r) => setTimeout(r, 60)); return jsonRes({ id: 're_1' }); } // slow, so concurrent cancels overlap
    if (p.startsWith('/v1/customers/') && req.method === 'DELETE') return jsonRes({ id: p.split('/').pop(), deleted: true });
  }
  if (u.host === 'google.test') {
    fake.google.push({ method: req.method, path: u.pathname + u.search, body });
    if (u.pathname === '/oauth/token') return jsonRes({ access_token: 'ya29.test', refresh_token: 'refresh-new' });
    if (u.pathname === '/oauth/revoke') return jsonRes({});
    if (u.pathname === '/cal/freeBusy' && fake.fbDown) return jsonRes({ error: { message: 'Backend Error' } }, 503);
    if (u.pathname === '/cal/freeBusy') return jsonRes({ calendars: Object.fromEntries(JSON.parse(body).items.map(({ id }) =>
      [id, id === 'primary' ? { busy: fake.busyA } : fake.openErr ? { errors: [{ reason: 'notFound' }] } : { busy: fake.openA }])) });
    if (u.pathname === '/cal/calendars' && req.method === 'POST') return jsonRes({ id: 'open-cal-1', summary: JSON.parse(body).summary });
    if (u.pathname === '/cal/calendars/primary/events' && req.method === 'POST') return jsonRes({ id: `ev${++fake.n}`, hangoutLink: JSON.parse(body).conferenceData ? 'https://meet.google.com/abc-defg-hij' : undefined });
    if (u.pathname === '/cal/calendars/primary/events' && req.method === 'GET') return jsonRes({ items: fake.gEvents });
    if (u.pathname.startsWith('/cal/calendars/primary/events/')) return req.method === 'DELETE' ? new Response(null, { status: 204 }) : jsonRes({});
  }
  if (u.host === 'wp-biz.test') { // a business's own WordPress site with the Orrery plugin
    const ts = req.headers.get('x-orrery-timestamp'), sig = req.headers.get('x-orrery-signature');
    if (sig !== createHmac('sha256', 'biz-secret').update(`${ts}.${body}`).digest('hex')) return jsonRes({ code: 'orrery_bad_signature' }, 401);
    if (u.pathname === '/wp-json/orrery/v1/hello') return jsonRes({ site: 'https://wp-biz.test', from: 'hello@studio.test', from_name: 'Studio Sol' });
    if (u.pathname === '/wp-json/orrery/v1/mail') { fake.bizMail.push(JSON.parse(body)); return jsonRes({ sent: true }); }
  }
  if (u.host === 'mail.test') { // the WordPress Orrery plugin endpoint: every request must be signed
    const ts = req.headers.get('x-orrery-timestamp'), sig = req.headers.get('x-orrery-signature');
    if (sig !== createHmac('sha256', 'wp-mail-secret').update(`${ts}.${body}`).digest('hex') || Math.abs(Date.now() / 1000 - ts) > 300) return jsonRes({ code: 'orrery_bad_signature' }, 401);
    fake.mail.push(JSON.parse(body)); return jsonRes({ sent: true });
  }
  if (u.host === 'twilio.test') {
    const t = { method: req.method, path: u.pathname + u.search, body: body ? Object.fromEntries(new URLSearchParams(body)) : null, auth: req.headers.get('authorization') };
    fake.twilio.push(t);
    if (u.pathname.endsWith('/IncomingPhoneNumbers.json')) return jsonRes({ incoming_phone_numbers: u.searchParams.get('PhoneNumber') === '+18015550100' ? [{ sid: 'PN1' }] : [] });
    if (u.pathname.endsWith('/IncomingPhoneNumbers/PN1.json')) return jsonRes({ sid: 'PN1' });
    if (u.pathname.endsWith('/Calls.json')) return jsonRes({ sid: `CA${++fake.n}` }, 201);
    if (u.pathname.endsWith('/Messages.json')) return jsonRes({ sid: `SM${++fake.n}` }, 201);
  }
  return new Response('unexpected outbound ' + req.url, { status: 599 });
}

let mf, db, D, ORIGIN = 'http://orrery.test';
let MAILSEAL; // each test business sends through its own (fake) WordPress site
const MAILURL = 'http://mail.test/site/wp-json/orrery/v1/mail';
const at = (m, day = 0) => zonedTs(addDays(D, day), m, TZ);
const get = (path, init = {}) => mf.dispatchFetch(ORIGIN + path, init);
const post = (path, data) => mf.dispatchFetch(ORIGIN + path, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(data) });
const holdReq = (start, extra = {}) => post('/v1/studio-sol/hold', { service: 'svc1', start, name: 'Jess Arden', email: 'jess@example.com', ...extra }).then((r) => r.json());
const row = (sql, ...b) => db.prepare(sql).bind(...b).first();
const cron = async () => (await mf.getWorker()).scheduled({ cron: '* * * * *', scheduledTime: new Date(Date.UTC(2026, 0, 1, 0, 2)) });

before(async () => {
  mf = new Miniflare({
    modules: true, scriptPath: 'src/worker.js', modulesRoot: '.',
    modulesRules: [{ type: 'Text', include: ['**/*.client.js', '**/*.css'] }, { type: 'ESModule', include: ['**/*.js'] }, { type: 'Data', include: ['**/*.woff2'] }],
    compatibilityDate: '2026-09-01', d1Databases: ['DB'], outboundService: outbound,
    bindings: { SIGNING_KEY: KEY, STRIPE_SECRET_KEY: 'rk_test', STRIPE_API: 'http://stripe.test', GOOGLE_CLIENT_ID: 'gid', GOOGLE_CLIENT_SECRET: 'gsecret', GOOGLE_OAUTH: 'http://google.test/oauth', GOOGLE_API: 'http://google.test/cal', WP_MAIL_URL: 'http://mail.test/wp-json/orrery/v1/mail', WP_MAIL_SECRET: 'wp-mail-secret', MAIL_FROM: 'Orrery <b@arok.ai>', FEE_BPS: '100', BASE_URL: ORIGIN, TWILIO_API: 'http://twilio.test', SMTP_PLAIN: '1' }
  });
  db = await mf.getD1Database('DB');
  MAILSEAL = await seal(KEY, 'wp-mail-secret');
  for (const s of readFileSync('schema.sql', 'utf8').replace(/--.*$/gm, '').split(';').map((x) => x.trim()).filter(Boolean)) await db.prepare(s).run();
  D = addDays(local(Math.floor(Date.now() / 1000), TZ).date, 10);
  const sealed = await seal(KEY, 'refresh-a');
  await db.batch([
    db.prepare("INSERT INTO businesses (id, slug, name, tz, trade, pct, refund_rule, cutoff_hours, stripe_account, stripe_ready, about, dpa_version, dpa_accepted_at, created_at) VALUES ('biz1', 'studio-sol', 'Studio Sol', ?, 'hair', 50, 'refund', 24, 'acct_1', 1, 'Two chairs, no rush.', '2026-10-27', 1, 0)").bind(TZ),
    db.prepare("INSERT INTO staff (id, business_id, name, email, role, google_token) VALUES ('stA', 'biz1', 'Mara', 'mara@studio.test', 'owner', ?)").bind(sealed),
    db.prepare("INSERT INTO staff (id, business_id, name, email, role) VALUES ('stB', 'biz1', 'Theo', 'theo@studio.test', 'staff')"),
    db.prepare("INSERT INTO services (id, business_id, name, minutes, price_cents, buffer_after) VALUES ('svc1', 'biz1', 'Cut and colour', 60, 12000, 15)"),
    ...[0, 1, 2, 3, 4, 5, 6].map((d) => db.prepare('INSERT INTO hours (business_id, weekday, opens, closes) VALUES (?, ?, 540, 1020)').bind('biz1', d))
  ]);
  await db.prepare("UPDATE businesses SET mail_url = ?, mail_secret = ?, mail_from = 'hello@studio.test' WHERE id = 'biz1'").bind(MAILURL, MAILSEAL).run();
});
after(() => mf.dispose());

test('booking page is server-rendered with schema.org data; robots and embed served', async () => {
  const page = await (await get('/b/studio-sol')).text();
  assert.match(page, /"@type":"HairSalon"/);
  assert.match(page, /Cut and colour/);
  assert.match(page, /\$120\.00, 1 hr/);
  assert.match(page, /50% of the price is due when you book and is refunded if you cancel at least 24 hours ahead/);
  assert.match(await (await get('/robots.txt')).text(), /Disallow: \/app/);
  assert.match(await (await get('/embed.js')).text(), /data-orrery/);
  assert.doesNotMatch(page, /fonts\.googleapis|fonts\.gstatic/);
  const font = await get('/static/fonts/host-grotesk-400.woff2');
  assert.equal(font.headers.get('content-type'), 'font/woff2');
  assert.ok((await font.arrayBuffer()).byteLength > 10000);
  assert.match(await (await get('/b/studio-sol/about.txt')).text(), /Cut and colour: \$120\.00/);
  assert.equal((await get('/b/nope')).status, 404);
  assert.match(page, /Monday to Sunday, 9:00 am to 5:00 pm/);
});

test('impact page and JSON are public, cacheable, and aggregate only', async () => {
  const res = await get('/v1/impact');
  assert.equal(res.headers.get('cache-control'), 'public, max-age=3600');
  assert.equal(res.headers.get('access-control-allow-origin'), '*');
  const d = await res.json();
  assert.equal(d.counts.orrery.withheld, true, 'one test business is below the privacy threshold');
  assert.equal(d.estimates.orrery, undefined);
  assert.ok(d.errors.some((e) => /GitHub/.test(e)), 'unreachable GitHub is reported, not guessed');
  const page = await (await get('/impact')).text();
  assert.match(page, /<title>Impact: AROK\.AI<\/title>/);
  assert.match(page, /Figures appear once 3 businesses/);
  assert.match(page, /\/static\/orrery\.css/);
});

test('a closed day points to the next opening', async () => {
  const closed = addDays(D, 5), wd = local(zonedTs(closed, 720, TZ), TZ).weekday;
  await db.prepare('DELETE FROM hours WHERE business_id = ? AND weekday = ?').bind('biz1', wd).run();
  const d = await (await get(`/v1/studio-sol/slots?service=svc1&date=${closed}`)).json();
  assert.equal(d.slots.length, 0);
  assert.equal(d.next, addDays(D, 6));
  await db.prepare('INSERT INTO hours (business_id, weekday, opens, closes) VALUES (?, ?, 540, 1020)').bind('biz1', wd).run();
});

test('slots respect Google busy time for the connected staff member', async () => {
  fake.busyA = [{ start: new Date(at(600) * 1000).toISOString(), end: new Date(at(660) * 1000).toISOString() }];
  const d = await (await get(`/v1/studio-sol/slots?service=svc1&date=${D}`)).json();
  const ten = d.slots.find((s) => s.start === at(600));
  assert.equal(ten.staff, 'stB');
  assert.equal(d.slots.find((s) => s.start === at(660)).note, '2 people free'); // 9:00 plus its buffer touches A's busy time
  assert.match(d.plan.sentence, /^Pay \$60\.00 today, refundable until 24 hours before, to hold \{when\}\. Pay \$60\.00 when your appointment ends\.$/);
  const onlyA = await (await get(`/v1/studio-sol/slots?service=svc1&date=${D}&staff=stA`)).json();
  assert.ok(!onlyA.slots.some((s) => s.start === at(600)));
  fake.busyA = [];
});

let first;
test('hold writes occupancy and opens Checkout with the fee and a saved card', async () => {
  first = await holdReq(at(540));
  assert.match(first.redirect, /^https:\/\/checkout\.test\/cs_/);
  const b = await row("SELECT * FROM bookings WHERE status = 'held'");
  assert.equal(b.now_cents, 6000);
  assert.equal(b.balance_cents, 6000);
  assert.equal((await row('SELECT COUNT(*) AS n FROM occupancy WHERE booking_id = ?', b.id)).n, 15); // 60 min + 15 buffer
  const cs = fake.stripe.find((c) => c.path === '/v1/checkout/sessions');
  assert.equal(cs.account, 'acct_1');
  assert.equal(cs.body['payment_intent_data[application_fee_amount]'], '60');
  assert.equal(cs.body['payment_intent_data[setup_future_usage]'], 'off_session');
  assert.equal(cs.body['line_items[0][price_data][unit_amount]'], '6000');
});

test('two staff means two holds fit; the third is refused; a race gives one winner', async () => {
  const second = await holdReq(at(540)); assert.ok(second.redirect, JSON.stringify(second));
  const third = await holdReq(at(540));
  assert.equal(third.taken, true);
  const race = await Promise.all([holdReq(at(840), { staff: 'stA' }), holdReq(at(840), { staff: 'stA' })]);
  assert.equal(race.filter((r) => r.redirect).length, 1);
  assert.equal(race.filter((r) => r.taken).length, 1);
});

let booking;
test('paid Checkout confirms: calendar event, confirmation email with manage link', async () => {
  booking = await row("SELECT * FROM bookings WHERE status = 'held' AND staff_id = 'stA' AND start_ts = ?", at(540));
  fake.paid.add(booking.checkout_session);
  const page = await (await get(`/b/studio-sol/done?b=${booking.id}&session=${booking.checkout_session}`)).text();
  assert.match(page, /You&#39;re booked|You're booked/);
  const b = await row('SELECT * FROM bookings WHERE id = ?', booking.id);
  assert.equal(b.status, 'confirmed');
  assert.ok(b.gcal_event);
  assert.equal((await row("SELECT status FROM payments WHERE booking_id = ? AND kind = 'now'", b.id)).status, 'paid');
  const mail = fake.mail.find((m) => m.to[0] === 'jess@example.com' && /^Booked/.test(m.subject));
  assert.match(mail.text, new RegExp(`/m/${b.manage_token}`));
  assert.match(mail.text, /Balance, charged when your appointment ends, \$60\.00/);
  booking = b;
});

test('client cancels early: refund under the rules, time freed, event removed', async () => {
  assert.match(await (await get(`/m/${booking.manage_token}`)).text(), /\$60\.00 goes back to your card/);
  const res = await get(`/m/${booking.manage_token}/cancel`, { method: 'POST' });
  assert.match(await res.text(), /Cancelled\. \$60\.00 is on its way back to your card\./);
  const r = fake.stripe.find((c) => c.path === '/v1/refunds');
  assert.equal(r.body.amount, '6000');
  assert.equal(r.body.refund_application_fee, 'true');
  assert.equal((await row('SELECT COUNT(*) AS n FROM occupancy WHERE booking_id = ?', booking.id)).n, 0);
  assert.ok(fake.google.some((g) => g.method === 'DELETE'));
});

async function confirmedBooking(minutes, day = 0) {
  const h = await holdReq(at(minutes, day), { staff: 'stB' });
  assert.ok(h.redirect, JSON.stringify(h));
  const b = await row("SELECT * FROM bookings WHERE status = 'held' AND start_ts = ? AND staff_id = 'stB'", at(minutes, day));
  fake.paid.add(b.checkout_session);
  await get(`/b/studio-sol/done?b=${b.id}`);
  return row('SELECT * FROM bookings WHERE id = ?', b.id);
}

test('balance is charged off-session after the appointment; a decline goes to Needs review', async () => {
  const ok = await confirmedBooking(660), bad = await confirmedBooking(780);
  await db.prepare("UPDATE payments SET due_ts = 1 WHERE booking_id = ? AND kind = 'balance'").bind(ok.id).run();
  await cron();
  const pi = fake.stripe.filter((c) => c.path === '/v1/payment_intents').at(-1);
  assert.equal(pi.body.amount, '6000');
  assert.equal(pi.body.application_fee_amount, '60');
  assert.equal(pi.body.off_session, 'true');
  assert.equal((await row('SELECT status FROM bookings WHERE id = ?', ok.id)).status, 'completed');
  fake.decline = true;
  await db.prepare("UPDATE payments SET due_ts = 1 WHERE booking_id = ? AND kind = 'balance'").bind(bad.id).run();
  await cron();
  fake.decline = false;
  assert.equal((await row("SELECT status FROM payments WHERE booking_id = ? AND kind = 'balance'", bad.id)).status, 'failed');
  assert.match((await row("SELECT message FROM reviews WHERE booking_id = ? AND kind = 'balance_failed'", bad.id)).message, /did not go through: Your card was declined/);
  assert.ok(fake.mail.some((m) => /Payment didn't go through/.test(m.subject)));
});

test('Google: a deleted event goes to review; a move to a free time is applied', async () => {
  const del = await confirmedBooking(600, 1);
  // stB has no Google; connect it now to exercise polling for this staff member
  await db.prepare("UPDATE staff SET google_token = ?, google_synced_at = 1 WHERE id = 'stB'").bind(await seal(KEY, 'refresh-b')).run();
  const mv = await confirmedBooking(900, 1);
  fake.gEvents = [
    { id: 'e1', status: 'cancelled', extendedProperties: { private: { orrery: '1', booking: del.id } } },
    { id: 'e2', status: 'confirmed', start: { dateTime: new Date(at(960, 1) * 1000).toISOString() }, end: { dateTime: new Date(at(1020, 1) * 1000).toISOString() }, extendedProperties: { private: { orrery: '1', booking: mv.id } } }
  ];
  await cron();
  fake.gEvents = [];
  assert.ok(await row("SELECT id FROM reviews WHERE booking_id = ? AND kind = 'google_deleted'", del.id));
  const moved = await row('SELECT start_ts FROM bookings WHERE id = ?', mv.id);
  assert.equal(moved.start_ts, at(960, 1));
  assert.ok(fake.mail.some((m) => /^New time/.test(m.subject)));
});

test('Google open time: Setup creates the calendar, only its events are bookable, and an unreadable calendar books nobody', async () => {
  const cookie = await signIn('mara@studio.test');
  const day = addDays(D, 3), at3 = (m) => zonedTs(day, m, TZ);
  const res = await form('/app/setup/staff/stA/avail', cookie, { avail: 'calendar' });
  assert.match(decodeURIComponent(res.headers.get('location')), /open for bookings/);
  assert.equal((await row("SELECT avail, open_cal FROM staff WHERE id = 'stA'")).open_cal, 'open-cal-1');
  assert.match(fake.google.find((g) => g.path === '/cal/calendars').body, /Studio Sol: open for bookings/);
  const noGoogle = await form('/app/setup/staff/stC/avail', cookie, { avail: 'calendar' });
  assert.match(decodeURIComponent(noGoogle.headers.get('location')), /Only the owner can change|connected first/);
  const theoToken = (await row("SELECT google_token FROM staff WHERE id = 'stB'")).google_token;
  fake.openA = [{ start: new Date(at3(1080) * 1000).toISOString(), end: new Date(at3(1200) * 1000).toISOString() }]; // 6 to 8 pm, after hours
  const d = await (await get(`/v1/studio-sol/slots?service=svc1&date=${day}&staff=stA`)).json();
  assert.deepEqual(d.slots.map((x) => x.start).filter((x) => x >= at3(1080)).slice(0, 1), [at3(1080)]);
  assert.ok(!d.slots.some((x) => x.start < at3(1080))); // her business-hours times are gone
  const theoSlots = await (await get(`/v1/studio-sol/slots?service=svc1&date=${day}&staff=stB`)).json();
  assert.ok(theoSlots.slots.some((x) => x.start === at3(600))); // Theo still follows business hours
  fake.openErr = true;
  const closed = await (await get(`/v1/studio-sol/slots?service=svc1&date=${day}&staff=stA`)).json();
  assert.equal(closed.slots.length, 0);
  await db.prepare("UPDATE staff SET google_synced_at = ? WHERE id = 'stA'").bind(Math.floor(Date.now() / 1000) - 3600).run();
  await cron();
  assert.match((await row("SELECT message FROM reviews WHERE business_id = 'biz1' AND kind = 'google_failed' AND resolved_at IS NULL")).message, /Mara's Google Calendar hasn't synced.*can't book them/);
  const today = await (await get('/app', { headers: { cookie } })).text();
  assert.match(today, /Google last synced 1 hours ago|Google last synced 60 minutes ago/);
  assert.match(today, /href="\/app\/google">Reconnect Google Calendar/);
  assert.match(today, /href="\/app\/google">Reconnect my Google Calendar/); // on the Needs review item
  // A Google hiccup while checking never replaces the calendar holding her open time.
  fake.openErr = false; fake.fbDown = true;
  const hiccup = await form('/app/setup/staff/stA/avail', cookie, { avail: 'calendar' });
  assert.match(decodeURIComponent(hiccup.headers.get('location')), /Couldn't set up the calendar/);
  assert.equal(fake.google.filter((g) => g.path === '/cal/calendars').length, 1);
  fake.fbDown = false;
  // Theo, not the owner, chooses for himself on Today, but not for Mara.
  const theo = await signIn('theo@studio.test');
  assert.match(await (await get('/app', { headers: { cookie: theo } })).text(), /action="\/app\/setup\/staff\/stB\/avail"/);
  assert.match(decodeURIComponent((await form('/app/setup/staff/stB/avail', theo, { avail: 'calendar' })).headers.get('location')), /^\/app\?flash=Done/);
  assert.match(decodeURIComponent((await form('/app/setup/staff/stA/avail', theo, { avail: 'hours' })).headers.get('location')), /Only the owner can change/);
  await db.prepare("UPDATE staff SET avail = 'hours' WHERE id = 'stB'").run();
  fake.openErr = false; fake.openA = [];
  await form('/app/setup/staff/stA/avail', cookie, { avail: 'hours' });
  assert.equal((await row("SELECT avail FROM staff WHERE id = 'stA'")).avail, 'hours');
  await cron(); // syncing again settles the alert by itself
  assert.equal(await row("SELECT id FROM reviews WHERE kind = 'google_failed' AND resolved_at IS NULL"), null);
  await db.prepare("UPDATE staff SET google_token = ? WHERE id = 'stB'").bind(theoToken).run();
});

test('an abandoned hold expires and frees the time', async () => {
  const h = await holdReq(at(720, 2), { staff: 'stB' });
  assert.ok(h.redirect);
  await db.prepare("UPDATE bookings SET hold_expires = 1 WHERE status = 'held'").run();
  await cron();
  assert.equal((await row("SELECT COUNT(*) AS n FROM bookings WHERE status = 'held'")).n, 0);
  assert.ok((await holdReq(at(720, 2), { staff: 'stB' })).redirect);
});

test('staff app: email sign-in, Needs review on Today, trade preset applies money rules', async () => {
  const blocked = await mf.dispatchFetch(`${ORIGIN}/app/login`, { method: 'POST', body: new URLSearchParams({ email: 'mara@studio.test' }), headers: { origin: 'http://evil.test' } });
  assert.equal(blocked.status, 403);
  await mf.dispatchFetch(`${ORIGIN}/app/login`, { method: 'POST', body: new URLSearchParams({ email: 'mara@studio.test' }), headers: { origin: ORIGIN } });
  const link = /\/app\/auth\?t=[^\s]+/.exec(fake.mail.at(-1).text)[0];
  const auth = await get(link, { redirect: 'manual' });
  const cookie = auth.headers.get('set-cookie').split(';')[0];
  const today = await (await get('/app', { headers: { cookie } })).text();
  assert.match(today, /Needs review/);
  assert.match(today, /deleted in Google Calendar/);
  assert.match(today, /Cancel and refund/);
  const save = await mf.dispatchFetch(`${ORIGIN}/app/setup/business`, { method: 'POST', redirect: 'manual', headers: { cookie, origin: ORIGIN }, body: new URLSearchParams({ name: 'Studio Sol', slug: 'studio-sol', trade: 'consulting', tz: TZ, theme: 'bone', accent: '#2f5d50', lead_minutes: '120', window_days: '60', step_minutes: '15', noshow_full: 'on' }) });
  assert.equal(save.status, 303);
  const biz = await row("SELECT pct, refund_rule, video FROM businesses WHERE id = 'biz1'");
  assert.deepEqual({ ...biz }, { pct: 100, refund_rule: 'refund', video: 1 });
  assert.equal((await get('/app', { redirect: 'manual' })).status, 303);
});

test('new business sign-up creates owner, hours and a booking page that says it is still setting up', async () => {
  await mf.dispatchFetch(`${ORIGIN}/app/login`, { method: 'POST', body: new URLSearchParams({ email: 'dana@juniper.test', business: 'Juniper House Calls' }), headers: { origin: ORIGIN } });
  assert.equal(await row("SELECT COUNT(*) AS n FROM businesses WHERE slug = 'juniper-house-calls'").then((r) => r.n), 0); // DPA not accepted
  await mf.dispatchFetch(`${ORIGIN}/app/login`, { method: 'POST', body: new URLSearchParams({ email: 'dana@juniper.test', business: 'Juniper House Calls', dpa: 'on' }), headers: { origin: ORIGIN } });
  assert.equal(await row("SELECT id FROM businesses WHERE slug = 'juniper-house-calls'"), null, 'nothing is created until the email is proven');
  const link = /\/app\/auth\?t=[^\s]+/.exec(fake.mail.findLast((m) => m.to[0] === 'dana@juniper.test').text)[0];
  const opened = await get(link, { redirect: 'manual' });
  assert.equal(opened.headers.get('location'), '/app/start');
  assert.match(opened.headers.get('set-cookie'), /orrery_s=/);
  const biz = await row("SELECT * FROM businesses WHERE slug = 'juniper-house-calls'");
  assert.ok(biz);
  assert.equal(biz.dpa_accepted_by, 'dana@juniper.test');
  assert.equal((await get(link, { redirect: 'manual' })).status, 400, 'a start link works once');
  assert.equal((await row("SELECT COUNT(*) AS n FROM businesses WHERE name = 'Juniper House Calls'")).n, 1);
  assert.equal((await row('SELECT COUNT(*) AS n FROM hours WHERE business_id = ?', biz.id)).n, 5);
  assert.match(await (await get('/b/juniper-house-calls')).text(), /still setting up online booking/);
});

async function signIn(email) {
  await mf.dispatchFetch(`${ORIGIN}/app/login`, { method: 'POST', body: new URLSearchParams({ email }), headers: { origin: ORIGIN } });
  const link = /\/app\/auth\?t=[^\s]+/.exec(fake.mail.filter((m) => m.to[0] === email).at(-1).text)[0];
  const res = await get(link, { redirect: 'manual' });
  assert.equal((await get(link, { redirect: 'manual' })).status, 400, 'sign-in links are single-use');
  return res.headers.get('set-cookie').split(';')[0];
}
const form = (path, cookie, data) => mf.dispatchFetch(`${ORIGIN}${path}`, { method: 'POST', redirect: 'manual', headers: { cookie, origin: ORIGIN }, body: new URLSearchParams(data) });

test('client data: emailed link, JSON export, deletion blocked by an upcoming booking', async () => {
  const r = await mf.dispatchFetch(`${ORIGIN}/d/studio-sol`, { method: 'POST', body: new URLSearchParams({ email: 'jess@example.com' }) });
  assert.match(await r.text(), /a link is on its way/);
  const link = /\/d\/studio-sol\/v\?t=[^\s]+/.exec(fake.mail.at(-1).text)[0];
  const page = await (await get(link)).text();
  assert.match(page, /There is an upcoming booking\. Cancel it first/);
  const t = new URL(ORIGIN + link).searchParams.get('t');
  const ex = await get(`/d/studio-sol/export?t=${encodeURIComponent(t)}`);
  assert.match(ex.headers.get('content-disposition'), /attachment/);
  const data = await ex.json();
  assert.equal(data.client.email, 'jess@example.com');
  assert.ok(data.bookings.length >= 3);
  assert.ok(await row("SELECT id FROM privacy_log WHERE kind = 'export' AND actor = 'client'"));
  const unknown = await mf.dispatchFetch(`${ORIGIN}/d/studio-sol`, { method: 'POST', body: new URLSearchParams({ email: 'nobody@example.com' }) });
  assert.match(await unknown.text(), /a link is on its way/); // same answer, no account probing
  assert.equal((await get('/d/studio-sol/v?t=forged.token')).status, 400);
});

test('client deletion removes name, email, saved card, calendar text and review notes; amounts stay', async () => {
  const past = Math.floor(Date.now() / 1000) - 30 * 86400;
  await db.batch([
    db.prepare("INSERT INTO customers (id, business_id, name, email, stripe_customer, stripe_pm) VALUES ('cusP', 'biz1', 'Pat Lee', 'pat@example.com', 'cus_pat', 'pm_pat')"),
    db.prepare("INSERT INTO bookings (id, business_id, staff_id, service_id, customer_id, start_ts, end_ts, status, manage_token, gcal_event, price_cents, now_cents, balance_cents, rules, created_at) VALUES ('bkP', 'biz1', 'stA', 'svc1', 'cusP', ?, ?, 'completed', 'mtP', 'evPat', 12000, 6000, 6000, '{}', ?)").bind(past, past + 3600, past),
    db.prepare("INSERT INTO payments (id, booking_id, kind, amount_cents, status, created_at) VALUES ('pyP', 'bkP', 'now', 6000, 'paid', ?)").bind(past),
    db.prepare("INSERT INTO reviews (id, business_id, booking_id, kind, message, created_at) VALUES ('rvP', 'biz1', 'bkP', 'sync_error', 'Pat Lee note', ?)").bind(past)
  ]);
  await mf.dispatchFetch(`${ORIGIN}/d/studio-sol`, { method: 'POST', body: new URLSearchParams({ email: 'pat@example.com' }) });
  const t = new URL(ORIGIN + /\/d\/studio-sol\/v\?t=[^\s]+/.exec(fake.mail.at(-1).text)[0]).searchParams.get('t');
  const done = await mf.dispatchFetch(`${ORIGIN}/d/studio-sol/delete`, { method: 'POST', body: new URLSearchParams({ t, sure: 'on' }) });
  assert.match(await done.text(), /Your name, email, phone and saved card are deleted/);
  const c = await row("SELECT * FROM customers WHERE id = 'cusP'");
  assert.equal(c.name, 'Deleted client');
  assert.equal(c.email, 'deleted-cusP@invalid');
  assert.equal(c.stripe_pm, null);
  assert.ok(c.deleted_at);
  assert.ok(fake.stripe.some((x) => x.method === 'DELETE' && x.path === '/v1/customers/cus_pat' && x.account === 'acct_1'));
  const patch = fake.google.find((g) => g.method === 'PATCH' && g.path.includes('evPat'));
  assert.match(patch.body, /deleted client/);
  assert.doesNotMatch(patch.body, /Pat/);
  assert.equal((await row("SELECT amount_cents FROM payments WHERE id = 'pyP'")).amount_cents, 6000);
  assert.equal(await row("SELECT id FROM reviews WHERE id = 'rvP'"), null);
  assert.ok(fake.mail.some((m) => m.to[0] === 'pat@example.com' && /were deleted/.test(m.subject)));
  assert.ok(fake.mail.some((m) => m.to[0] === 'mara@studio.test' && /deleted their details/.test(m.subject) && /pat@example.com/.test(m.text)), 'owner is told so they can erase copies elsewhere');
  assert.ok(await row("SELECT id FROM privacy_log WHERE kind = 'delete' AND actor = 'client' AND subject IS NOT NULL AND subject NOT LIKE '%@%'"));
});

test('retention expires old and never-completed clients, keeps current ones', async () => {
  const now = Math.floor(Date.now() / 1000), old = now - 4 * 365 * 86400, stale = now - 40 * 86400;
  await db.batch([
    db.prepare("INSERT INTO customers (id, business_id, name, email) VALUES ('cusOld', 'biz1', 'Old Client', 'old@example.com'), ('cusAb', 'biz1', 'Abandoned', 'ab@example.com'), ('cusNew', 'biz1', 'Recent', 'new@example.com')"),
    db.prepare("INSERT INTO bookings (id, business_id, staff_id, service_id, customer_id, start_ts, end_ts, status, manage_token, price_cents, now_cents, balance_cents, rules, created_at) VALUES ('bkOld', 'biz1', 'stB', 'svc1', 'cusOld', ?, ?, 'completed', 'mtOld', 1, 0, 0, '{}', ?)").bind(old, old + 3600, old),
    db.prepare("INSERT INTO bookings (id, business_id, staff_id, service_id, customer_id, start_ts, end_ts, status, manage_token, price_cents, now_cents, balance_cents, rules, created_at) VALUES ('bkAb', 'biz1', 'stB', 'svc1', 'cusAb', ?, ?, 'cancelled', 'mtAb', 1, 0, 0, '{}', ?)").bind(stale, stale + 3600, stale),
    db.prepare("INSERT INTO bookings (id, business_id, staff_id, service_id, customer_id, start_ts, end_ts, status, manage_token, price_cents, now_cents, balance_cents, rules, created_at) VALUES ('bkNew', 'biz1', 'stB', 'svc1', 'cusNew', ?, ?, 'completed', 'mtNew', 1, 0, 0, '{}', ?)").bind(stale, stale + 3600, stale)
  ]);
  await cron();
  assert.equal((await row("SELECT name FROM customers WHERE id = 'cusOld'")).name, 'Deleted client');
  assert.equal((await row("SELECT name FROM customers WHERE id = 'cusAb'")).name, 'Deleted client');
  assert.equal((await row("SELECT name FROM customers WHERE id = 'cusNew'")).name, 'Recent');
  assert.equal((await row("SELECT name FROM customers WHERE email = 'jess@example.com'")).name, 'Jess Arden');
  assert.equal((await row("SELECT COUNT(*) AS n FROM privacy_log WHERE kind = 'expire' AND actor = 'retention'")).n, 2);
});

test('owner: full export, client lookup and deletion, DPA gate, closing a business', async () => {
  const cookie = await signIn('mara@studio.test');
  const ex = await get('/app/export', { headers: { cookie } });
  const data = await ex.json();
  assert.ok(data.customers.some((c) => c.email === 'jess@example.com'));
  assert.ok(data.staff.every((s) => !('google_token' in s)));
  const found = await form('/app/client', cookie, { email: 'new@example.com' });
  assert.match(found.headers.get('location'), /^\/app\/client\/cusNew$/);
  assert.match(decodeURIComponent((await form('/app/client/cusNew/fix', cookie, { name: 'Jess', email: 'jess@example.com' })).headers.get('location')), /already uses/);
  assert.match(decodeURIComponent((await form('/app/client/cusNew/fix', cookie, { name: '', email: 'x' })).headers.get('location')), /valid email/);
  await form('/app/client/cusNew/fix', cookie, { name: 'Neve Ortiz', email: ' Neve@Example.com ' });
  assert.deepEqual({ ...(await row("SELECT name, email FROM customers WHERE id = 'cusNew'")) }, { name: 'Neve Ortiz', email: 'neve@example.com' });
  assert.equal((await form('/app/client/cusNew/delete', cookie, { sure: 'on' })).status, 303);
  assert.equal((await row("SELECT name FROM customers WHERE id = 'cusNew'")).name, 'Deleted client');

  await db.prepare("UPDATE businesses SET dpa_accepted_at = NULL WHERE id = 'biz1'").run();
  assert.match(await (await get('/b/studio-sol')).text(), /still setting up/);
  assert.match(await (await get('/app', { headers: { cookie } })).text(), /Accept the Data Processing Agreement/);
  await form('/app/dpa', cookie, {});
  assert.ok((await row("SELECT dpa_accepted_at FROM businesses WHERE id = 'biz1'")).dpa_accepted_at);

  const dana = await signIn('dana@juniper.test');
  assert.match((await form('/app/close', dana, { confirm: 'wrong' })).headers.get('location'), /Type/);
  const closed = await form('/app/close', dana, { confirm: 'juniper-house-calls' });
  assert.match(closed.headers.get('location'), /\/app\/login/);
  assert.equal(await row("SELECT id FROM businesses WHERE slug = 'juniper-house-calls'"), null);
  assert.equal(await row("SELECT id FROM staff WHERE email = 'dana@juniper.test'"), null);
  assert.match(decodeURIComponent((await form('/app/close', cookie, { confirm: 'studio-sol' })).headers.get('location')), /upcoming bookings?\. Cancel/);
});

// Phone sessions: a consultant on Twilio with Orrery bridging the call.
const TW_SID = 'AC' + '0'.repeat(32), TW_TOKEN = 'tw-auth-token';
const twilioPost = (path, params, token = TW_TOKEN) => {
  const url = ORIGIN + path;
  const sig = createHmac('sha1', token).update(url + Object.keys(params).sort().map((k) => k + params[k]).join('')).digest('base64');
  return mf.dispatchFetch(url, { method: 'POST', headers: { 'x-twilio-signature': sig }, body: new URLSearchParams(params) });
};
const minute = async () => (await mf.getWorker()).scheduled({ cron: '* * * * *', scheduledTime: new Date(Date.UTC(2026, 0, 1, 0, 0)) });

test('phone sessions: Twilio connect, phone on the form, invite and texts, bridged call, call back, reminders, cancel', async () => {
  await db.batch([
    db.prepare("INSERT INTO businesses (id, slug, name, tz, trade, pct, refund_rule, cutoff_hours, stripe_ready, dpa_version, dpa_accepted_at, created_at) VALUES ('biz2', 'northlight', 'Northlight', ?, 'consulting', 0, 'refund', 24, 0, '2026-10-27', 1, 0)").bind(TZ),
    db.prepare("INSERT INTO staff (id, business_id, name, email, role) VALUES ('stN', 'biz2', 'Ava Stone', 'ava@northlight.test', 'owner')"),
    db.prepare("INSERT INTO services (id, business_id, name, minutes, price_cents) VALUES ('svcN', 'biz2', 'Strategy call', 45, 0)"),
    ...[0, 1, 2, 3, 4, 5, 6].map((d) => db.prepare('INSERT INTO hours (business_id, weekday, opens, closes) VALUES (?, ?, 480, 1080)').bind('biz2', d))
  ]);
  await db.prepare("UPDATE businesses SET mail_url = ?, mail_secret = ? WHERE id = 'biz2'").bind(MAILURL, MAILSEAL).run();
  const cookie = await signIn('ava@northlight.test');
  assert.match(decodeURIComponent((await form('/app/twilio', cookie, { sid: TW_SID, token: TW_TOKEN, from: '(801) 555-0111' })).headers.get('location')), /isn't a number on that Twilio account/);
  assert.match(decodeURIComponent((await form('/app/twilio', cookie, { sid: TW_SID, token: TW_TOKEN, from: '(801) 555-0100' })).headers.get('location')), /Twilio connected/);
  const routed = fake.twilio.find((t) => t.path.endsWith('/IncomingPhoneNumbers/PN1.json'));
  assert.equal(routed.body.VoiceUrl, `${ORIGIN}/voice/in/biz2`);
  assert.equal(routed.auth, `Basic ${btoa(`${TW_SID}:${TW_TOKEN}`)}`);
  const stored = await row("SELECT twilio_token, twilio_from FROM businesses WHERE id = 'biz2'");
  assert.notEqual(stored.twilio_token, TW_TOKEN, 'auth token is sealed at rest');
  assert.equal(stored.twilio_from, '+18015550100');
  await form('/app/setup/business', cookie, { name: 'Northlight', slug: 'northlight', trade: 'consulting', tz: TZ, meet: 'bridge', pct: '0', refund_rule: 'refund', cutoff_hours: '24' });
  assert.equal((await row("SELECT call_mode, video FROM businesses WHERE id = 'biz2'")).call_mode, 'bridge');
  await form('/app/setup/staff/stN/phone', cookie, { phone: '801-555-0122' });
  assert.equal((await row("SELECT phone FROM staff WHERE id = 'stN'")).phone, '+18015550122');

  const cfgN = await (await get('/v1/northlight/config')).json();
  assert.equal(cfgN.phone, 'required');
  assert.equal(cfgN.sms, true);
  assert.equal(cfgN.session, 'bridge');
  assert.equal(cfgN.sessionText, 'At the start time we call you from (801) 555-0100.');

  const start = at(600, 2);
  const noPhone = await post('/v1/northlight/hold', { service: 'svcN', start, name: 'Pat Lee', email: 'pat@example.com' });
  assert.equal(noPhone.status, 400);
  const before = fake.twilio.length;
  const ok = await (await post('/v1/northlight/hold', { service: 'svcN', start, name: 'Pat Lee', email: 'pat@example.com', phone: '(801) 555-0199', sms: true })).json();
  assert.match(ok.redirect, /\/b\/northlight\/done\?b=bk_/);
  const bk = new URL(ok.redirect).searchParams.get('b');
  const conf = fake.mail.find((m) => m.to[0] === 'pat@example.com' && /^Booked:/.test(m.subject));
  assert.match(conf.text, /Ava Stone will call you at \(801\) 555-0199 from \(801\) 555-0100/);
  const ics = Buffer.from(conf.attachments[0].content, 'base64').toString();
  assert.equal(conf.attachments[0].filename, 'invite.ics');
  assert.match(ics, /METHOD:REQUEST/);
  assert.match(ics, new RegExp(`UID:${bk}@orrery\\.arok\\.ai`));
  const staffText = fake.twilio.slice(before).find((t) => t.path.endsWith('/Messages.json'));
  assert.equal(staffText.body.To, '+18015550122');
  assert.match(staffText.body.Body, /Pat Lee booked Strategy call/);
  const mt = (await row('SELECT manage_token FROM bookings WHERE id = ?', bk)).manage_token;
  const dl = await get(`/m/${mt}/invite.ics`);
  assert.match(dl.headers.get('content-type'), /text\/calendar/);

  // Starting now: the minute job texts the client and rings the staff member, once.
  const now = Math.floor(Date.now() / 1000);
  await db.prepare('UPDATE bookings SET start_ts = ?, end_ts = ? WHERE id = ?').bind(now + 30, now + 30 + 45 * 60, bk).run();
  const mark = fake.twilio.length;
  await minute(); await minute();
  const tick = fake.twilio.slice(mark);
  const calls = tick.filter((t) => t.path.endsWith('/Calls.json'));
  assert.equal(calls.length, 1, 'one call, even when the job runs twice');
  assert.equal(calls[0].body.To, '+18015550122');
  assert.equal(calls[0].body.From, '+18015550100');
  assert.equal(tick.filter((t) => t.path.endsWith('/Messages.json') && t.body.To === '+18015550199').length, 1, 'one 15-minute text');

  const staffUrl = new URL(calls[0].body.Url);
  assert.equal((await twilioPost(staffUrl.pathname + staffUrl.search, { CallSid: 'CA1' }, 'forged')).status, 403);
  const answer = await (await twilioPost(staffUrl.pathname + staffUrl.search, { CallSid: 'CA1' })).text();
  assert.match(answer, /<Gather numDigits="1"[^>]*action="[^"]*\/voice\/bk_[^"]*\/connect\?t=/);
  assert.match(answer, /Strategy call with Pat is starting\. Press 1 to connect\./);
  const q = staffUrl.search;
  const dialled = await (await twilioPost(`/voice/${bk}/connect${q}`, { CallSid: 'CA1', Digits: '1' })).text();
  assert.match(dialled, /<Dial callerId="\+18015550100" timeLimit="3600"[^>]*><Number>\+18015550199<\/Number><\/Dial>/);
  const tm = fake.twilio.length;
  const missed = await (await twilioPost(`/voice/${bk}/done${q}`, { CallSid: 'CA1', DialCallStatus: 'no-answer' })).text();
  assert.match(missed, /Pat didn&apos;t answer\. Orrery texted them to call back/);
  assert.match(fake.twilio.slice(tm).find((t) => t.path.endsWith('/Messages.json')).body.Body, /Call back on this number to connect/);
  assert.ok(await row("SELECT id FROM reviews WHERE booking_id = ? AND kind = 'call_failed'", bk));
  const noKey = await (await twilioPost(`/voice/${bk}/connect${q}`, { CallSid: 'CA1', Digits: '' })).text();
  assert.match(noKey, /Not connecting/);

  // The client calls the business number back during the session: connected to Ava.
  const back = await (await twilioPost('/voice/in/biz2', { From: '+18015550199', To: '+18015550100' })).text();
  assert.match(back, /Connecting you to Ava Stone[\s\S]*<Number>\+18015550122<\/Number>/);
  const stranger = await (await twilioPost('/voice/in/biz2', { From: '+18015550000', To: '+18015550100' })).text();
  assert.match(stranger, /This number connects booked phone sessions/);
  assert.doesNotMatch(stranger, /<Dial/);

  // Ring me now from Today.
  const today = await (await get('/app', { headers: { cookie } })).text();
  assert.match(today, /Ring me now/);
  assert.match(today, /href="tel:\+18015550199"/);
  const ringN = fake.twilio.length;
  await form(`/app/booking/${bk}/call`, cookie, {});
  assert.equal(fake.twilio.slice(ringN).filter((t) => t.path.endsWith('/Calls.json')).length, 1);

  // Day-before reminder for a booking made well ahead.
  const ahead = await (await post('/v1/northlight/hold', { service: 'svcN', start: at(660, 3), name: 'Pat Lee', email: 'pat@example.com', phone: '8015550199', sms: true })).json();
  const bk2 = new URL(ahead.redirect).searchParams.get('b');
  await db.prepare('UPDATE bookings SET start_ts = ?, end_ts = ?, created_at = ? WHERE id = ?').bind(now + 20 * 3600, now + 20 * 3600 + 2700, now - 5 * 86400, bk2).run();
  const rm = fake.twilio.length, mm = fake.mail.length;
  await minute(); await minute();
  assert.equal(fake.mail.slice(mm).filter((m) => /^Tomorrow:/.test(m.subject)).length, 1);
  assert.match(fake.twilio.slice(rm).find((t) => t.path.endsWith('/Messages.json') && /reminder/.test(t.body.Body)).body.Body, /Reply STOP to opt out\./);

  // Client cancels: a CANCEL invite with a higher sequence, and Ava gets a text.
  const tc = fake.twilio.length;
  const mt2 = (await row('SELECT manage_token FROM bookings WHERE id = ?', bk2)).manage_token;
  await mf.dispatchFetch(`${ORIGIN}/m/${mt2}/cancel`, { method: 'POST' });
  const cx = fake.mail.findLast((m) => m.to[0] === 'pat@example.com' && /^Cancelled:/.test(m.subject));
  const cics = Buffer.from(cx.attachments[0].content, 'base64').toString();
  assert.match(cics, /METHOD:CANCEL/);
  assert.match(cics, /SEQUENCE:1/);
  assert.match(fake.twilio.slice(tc).find((t) => t.path.endsWith('/Messages.json')).body.Body, /Pat Lee cancelled Strategy call/);

  // Exports leave the auth token out; deletion clears the phone.
  const ex = await (await get('/app/export', { headers: { cookie } })).json();
  assert.ok(!('twilio_token' in ex.business));
  assert.ok(ex.customers.some((c) => c.phone === '+18015550199'));

  const setup = await (await get('/app/setup', { headers: { cookie } })).text();
  assert.match(setup, /Twilio connected: \(801\) 555-0100/);
  assert.match(setup, /<option value="bridge" selected>/);
  assert.match(setup, /value="\+18015550122"/);
  await form('/app/twilio/remove', cookie, {});
  const freed = fake.twilio.findLast((t) => t.path.endsWith('/IncomingPhoneNumbers/PN1.json'));
  assert.equal(freed.body.VoiceUrl, '');
  const after = await row("SELECT twilio_sid, twilio_token, call_mode FROM businesses WHERE id = 'biz2'");
  assert.deepEqual({ ...after }, { twilio_sid: null, twilio_token: null, call_mode: 'off' });
});

test('widget: config and week API with CORS, anonymous step counts, staff photos, showcase mode, the script itself', async () => {
  const pre = await mf.dispatchFetch(`${ORIGIN}/v1/studio-sol/hold`, { method: 'OPTIONS', headers: { origin: 'https://studio-sol.example', 'access-control-request-method': 'POST' } });
  assert.equal(pre.status, 204);
  const cfgRes = await get('/v1/studio-sol/config');
  assert.equal(cfgRes.headers.get('access-control-allow-origin'), '*');
  const cfg = await cfgRes.json();
  assert.equal(cfg.ready, true);
  assert.equal(cfg.rule, (await (await get('/b/studio-sol/about.txt')).text()).match(/Paying: (.*)/)[1]);
  assert.deepEqual(cfg.services.map((s) => s.id), ['svc1']);
  assert.deepEqual(cfg.staff.map((s) => s.name), ['Mara', 'Theo']);

  const day = addDays(D, 8);
  const wk = await (await get(`/v1/studio-sol/week?service=svc1&from=${day}`)).json();
  assert.equal(wk.days.length, 7);
  assert.equal(wk.days[0].max, 29); // 9:00 to 5:00, 60 minutes, every 15
  const one = await (await get(`/v1/studio-sol/slots?service=svc1&date=${day}`)).json();
  assert.deepEqual(wk.days[0].slots.map((x) => x.start), one.slots.map((x) => x.start), 'the week view agrees with the single-day view');
  assert.equal((await get(`/v1/studio-sol/week?service=nope&from=${day}`)).status, 400);

  const beacon = (step) => mf.dispatchFetch(`${ORIGIN}/v1/studio-sol/e`, { method: 'POST', body: step });
  await beacon('view'); await beacon('view'); await beacon('time'); await beacon('evil'); await beacon('booked');
  const today = new Date().toISOString().slice(0, 10);
  assert.equal((await row("SELECT n FROM funnel WHERE business_id = 'biz1' AND day = ? AND step = 'view'", today)).n, 2);
  assert.equal(await row("SELECT n FROM funnel WHERE business_id = 'biz1' AND step = 'evil'"), null);
  assert.ok((await row("SELECT n FROM funnel WHERE business_id = 'biz1' AND step = 'booked'")).n >= 1, 'confirmed bookings are counted by the server, not the beacon');
  const cookie = await signIn('mara@studio.test');
  assert.match(await (await get('/app', { headers: { cookie } })).text(), /Booking page, last 30 days[\s\S]*Picked a time/);

  const webp = 'data:image/webp;base64,' + Buffer.from('RIFF\u0000\u0000\u0000\u0000WEBPVP8 tiny').toString('base64');
  assert.match(decodeURIComponent((await form('/app/setup/staff/stA/photo', cookie, { photo: 'data:text/html;base64,PHNjcmlwdD4=' })).headers.get('location')), /could not be used/);
  await form('/app/setup/staff/stA/photo', cookie, { photo: webp });
  const img = await get('/p/stA');
  assert.equal(img.headers.get('content-type'), 'image/webp');
  assert.match(Buffer.from(await img.arrayBuffer()).toString(), /^RIFF/);
  assert.match((await (await get('/v1/studio-sol/config')).json()).staff[0].photo, /\/p\/stA\?v=\d+$/);
  assert.equal((await get('/p/stB')).status, 404);

  const page = await (await get('/b/studio-sol')).text();
  assert.match(page, /<div id="orrery-widget"/);
  assert.match(page, /<script type="application\/json" id="orrery-cfg">\{"base"/);
  const js = await (await get('/embed.js')).text();
  assert.match(js, /attachShadow/);
  assert.doesNotMatch(js, /__CSS__/);
  assert.match(js, /var CSS = "\/\* Orrery booking widget[^"]*:host \{/);

  assert.deepEqual(cfg.button, { label: 'Book', color: '', shape: 'pill', size: 'regular', side: 'right', icon: true }, 'defaults before Setup');
  await form('/app/setup/button', cookie, { label: '  Book a chair  ', own_color: 'on', color: '#B0432C', shape: 'rounded', size: 'large', side: 'left' });
  assert.deepEqual((await (await get('/v1/studio-sol/config')).json()).button, { label: 'Book a chair', color: '#B0432C', shape: 'rounded', size: 'large', side: 'left', icon: false });
  await form('/app/setup/button', cookie, { label: '', color: 'red', shape: 'blob', size: 'huge', side: 'top', icon: 'on' });
  assert.deepEqual((await (await get('/v1/studio-sol/config')).json()).button, { label: 'Book', color: '', shape: 'pill', size: 'regular', side: 'right', icon: true }, 'bad values fall back to defaults');
  // The button is edited in the page editor, which previews it on a stand-in for the business's own site.
  assert.deepEqual((await (await get('/app/page/state', { headers: { cookie } })).json()).live.button, { label: 'Book', color: '', shape: 'pill', size: 'regular', side: 'right', icon: true });
  assert.match(await (await get('/app/page/preview?host=light', { headers: { cookie } })).text(), /"button":\{"label":"Book","color":"","shape":"pill"/);
  await db.prepare("UPDATE businesses SET demo = 1 WHERE id = 'biz1'").run();
  const before = (await row('SELECT COUNT(*) AS n FROM bookings')).n;
  const demo = await (await post('/v1/studio-sol/hold', { service: 'svc1', start: wk.days[0].slots[0].start, name: 'Demo', email: 'demo@example.com' })).json();
  assert.deepEqual(demo, { demo: true });
  assert.equal((await row('SELECT COUNT(*) AS n FROM bookings')).n, before, 'showcase pages write nothing');
  await db.prepare("UPDATE businesses SET demo = 0 WHERE id = 'biz1'").run();
});

test('review fixes: released holds close Checkout, pay-at-visit balances, single cancel, readiness, even assignment', async () => {
  // A client backs out of Checkout: the session is expired before the time is released.
  await db.prepare("UPDATE businesses SET pct = 50, refund_rule = 'refund', stripe_ready = 1, dpa_accepted_at = 1, demo = 0 WHERE id = 'biz1'").run();
  const h1 = await holdReq(at(600, 20), { staff: 'stA' });
  const b1 = await row("SELECT * FROM bookings WHERE status = 'held' AND start_ts = ?", at(600, 20));
  assert.equal((await get(`/b/nope-not-here?released=${b1.id}`)).status, 404);
  const back = await (await get(`/b/studio-sol?released=${b1.id}`)).text();
  assert.match(back, /your time was released and nothing was charged/);
  assert.ok(fake.stripe.some((c) => c.method === 'POST' && c.path === `/v1/checkout/sessions/${b1.checkout_session}/expire`), 'Checkout session expired');
  assert.equal((await row('SELECT status FROM bookings WHERE id = ?', b1.id)).status, 'cancelled');
  assert.ok(h1.redirect);
  // If they had paid before coming back, the booking is confirmed instead of released.
  await holdReq(at(720, 20), { staff: 'stA' });
  const b2 = await row("SELECT * FROM bookings WHERE status = 'held' AND start_ts = ?", at(720, 20));
  fake.paid.add(b2.checkout_session);
  const paidBack = await get(`/b/studio-sol?released=${b2.id}`, { redirect: 'manual' });
  assert.equal(paidBack.status, 303);
  assert.match(paidBack.headers.get('location'), new RegExp(`/b/studio-sol/done\\?b=${b2.id}$`));
  assert.equal((await row('SELECT status FROM bookings WHERE id = ?', b2.id)).status, 'confirmed');

  // Double cancel: one refund, one state change.
  const mt = (await row('SELECT manage_token FROM bookings WHERE id = ?', b2.id)).manage_token;
  const refundsBefore = fake.stripe.filter((c) => c.path === '/v1/refunds').length;
  const [r1, r2] = await Promise.all([get(`/m/${mt}/cancel`, { method: 'POST' }), get(`/m/${mt}/cancel`, { method: 'POST' })]);
  const texts = [await r1.text(), await r2.text()];
  assert.equal(texts.filter((t) => /Cancelled\./.test(t)).length, 1, JSON.stringify(texts.map((t) => t.match(/<p class="notice">([^<]*)/)?.[1])));
  assert.equal(fake.stripe.filter((c) => c.path === '/v1/refunds').length - refundsBefore, 1);
  assert.equal((await row("SELECT COUNT(*) AS n FROM payments WHERE booking_id = ? AND kind = 'refund'", b2.id)).n, 1);

  // "Anyone" goes to whoever is least booked that day.
  await holdReq(at(540, 21), { staff: 'stA' });
  const any = await holdReq(at(840, 21));
  assert.ok(any.redirect);
  assert.equal((await row("SELECT staff_id FROM bookings WHERE start_ts = ? AND status = 'held'", at(840, 21))).staff_id, 'stB');

  // Nothing due now: the balance is paid at the visit, never charged to a card that doesn't exist.
  await db.batch([
    db.prepare("INSERT INTO businesses (id, slug, name, tz, pct, refund_rule, cutoff_hours, stripe_ready, dpa_version, dpa_accepted_at, created_at, lead_minutes) VALUES ('biz3', 'free-cuts', 'Free Cuts', ?, 0, 'keep', 24, 0, '2026-10-28', 1, 0, 0)").bind(TZ),
    db.prepare("INSERT INTO staff (id, business_id, name, email, role) VALUES ('stF', 'biz3', 'Fay', 'fay@free.test', 'owner')"),
    db.prepare("INSERT INTO services (id, business_id, name, minutes, price_cents) VALUES ('svcF', 'biz3', 'Trim', 30, 4000)"),
    ...[0, 1, 2, 3, 4, 5, 6].map((d) => db.prepare("INSERT INTO hours (business_id, weekday, opens, closes) VALUES ('biz3', ?, 0, 1440)").bind(d))
  ]);
  await db.prepare("UPDATE businesses SET mail_url = ?, mail_secret = ? WHERE id = 'biz3'").bind(MAILURL, MAILSEAL).run();
  const soon = Math.ceil((Math.floor(Date.now() / 1000) + 3600) / 900) * 900;
  const free = await (await post('/v1/free-cuts/hold', { service: 'svcF', start: soon, name: 'Ola Free', email: 'ola@example.com' })).json();
  assert.match(free.redirect, /\/b\/free-cuts\/done\?b=/);
  const fb = new URL(free.redirect).searchParams.get('b');
  assert.equal((await row("SELECT status FROM payments WHERE booking_id = ? AND kind = 'balance'", fb)).status, 'at_visit');
  const done = await (await get(`/b/free-cuts/done?b=${fb}`)).text();
  assert.match(done, /Pay at your appointment/);
  await db.prepare('UPDATE bookings SET start_ts = start_ts - 7200, end_ts = end_ts - 7200 WHERE id = ?').bind(fb).run();
  const mails = fake.mail.length;
  await cron();
  assert.equal(fake.mail.slice(mails).filter((m) => /didn't go through/.test(m.subject)).length, 0, 'no failed-payment email for pay-at-visit');
  assert.equal(await row("SELECT id FROM reviews WHERE booking_id = ? AND kind = 'balance_failed'", fb), null);
  // Not ready (agreements not accepted): the API refuses too, not just the page.
  await db.prepare("UPDATE businesses SET dpa_accepted_at = NULL WHERE id = 'biz3'").run();
  const refused = await post('/v1/free-cuts/hold', { service: 'svcF', start: soon + 3600, name: 'Ola Free', email: 'ola@example.com' });
  assert.equal(refused.status, 409);
  assert.match((await refused.json()).error, /isn't taking online bookings yet/);

  // The client's own export includes their phone and text consent.
  await db.prepare("UPDATE customers SET phone = '+18015550177', sms_ok = 1 WHERE email = 'ola@example.com'").run();
  const ola = await row("SELECT id FROM customers WHERE email = 'ola@example.com'");
  const t = await (await import('../src/util.js')).sign(KEY, { dc: ola.id, db: 'biz3' }, 600);
  const mine = await (await get(`/d/free-cuts/export?t=${encodeURIComponent(t)}`)).json();
  assert.deepEqual([mine.client.phone, mine.client.text_reminders], ['+18015550177', true]);
});

test("a business sends its emails from its own WordPress site; never from anyone else's; Orrery's sign-in links come from arok.ai", async () => {
  const cookie = await signIn('mara@studio.test');
  const bad = await form('/app/mail', cookie, { site: 'wp-biz.test', secret: 'wrong' });
  assert.match(decodeURIComponent(bad.headers.get('location')), /shared secret doesn't match/);
  const ok = await form('/app/mail', cookie, { site: 'https://wp-biz.test/', secret: 'biz-secret' });
  assert.match(decodeURIComponent(ok.headers.get('location')), /Booking emails now come from wp-biz\.test as hello@studio\.test/);
  const saved = await row("SELECT mail_url, mail_secret, mail_from FROM businesses WHERE id = 'biz1'");
  assert.equal(saved.mail_url, 'https://wp-biz.test/wp-json/orrery/v1/mail');
  assert.notEqual(saved.mail_secret, 'biz-secret', 'sealed at rest');
  assert.equal(saved.mail_from, 'hello@studio.test');
  assert.ok(fake.bizMail.some((m) => m.to[0] === 'mara@studio.test' && /email is connected/.test(m.subject)));

  const nBiz = fake.bizMail.length, nDefault = fake.mail.length;
  await mf.dispatchFetch(`${ORIGIN}/d/studio-sol`, { method: 'POST', body: new URLSearchParams({ email: 'jess@example.com' }) });
  assert.equal(fake.bizMail.length - nBiz, 1, "the client's email goes out from the business's site");
  assert.match(fake.bizMail.at(-1).subject, /Your data with Studio Sol/);
  await signIn('mara@studio.test');
  assert.ok(fake.mail.slice(nDefault).some((m) => /sign-in link/.test(m.subject)), 'sign-in links still come from Orrery');
  const exported = await (await get('/app/export', { headers: { cookie } })).json();
  assert.ok(!('mail_secret' in exported.business));

  // The site stops accepting (secret replaced in WordPress): nothing is sent elsewhere, and the business is told.
  await db.prepare("UPDATE businesses SET mail_secret = ? WHERE id = 'biz1'").bind(await seal(KEY, 'replaced-secret')).run();
  const nAll = fake.mail.length + fake.bizMail.length;
  await mf.dispatchFetch(`${ORIGIN}/d/studio-sol`, { method: 'POST', body: new URLSearchParams({ email: 'jess@example.com' }) });
  assert.equal(fake.mail.length + fake.bizMail.length, nAll, 'never sent from anyone else');
  assert.match((await row("SELECT message FROM reviews WHERE business_id = 'biz1' AND kind = 'mail_failed' AND resolved_at IS NULL")).message, /shared secret no longer matches/);
  assert.match(await (await get('/app', { headers: { cookie } })).text(), /Booking emails from wp-biz\.test are failing/);
  // Reconnecting clears it.
  await form('/app/mail', cookie, { site: 'https://wp-biz.test', secret: 'biz-secret' });
  assert.equal(await row("SELECT id FROM reviews WHERE business_id = 'biz1' AND kind = 'mail_failed' AND resolved_at IS NULL"), null);
  // Disconnected: the page goes offline and the checklist says why.
  await form('/app/mail/remove', cookie, {});
  assert.equal((await (await get('/v1/studio-sol/config')).json()).ready, false);
  assert.match(await (await get('/app', { headers: { cookie } })).text(), /Before your booking page goes live[\s\S]*Connect your email/);
  const nAll2 = fake.mail.length + fake.bizMail.length;
  await mf.dispatchFetch(`${ORIGIN}/d/studio-sol`, { method: 'POST', body: new URLSearchParams({ email: 'jess@example.com' }) });
  assert.equal(fake.mail.length + fake.bizMail.length, nAll2, 'no fallback sender');
  await db.prepare("UPDATE businesses SET mail_url = ?, mail_secret = ? WHERE id = 'biz1'").bind(MAILURL, MAILSEAL).run();
});


test('a mailbox that refuses: nothing is saved and the booking page stays as it was', async () => {
  const cookie = await signIn('mara@studio.test');
  const before = await row("SELECT mail_url FROM businesses WHERE id = 'biz1'");
  const bad = await form('/app/mail/smtp', cookie, { host: '127.0.0.1', port: '2525', user: 'hello@juniper.test', pass: 'nope' });
  assert.match(decodeURIComponent(bad.headers.get('location')), /Couldn't send through 127\.0\.0\.1: .*Nothing was saved/);
  assert.equal((await row("SELECT mail_url FROM businesses WHERE id = 'biz1'")).mail_url, before.mail_url);
  assert.match(decodeURIComponent((await form('/app/mail/smtp', cookie, { host: 'not a host', user: 'x', pass: 'y' })).headers.get('location')), /Enter the mail server/);
  const setup = await (await get('/app/setup', { headers: { cookie } })).text();
  assert.match(setup, /From your site/); // connected businesses see what they're on
  await form('/app/mail/remove', cookie, {});
  const choices = await (await get('/app/setup', { headers: { cookie } })).text();
  assert.match(choices, /On WordPress[\s\S]*orrery-wordpress\.zip[\s\S]*Any other website[\s\S]*action="\/app\/mail\/smtp"/);
  await db.prepare("UPDATE businesses SET mail_url = ?, mail_secret = ? WHERE id = 'biz1'").bind(MAILURL, MAILSEAL).run();
});
