// End-to-end for a business that combines everything: phone consultations, coaching on Meet, massage that needs a
// therapist and a room, yoga classes led by a teacher with packs and a waitlist, tabs, branding, price tiers, and a
// location in another time zone. The real worker on workerd with a local D1 and fake Stripe and mail.
import test, { before, after } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { createHmac } from 'node:crypto';
import { Miniflare } from 'miniflare';
import { seal } from '../src/util.js';
import { zonedTs, addDays, local } from '../src/time.js';

const TZ = 'America/Denver', KEY = 'test-signing-key-0123456789', ORIGIN = 'http://orrery.test';
const fake = { stripe: [], mail: [], wp: [], paid: new Set(), n: 0 };
const jsonRes = (d, s = 200) => new Response(JSON.stringify(d), { status: s, headers: { 'content-type': 'application/json' } });
async function outbound(req) {
  const u = new URL(req.url), body = req.method === 'GET' ? null : await req.text();
  if (u.host === 'stripe.test') {
    const f = body ? Object.fromEntries(new URLSearchParams(body)) : null, p = u.pathname;
    fake.stripe.push({ path: p, body: f });
    if (p === '/v1/checkout/sessions') { const id = `cs_${++fake.n}`; return jsonRes({ id, url: `https://checkout.test/${id}` }); }
    if (p.startsWith('/v1/checkout/sessions/')) { const id = p.split('/').pop(); return jsonRes({ id, mode: 'payment', payment_status: fake.paid.has(id) ? 'paid' : 'unpaid', customer: 'cus_1', payment_intent: { id: `pi_${id}`, payment_method: 'pm_1' } }); }
    if (p === '/v1/refunds') return jsonRes({ id: 're_1' });
  }
  if (u.host === 'wp.test') { // a business's WordPress site with the Orrery plugin
    const ts = req.headers.get('x-orrery-timestamp'), sig = req.headers.get('x-orrery-signature');
    if (sig !== createHmac('sha256', 'wp-site-secret').update(`${ts}.${body}`).digest('hex')) return jsonRes({}, 401);
    fake.wp.push({ path: u.pathname, body: JSON.parse(body) });
    return jsonRes(u.pathname.endsWith('/hello') ? { from: 'hello@wp.test', from_name: 'Willow' } : { sent: true });
  }
  if (u.host === 'mail.test') {
    const ts = req.headers.get('x-orrery-timestamp'), sig = req.headers.get('x-orrery-signature');
    if (sig !== createHmac('sha256', 'wp-mail-secret').update(`${ts}.${body}`).digest('hex')) return jsonRes({}, 401);
    fake.mail.push(JSON.parse(body)); return jsonRes({ sent: true });
  }
  return new Response('unexpected outbound ' + req.url, { status: 599 });
}

let mf, db, D;
const at = (m, day = 0, tz = TZ) => zonedTs(addDays(D, day), m, tz);
const get = (path, init) => mf.dispatchFetch(ORIGIN + path, init);
const getJ = async (path) => (await get(path)).json();
const post = (what, data, slug = 'willow') => mf.dispatchFetch(`${ORIGIN}/v1/${slug}/${what}`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(data) }).then((r) => r.json());
const row = (sql, ...b) => db.prepare(sql).bind(...b).first();
const who = (email = 'jess@example.com') => ({ name: 'Jess Arden', email });
const mailTo = (email) => fake.mail.filter((m) => m.to[0] === email);
const form = (path, cookie, data = {}) => mf.dispatchFetch(`${ORIGIN}${path}`, { method: 'POST', redirect: 'manual', headers: { cookie, origin: ORIGIN }, body: new URLSearchParams(data) });
const pay = async (redirect) => { const id = redirect.split('/').pop(); fake.paid.add(id); const b = await row('SELECT id FROM bookings WHERE checkout_session = ? LIMIT 1', id); await get(`/b/willow/done?b=${b.id}`); return b.id; };
const cron = async () => (await mf.getWorker()).scheduled({ cron: '* * * * *', scheduledTime: new Date(Date.UTC(2026, 0, 1, 0, 2)) });

before(async () => {
  mf = new Miniflare({
    modules: true, scriptPath: 'src/worker.js', modulesRoot: '.',
    modulesRules: [{ type: 'Text', include: ['**/*.client.js', '**/*.css'] }, { type: 'ESModule', include: ['**/*.js'] }, { type: 'Data', include: ['**/*.woff2'] }],
    compatibilityDate: '2026-09-01', d1Databases: ['DB'], outboundService: outbound,
    bindings: { SIGNING_KEY: KEY, STRIPE_SECRET_KEY: 'rk_test', STRIPE_API: 'http://stripe.test', FEE_BPS: '100', BASE_URL: ORIGIN, MAIL_FROM: 'Orrery <b@arok.ai>', WP_MAIL_URL: 'http://mail.test/wp-json/orrery/v1/mail', WP_MAIL_SECRET: 'wp-mail-secret' }
  });
  db = await mf.getD1Database('DB');
  for (const s of readFileSync('schema.sql', 'utf8').replace(/--.*$/gm, '').split(';').map((x) => x.trim()).filter(Boolean)) await db.prepare(s).run();
  D = addDays(local(Math.floor(Date.now() / 1000), TZ).date, 10);
  const mail = await seal(KEY, 'wp-mail-secret');
  const svc = (id, name, minutes, cents, o, after = 0) => db.prepare('INSERT INTO services (id, business_id, name, minutes, price_cents, buffer_after, opts) VALUES (?, ?, ?, ?, ?, ?, ?)').bind(id, 'bW', name, minutes, cents, after, JSON.stringify(o));
  await db.batch([
    db.prepare(`INSERT INTO businesses (id, slug, name, tz, pct, refund_rule, cutoff_hours, stripe_account, stripe_ready, dpa_version, dpa_accepted_at, mail_url, mail_secret, mail_from, step_minutes, lead_minutes, categories, created_at)
      VALUES ('bW', 'willow', 'Willow Wellness', ?, 100, 'refund', 24, 'acct_1', 1, '2026-10-30', 1, 'http://mail.test/wp-json/orrery/v1/mail', ?, 'hello@willow.test', 30, 60, ?, 0)`).bind(TZ, mail, JSON.stringify([{ name: 'Consultations', blurb: 'By phone' }, { name: 'Coaching' }, { name: 'Massage' }, { name: 'Yoga' }])),
    db.prepare("INSERT INTO staff (id, business_id, name, email, role) VALUES ('ana', 'bW', 'Ana', 'ana@willow.test', 'owner'), ('ben', 'bW', 'Ben', 'ben@willow.test', 'staff'), ('dee', 'bW', 'Dee', 'dee@willow.test', 'staff'), ('cy', 'bW', 'Cy', 'cy@willow.test', 'staff')"),
    db.prepare("INSERT INTO staff (id, business_id, name, kind, capacity) VALUES ('room', 'bW', 'Treatment room', 'resource', 1), ('studio', 'bW', 'Studio', 'resource', 3)"),
    svc('consult', 'Phone consultation', 30, 4000, { who: ['ana'], meet: 'own', category: 'Consultations' }),
    svc('coach', 'Coaching session', 60, 9000, { who: ['ana'], meet: 'video', category: 'Coaching' }),
    svc('massage', 'Massage, 60 minutes', 60, 11000, { who: ['ben'], also: ['room'], category: 'Massage' }, 15),
    svc('facial', 'Facial', 60, 8000, { who: ['dee'], also: ['room'], category: 'Massage' }),
    svc('yoga', 'Evening yoga', 60, 2000, { who: ['studio'], starts: Object.fromEntries([0, 1, 2, 3, 4, 5, 6].map((d) => [d, [1080]])), leader: 'cy', partyMax: 3, perPerson: true, waitlist: true, pack: { count: 5, cents: 8000, days: 60 }, category: 'Yoga' }),
    svc('private', 'Private yoga', 60, 9000, { who: ['cy'], category: 'Yoga' }),
    svc('retreat', 'Studio rental', 120, 4500, { who: ['ana'], tiers: [{ minutes: 120, cents: 4500 }, { minutes: 240, cents: 7000 }, { minutes: 480, cents: 11000 }] }),
    ...[0, 1, 2, 3, 4, 5, 6].map((d) => db.prepare('INSERT INTO hours (business_id, weekday, opens, closes) VALUES (?, ?, 480, 1260)').bind('bW', d))
  ]);
});
after(() => mf.dispose());

test('a person and a room together: only times both are free, both blocked, the room shared between services', async () => {
  const w = await getJ(`/v1/willow/week?service=massage&from=${D}`);
  assert.ok(w.days[0].slots.some((s) => s.start === at(600)));
  const r = await post('hold', { service: 'massage', start: at(600), ...who() });
  assert.ok(r.redirect, JSON.stringify(r));
  await pay(r.redirect);
  const b = await row("SELECT * FROM bookings WHERE service_id = 'massage'");
  assert.deepEqual([b.staff_id, b.also_id], ['ben', 'room']);
  assert.equal((await row("SELECT COUNT(*) AS n FROM occupancy WHERE booking_id = ? AND staff_id = 'room'", b.id)).n, 15);
  // Dee is free at 10, but the only room isn't: no facial then.
  const f = await getJ(`/v1/willow/week?service=facial&from=${D}`);
  assert.ok(!f.days[0].slots.some((s) => s.start === at(600) || s.start === at(630)));
  assert.ok(f.days[0].slots.some((s) => s.start === at(720)));
  assert.match(mailTo('jess@example.com').at(-1).text, /with Ben on Treatment room/);
});

test('a class leader is busy at class times for everything else, and the class closes when they do', async () => {
  const p = await getJ(`/v1/willow/week?service=private&from=${D}`);
  assert.ok(!p.days[0].slots.some((s) => s.start >= at(1080 - 59) && s.start < at(1140)));
  assert.ok(p.days[0].slots.some((s) => s.start === at(960)));
  const cookie = await signIn('ana@willow.test');
  await form('/app/close-time', cookie, { what: 'cy', date: addDays(D, 2), bookings: 'leave', reason: 'Cy away' });
  const y = await getJ(`/v1/willow/week?service=yoga&from=${D}`);
  assert.equal(y.days[2].slots.length, 0);
  assert.equal(y.days[1].slots.length, 1);
});

test('phone, video or in person per service: the form asks for a phone only where needed; the words match', async () => {
  const cfg = await getJ('/v1/willow/config');
  const by = Object.fromEntries(cfg.services.map((s) => [s.id, s]));
  assert.equal(by.consult.phone, 'required');
  assert.equal(by.massage.phone, 'none');
  assert.match(by.coach.sessionText, /Google Meet/);
  assert.match(by.consult.sessionText, /calls you/);
  assert.equal(by.massage.sessionText, '');
  assert.match((await post('hold', { service: 'consult', start: at(540, 1), ...who() })).error, /phone number/);
  const r = await post('hold', { service: 'consult', start: at(540, 1), phone: '801 555 0123', ...who() });
  assert.ok(r.redirect, JSON.stringify(r));
  await pay(r.redirect);
  assert.match(mailTo('jess@example.com').at(-1).text, /Ana will call you at \(801\) 555-0123/);
});

test('tabs come from the business, in its order, each service under one', async () => {
  const cfg = await getJ('/v1/willow/config');
  assert.deepEqual(cfg.categories.map((c) => c.name), ['Consultations', 'Coaching', 'Massage', 'Yoga']);
  assert.equal(cfg.categories[0].blurb, 'By phone');
  assert.deepEqual(cfg.services.filter((s) => s.category === 'Yoga').map((s) => s.id).sort(), ['private', 'yoga']);
  assert.equal(cfg.services.find((s) => s.id === 'retreat').category, ''); // goes under More
  const cookie = await signIn('ana@willow.test');
  await form('/app/setup/categories', cookie, { categories: 'Yoga | Small groups\nMassage\nConsultations\nCoaching' });
  assert.deepEqual((await getJ('/v1/willow/config')).categories.map((c) => c.name), ['Yoga', 'Massage', 'Consultations', 'Coaching']);
});

test('class packs: bought through Checkout, the code emailed, used for a party of two, given back when cancelled in time', async () => {
  const r = await post('pack', { service: 'yoga', ...who('pack@example.com') });
  assert.ok(r.redirect, JSON.stringify(r));
  assert.equal(fake.stripe.filter((x) => x.path === '/v1/checkout/sessions').at(-1).body['line_items[0][price_data][unit_amount]'], '8000');
  const pk = await row("SELECT * FROM packs WHERE status = 'held'");
  await cron(); // the retention sweep keeps a pack buyer who has no bookings yet
  assert.equal((await row("SELECT email FROM customers WHERE id = ?", pk.customer_id)).email, 'pack@example.com');
  fake.paid.add(pk.checkout_session);
  const page = await (await get(`/b/willow/pack?p=${pk.id}`)).text();
  assert.match(page, new RegExp(`Your code is ${pk.code}`));
  assert.match(mailTo('pack@example.com').at(-1).text, new RegExp(`Pack code: ${pk.code}`));
  const q = await post('quote', { service: 'yoga', qty: 2, packCode: pk.code.toLowerCase() });
  assert.deepEqual(q.pack.left, 5);
  assert.equal((await post('quote', { service: 'yoga', packCode: 'NOPE' })).pack.invalid, true);
  const h = await post('hold', { service: 'yoga', start: at(1080, 3), qty: 2, packCode: pk.code, ...who('pack@example.com') });
  assert.match(h.redirect, /\/b\/willow\/done/); // no Checkout: the pack pays
  const b = await row("SELECT * FROM bookings WHERE pack_id = ?", pk.id);
  assert.deepEqual([b.status, b.now_cents, b.balance_cents], ['confirmed', 0, 0]);
  assert.equal((await row('SELECT used FROM packs WHERE id = ?', pk.id)).used, 2);
  await db.prepare('UPDATE packs SET used = 4 WHERE id = ?').bind(pk.id).run();
  assert.match((await post('hold', { service: 'yoga', start: at(1080, 4), qty: 2, packCode: pk.code, ...who('pack@example.com') })).error, /has 1 class left, and this needs 2/);
  await db.prepare('UPDATE packs SET used = 2 WHERE id = ?').bind(pk.id).run();
  await mf.dispatchFetch(`${ORIGIN}/m/${b.manage_token}/cancel`, { method: 'POST' });
  assert.equal((await row('SELECT used FROM packs WHERE id = ?', pk.id)).used, 0);
  assert.match(mailTo('pack@example.com').at(-1).text, /back in your pack/);
});

test('waitlists: a full class offers a waitlist; an opening is held two hours for the first in line, then moves on', async () => {
  const day = 5, start = at(1080, day);
  const ids = [];
  for (const e of ['a@x.test', 'b@x.test', 'c@x.test']) { const r = await post('hold', { service: 'yoga', start, ...who(e) }); ids.push(await pay(r.redirect)); }
  const w = await getJ(`/v1/willow/week?service=yoga&from=${addDays(D, day)}`);
  assert.deepEqual(w.days[0].full, [start]);
  assert.equal(w.days[0].slots.length, 0);
  assert.deepEqual(await post('wait', { service: 'yoga', start, ...who('first@x.test') }), { ok: true });
  assert.deepEqual(await post('wait', { service: 'yoga', start, ...who('second@x.test') }), { ok: true });
  assert.match(mailTo('first@x.test')[0].subject, /on the waitlist/);
  // Someone cancels: the first in line is offered the place, and nobody else can take it meanwhile.
  const cookie = await signIn('ana@willow.test');
  await form(`/app/booking/${ids[0]}/cancel`, cookie);
  const offer = mailTo('first@x.test').at(-1);
  assert.match(offer.subject, /A place opened/);
  const token = /offer=([\w]+)/.exec(offer.text)[1];
  assert.equal((await post('hold', { service: 'yoga', start, ...who('sneaky@x.test') })).taken, true);
  const page = await (await get(`/b/willow?offer=${token}`)).text();
  assert.match(page, new RegExp(`"offer":\\{"service":"yoga","start":${start}`));
  const got = await post('hold', { service: 'yoga', start, offer: token, ...who('first@x.test') });
  assert.ok(got.redirect, JSON.stringify(got));
  assert.equal((await row("SELECT status FROM waitlist WHERE email = 'first@x.test'")).status, 'booked');
  // Another opening goes to the second; if they let it pass, the place is free for anyone.
  await form(`/app/booking/${ids[1]}/cancel`, cookie);
  assert.match(mailTo('second@x.test').at(-1).subject, /A place opened/);
  await db.prepare("UPDATE waitlist SET offer_until = 1 WHERE email = 'second@x.test'").run();
  await cron();
  assert.equal((await row("SELECT status FROM waitlist WHERE email = 'second@x.test'")).status, 'expired');
  assert.ok((await post('hold', { service: 'yoga', start, ...who('late@x.test') })).redirect);
  // Leaving: the emailed link only asks (mail scanners open links); the button does it.
  assert.match(await (await get(`/b/willow/leave?w=${token}`)).text(), /not on this waitlist/); // first@ already booked
  await post('wait', { service: 'yoga', start, ...who('third@x.test') });
  const lt = /leave\?w=(\w+)/.exec(mailTo('third@x.test').at(-1).text)[1];
  const ask = await (await get(`/b/willow/leave?w=${lt}`)).text();
  assert.match(ask, /Leave the waitlist\?/);
  assert.equal((await row("SELECT status FROM waitlist WHERE email = 'third@x.test'")).status, 'waiting');
  const done = await (await mf.dispatchFetch(`${ORIGIN}/b/willow/leave`, { method: 'POST', body: new URLSearchParams({ w: lt }) })).text();
  assert.match(done, /You've left the waitlist/);
  assert.equal((await row("SELECT status FROM waitlist WHERE email = 'third@x.test'")).status, 'left');
});

test('prices by length: a full day costs less than four short blocks; lengths snap to the ones offered', async () => {
  assert.equal((await post('quote', { service: 'retreat', len: 480 })).total, 11000);
  assert.equal((await post('quote', { service: 'retreat', len: 240 })).total, 7000);
  const odd = await post('quote', { service: 'retreat', len: 300 });
  assert.deepEqual([odd.len, odd.total], [120, 4500]);
  const r = await post('hold', { service: 'retreat', start: at(600, 6), len: 480, ...who() });
  assert.ok(r.redirect, JSON.stringify(r));
  const b = await row("SELECT * FROM bookings WHERE service_id = 'retreat'");
  assert.deepEqual([b.end_ts - b.start_ts, b.price_cents], [480 * 60, 11000]);
});

test('a location in another time zone: its hours, its times and its emails in its own zone', async () => {
  const NY = 'America/New_York';
  await db.batch([
    db.prepare("INSERT INTO locations (id, business_id, name, address, tz, hours) VALUES ('east', 'bW', 'Brooklyn', '1 Bedford Ave', ?, ?)").bind(NY, JSON.stringify(Object.fromEntries([0, 1, 2, 3, 4, 5, 6].map((d) => [d, [540, 720]])))),
    db.prepare("INSERT INTO staff (id, business_id, name, email, location_id) VALUES ('eve', 'bW', 'Eve', 'eve@willow.test', 'east')"),
    db.prepare("INSERT INTO services (id, business_id, name, minutes, price_cents, opts) VALUES ('nyc', 'bW', 'Brooklyn massage', 60, 12000, ?)").bind(JSON.stringify({ who: ['eve'] }))
  ]);
  const w = await getJ(`/v1/willow/week?service=nyc&from=${D}&loc=east`);
  assert.equal(w.days[0].slots[0].start, at(540, 0, NY)); // 9 am in New York, 7 am in Denver
  const one = await getJ(`/v1/willow/week?service=nyc&from=${D}`); // one location: the widget sends none, and that one's zone is meant
  assert.equal(one.days[0].slots[0].start, at(540, 0, NY));
  assert.equal(w.days[0].slots.at(-1).start + 3600, at(720, 0, NY));
  const cfg = await getJ('/v1/willow/config');
  assert.equal(cfg.locations.find((l) => l.id === 'east').tz, NY);
  const r = await post('hold', { service: 'nyc', start: at(540, 0, NY), location: 'east', ...who('ny@example.com') });
  await pay(r.redirect);
  assert.match(mailTo('ny@example.com').at(-1).text, /9:00 am/);
  await db.batch([db.prepare("UPDATE staff SET active = 0 WHERE id = 'eve'"), db.prepare("DELETE FROM locations WHERE id = 'east'")]); // back to one place for the tests after
  // Its only therapist gone, that service drops off the booking page; the rest stays open, and Today says why.
  const after = await getJ('/v1/willow/config');
  assert.deepEqual([after.ready, after.services.some((x) => x.id === 'nyc')], [true, false]);
  assert.doesNotMatch(await (await get('/b/willow')).text(), /Brooklyn massage/);
  assert.match(await (await get('/app', { headers: { cookie: await signIn('ana@willow.test') } })).text(), /Not on your booking page[^]*Brooklyn massage: nobody active can take it/);
});

test('branding: logo and cover on the booking page, the logo on confirmation pages and the side panel; Orrery only in the footer', async () => {
  const cookie = await signIn('ana@willow.test');
  const png = 'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==';
  assert.match(decodeURIComponent((await form('/app/setup/brand/logo', cookie, { image: png })).headers.get('location')), /Logo saved/);
  await form('/app/setup/brand/cover', cookie, { image: png.replace('image/png', 'image/jpeg') });
  await form('/app/setup/brand', cookie, { heading: 'sans' });
  assert.match(decodeURIComponent((await form('/app/setup/brand/logo', cookie, { image: 'data:text/html;base64,PHNjcmlwdD4=' })).headers.get('location')), /could not be used/);
  const img = await get('/a/willow/logo');
  assert.equal(img.headers.get('content-type'), 'image/png');
  assert.equal((await img.arrayBuffer()).byteLength, 70);
  const page = await (await get('/b/willow')).text();
  assert.match(page, /data-heading="sans"/);
  assert.match(page, /<img class="biz-cover" src="http:\/\/orrery\.test\/a\/willow\/cover\?v=1"/);
  assert.match(page, /<img class="biz-logo" src="http:\/\/orrery\.test\/a\/willow\/logo\?v=1"/);
  assert.match(page, /<a class="credit" href="https:\/\/arok\.ai\/orrery\/">Bookings by Orrery<\/a>/);
  assert.equal((page.match(/Orrery/g) || []).length, 1);
  assert.equal((await getJ('/v1/willow/config')).logo, `${ORIGIN}/a/willow/logo?v=1`);
  const b = await row("SELECT id, manage_token FROM bookings WHERE status = 'confirmed' LIMIT 1");
  for (const html of [await (await get(`/b/willow/done?b=${b.id}`)).text(), await (await get(`/m/${b.manage_token}`)).text(), await (await get('/d/willow')).text()]) {
    assert.match(html, /class="brand-logo" src="[^"]*\/a\/willow\/logo\?v=1" alt="Willow Wellness"/);
    assert.match(html, /href="https:\/\/arok\.ai\/orrery\/">Bookings by Orrery/);
  }
});

test('a client\'s export carries their class packs and waitlist places; deleting them removes the waitlist entries', async () => {
  const start = at(1080, 5);
  assert.deepEqual(await post('wait', { service: 'yoga', start, ...who('pack@example.com') }), { ok: true });
  const cookie = await signIn('ana@willow.test');
  const c = await row("SELECT id FROM customers WHERE email = 'pack@example.com'");
  const data = await (await get(`/app/client/${c.id}/export`, { headers: { cookie } })).json();
  assert.deepEqual(data.class_packs.map((k) => [k.classes, k.used, k.price]), [[5, 0, 80]]);
  assert.deepEqual(data.waitlists.map((w) => [w.service, w.status, w.class_starts]), [['Evening yoga', 'waiting', new Date(start * 1000).toISOString()]]);
  const all = await (await get('/app/export', { headers: { cookie } })).json();
  assert.ok(all.class_packs.length && all.waitlists.length);
  await form(`/app/client/${c.id}/delete`, cookie);
  assert.equal((await row("SELECT COUNT(*) AS n FROM waitlist WHERE email = 'pack@example.com'")).n, 0);
  assert.equal((await row("SELECT COUNT(*) AS n FROM packs WHERE customer_id = ?", c.id)).n, 1); // amounts stay for the books
});

test('from the WordPress plugin to the app: sign in lands where the link pointed, the site is filled in, and connecting tells the plugin its booking page', async () => {
  const target = '/app/setup?site=https%3A%2F%2Fwp.test';
  const r = await get(target, { redirect: 'manual' });
  assert.equal(r.headers.get('location'), `/app/login?next=${encodeURIComponent(target)}`);
  const login = await (await get(r.headers.get('location'))).text();
  assert.match(login, /name="next" value="\/app\/setup\?site=https%3A%2F%2Fwp\.test"/);
  assert.match(login, /no password/);
  assert.doesNotMatch(await (await get('/app/login?next=https%3A%2F%2Fevil.test')).text(), /name="next"/);
  await mf.dispatchFetch(`${ORIGIN}/app/login`, { method: 'POST', body: new URLSearchParams({ email: 'ana@willow.test', next: target }), headers: { origin: ORIGIN } });
  const link = new URL(/https?:\/\/\S+/.exec(mailTo('ana@willow.test').filter((m) => /sign-in link/.test(m.subject)).at(-1).text)[0]);
  const auth = await get(link.pathname + link.search, { redirect: 'manual' });
  assert.equal(auth.headers.get('location'), target);
  const cookie = auth.headers.get('set-cookie').split(';')[0];
  await db.prepare("UPDATE businesses SET mail_url = NULL WHERE id = 'bW'").run();
  const setup = await (await get(target, { headers: { cookie } })).text();
  assert.match(setup, /name="site"[^>]*value="https:\/\/wp\.test"/);
  assert.match(setup, /scrollIntoView/);
  assert.doesNotMatch(await (await get('/app/setup?site=javascript:alert(1)', { headers: { cookie } })).text(), /scrollIntoView/);
  const done = await form('/app/mail', cookie, { site: 'https://wp.test', secret: 'wp-site-secret' });
  assert.match(decodeURIComponent(done.headers.get('location')), /Connected/);
  assert.deepEqual(fake.wp.find((x) => x.path.endsWith('/hello')).body, { name: 'Willow Wellness', booking: `${ORIGIN}/b/willow`, app: `${ORIGIN}/app` });
  await db.prepare("UPDATE businesses SET mail_url = 'http://mail.test/wp-json/orrery/v1/mail', mail_secret = ? WHERE id = 'bW'").bind(await seal(KEY, 'wp-mail-secret')).run();
});

test('waitlist offers only what really opened: a party of two waits while one place goes to the single behind them', async () => {
  const start = at(1080, 4), ids = [];
  for (const e of ['p@x.test', 'q@x.test', 'r@x.test']) ids.push(await pay((await post('hold', { service: 'yoga', start, ...who(e) })).redirect));
  await post('wait', { service: 'yoga', start, qty: 2, ...who('pair@x.test') });
  await post('wait', { service: 'yoga', start, ...who('solo@x.test') });
  const cookie = await signIn('ana@willow.test');
  await form(`/app/booking/${ids[0]}/cancel`, cookie);
  const st = async (e) => (await row('SELECT status FROM waitlist WHERE email = ?', e)).status;
  assert.deepEqual([await st('pair@x.test'), await st('solo@x.test')], ['waiting', 'offered']);
  assert.match(mailTo('solo@x.test').at(-1).subject, /A place opened/);
  await form(`/app/booking/${ids[1]}/cancel`, cookie);
  assert.equal(await st('pair@x.test'), 'waiting', 'one more place, still one short for the pair (one is held for solo)');
  await form(`/app/booking/${ids[2]}/cancel`, cookie);
  assert.equal(await st('pair@x.test'), 'offered');
  assert.match(mailTo('pair@x.test').at(-1).text, /A place for 2 opened/);
});

async function signIn(email) {
  await mf.dispatchFetch(`${ORIGIN}/app/login`, { method: 'POST', body: new URLSearchParams({ email }), headers: { origin: ORIGIN } });
  const link = new URL(/https?:\/\/\S+/.exec(mailTo(email).filter((m) => /sign-in link/.test(m.subject)).at(-1).text)[0]);
  const res = await get(link.pathname + link.search, { redirect: 'manual' });
  return res.headers.get('set-cookie').split(';')[0];
}

test('every widget window on a business site carries "Bookings by Orrery"; the site\'s own footer is left alone', async (t) => {
  let chromium;
  try { ({ chromium } = createRequire(import.meta.url)('playwright')); } catch { return t.skip('needs Playwright'); }
  const browser = await chromium.launch();
  try {
    const page = await browser.newPage();
    const errors = []; page.on('pageerror', (e) => errors.push(e.message));
    await page.route('**/*', async (route) => {
      const u = new URL(route.request().url());
      if (u.host === 'site.test') return route.fulfill({ contentType: 'text/html', body: '<!doctype html><main><div data-orrery="willow" data-tab="massage"></div><a id="b" data-orrery="willow" data-mode="button" href="#">Book</a></main><a id="float" data-float style="position:fixed;right:16px;bottom:16px" href="http://orrery.test/b/willow" data-orrery="button">Book</a><footer id="theirs">Their own footer</footer><script src="http://orrery.test/embed.js"></script>' });
      if (u.host !== 'orrery.test') return route.abort();
      const r = await mf.dispatchFetch(u.href);
      return route.fulfill({ status: r.status, headers: Object.fromEntries(r.headers), body: Buffer.from(await r.arrayBuffer()) });
    });
    await page.goto('http://site.test/');
    await page.waitForSelector('.orrery-booking >> .o-svc', { state: 'attached' });
    const credits = () => page.$$eval('.orrery-booking, div', (hosts) => [...new Set(hosts.filter((h) => h.shadowRoot).flatMap((h) => [...h.shadowRoot.querySelectorAll('.o-credit a')].map((a) => a.outerHTML)))]);
    const link = '<a href="https://arok.ai/orrery/" target="_blank" rel="noopener">Bookings by Orrery</a>';
    assert.equal((await page.$$eval('div', (d) => d.filter((h) => h.shadowRoot).flatMap((h) => [...h.shadowRoot.querySelectorAll('.o-credit')]).length)), 3); // inline window and the two buttons' panels
    // The WordPress plugin's floating button: its fallback link goes once the button is there; a site's own trigger link stays.
    await page.waitForFunction(() => getComputedStyle(document.getElementById('float')).display === 'none');
    assert.notEqual(await page.$eval('#b', (a) => getComputedStyle(a).display), 'none');
    assert.deepEqual(await credits(), [link]);
    assert.equal(await page.locator('.orrery-booking .o-trail > span:not([aria-hidden])').textContent(), 'Massage', 'data-tab starts on that tab, whatever its case');
    assert.equal(await page.locator('.orrery-booking .o-cats').count(), 0, 'and skips the "What do you need?" list');
    if (process.env.SHOTS) await page.screenshot({ path: process.env.SHOTS + '/inline.png', fullPage: true });
    await page.click('#b');
    if (process.env.SHOTS) { await page.waitForTimeout(600); await page.screenshot({ path: process.env.SHOTS + '/panel.png' }); await page.evaluate(() => [...document.querySelectorAll('div')].find((h) => h.shadowRoot?.querySelector('dialog[open]')).shadowRoot.querySelector('.o-panel-in').scrollTo(0, 1e5)); await page.waitForTimeout(300); await page.screenshot({ path: process.env.SHOTS + '/panel-end.png' });
      await page.setViewportSize({ width: 390, height: 800 }); await page.reload(); await page.waitForTimeout(1500); await page.click('#b'); await page.waitForTimeout(1200); await page.screenshot({ path: process.env.SHOTS + '/panel-phone.png' }); }
    assert.ok(await page.$$eval('div', (d) => d.some((h) => h.shadowRoot && h.shadowRoot.querySelector('dialog[open] .o-credit'))));
    assert.equal(await page.textContent('#theirs'), 'Their own footer');
    // Orrery's own booking page already credits in its page footer, so the widget there adds nothing.
    await page.goto('http://orrery.test/b/willow');
    await page.waitForSelector('#orrery-widget >> .o-svc', { state: 'attached' });
    assert.equal(await page.$eval('#orrery-widget', (h) => h.shadowRoot.querySelectorAll('.o-credit').length), 0);
    assert.deepEqual(errors, []);
  } finally { await browser.close(); }
});

test('on a dark theme the widget reads the page, not the container: legible text, the page\'s link colour, none of the module\'s styling', async (t) => {
  let chromium;
  try { ({ chromium } = createRequire(import.meta.url)('playwright')); } catch { return t.skip('needs Playwright'); }
  const browser = await chromium.launch();
  try {
    const page = await browser.newPage();
    const errors = []; page.on('pageerror', (e) => errors.push(e.message));
    // Like a page builder's dark theme: the module that holds the widget is given a link blue, spacing, capitals and bold.
    const site = {
      '/dark': '<!doctype html><body style="margin:0;background:#0d1210;color:#888;font-family:Georgia,serif"><header><a href="/" style="color:#fff">Home</a></header><section><p style="color:#d9d9d9;font-family:Verdana,sans-serif">Tell me what is stuck. <a href="/x" style="color:#f0a020">Read more</a></p><div id="w" data-orrery="willow" data-accent="#0000aa" style="color:#0000cc;letter-spacing:4px;text-transform:uppercase;font-weight:700"></div></section><script src="http://orrery.test/embed.js"></script></body>',
      '/modern': '<!doctype html><html style="background:oklch(1 0 0)"><body style="margin:0;color:oklch(0.25 0.02 260)"><section><p>Tailwind-style colours, written in oklch rather than rgb, on a white page.</p><div data-orrery="willow"></div></section><script src="http://orrery.test/embed.js"></script></body></html>',
      '/photo': '<!doctype html><body style="margin:0;background:#fff"><section style="background:url(data:image/gif;base64,R0lGODlhAQABAAAAACw=) center/cover,#000;color:#fff;padding:40px"><p style="color:#f5f5f5">Over a photo</p><div id="w" data-orrery="willow"></div></section><script src="http://orrery.test/embed.js"></script></body>'
    };
    await page.route('**/*', async (route) => {
      const u = new URL(route.request().url());
      if (u.host === 'site.test') return route.fulfill({ contentType: 'text/html', body: site[u.pathname] });
      if (u.host !== 'orrery.test') return route.abort();
      const r = await mf.dispatchFetch(u.href);
      return route.fulfill({ status: r.status, headers: Object.fromEntries(r.headers), body: Buffer.from(await r.arrayBuffer()) });
    });
    const read = () => page.$eval('.orrery-booking', (h) => {
      const st = getComputedStyle(h), o = getComputedStyle(h.shadowRoot.querySelector('.o'));
      return { text: st.getPropertyValue('--o-text'), accent: st.getPropertyValue('--o-accent'), ground: st.getPropertyValue('--o-ground'), surface: h.hasAttribute('data-surface'),
        font: o.fontFamily, spacing: o.letterSpacing, transform: o.textTransform, weight: o.fontWeight, color: o.color };
    });
    await page.goto('http://site.test/dark');
    await page.waitForSelector('.orrery-booking >> .o-svc', { state: 'attached' });
    let w = await read();
    assert.equal(w.text, 'rgb(217 217 217)', 'body text from the page, not the module\'s blue');
    assert.equal(w.accent, 'rgb(240 160 32)', 'the blue accent fails on dark, so the page\'s link colour');
    assert.equal(w.ground, 'rgb(13 18 16)');
    assert.equal(w.surface, false);
    assert.match(w.font, /Verdana/, 'the page\'s body font');
    assert.deepEqual([w.spacing, w.transform, w.weight], ['normal', 'none', '400'], 'nothing inherited from the module');
    assert.equal(w.color, 'rgb(217, 217, 217)');

    // The site's own light and dark switch: the widget reads the page again.
    await page.evaluate(() => { document.body.style.background = '#ffffff'; document.querySelector('section p').style.color = '#222222'; document.body.classList.add('light'); });
    await page.waitForFunction(() => getComputedStyle(document.querySelector('.orrery-booking')).getPropertyValue('--o-ground') === 'rgb(255 255 255)');
    w = await read();
    assert.equal(w.text, 'rgb(34 34 34)', 'text follows the switch');
    assert.equal(w.accent, 'rgb(0 0 170)', 'and the business\'s own blue accent shows on white, so it is used again');

    // Colours a theme writes as oklch() are converted, not misread as near-black.
    await page.goto('http://site.test/modern');
    await page.waitForSelector('.orrery-booking >> .o-svc', { state: 'attached' });
    w = await read();
    assert.equal(w.ground, 'rgb(255 255 255)', 'oklch(1 0 0) is white');
    const [r, g, b] = w.text.match(/\d+/g).map(Number);
    assert.ok(r < 70 && g < 70 && b < 80 && w.surface === false, `dark text on the white page, got ${w.text}`);

    await page.goto('http://site.test/photo');
    await page.waitForSelector('.orrery-booking >> .o-svc', { state: 'attached' });
    w = await read();
    assert.equal(w.surface, true, 'over a photo or gradient the widget brings its own surface');
    assert.equal(w.ground, 'rgb(20 21 24)', 'dark, to suit the page\'s light text');
    assert.equal(w.text, 'rgb(245 245 245)');
    assert.deepEqual(errors, []);
  } finally { await browser.close(); }
});
