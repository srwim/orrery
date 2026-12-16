// One person, many pages: an email listed in MULTI_PAGE_EMAILS can add booking pages (live or demo) and switch between
// them; everyone else sees none of it. Each page stays its own business: its own bookings, times and connections.
// The real worker on workerd with a local D1 and fake Stripe and mail.
import test, { before, after } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { createHmac } from 'node:crypto';
import { Miniflare } from 'miniflare';
import { seal, sign } from '../src/util.js';
import { zonedTs, addDays, local } from '../src/time.js';
import { DPA_VERSION } from '../src/privacy.js';

const KEY = 'test-signing-key-0123456789', ORIGIN = 'http://orrery.test', TZ = 'America/New_York';
const ROBIN = 'robin@pages.test', SKY = 'sky@pages.test', CASEY = 'casey@pages.test';
const COPY = ['stripe_account', 'stripe_ready', 'mail_url', 'mail_secret', 'mail_from', 'twilio_sid', 'twilio_token', 'twilio_from', 'tz', 'theme', 'accent', 'heading', 'currency', 'country'];
const fake = { stripe: [], mail: [], n: 0 };
const jsonRes = (d, s = 200) => new Response(JSON.stringify(d), { status: s, headers: { 'content-type': 'application/json' } });
async function outbound(req) {
  const u = new URL(req.url), body = req.method === 'GET' ? null : await req.text();
  if (u.host === 'stripe.test') {
    fake.stripe.push(u.pathname);
    if (u.pathname === '/v1/checkout/sessions') { const id = `cs_${++fake.n}`; return jsonRes({ id, url: `https://checkout.test/${id}` }); }
  }
  if (u.host === 'mail.test') {
    const ts = req.headers.get('x-orrery-timestamp'), sig = req.headers.get('x-orrery-signature');
    if (sig !== createHmac('sha256', 'wp-mail-secret').update(`${ts}.${body}`).digest('hex')) return jsonRes({}, 401);
    fake.mail.push(JSON.parse(body)); return jsonRes({ sent: true });
  }
  return new Response('unexpected outbound ' + req.url, { status: 599 });
}

let mf, db, D;
const cookies = {};
const get = (path, cookie) => mf.dispatchFetch(ORIGIN + path, { redirect: 'manual', headers: cookie ? { cookie } : {} });
const form = (path, cookie, data = {}, origin = ORIGIN) => mf.dispatchFetch(ORIGIN + path, { method: 'POST', redirect: 'manual', headers: { cookie, ...(origin ? { origin } : {}) }, body: new URLSearchParams(data) });
const api = (slug, what, data) => mf.dispatchFetch(`${ORIGIN}/v1/${slug}/${what}`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(data) }).then((r) => r.json());
const slots = async (slug, service) => (await (await get(`/v1/${slug}/slots?service=${service}&date=${D}`)).json()).slots.map((s) => s.start);
const row = (sql, ...b) => db.prepare(sql).bind(...b).first();
const all = async (sql, ...b) => (await db.prepare(sql).bind(...b).all()).results;
const cookieOf = (r) => r.headers.get('set-cookie')?.split(';')[0];
const linkFor = async (email) => {
  await mf.dispatchFetch(`${ORIGIN}/app/login`, { method: 'POST', body: new URLSearchParams({ email }), headers: { origin: ORIGIN } });
  return /\/app\/auth\?t=[^\s]+/.exec(fake.mail.findLast((m) => m.to[0] === email).text)[0];
};
const signIn = async (email) => cookieOf(await mf.dispatchFetch(ORIGIN + await linkFor(email), { redirect: 'manual' }));
const html = async (path, cookie) => { const r = await get(path, cookie); assert.equal(r.status, 200, path); return r.text(); };
/** The page the header marks as the one this session is on. */
const current = async (cookie) => /<span class="app-page" aria-current="page"><span>([^<]+)<\/span>/.exec(await html('/app', cookie))?.[1];
const bizBySlug = (slug) => row('SELECT * FROM businesses WHERE slug = ?', slug);
const addService = async (slug, sid) => {
  const b = await bizBySlug(slug), owner = await row("SELECT id FROM staff WHERE business_id = ? AND role = 'owner'", b.id);
  await db.prepare('INSERT INTO services (id, business_id, name, minutes, price_cents, opts) VALUES (?, ?, ?, 60, 5000, ?)').bind(sid, b.id, 'Session', JSON.stringify({ who: [owner.id] })).run();
};

before(async () => {
  mf = new Miniflare({
    modules: true, scriptPath: 'src/worker.js', modulesRoot: '.',
    modulesRules: [{ type: 'Text', include: ['**/*.client.js', '**/*.css'] }, { type: 'ESModule', include: ['**/*.js'] }, { type: 'Data', include: ['**/*.woff2'] }],
    compatibilityDate: '2026-09-01', d1Databases: ['DB'], outboundService: outbound,
    bindings: { SIGNING_KEY: KEY, STRIPE_SECRET_KEY: 'rk_test', STRIPE_API: 'http://stripe.test', FEE_BPS: '100', BASE_URL: ORIGIN, MAIL_FROM: 'Orrery <b@arok.ai>', WP_MAIL_URL: 'http://mail.test/wp-json/orrery/v1/mail', WP_MAIL_SECRET: 'wp-mail-secret',
      MULTI_PAGE_EMAILS: ` ${ROBIN.toUpperCase()}, ${SKY}` } // spaces and case don't matter
  });
  db = await mf.getD1Database('DB');
  for (const s of readFileSync('schema.sql', 'utf8').replace(/--.*$/gm, '').split(';').map((x) => x.trim()).filter(Boolean)) await db.prepare(s).run();
  D = addDays(local(Math.floor(Date.now() / 1000), TZ).date, 10);
  while ([0, 6].includes(new Date(`${D}T12:00:00Z`).getUTCDay())) D = addDays(D, 1); // new pages open Monday to Friday
  const mail = await seal(KEY, 'wp-mail-secret'), twilioToken = await seal(KEY, 'twilio-token');
  await db.batch([
    db.prepare(`INSERT INTO businesses (id, slug, name, tz, theme, accent, heading, currency, country, stripe_account, stripe_ready, mail_url, mail_secret, mail_from, twilio_sid, twilio_token, twilio_from, dpa_version, dpa_accepted_at, lead_minutes, created_at)
      VALUES ('bA', 'alder', 'Alder', ?, 'night', '#2b5c8a', 'sans', 'cad', 'CA', 'acct_alder', 1, 'http://mail.test/wp-json/orrery/v1/mail', ?, 'hello@alder.test', 'AC1', ?, '+15550100', '2026-10-30', 1, 60, 1)`).bind(TZ, mail, twilioToken),
    db.prepare("INSERT INTO businesses (id, slug, name, dpa_version, dpa_accepted_at, created_at) VALUES ('bC', 'cedar', 'Cedar', '2026-10-30', 1, 1)"),
    db.prepare(`INSERT INTO staff (id, business_id, name, email, role, active) VALUES ('robinA', 'bA', 'Robin', ?, 'owner', 1), ('skyA', 'bA', 'Sky', ?, 'staff', 1),
      ('caseyA', 'bA', 'Casey', ?, 'staff', 1), ('caseyC', 'bC', 'Casey', ?, 'owner', 1), ('robinC', 'bC', 'Robin', ?, 'staff', 0)`).bind(ROBIN, SKY, CASEY, CASEY, ROBIN),
    ...[0, 1, 2, 3, 4, 5, 6].map((d) => db.prepare("INSERT INTO hours (business_id, weekday, opens, closes) VALUES ('bA', ?, 540, 1020)").bind(d))
  ]);
  await addService('alder', 'svcA');
  cookies.robin = await signIn(ROBIN);
});
after(() => mf.dispose());

test('an entitled owner adds a live page with Alder\'s connections, then a demo page; each serves /b/<slug> and the switcher lists them', async () => {
  assert.equal(await current(cookies.robin), undefined, 'one page: no switcher list yet');
  assert.match(await html('/app', cookies.robin), /<a href="\/app\/pages\/new">New page<\/a>/, 'an entitled owner is offered a new page');
  assert.match(await html('/app/pages/new', cookies.robin), /<form method="post" action="\/app\/pages\/new"/);

  assert.match(decodeURIComponent((await form('/app/pages/new', cookies.robin, { name: 'Alder Annex', slug: 'alder-annex', kind: 'live', copy: 'on' })).headers.get('location')), /Accept the Terms/, 'the agreement is required');
  assert.match(decodeURIComponent((await form('/app/pages/new', cookies.robin, { name: 'Taken', slug: 'Alder', dpa: 'on' })).headers.get('location')), /alder is taken/, 'a typed address that\'s taken is refused');
  assert.match(decodeURIComponent((await form('/app/pages/new', cookies.robin, { name: 'Showcase', slug: 'northside', dpa: 'on' })).headers.get('location')), /northside is taken/, 'and so is a reserved one');

  const made = await form('/app/pages/new', cookies.robin, { name: 'Alder Annex', slug: 'Alder Annex', kind: 'live', copy: 'on', dpa: 'on' });
  assert.equal(made.status, 303);
  assert.equal(made.headers.get('location'), '/app/start', 'the new page opens in the setup guide');
  cookies.annex = cookieOf(made);
  const src = await bizBySlug('alder'), annex = await bizBySlug('alder-annex');
  assert.equal(annex.demo, 0);
  for (const c of COPY) assert.equal(annex[c], src[c], `${c} copied from Alder`);
  assert.equal(annex.dpa_version, DPA_VERSION);
  assert.equal(annex.dpa_accepted_by, ROBIN);
  assert.ok(annex.dpa_accepted_at > 1);
  const owner = await row('SELECT * FROM staff WHERE business_id = ?', annex.id);
  assert.deepEqual([owner.name, owner.email, owner.role, owner.active], ['Robin', ROBIN, 'owner', 1]);
  assert.deepEqual((await all('SELECT weekday FROM hours WHERE business_id = ? ORDER BY weekday', annex.id)).map((h) => h.weekday), [1, 2, 3, 4, 5]);
  assert.equal(await current(cookies.annex), 'Alder Annex', 'the session moved to the new page');

  const demo = await form('/app/pages/new', cookies.annex, { name: 'Alder Demo', kind: 'demo', dpa: 'on' });
  assert.equal(demo.headers.get('location'), '/app/start');
  cookies.demo = cookieOf(demo);
  const d = await bizBySlug('alder-demo');
  assert.equal(d.demo, 1, 'the address comes from the name when none is typed');
  assert.equal(d.stripe_account, null, 'nothing copied unless asked');
  assert.equal(d.mail_url, null);

  for (const [slug, name] of [['alder', 'Alder'], ['alder-annex', 'Alder Annex'], ['alder-demo', 'Alder Demo']]) assert.match(await html(`/b/${slug}`), new RegExp(name), `/b/${slug}`);
  const nav = await html('/app', cookies.demo);
  for (const [slug, name] of [['alder', 'Alder'], ['alder-annex', 'Alder Annex']]) assert.match(nav, new RegExp(`<button class="app-page" type="submit"><span>${name}</span><span class="small muted">/b/${slug}</span>`), `switcher lists ${name}`);
  assert.match(nav, /aria-current="page"><span>Alder Demo<\/span><span class="small muted">\/b\/alder-demo · demo<\/span>/);
  assert.doesNotMatch(nav, />Cedar</, 'an inactive row in Cedar is not listed');
});

test('switching changes which page /app shows, leaves login_at alone, and needs an active row with the same email', async () => {
  const before = await all('SELECT id, login_at FROM staff WHERE email = ? ORDER BY id', ROBIN);
  const r = await form(`/app/switch/bA`, cookies.demo);
  assert.equal(r.status, 303);
  assert.equal(r.headers.get('location'), '/app');
  assert.equal(await current(cookieOf(r)), 'Alder');
  assert.equal(await current(cookies.demo), 'Alder Demo', 'the old cookie still opens its own page');
  assert.match(await html('/app/setup', cookieOf(r)), /value="alder"/, 'Setup is Alder\'s');
  assert.deepEqual(await all('SELECT id, login_at FROM staff WHERE email = ? ORDER BY id', ROBIN), before, 'switching never touches login_at');

  assert.equal((await form('/app/switch/bC', cookies.robin)).status, 404, 'Robin\'s row in Cedar is inactive');
  await db.prepare("DELETE FROM staff WHERE id = 'robinC'").run();
  assert.equal((await form('/app/switch/bC', cookies.robin)).status, 404, 'no row with Robin\'s email in Cedar');
  assert.equal((await form('/app/switch/nope', cookies.robin)).status, 404, 'unknown business');
  assert.equal((await get('/app/switch/bA', cookies.demo)).status, 404, 'only a POST switches');
  assert.equal((await form('/app/switch/bA', cookies.demo, {}, 'https://elsewhere.test')).status, 403, 'the cross-site check applies');
  assert.equal((await form('/app/switch/bA', cookies.demo, {}, null)).status, 403, 'and a missing origin is refused');
});

test('without the entitlement: 404 on /app/pages/new and /app/switch, and no switcher, even with rows in two businesses', async () => {
  const casey = await signIn(CASEY);
  const page = await html('/app', casey);
  assert.doesNotMatch(page, /app-pages|\/app\/pages\/new/);
  const other = (await row('SELECT business_id FROM staff WHERE id IN (\'caseyA\', \'caseyC\') AND business_id != (SELECT business_id FROM staff WHERE email = ? AND login_at IS NOT NULL ORDER BY login_at DESC LIMIT 1)', CASEY)).business_id;
  assert.equal((await form(`/app/switch/${other}`, casey)).status, 404, 'Casey has an active row there, but isn\'t entitled');
  // As the owner of Cedar (a session on that row): owning a page isn't enough either.
  const owner = `orrery_s=${await sign(KEY, { staff: 'caseyC' }, 3600)}`;
  assert.equal(await current(owner), undefined);
  assert.doesNotMatch(await html('/app', owner), /app-pages|\/app\/pages\/new/, 'no New page link for an owner without the entitlement');
  for (const c of [casey, owner]) {
    assert.equal((await get('/app/pages/new', c)).status, 404);
    assert.equal((await form('/app/pages/new', c, { name: 'Casey Two', kind: 'live', dpa: 'on' })).status, 404);
  }
  assert.equal(await bizBySlug('casey-two'), null);
});

test('an entitled staff member who isn\'t an owner can\'t create pages', async () => {
  const sky = await signIn(SKY);
  assert.doesNotMatch(await html('/app', sky), /\/app\/pages\/new/, 'no New page link');
  assert.equal((await get('/app/pages/new', sky)).status, 404);
  assert.equal((await form('/app/pages/new', sky, { name: 'Sky Page', kind: 'live', dpa: 'on' })).status, 404);
  assert.equal(await bizBySlug('sky-page'), null);
});

test('a booking on one page never takes the time on the other, though the same person runs both', async () => {
  await addService('alder-annex', 'svcAnnex');
  const t = (await slots('alder', 'svcA'))[0];
  assert.ok(t, 'Alder has times');
  assert.ok((await slots('alder-annex', 'svcAnnex')).includes(t), 'and so does the Annex, at the same time');
  const a = await api('alder', 'hold', { service: 'svcA', start: t, name: 'Jo Client', email: 'jo@example.com' });
  assert.ok(a.redirect || a.ok, JSON.stringify(a));
  assert.ok(!(await slots('alder', 'svcA')).includes(t), 'held on Alder');
  assert.ok((await slots('alder-annex', 'svcAnnex')).includes(t), 'still free on the Annex');
  const b = await api('alder-annex', 'hold', { service: 'svcAnnex', start: t, name: 'Lee Client', email: 'lee@example.com' });
  assert.ok(b.redirect || b.ok, JSON.stringify(b));
  const held = await all("SELECT business_id FROM bookings WHERE start_ts = ? AND status = 'held' ORDER BY business_id", t);
  assert.deepEqual(held.map((x) => x.business_id).sort(), [(await bizBySlug('alder')).id, (await bizBySlug('alder-annex')).id].sort());
});

test('a demo page shows real times but saves, charges and emails nothing', async () => {
  await addService('alder-demo', 'svcDemo');
  const t = (await slots('alder-demo', 'svcDemo'))[0];
  assert.ok(t);
  const stripe = fake.stripe.length, mail = fake.mail.length;
  assert.deepEqual(await api('alder-demo', 'hold', { service: 'svcDemo', start: t, name: 'Pat Client', email: 'pat@example.com' }), { demo: true });
  assert.equal((await row('SELECT COUNT(*) AS n FROM bookings WHERE business_id = ?', (await bizBySlug('alder-demo')).id)).n, 0);
  assert.equal((await row('SELECT COUNT(*) AS n FROM customers WHERE business_id = ?', (await bizBySlug('alder-demo')).id)).n, 0);
  assert.equal(fake.stripe.length, stripe, 'no Stripe call');
  assert.equal(fake.mail.length, mail, 'no email');
  assert.ok((await slots('alder-demo', 'svcDemo')).includes(t), 'the time is still open');
});

test('sign-in lands on the page signed in to last, and switching doesn\'t spoil a link already sent', async () => {
  const latest = await row('SELECT id, business_id FROM staff WHERE email = ? AND active = 1 ORDER BY login_at DESC LIMIT 1', ROBIN);
  assert.equal(latest.business_id, (await bizBySlug('alder-demo')).id, 'the newest page was the last one entered');
  const link = await linkFor(ROBIN);
  const s1 = cookieOf(await form('/app/switch/bA', cookies.demo)), s2 = cookieOf(await form(`/app/switch/${(await bizBySlug('alder-annex')).id}`, s1));
  assert.equal(await current(s2), 'Alder Annex');
  const opened = await mf.dispatchFetch(ORIGIN + link, { redirect: 'manual' });
  assert.equal(opened.status, 303, 'the link still works after switching');
  assert.equal(opened.headers.get('location'), '/app');
  assert.equal(await current(cookieOf(opened)), 'Alder Demo', 'it signs in to the row it was issued for');
  assert.equal((await mf.dispatchFetch(ORIGIN + link, { redirect: 'manual' })).status, 400, 'and still only once');
});

test('reloading the showcases replaces only the showcases, never demo pages made in the app', async () => {
  const d = await bizBySlug('alder-demo');
  for (const s of readFileSync('migrations/showcase-industries.sql', 'utf8').replace(/--.*$/gm, '').split(';').map((x) => x.trim()).filter(Boolean)) await db.prepare(s).run();
  assert.ok(await row("SELECT 1 FROM businesses WHERE id = 'showcase-northside' AND demo = 1"), 'the showcases loaded');
  assert.deepEqual(await bizBySlug('alder-demo'), d, 'the app\'s demo page is untouched');
  assert.ok(await row("SELECT 1 FROM staff WHERE business_id = ? AND role = 'owner'", d.id));
  assert.ok(await row("SELECT 1 FROM services WHERE id = 'svcDemo'"));
  assert.equal((await all('SELECT weekday FROM hours WHERE business_id = ?', d.id)).length, 5);
  const deploy = readFileSync('deploy.ps1', 'utf8');
  assert.deepEqual([...deploy.matchAll(/--file=(migrations\/showcase-[\w-]+\.sql)/g)].map((m) => m[1]).sort(), ['migrations/showcase-industries.sql', 'migrations/showcase-studio-sol.sql'], 'deploy.ps1 loads only these files');
  for (const f of ['migrations/showcase-industries.sql', 'migrations/showcase-studio-sol.sql']) {
    for (const stmt of readFileSync(f, 'utf8').replace(/--.*$/gm, '').split(';').filter((s) => /^\s*(DELETE|UPDATE)/i.test(s))) assert.match(stmt, /id LIKE 'showcase-%'/, `${f}: every delete is scoped to showcase ids`);
  }
});

test('NEXUS as its own page: made with New page at "nexus", the guide turns Sponsorships on for a newsletter, and /app/sponsors acts on the page switched to', async () => {
  const made = await form('/app/pages/new', cookies.robin, { name: 'NEXUS Daily Brief', slug: 'nexus', kind: 'live', dpa: 'on' });
  assert.equal(made.headers.get('location'), '/app/start');
  const nexusCookie = cookieOf(made), nexus = await bizBySlug('nexus'), alder = await bizBySlug('alder');
  await form('/app/start/about', nexusCookie, { name: 'NEXUS Daily Brief', me: 'Robin', trade: 'publishing', tz: 'America/Denver' });
  assert.deepEqual(JSON.parse((await bizBySlug('nexus')).modules), { clients: true, memberships: false, orders: false, sponsorships: true });
  const owner = await html('/app/sponsors', nexusCookie);
  assert.match(owner, /<a href="\/app\/sponsors" aria-current="page">Sponsors<\/a>/, 'the app layout with its side panel');
  assert.match(owner, /<span class="app-page" aria-current="page"><span>NEXUS Daily Brief<\/span>/, 'and the page switcher, on NEXUS');
  assert.match(owner, /\/s\/nexus/);
  await form('/app/sponsors/program', nexusCookie, { on: 'on', pitch: 'Read every morning.' });
  assert.deepEqual([(await bizBySlug('nexus')).sponsorships, (await bizBySlug('alder')).sponsorships], [1, 0], 'only the page switched to');
  assert.equal((await get('/s/nexus')).status, 200);
  assert.equal((await get('/s/alder')).status, 404);
  // Alder never turned the module on, so its sponsors page sends the owner to Modules.
  const back = await form(`/app/switch/${alder.id}`, nexusCookie);
  assert.match(decodeURIComponent((await get('/app/sponsors', cookieOf(back))).headers.get('location')), /Sponsorships is off for Alder/);
  assert.ok(nexus.id !== alder.id);
});
