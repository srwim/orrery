// Modules: the setup guide switches them to suit the kind of business, the owner turns them on and off in Setup,
// and a module that is off is gone from the side panel, Setup, the app's routes and the public endpoints.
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
    if (p === '/v1/customers' || p === '/v1/products') return jsonRes({ id: 'x_1' });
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

const about = (trade) => form('/app/start/about', { name: 'Bramble', me: 'Dana', trade, tz: 'America/Denver' });
const on = async () => { const b = await biz(); return { mods: JSON.parse(b.modules || 'null'), invoiceDays: b.invoice_days }; };
const nav = async () => [...(await page('/app')).matchAll(/<a href="(\/app[^"]*)"[^>]*>([^<]+)<\/a>/g)].map((m) => m[2]).filter((t) => ['Today', 'Members', 'Orders', 'Sponsors', 'Setup'].includes(t));

test('the guide switches modules to suit the kind of business: a newsletter gets sponsorships, a lab orders and invoices, a salon memberships', async () => {
  await about('publishing');
  assert.deepEqual(await on(), { mods: { clients: true, memberships: false, orders: false, sponsorships: true }, invoiceDays: 0 });
  assert.deepEqual(await nav(), ['Today', 'Sponsors', 'Setup']);
  assert.match(await page('/app/start/extras'), /On for newsletters and publishing: Sponsorships\. Turn parts of Orrery on or off\.[^]*href="\/app\/sponsors"/);
  assert.doesNotMatch(await page('/app/start/extras'), /href="\/app\/setup#memberships"/);
  await about('labs');
  assert.deepEqual(await on(), { mods: { clients: true, memberships: true, orders: true, sponsorships: false }, invoiceDays: 30 });
  assert.deepEqual(await nav(), ['Today', 'Members', 'Orders', 'Setup']);
  await about('hair');
  assert.deepEqual(await on(), { mods: { clients: true, memberships: true, orders: false, sponsorships: false }, invoiceDays: 0 });
  await about('hair');
  assert.equal((await biz()).modules, JSON.stringify({ clients: true, memberships: true, orders: false, sponsorships: false }), 'saving the same kind again changes nothing');
});

test('Setup, Modules: on and off, with what each leaves behind; a module in use stays on until it is finished', async () => {
  const setup = await page('/app/setup');
  assert.match(setup, /<a href="#area-more" data-tab="more">Modules and privacy<\/a>/);
  assert.match(setup, /data-area="more"[^]*id="modules"/, 'Modules sits in its area');
  assert.match(setup, /name="memberships" checked>[^]*name="orders">[^]*name="invoices">[^]*name="sponsorships">/);
  // Off: the side panel, Setup and the routes lose it.
  assert.equal(to(await get('/app/orders')), '/app/setup?flash=Orders and forms is off for Bramble. Turn it on in Modules, below.#modules');
  assert.equal(to(await get('/app/sponsors')), '/app/setup?flash=Sponsorships is off for Bramble. Turn it on in Modules, below.#modules');
  // An ordered service needs Orders and forms.
  assert.match(await page('/app/setup'), /name="minutes" value="60" min="5"/, 'Orders and forms off: every service has a length');
  await form('/app/setup/service', { name: 'Zero', minutes: '0', price: '1' });
  assert.equal((await row("SELECT minutes, opts FROM services WHERE name = 'Zero'")).minutes, 5, 'off: 0 minutes is just the shortest slot');
  await db.prepare("UPDATE services SET active = 0 WHERE name = 'Zero'").run();
  await form('/app/setup/service', { name: 'Hair analysis', minutes: '30', price: '40' });
  const svc = await row("SELECT id FROM services WHERE name = 'Hair analysis'");
  assert.match(to(await form(`/app/setup/service/${svc.id}/opts`, { unit: 'order', place: 'here' })), /Orders and forms is off\. Turn it on in Modules/);
  assert.equal((await (await get('/app/page/state')).json()).meta.modules.orders, false, 'the page editor offers "Ordered" only while it\'s on');
  assert.match(to(await form('/app/setup/modules', { memberships: 'on', orders: 'on' })), /Modules saved\. On: Memberships, Orders and forms\./);
  assert.match(to(await form(`/app/setup/service/${svc.id}/opts`, { unit: 'order', place: 'here' })), /options saved/);
  assert.match(to(await form('/app/setup/modules', { memberships: 'on' })), /Orders and forms stays on: These are ordered services: Hair analysis\./);
  // A course or product: 0 minutes adds it as ordered, no calendar, once Orders and forms is on.
  assert.match(await page('/app/setup'), /Minutes \(0: ordered, no calendar\)<input type="number" name="minutes" value="60" min="0"/);
  await form('/app/setup/service', { name: 'Governance course', minutes: '0', price: '795' });
  const course = await row("SELECT minutes, price_cents, json_extract(opts, '$.unit') AS unit FROM services WHERE name = 'Governance course'");
  assert.deepEqual({ ...course }, { minutes: 60, price_cents: 79500, unit: 'order' });
  // Memberships: a running membership keeps it on; off, the public form forgets plans and codes.
  await form('/app/setup/plans', { name: 'Regulars', interval: 'none', pct: '10' });
  const plan = await row("SELECT id FROM plans WHERE name = 'Regulars'");
  await form('/app/members/add', { name: 'Ann', email: 'ann@example.com', plan: plan.id });
  const code = (await row("SELECT code FROM members WHERE business_id = ?", bizId)).code;
  assert.match(to(await form('/app/setup/modules', { orders: 'on' })), /Memberships stays on: 1 membership is still running\. End it on the Members page first\./);
  await db.prepare("UPDATE members SET status = 'cancelled' WHERE business_id = ?").bind(bizId).run();
  assert.match(to(await form('/app/setup/modules', { orders: 'on' })), /Modules saved\. On: Orders and forms\./);
  const cfg = await (await get('/v1/bramble/config')).json();
  assert.deepEqual([cfg.members, cfg.plans], [false, []]);
  await db.prepare("UPDATE members SET status = 'active' WHERE business_id = ?").bind(bizId).run();
  assert.equal((await get(`/v1/bramble/member?code=${code}`)).status, 404, 'no code works while Memberships is off');
  assert.doesNotMatch(await page('/app/setup'), /id="memberships"/);
  assert.equal(to(await get('/app/members')), '/app/setup?flash=Memberships is off for Bramble. Turn it on in Modules, below.#modules');
  await db.prepare("UPDATE members SET status = 'cancelled' WHERE business_id = ?").bind(bizId).run();
  // Invoices: on gives 30 days to pay; off sets none.
  await form('/app/setup/modules', { orders: 'on', invoices: 'on' });
  assert.equal((await biz()).invoice_days, 30);
  await form('/app/setup/modules', { orders: 'on' });
  assert.equal((await biz()).invoice_days, 0);
});

test('Sponsorships off: the sponsor page and the newsletter feed answer 404 even if the page was left open; on, the owner opens it', async () => {
  await db.prepare('UPDATE businesses SET sponsorships = 1 WHERE id = ?').bind(bizId).run();
  assert.equal((await get('/s/bramble')).status, 404);
  assert.equal((await get('/v1/bramble/sponsors?key=x&date=2027-01-04')).status, 404);
  await form('/app/setup/modules', { orders: 'on', sponsorships: 'on' });
  assert.deepEqual(await nav(), ['Today', 'Orders', 'Sponsors', 'Setup']);
  assert.equal((await get('/s/bramble')).status, 200);
  const owner = await page('/app/sponsors');
  assert.match(owner, /<a href="\/app\/sponsors" aria-current="page">Sponsors<\/a>/, 'the app layout, with the side panel');
  const key = /([0-9a-f]{40})/.exec(owner)[1];
  assert.equal((await get(`/v1/bramble/sponsors?key=${key}&date=2027-01-04`)).status, 200);
  // A booked campaign keeps it on.
  const now = Math.floor(Date.now() / 1000);
  await db.batch([
    db.prepare("INSERT INTO sponsors (id, business_id, email, created_at) VALUES ('sp1', ?, 'ads@acme.test', ?)").bind(bizId, now),
    db.prepare("INSERT INTO campaigns (id, business_id, sponsor_id, type, start_date, end_date, days, title, url, unit_cents, subtotal_cents, price_cents, status, created_at, updated_at) VALUES ('c1', ?, 'sp1', 'primary', '2099-01-01', '2099-01-07', 7, 'Acme', 'https://acme.test/', 2500, 17500, 15750, 'approved', ?, ?)").bind(bizId, now, now)
  ]);
  assert.match(to(await form('/app/setup/modules', { orders: 'on' })), /Sponsorships stays on: 1 sponsor campaign is booked or running\./);
  await db.prepare("UPDATE campaigns SET status = 'rejected' WHERE id = 'c1'").run();
  await form('/app/setup/modules', { orders: 'on' });
  assert.deepEqual([(await biz()).sponsorships, (await get('/s/bramble')).status], [0, 404], 'off closes the sponsor page too');
});
