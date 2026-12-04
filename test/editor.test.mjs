// The page editor: a draft is a patch over what's live, saved with a revision so two people can't overwrite each
// other; the preview shows the draft and never books; Publish checks and applies it in one go and keeps a version;
// "match my site" reads a public page's colours. The real worker, a local D1, fake outbound.
import test, { before, after } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { createHmac } from 'node:crypto';
import { Miniflare } from 'miniflare';
import { diff, apply } from '../editor/patch.js';
import { local, addDays } from '../src/time.js';

const KEY = 'test-signing-key-0123456789', ORIGIN = 'http://orrery.test';
const fake = { mail: [], sites: {} };
const jsonRes = (d, s = 200) => new Response(JSON.stringify(d), { status: s, headers: { 'content-type': 'application/json' } });
async function outbound(req) {
  const u = new URL(req.url), body = req.method === 'GET' ? null : await req.text();
  if (u.host === 'mail.test') {
    const ts = req.headers.get('x-orrery-timestamp'), sig = req.headers.get('x-orrery-signature');
    if (sig !== createHmac('sha256', 'wp-mail-secret').update(`${ts}.${body}`).digest('hex')) return jsonRes({}, 401);
    fake.mail.push(JSON.parse(body)); return jsonRes({ sent: true });
  }
  if (fake.sites[u.href]) return new Response(fake.sites[u.href], { headers: { 'content-type': u.pathname.endsWith('.css') ? 'text/css' : 'text/html' } });
  return new Response('unexpected outbound ' + req.url, { status: 599 });
}

let mf, db, cookie, bizId;
const get = (path) => mf.dispatchFetch(ORIGIN + path, { redirect: 'manual', headers: { cookie } });
const send = (path, data) => mf.dispatchFetch(ORIGIN + path, { method: 'POST', redirect: 'manual', headers: { cookie, origin: ORIGIN, 'content-type': 'application/json' }, body: JSON.stringify(data) });
const form = (path, data = {}) => mf.dispatchFetch(`${ORIGIN}${path}`, { method: 'POST', redirect: 'manual', headers: { cookie, origin: ORIGIN }, body: new URLSearchParams(data) });
const row = (sql, ...b) => db.prepare(sql).bind(...b).first();
const state = async () => (await get('/app/page/state')).json();
/** Saves `fn(page)` as the draft, the way the editor does. */
async function edit(fn) {
  const st = await state(), page = apply(st.live, st.draft);
  fn(page);
  const r = await send('/app/page/draft', { rev: st.rev, draft: diff(st.live, page) });
  assert.equal(r.status, 200, await r.clone().text());
  return r.json();
}
const publish = async () => send('/app/page/publish', { rev: (await state()).rev });

before(async () => {
  mf = new Miniflare({
    modules: true, scriptPath: 'src/worker.js', modulesRoot: '.',
    modulesRules: [{ type: 'Text', include: ['**/*.client.js', '**/*.css'] }, { type: 'ESModule', include: ['**/*.js'] }, { type: 'Data', include: ['**/*.woff2'] }],
    compatibilityDate: '2026-09-01', d1Databases: ['DB'], outboundService: outbound,
    bindings: { SIGNING_KEY: KEY, STRIPE_SECRET_KEY: 'rk_test', STRIPE_API: 'http://stripe.test', FEE_BPS: '100', BASE_URL: ORIGIN, MAIL_FROM: 'Orrery <b@arok.ai>', WP_MAIL_URL: 'http://mail.test/wp-json/orrery/v1/mail', WP_MAIL_SECRET: 'wp-mail-secret' }
  });
  db = await mf.getD1Database('DB');
  for (const s of readFileSync('schema.sql', 'utf8').replace(/--.*$/gm, '').split(';').map((x) => x.trim()).filter(Boolean)) await db.prepare(s).run();
  await mf.dispatchFetch(`${ORIGIN}/app/login`, { method: 'POST', body: new URLSearchParams({ email: 'ana@fernhill.test', business: 'Fernhill Studio', dpa: 'on' }), headers: { origin: ORIGIN } });
  const link = /\/app\/auth\?t=[^\s]+/.exec(fake.mail.findLast((m) => m.to[0] === 'ana@fernhill.test').text)[0];
  cookie = (await mf.dispatchFetch(ORIGIN + link, { redirect: 'manual' })).headers.get('set-cookie').split(';')[0];
  bizId = (await row("SELECT id FROM businesses WHERE slug = 'fernhill-studio'")).id;
  await db.prepare("UPDATE businesses SET demo = 1, pct = 0 WHERE id = ?").bind(bizId).run(); // takes bookings without Stripe
  await form('/app/setup/service', { name: 'Pottery taster', minutes: '90', price: '45' });
  await form('/app/setup/service', { name: 'Wheel lesson', minutes: '60', price: '70' });
});
after(() => mf.dispose());

test('patch: only what changed, and applying it gives the page back', () => {
  const live = { look: { name: 'A', accent: '#111111' }, text: {}, button: { label: 'Book' }, css: '', cats: [], services: [{ id: 's1', name: 'One', minutes: 60, price_cents: 100, buffer_before: 0, buffer_after: 0, sort: 0, opts: { unit: 'slot', fields: [] } }, { id: 's2', name: 'Two', minutes: 30, price_cents: 50, buffer_before: 0, buffer_after: 0, sort: 1, opts: { unit: 'slot', fields: [] } }] };
  assert.equal(diff(live, apply(live, null)), null, 'nothing changed: no draft');
  const page = apply(live, null);
  page.look.accent = '#2d6838'; page.text.pick = 'What can we do?'; page.services.reverse(); page.services[0].opts.waitlist = true;
  page.services.push({ id: 'new_x', name: 'Three', minutes: 45, price_cents: 0, buffer_before: 0, buffer_after: 0, opts: { unit: 'slot' } });
  const d = diff(live, page);
  assert.deepEqual(d.look, { accent: '#2d6838' });
  assert.deepEqual(d.svc.s2, { opts: { waitlist: true }, sort: 0 }, 'a reorder sends positions; a changed option sends only that option');
  assert.equal(d.svc.new_x.name, 'Three');
  assert.deepEqual(apply(live, d).services.map((s) => s.id), ['s2', 's1', 'new_x']);
  page.services = page.services.filter((s) => s.id !== 's1');
  assert.deepEqual(diff(live, page).svc.s1, { removed: true });
});

test('the editor page and its assets load for staff; the side panel links to it', async () => {
  const r = await get('/app/page');
  assert.equal(r.status, 200);
  const h = await r.text();
  assert.match(h, /<div id="editor" data-state="/);
  assert.match(h, /src="\/static\/editor\.js\?v=/);
  assert.equal((await get('/static/editor.js')).headers.get('content-type'), 'text/javascript; charset=utf-8');
  assert.match(await (await get('/static/editor.css')).text(), /\.ed-body/);
  assert.match(await (await get('/app/setup')).text(), /<a href="\/app\/page"[^>]*>Page<\/a>/);
  // The Orrery mark is the app's icon; booking pages stay the business's own.
  for (const path of ['/app/setup', '/app/page']) assert.match(await (await get(path)).text(), /<link rel="icon" href="\/static\/favicon\.ico" sizes="any"><link rel="icon" href="\/static\/icon\.svg"/, path);
  assert.match(await (await mf.dispatchFetch(ORIGIN + '/app/login')).text(), /href="\/static\/favicon\.ico"/, 'the sign-in page too');
  const ico = await get('/static/favicon.ico');
  assert.equal(ico.headers.get('content-type'), 'image/x-icon');
  assert.deepEqual([...new Uint8Array(await ico.arrayBuffer()).slice(0, 6)], [0, 0, 1, 0, 3, 0], 'an .ico holding three sizes');
  assert.match(await (await get('/static/icon.svg')).text(), /^<svg [^>]*aria-label="Orrery"/);
  assert.deepEqual([...new Uint8Array(await (await get('/static/apple-touch-icon.png')).arrayBuffer()).slice(1, 4)], [80, 78, 71], 'PNG');
  assert.doesNotMatch(await (await mf.dispatchFetch(ORIGIN + '/b/fernhill-studio')).text(), /static\/favicon/);
  assert.equal((await mf.dispatchFetch(ORIGIN + '/favicon.ico')).status, 404, 'nothing at the root for browsers to guess on booking pages');
  assert.equal((await mf.dispatchFetch(ORIGIN + '/app/page/state', { redirect: 'manual' })).status, 303, 'signed out: to sign-in');
});

test('a draft saves with its revision; a stale revision is refused with the newer draft', async () => {
  const st = await state();
  assert.equal(st.draft, null);
  assert.deepEqual(st.live.services.map((s) => s.name), ['Pottery taster', 'Wheel lesson']);
  const saved = await edit((p) => { p.look.accent = '#1f5f8b'; p.text.pick = 'Pick a class'; });
  const stale = await send('/app/page/draft', { rev: saved.rev - 1, draft: { look: { accent: '#000000' } } });
  assert.equal(stale.status, 409);
  const body = await stale.json();
  assert.equal(body.draft.look.accent, '#1f5f8b', 'the editor reloads the version that won');
  assert.equal((await row('SELECT accent FROM businesses WHERE id = ?', bizId)).accent !== '#1f5f8b', true, 'nothing is live before Publish');
});

test('the preview shows the draft, marks what can be clicked, and sends nothing anywhere', async () => {
  const h = await (await get('/app/page/preview')).text();
  assert.match(h, /"accent":"#1f5f8b"/);
  assert.match(h, /"text":\{"pick":"Pick a class"\}/);
  assert.match(h, /"preview":true/);
  assert.match(h, /data-oe="look:name"/);
  assert.match(h, /window\.fetch=function/, 'posts to the booking API are answered in the page');
  const live = await (await mf.dispatchFetch(ORIGIN + '/b/fernhill-studio')).text();
  assert.doesNotMatch(live, /Pick a class|data-oe=/, 'the live page is untouched');
  const host = await (await get('/app/page/preview?host=dark')).text();
  assert.match(host, /id="orrery-cfg" data-host/);
  assert.match(host, /background:#121417/);
});

test('publish: checks the page, applies it in one go, keeps a version, and clears the draft', async () => {
  const before = await state(), [taster, lesson] = before.live.services;
  await edit((p) => {
    p.cats = [{ name: 'Classes', blurb: 'Small groups' }, { name: 'Private', blurb: '' }];
    p.services[0].opts.category = 'Classes'; p.services[1].opts.category = 'Private';
    p.services.reverse();
    p.services.push({ id: 'new_glaze', name: 'Glaze night', minutes: 120, price_cents: 3500, buffer_before: 0, buffer_after: 15, opts: { unit: 'slot', category: 'Classes', fields: [{ label: 'Glaze colour', type: 'choice', options: [{ label: 'Celadon' }, { label: 'Tenmoku', cents: 500 }] }] } });
    p.css = ':host { --o-radius: 0 } .o-go { background: url(https://tracker.test/x.png); } @import url("https://evil.test/a.css");';
    p.look.radius = 'square';
    p.button.label = 'Book a class';
  });
  const r = await publish();
  assert.equal(r.status, 200, await r.clone().text());
  const b = await row('SELECT * FROM businesses WHERE id = ?', bizId);
  assert.equal(b.accent, '#1f5f8b');
  assert.equal(b.draft, null);
  assert.deepEqual(JSON.parse(b.page_text), { pick: 'Pick a class' });
  assert.deepEqual(JSON.parse(b.categories).map((c) => c.name), ['Classes', 'Private']);
  assert.doesNotMatch(b.custom_css, /tracker\.test|@import|evil/, 'no outside addresses or imports');
  assert.match(b.custom_css, /--o-radius: 0/);
  assert.equal(JSON.parse(b.button).label, 'Book a class');
  const svcs = (await db.prepare('SELECT name, sort, opts, buffer_after FROM services WHERE business_id = ? AND active = 1 ORDER BY sort').bind(bizId).all()).results;
  assert.deepEqual(svcs.map((s) => s.name), ['Wheel lesson', 'Pottery taster', 'Glaze night']);
  const glaze = JSON.parse(svcs[2].opts);
  assert.equal(glaze.fields[0].options[1].cents, 500, 'options are normalised by the same rules as Setup');
  assert.equal(svcs[2].buffer_after, 15);
  assert.equal((await row('SELECT COUNT(*) AS n FROM page_versions WHERE business_id = ?', bizId)).n, 1);
  // The live page and its config now carry it.
  const cfg = await (await mf.dispatchFetch(ORIGIN + '/v1/fernhill-studio/config')).json();
  assert.deepEqual(cfg.text, { pick: 'Pick a class' });
  assert.equal(cfg.radius, '2px');
  assert.match(cfg.css, /--o-radius: 0/);
  assert.deepEqual(cfg.services.map((s) => s.name), ['Wheel lesson', 'Pottery taster', 'Glaze night']);
  assert.ok(taster && lesson);
});

test('publish refuses what can\'t go live and says where; turning a service off keeps it but hides it', async () => {
  await db.prepare('UPDATE businesses SET modules = ? WHERE id = ?').bind(JSON.stringify({ memberships: true, orders: false, sponsorships: false }), bizId).run();
  const st = await state(), lesson = st.live.services.find((s) => s.name === 'Wheel lesson');
  await edit((p) => { p.services.find((s) => s.id === lesson.id).opts.unit = 'order'; });
  let r = await publish();
  assert.equal(r.status, 400);
  assert.deepEqual(await r.json(), { error: 'Wheel lesson: Orders and forms is off. Turn it on in Setup, Modules to make an ordered service.', where: `svc:${lesson.id}` });
  await edit((p) => { const x = p.services.find((s) => s.id === lesson.id); x.opts.unit = 'slot'; x.opts.sku = 'not valid!'; });
  assert.match((await (await publish()).json()).error, /a SKU is up to 32 letters/);
  await edit((p) => { const x = p.services.find((s) => s.id === lesson.id); x.opts.sku = ''; x.opts.off = true; x.name = ''; });
  assert.deepEqual(await (await publish()).json(), { error: 'Every service needs a name.', where: `svc:${lesson.id}` });
  await edit((p) => { p.services.find((s) => s.id === lesson.id).name = 'Wheel lesson'; });
  r = await publish();
  assert.equal(r.status, 200);
  const cfg = await (await mf.dispatchFetch(ORIGIN + '/v1/fernhill-studio/config')).json();
  assert.ok(!cfg.services.some((s) => s.id === lesson.id), 'off: not on the booking page');
  const hold = await mf.dispatchFetch(ORIGIN + '/v1/fernhill-studio/availability?service=' + lesson.id + '&date=2030-01-07');
  assert.notEqual(hold.status, 200, 'nor bookable through the API');
  assert.ok((await state()).live.services.some((s) => s.id === lesson.id && s.opts.off), 'still in the editor, ready to turn back on');
});

test('removing a service in the editor keeps it for existing bookings; restoring a version brings it back', async () => {
  const st = await state(), taster = st.live.services.find((s) => s.name === 'Pottery taster');
  const first = st.versions.at(-1);
  await edit((p) => { p.services = p.services.filter((s) => s.id !== taster.id); });
  assert.equal((await publish()).status, 200);
  assert.equal((await row('SELECT active FROM services WHERE id = ?', taster.id)).active, 0);
  const v = await (await get(`/app/page/version/${first.id}`)).json();
  assert.ok(v.page.services.some((s) => s.id === taster.id));
  await edit((p) => { Object.assign(p, { services: v.page.services }); });
  assert.equal((await publish()).status, 200);
  assert.equal((await row('SELECT active FROM services WHERE id = ?', taster.id)).active, 1, 'the same row, back on');
  assert.equal((await get('/app/page/version/pv_nope')).status, 404);
});

test('match my site: colours, light or dark, and heading style from a public page', async () => {
  fake.sites['https://kiln.test/'] = '<html><head><meta name="theme-color" content="#B4532A"><link rel="stylesheet" href="/s.css"><style>h1{font-family: "Playfair Display", Georgia, serif}</style></head><body>Hi</body></html>';
  fake.sites['https://kiln.test/s.css'] = 'body{background:#101214;color:#eee}a{color:#2d6838}.btn{background:#2d6838}.x{color:#ffffff}';
  const r = await (await send('/app/page/match', { url: 'kiln.test' })).json();
  assert.equal(r.accent, '#b4532a', 'theme-color first');
  assert.equal(r.theme, 'night');
  assert.equal(r.heading, 'display');
  assert.ok(r.colors.includes('#2d6838'));
  assert.match((await (await send('/app/page/match', { url: 'http://127.0.0.1/' })).json()).error, /public https address/);
  assert.match((await (await send('/app/page/match', { url: 'https://down.test/' })).json()).error, /Couldn't open down\.test/);
});

test('the widget has every default the editor offers to rewrite', () => {
  const widget = readFileSync('src/widget.client.js', 'utf8'), all = readFileSync('src/editor.js', 'utf8'), editor = all.slice(all.indexOf('export const TEXT_KEYS'), all.indexOf('];', all.indexOf('export const TEXT_KEYS')));
  for (const [, k, dflt] of editor.matchAll(/\['(\w+)', '[^']+', ["']([^"']+)["']\]/g)) assert.ok(widget.includes(`'${k}', '${dflt.replace(/'/g, "\\'")}'`) || widget.includes(`'${k}', "${dflt}"`), `${k}: ${dflt}`);
});

test('the preview shows sales in their window, from the draft, exactly as the live page will', async () => {
  const { tz } = await row('SELECT tz FROM businesses WHERE id = ?', bizId), today = local(Math.floor(Date.now() / 1000), tz).date;
  const day = (n) => addDays(today, n);
  await edit((p) => {
    const taster = p.services.find((x) => x.name === 'Pottery taster'), glaze = p.services.find((x) => x.name === 'Glaze night');
    taster.opts.sale = { cents: 3600, from: day(-2), until: day(3) };
    glaze.opts.sale = { cents: 2000, from: day(-20), until: day(-1) };
    p.services.push({ id: 'new_raku', name: 'Raku day', minutes: 240, price_cents: 9000, buffer_before: 0, buffer_after: 0, opts: { unit: 'slot', sale: { cents: 7000, from: day(1), until: day(10) } } });
  });
  const h = await (await get('/app/page/preview')).text();
  const cfg = JSON.parse(/<script type="application\/json" id="orrery-cfg"[^>]*>([^]*?)<\/script>/.exec(h)[1].replace(/\\u003c/g, '<'));
  const by = Object.fromEntries(cfg.services.map((x) => [x.name, x]));
  assert.equal(by['Pottery taster'].price, 3600, 'in its window: the sale price');
  assert.equal(by['Pottery taster'].was, 4500, 'and the regular price to strike through');
  assert.equal(by['Glaze night'].price, 3500); assert.equal(by['Glaze night'].was, undefined, 'ended: regular price');
  assert.equal(by['Raku day'].price, 9000); assert.equal(by['Raku day'].was, undefined, 'not started, and only in the draft: regular price');
  const st = await state();
  assert.equal(apply(st.live, st.draft).services.find((x) => x.name === 'Pottery taster').price_cents, 4500, 'the editor\'s own fields keep the regular price');
});

test('closing the business deletes its page versions and drafts with everything else', async () => {
  await edit((p) => { p.look.about = 'A draft nobody published'; });
  assert.ok((await row('SELECT COUNT(*) AS n FROM page_versions WHERE business_id = ?', bizId)).n > 0);
  const r = await form('/app/close', { confirm: 'fernhill-studio' });
  assert.match(r.headers.get('location'), /\/app\/login/);
  assert.equal((await row('SELECT COUNT(*) AS n FROM page_versions WHERE business_id = ?', bizId)).n, 0);
  assert.equal(await row('SELECT id FROM businesses WHERE id = ?', bizId), null);
});
