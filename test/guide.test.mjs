// The setup guide end to end: a new sign-up lands in it, each step saves what Setup would, Skip and Back work,
// it remembers where the owner left off, connections come back to the step they left, and it finishes on a live page.
// The real worker, a local D1, fake Stripe and mail.
import test, { before, after } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { createHmac } from 'node:crypto';
import { Miniflare } from 'miniflare';

const KEY = 'test-signing-key-0123456789', ORIGIN = 'http://orrery.test';
const fake = { stripe: [], mail: [] };
const jsonRes = (d, s = 200) => new Response(JSON.stringify(d), { status: s, headers: { 'content-type': 'application/json' } });
async function outbound(req) {
  const u = new URL(req.url), body = req.method === 'GET' ? null : await req.text();
  if (u.host === 'stripe.test') {
    const f = Object.fromEntries(new URLSearchParams(body || '')), p = u.pathname;
    fake.stripe.push({ method: req.method, path: p, body: f });
    if (p === '/v1/accounts') return jsonRes({ id: 'acct_new' });
    if (p === '/v1/account_links') return jsonRes({ url: 'https://connect.stripe.test/onboard' });
    if (p === '/v1/accounts/acct_new') return jsonRes({ id: 'acct_new', charges_enabled: true, capabilities: { card_payments: 'active' } });
  }
  if (u.host === 'mail.test') {
    const ts = req.headers.get('x-orrery-timestamp'), sig = req.headers.get('x-orrery-signature');
    if (sig !== createHmac('sha256', 'wp-mail-secret').update(`${ts}.${body}`).digest('hex')) return jsonRes({}, 401);
    fake.mail.push(JSON.parse(body)); return jsonRes({ sent: true });
  }
  return new Response('unexpected outbound ' + req.url, { status: 599 });
}

let mf, db, cookie, bizId;
const get = (path, init = {}) => mf.dispatchFetch(ORIGIN + path, { redirect: 'manual', ...init, headers: { cookie, ...(init.headers || {}) } });
const page = async (path) => { const r = await get(path); assert.equal(r.status, 200, path); return r.text(); };
const form = (path, data = {}) => mf.dispatchFetch(`${ORIGIN}${path}`, { method: 'POST', redirect: 'manual', headers: { cookie, origin: ORIGIN }, body: new URLSearchParams(data) });
const to = (r) => decodeURIComponent(r.headers.get('location') || '');
const row = (sql, ...b) => db.prepare(sql).bind(...b).first();
const biz = () => row('SELECT * FROM businesses WHERE id = ?', bizId);

before(async () => {
  mf = new Miniflare({
    modules: true, scriptPath: 'src/worker.js', modulesRoot: '.',
    modulesRules: [{ type: 'Text', include: ['**/*.client.js', '**/*.css'] }, { type: 'ESModule', include: ['**/*.js'] }, { type: 'Data', include: ['**/*.woff2'] }],
    compatibilityDate: '2026-09-01', d1Databases: ['DB'], outboundService: outbound,
    bindings: { SIGNING_KEY: KEY, STRIPE_SECRET_KEY: 'rk_test', STRIPE_API: 'http://stripe.test', FEE_BPS: '100', BASE_URL: ORIGIN, MAIL_FROM: 'Orrery <b@arok.ai>', WP_MAIL_URL: 'http://mail.test/wp-json/orrery/v1/mail', WP_MAIL_SECRET: 'wp-mail-secret' }
  });
  db = await mf.getD1Database('DB');
  for (const s of readFileSync('schema.sql', 'utf8').replace(/--.*$/gm, '').split(';').map((x) => x.trim()).filter(Boolean)) await db.prepare(s).run();
  await mf.dispatchFetch(`${ORIGIN}/app/login`, { method: 'POST', body: new URLSearchParams({ email: 'dana@juniper.test', business: 'Bramble', dpa: 'on' }), headers: { origin: ORIGIN } });
  const link = /\/app\/auth\?t=[^\s]+/.exec(fake.mail.findLast((m) => m.to[0] === 'dana@juniper.test').text)[0];
  const opened = await mf.dispatchFetch(ORIGIN + link, { redirect: 'manual' });
  assert.equal(opened.headers.get('location'), '/app/start', 'a new sign-up lands in the guide');
  cookie = opened.headers.get('set-cookie').split(';')[0];
  bizId = (await row("SELECT id FROM businesses WHERE slug = 'bramble'")).id;
});
after(() => mf.dispose());

test('the guide: business and kind of business, then what they offer, from the trade\'s examples and their own', async () => {
  assert.equal(to(await get('/app/start')), '/app/start/about');
  assert.match(await page('/app'), /Start the setup guide/, 'Today offers the guide until the page is live');
  assert.deepEqual(await (await get('/version')).json(), { version: JSON.parse(readFileSync('package.json', 'utf8')).version, commit: 'dev' }, 'the worker says which release it is');
  const today = await page('/app');
  assert.match(today, /data-theme-toggle/, 'the app has a light and dark switch');
  assert.match(today, /localStorage\.getItem\('orrery-app-theme'\)/, 'and applies the saved choice before painting');
  const about = await page('/app/start/about');
  assert.match(about, /Step 1 of 9/);
  assert.match(about, /value="wellness"/);
  assert.match(about, /data-zone="guess"/, 'the time zone is guessed from the browser on the first visit');
  assert.match(to(await form('/app/start/about', { name: '', me: 'Dana' })), /\/app\/start\/about\?flash=Add the business name/);
  assert.equal(to(await form('/app/start/about', { name: 'Juniper Massage', me: 'Dana Reyes', trade: 'wellness', tz: 'America/Chicago' })), '/app/start/offer');
  const b = await biz();
  assert.deepEqual([b.name, b.trade, b.tz, b.pct, b.refund_rule], ['Juniper Massage', 'wellness', 'America/Chicago', 25, 'refund'], 'the trade brings its money rules');
  assert.equal((await row("SELECT name FROM staff WHERE email = 'dana@juniper.test'")).name, 'Dana Reyes');

  assert.match(await page('/app'), /Continue setup.*Step 2 of 9: What you offer/s, 'it remembers where the owner left off');
  assert.equal(to(await get('/app/start')), '/app/start/offer');
  const offer = await page('/app/start/offer');
  assert.match(offer, /name="ex0" checked/);
  assert.match(offer, /Mobile massage, 90 minutes/);
  assert.match(offer, /Already set up: at the client&#39;s address/);
  assert.match(to(await form('/app/start/offer', {})), /Tick or add at least one service/);
  assert.equal(to(await form('/app/start/offer', { ex0: 'on', exname0: 'Deep tissue, 60 minutes', exmin0: '60', exprice0: '120', new0: 'Reiki', newmin0: '45', newprice0: '70', new1: '' })), '/app/start/where');
  assert.equal((await db.prepare("SELECT opts FROM services WHERE name = 'Reiki'").first()).opts, null, 'a length is a booked service');
  // With Orders and forms on, 0 minutes lists a course or product: ordered, no calendar.
  await db.prepare("UPDATE businesses SET modules = ? WHERE id = ?").bind(JSON.stringify({ memberships: true, orders: true, sponsorships: false }), bizId).run();
  assert.match(await page('/app/start/offer'), /Set Minutes to 0 and it&#39;s ordered|Set Minutes to 0 and it's ordered/);
  assert.equal(to(await form('/app/start/offer', { new0: 'Massage course', newmin0: '0', newprice0: '795' })), '/app/start/where');
  assert.equal((await row("SELECT json_extract(opts, '$.unit') AS u FROM services WHERE name = 'Massage course'")).u, 'order');
  await db.prepare("DELETE FROM services WHERE name = 'Massage course'").run();
  await db.prepare("UPDATE businesses SET modules = NULL WHERE id = ?").bind(bizId).run();
  const svcs = (await db.prepare('SELECT name, minutes, price_cents, buffer_after FROM services WHERE business_id = ? ORDER BY sort').bind(bizId).all()).results;
  assert.deepEqual(svcs.map((s) => [s.name, s.minutes, s.price_cents]), [['Deep tissue, 60 minutes', 60, 12000], ['Reiki', 45, 7000]]);
  assert.equal(svcs[0].buffer_after, 15, 'the example keeps its buffer');
  const again = await page('/app/start/offer');
  assert.match(again, /Reiki<\/span>/, 'what they have is listed');
  assert.match(again, /name="ex1" aria-label/, 'more examples are offered, unticked');
});

test('where it happens, hours, the team, payments; Skip moves on without saving', async () => {
  assert.match(await page('/app/start/where'), /On Google Meet/);
  assert.doesNotMatch(await page('/app/start/where'), /through Orrery/, 'the bridged call is only offered with Twilio connected');
  assert.equal(to(await form('/app/start/where', { meet: 'own' })), '/app/start/hours');
  assert.deepEqual([(await biz()).video, (await biz()).call_mode], [0, 'own']);

  const hours = await page('/app/start/hours');
  assert.match(hours, /Connect Google Calendar/);
  assert.match(hours, /\/app\/google\?next=%2Fapp%2Fstart%2Fhours/);
  const g = await get('/app/google?next=/app/start/hours');
  assert.match(g.headers.get('location'), /accounts\.google\.com|oauth/i, 'Google sign-in starts, and comes back to this step');
  const h = { on1: 'on', open1: '10:00', close1: '18:00', on3: 'on', open3: '10:00', close3: '18:00', open5: '09:00', close5: '17:00' };
  assert.equal(to(await form('/app/start/hours', h)), '/app/start/team');
  assert.deepEqual((await db.prepare('SELECT weekday, opens, closes FROM hours WHERE business_id = ? ORDER BY weekday').bind(bizId).all()).results.map((x) => [x.weekday, x.opens, x.closes]), [[1, 600, 1080], [3, 600, 1080]]);

  assert.match(to(await form('/app/start/team', { pname0: 'Sam', pemail0: 'not-an-email' })), /\/app\/start\/team\?flash=Saved the rest\. Sam: add both a name and a valid email/);
  assert.equal(to(await form('/app/start/team', { pname0: 'Sam Lee', pemail0: 'sam@juniper.test' })), '/app/start/money');
  assert.ok(await row("SELECT 1 FROM staff WHERE email = 'sam@juniper.test' AND business_id = ?", bizId));
  assert.match(fake.mail.findLast((m) => m.to[0] === 'sam@juniper.test').subject, /added you to Orrery/);

  assert.equal(to(await form('/app/start/money', { skip: '1', pay: 'full' })), '/app/start/email');
  assert.equal((await biz()).pct, 25, 'Skip saves nothing');
  const money = await page('/app/start/money');
  assert.match(money, /value="deposit" checked/);
  assert.match(money, /\/app\/stripe\?next=%2Fapp%2Fstart%2Fmoney/);
  assert.equal(to(await form('/app/start/money', { pay: 'deposit', pct: '30', cutoff: '48', rule: 'credit' })), '/app/start/email');
  assert.deepEqual([(await biz()).pct, (await biz()).cutoff_hours, (await biz()).refund_rule], [30, 48, 'credit']);
  assert.equal(to(await form('/app/start/money', { pay: 'visit', cutoff: '48', rule: 'credit' })), '/app/start/email');
  assert.equal((await biz()).pct, 0);
  await form('/app/start/money', { pay: 'deposit', pct: '30', cutoff: '48', rule: 'credit' });

  // Stripe onboarding comes back to the step it left.
  assert.equal(to(await get('/app/stripe?next=/app/start/money')), 'https://connect.stripe.test/onboard');
  const link = fake.stripe.findLast((x) => x.path === '/v1/account_links').body;
  assert.equal(link.return_url, `${ORIGIN}/app/stripe/return?next=%2Fapp%2Fstart%2Fmoney`);
  assert.match(to(await get('/app/stripe/return?next=%2Fapp%2Fstart%2Fmoney')), /^\/app\/start\/money\?flash=Stripe is connected/);
  assert.equal((await biz()).stripe_ready, 1);
  assert.equal(to(await get('/app/stripe/return?next=https://evil.test')).split('?')[0], '/app/setup', 'only app paths');
});

test('email returns to its step, extras point into Setup, and Go live lists what is left, then finishes', async () => {
  const email = await page('/app/start/email');
  assert.match(email, /name="next" value="\/app\/start\/email"/);
  assert.match(to(await form('/app/mail', { next: '/app/start/email' })), /^\/app\/start\/email\?flash=Enter your WordPress site/);
  assert.match(await page('/app/start/extras'), /Memberships.*Booking form and options/s);
  assert.doesNotMatch(await page('/app/start/extras'), /Travel and delivery/, 'no travel without a service that goes out');

  const live = await page('/app/start/live');
  assert.match(live, /Connect your email/);
  assert.match(live, /href="\/app\/start\/email">Fix/);
  assert.match(live, /Finish later/);
  assert.match(to(await form('/app/start/live', {})), /^\/app\?flash=Your booking page goes live when the last items are done/);
  assert.equal((await biz()).setup_step, 'live', 'not finished while something is missing');
  assert.match(await page('/app'), /Continue setup.*Go live/s);
  await db.prepare("UPDATE businesses SET mail_url = 'http://mail.test/wp-json/orrery/v1/mail', mail_secret = 'x' WHERE id = ?").bind(bizId).run();
  const ready = await page('/app/start/live');
  assert.match(ready, /Your booking page is live/);
  assert.match(ready, /data-orrery/);
  assert.doesNotMatch(await page('/app'), /Continue setup|Start the setup guide/, 'no banner once the page is live');
  assert.equal(to(await form('/app/start/live', {})), '/app?flash=Setup guide finished. Everything stays editable in Setup.');
  assert.equal((await biz()).setup_step, 'done');
  assert.match(await page('/app/setup'), /Open the setup guide/);
  assert.match(await page('/app/start/about'), /Step 1 of 9/, 'the guide can be opened again');
  await db.prepare('UPDATE businesses SET mail_url = NULL WHERE id = ?').bind(bizId).run();
  assert.match(await page('/app'), /Finish setup/, 'set up before, something missing now: straight to the list');
  assert.equal(to(await get('/app/start')), '/app/start/live');
  await db.prepare("UPDATE businesses SET mail_url = 'http://mail.test/wp-json/orrery/v1/mail' WHERE id = ?").bind(bizId).run();
  assert.equal((await biz()).setup_step, 'done', 'reopening it does not undo finishing');
});

test('rooms-only services skip "Where it happens"; staff cannot open the guide; flashes survive #anchors', async () => {
  await db.prepare("UPDATE services SET active = 0 WHERE business_id = ?").bind(bizId).run();
  await form('/app/start/about', { name: 'Juniper Courts', me: 'Dana Reyes', trade: 'courts', tz: 'America/Chicago' });
  assert.equal(to(await form('/app/start/offer', { ex0: 'on', exname0: 'Court time', exmin0: '60', exprice0: '30' })), '/app/start/hours', 'courts book rooms, so the where step is skipped');
  assert.doesNotMatch(await page('/app/start/hours'), /Where it happens/);
  const team = await page('/app/start/team');
  assert.match(team, /Rooms and equipment/);
  const court = await row("SELECT id FROM staff WHERE business_id = ? AND name = 'Court 1'", bizId);
  await form('/app/start/team', { [`rname_${court.id}`]: 'Center court', [`rcap_${court.id}`]: '1' });
  assert.ok(await row("SELECT 1 FROM staff WHERE id = ? AND name = 'Center court'", court.id));

  assert.equal(to(await form('/app/setup/resource', { name: '' })), '/app/setup?flash=Give it a name, like Court 1 or Studio A.#resources');

  await mf.dispatchFetch(`${ORIGIN}/app/login`, { method: 'POST', body: new URLSearchParams({ email: 'sam@juniper.test' }), headers: { origin: ORIGIN } });
  const link = /\/app\/auth\?t=[^\s]+/.exec(fake.mail.findLast((m) => m.to[0] === 'sam@juniper.test').text)[0];
  const samCookie = (await mf.dispatchFetch(ORIGIN + link, { redirect: 'manual' })).headers.get('set-cookie').split(';')[0];
  const r = await mf.dispatchFetch(`${ORIGIN}/app/start/about`, { redirect: 'manual', headers: { cookie: samCookie } });
  assert.match(to(r), /^\/app\?flash=Only the owner/);
});
