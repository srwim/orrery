// Memberships end to end: plans set up in the app, joining through Stripe Checkout (subscription mode), the member code
// on the booking form, member prices, members-only services, included visits a month, booking further ahead, the
// member page with history, billing through Stripe's portal, renewals and cancellations read back from Stripe, members
// added by hand, and what exports, deletion and closing do with them. The real worker, a local D1, fake Stripe and mail.
import test, { before, after } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { createHmac } from 'node:crypto';
import { Miniflare } from 'miniflare';
import { seal } from '../src/util.js';
import { zonedTs, addDays, local } from '../src/time.js';

const TZ = 'America/Denver', KEY = 'test-signing-key-0123456789', ORIGIN = 'http://orrery.test';
const fake = { stripe: [], mail: [], subs: {}, configs: 0, n: 0, complete: new Set(), invoices: {} };
const jsonRes = (d, s = 200) => new Response(JSON.stringify(d), { status: s, headers: { 'content-type': 'application/json' } });
const nowS = () => Math.floor(Date.now() / 1000);
async function outbound(req) {
  const u = new URL(req.url), body = req.method === 'GET' ? null : await req.text();
  if (u.host === 'stripe.test') {
    const f = body ? Object.fromEntries(new URLSearchParams(body)) : Object.fromEntries(u.searchParams), p = u.pathname;
    fake.stripe.push({ method: req.method, path: p, body: f, account: req.headers.get('stripe-account') });
    if (p === '/v1/checkout/sessions') { const id = `cs_${++fake.n}`; return jsonRes({ id, url: `https://checkout.test/${id}` }); }
    if (p.startsWith('/v1/checkout/sessions/')) {
      const id = p.split('/').pop(), sub = fake.subs[`sub_${id}`];
      return jsonRes(fake.complete.has(id) ? { id, status: 'complete', customer: 'cus_stripe_1', subscription: sub } : { id, status: 'open' });
    }
    if (p === '/v1/invoice_rendering_templates') return jsonRes({ data: [{ id: 'inrtem_fern', nickname: 'Fern', status: 'active' }] });
    if (p === '/v1/customers') return jsonRes({ id: `cus_inv_${++fake.n}` });
    if (p === '/v1/products') return jsonRes({ id: `prod_${++fake.n}` });
    if (p === '/v1/subscriptions') {
      const id = `sub_inv_${++fake.n}`, inv = { id: `in_${++fake.n}`, status: 'draft' };
      fake.invoices[inv.id] = inv;
      fake.subs[id] = { id, status: 'active', customer: f.customer, items: { data: [{ current_period_end: nowS() + 365 * 86400 }] } };
      return jsonRes({ ...fake.subs[id], latest_invoice: inv });
    }
    const inv = /^\/v1\/invoices\/(in_\d+)(\/finalize|\/void)?$/.exec(p);
    if (inv) {
      const x = fake.invoices[inv[1]];
      if (inv[2] === '/finalize') Object.assign(x, { status: 'open', hosted_invoice_url: `https://invoice.test/${x.id}`, due_date: nowS() + 14 * 86400 });
      if (inv[2] === '/void') x.status = 'void';
      return jsonRes(x);
    }
    if (p.startsWith('/v1/subscriptions/')) {
      const s = fake.subs[p.split('/').pop()];
      if (req.method === 'DELETE') Object.assign(s, { status: 'canceled', ended_at: nowS() });
      if (req.method === 'POST' && f.cancel_at_period_end) s.cancel_at_period_end = true;
      return jsonRes(s);
    }
    if (p === '/v1/billing_portal/configurations') { if (req.method === 'POST') fake.configs++; return jsonRes(req.method === 'GET' ? { data: fake.configs ? [{ id: 'bpc_1' }] : [] } : { id: 'bpc_1' }); }
    if (p === '/v1/billing_portal/sessions') return jsonRes({ url: `https://billing.test/${f.customer}` });
  }
  if (u.host === 'mail.test') {
    const ts = req.headers.get('x-orrery-timestamp'), sig = req.headers.get('x-orrery-signature');
    if (sig !== createHmac('sha256', 'wp-mail-secret').update(`${ts}.${body}`).digest('hex')) return jsonRes({}, 401);
    fake.mail.push(JSON.parse(body)); return jsonRes({ sent: true });
  }
  return new Response('unexpected outbound ' + req.url, { status: 599 });
}

let mf, db, D, cookie;
const at = (m, day = 0) => zonedTs(addDays(D, day), m, TZ);
const get = (path, init) => mf.dispatchFetch(ORIGIN + path, init);
const getJ = async (path) => (await get(path)).json();
const post = (what, data) => mf.dispatchFetch(`${ORIGIN}/v1/fern/${what}`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(data) }).then((r) => r.json());
const row = (sql, ...b) => db.prepare(sql).bind(...b).first();
const mailTo = (email) => fake.mail.filter((m) => m.to[0] === email);
const form = (path, data = {}) => mf.dispatchFetch(`${ORIGIN}${path}`, { method: 'POST', redirect: 'manual', headers: { cookie, origin: ORIGIN }, body: new URLSearchParams(data) });
const flash = (r) => decodeURIComponent(r.headers.get('location') || '');
const cron = async () => (await mf.getWorker()).scheduled({ cron: '* * * * *', scheduledTime: new Date(Date.UTC(2026, 0, 1, 0, 2)) });
const codeIn = (email) => /member code: (\w+)/.exec(mailTo(email).filter((x) => /member code/.test(x.text)).at(-1).text)[1];

before(async () => {
  mf = new Miniflare({
    modules: true, scriptPath: 'src/worker.js', modulesRoot: '.',
    modulesRules: [{ type: 'Text', include: ['**/*.client.js', '**/*.css'] }, { type: 'ESModule', include: ['**/*.js'] }, { type: 'Data', include: ['**/*.woff2'] }],
    compatibilityDate: '2026-09-01', d1Databases: ['DB'], outboundService: outbound,
    bindings: { SIGNING_KEY: KEY, STRIPE_SECRET_KEY: 'rk_test', STRIPE_API: 'http://stripe.test', FEE_BPS: '100', BASE_URL: ORIGIN, MAIL_FROM: 'Orrery <b@arok.ai>', WP_MAIL_URL: 'http://mail.test/wp-json/orrery/v1/mail', WP_MAIL_SECRET: 'wp-mail-secret' }
  });
  db = await mf.getD1Database('DB');
  for (const s of readFileSync('schema.sql', 'utf8').replace(/--.*$/gm, '').split(';').map((x) => x.trim()).filter(Boolean)) await db.prepare(s).run();
  D = addDays(local(nowS(), TZ).date, 3);
  while (addDays(D, 1).slice(0, 7) !== D.slice(0, 7)) D = addDays(D, 1); // the tests book D and D + 1; visits count per calendar month, so keep both in one
  const svc = (id, name, minutes, cents, o) => db.prepare('INSERT INTO services (id, business_id, name, minutes, price_cents, opts) VALUES (?, ?, ?, ?, ?, ?)').bind(id, 'bF', name, minutes, cents, JSON.stringify(o));
  await db.batch([
    db.prepare(`INSERT INTO businesses (id, slug, name, tz, pct, refund_rule, cutoff_hours, stripe_account, stripe_ready, dpa_version, dpa_accepted_at, mail_url, mail_secret, mail_from, step_minutes, lead_minutes, window_days, created_at)
      VALUES ('bF', 'fern', 'Fern Studio', ?, 100, 'refund', 24, 'acct_F', 1, '2026-10-30', 1, 'http://mail.test/wp-json/orrery/v1/mail', ?, 'hello@fern.test', 30, 60, 30, 0)`).bind(TZ, await seal(KEY, 'wp-mail-secret')),
    db.prepare("INSERT INTO staff (id, business_id, name, email, role) VALUES ('owner', 'bF', 'Ola', 'ola@fern.test', 'owner'), ('mo', 'bF', 'Mo', 'mo@fern.test', 'staff')"),
    db.prepare("INSERT INTO staff (id, business_id, name, kind, capacity) VALUES ('room', 'bF', 'Studio', 'resource', 10)"),
    svc('yoga', 'Yoga class', 60, 2000, { who: ['room'], starts: Object.fromEntries([0, 1, 2, 3, 4, 5, 6].map((d) => [d, [540, 1080]])), partyMax: 2, perPerson: true }),
    svc('massage', 'Massage', 60, 10000, { who: ['mo'] }),
    svc('facial', 'Facial', 60, 8000, { who: ['mo'] }),
    svc('restore', 'Members restore', 60, 3000, { who: ['room'], starts: Object.fromEntries([0, 1, 2, 3, 4, 5, 6].map((d) => [d, [720]])) }),
    ...[0, 1, 2, 3, 4, 5, 6].map((d) => db.prepare('INSERT INTO hours (business_id, weekday, opens, closes) VALUES (?, ?, 480, 1260)').bind('bF', d))
  ]);
  await mf.dispatchFetch(`${ORIGIN}/app/login`, { method: 'POST', body: new URLSearchParams({ email: 'ola@fern.test' }), headers: { origin: ORIGIN } });
  const link = new URL(/https?:\/\/\S+/.exec(mailTo('ola@fern.test').at(-1).text)[0]);
  cookie = (await get(link.pathname + link.search, { redirect: 'manual' })).headers.get('set-cookie').split(';')[0];
});
after(() => mf.dispose());

test('plans and member options are set up in the app, and the booking form describes them', async () => {
  assert.match(flash(await form('/app/setup/plans', { name: 'Studio member', price: '79', interval: 'month', pct: '10', visits: '2', visit_yoga: 'on', ahead: '20', blurb: 'Two classes a month and more.' })), /Studio member added/);
  assert.match(flash(await form('/app/setup/plans', { name: 'Free month', price: '', interval: 'month' })), /at least \$1/);
  assert.match(flash(await form('/app/setup/plans', { name: 'Team', interval: 'none', visits: '', unlimited: 'on', visit_yoga: 'on' })), /Team added/);
  assert.match(flash(await form('/app/setup/plans', { name: 'Odd', interval: 'none', visits: '3' })), /Pick which services/);
  await form('/app/setup/service/massage/opts', { who_mo: 'on', unit: 'slot', place: 'here', member_price: '85' });
  await form('/app/setup/service/restore/opts', { who_room: 'on', unit: 'slot', place: 'here', starts: 'Mon-Sun 12 pm', membersOnly: 'on' });
  const cfg = await getJ('/v1/fern/config');
  assert.equal(cfg.members, true);
  assert.deepEqual(cfg.plans.map((p) => [p.name, p.price, p.interval]), [['Studio member', 7900, 'month']], 'plans added by the business are not sold');
  assert.deepEqual(cfg.plans[0].perks, ['2 included Yoga class a month', 'Member prices: Massage $85.00', '10% off everything else', 'Members-only: Members restore', 'Book 20 days further ahead']);
  const by = Object.fromEntries(cfg.services.map((s) => [s.id, s]));
  assert.deepEqual([by.massage.memberPrice, by.restore.membersOnly, by.yoga.membersOnly], [8500, true, false]);
  const setup = await (await get('/app/setup', { headers: { cookie } })).text();
  assert.match(setup, /id="memberships"[^]*Studio member[^]*\$79 a month/);
});

test('joining: Stripe Checkout for a monthly subscription with AROK.AI\'s 1%, then the code by email and the member page', async () => {
  const plan = await row("SELECT id FROM plans WHERE name = 'Studio member'");
  const r = await post('join', { plan: plan.id, name: 'Rae Lin', email: 'rae@example.com' });
  assert.match(r.redirect, /^https:\/\/checkout\.test\//);
  const call = fake.stripe.filter((x) => x.path === '/v1/checkout/sessions').at(-1);
  assert.equal(call.account, 'acct_F');
  assert.deepEqual([call.body.mode, call.body['line_items[0][price_data][unit_amount]'], call.body['line_items[0][price_data][recurring][interval]'], call.body['subscription_data[application_fee_percent]']], ['subscription', '7900', 'month', '1']);
  const m = await row("SELECT * FROM members WHERE status = 'pending'");
  assert.equal((await get(`/b/fern/member/welcome?m=${m.id}`)).status, 200, 'not paid yet: still going through');
  assert.equal(mailTo('rae@example.com').length, 0);
  const end = nowS() + 30 * 86400;
  fake.subs[`sub_${m.checkout_session}`] = { id: `sub_${m.checkout_session}`, status: 'active', customer: 'cus_stripe_1', items: { data: [{ current_period_end: end }] } };
  fake.complete.add(m.checkout_session);
  const w = await get(`/b/fern/member/welcome?m=${m.id}`, { redirect: 'manual' });
  assert.match(w.headers.get('location'), /\/b\/fern\/member\?t=\w+&welcome=1/);
  await get(`/b/fern/member/welcome?m=${m.id}`, { redirect: 'manual' }); // a second visit sends nothing more
  assert.equal(mailTo('rae@example.com').length, 1);
  const mem = await row('SELECT * FROM members WHERE id = ?', m.id);
  assert.deepEqual([mem.status, mem.stripe_sub, mem.stripe_customer, mem.renews_at], ['active', `sub_${m.checkout_session}`, 'cus_stripe_1', end]);
  const welcome = mailTo('rae@example.com')[0];
  assert.match(welcome.subject, /Welcome to Studio member: Fern Studio/);
  assert.match(welcome.text, new RegExp(`Your member code: ${mem.code}`));
  assert.match(welcome.text, /- 2 included Yoga class a month/);
  const page = await (await get(w.headers.get('location'))).text();
  assert.match(page, new RegExp(`Welcome. Your member code is ${mem.code}`));
  assert.match(page, /<span class="big">2<\/span><span class="muted">of 2 included visits left this month/);
  assert.match(page, /Card, invoices or cancel/);
  assert.match((await post('join', { plan: plan.id, name: 'Rae Lin', email: 'rae@example.com' })).error, /already has this membership/);
});

test('the member code: checked on its own, member prices, included visits, members-only, and the email must match to book', async () => {
  const code = codeIn('rae@example.com');
  const plan = (await db.prepare("SELECT id FROM plans WHERE name = 'Studio member'").first()).id;
  // services and categories: the hidden ones this plan reveals (none here)
  assert.deepEqual(await getJ(`/v1/fern/member?code=${code.toLowerCase()}`), { plan: 'Studio member', planId: plan, left: 2, visitServices: ['yoga'], aheadDays: 20, invoiceDays: 0, pct: 10, prices: true, services: [], categories: [], staff: [] });
  assert.equal((await get('/v1/fern/member?code=NOTACODE')).status, 404);
  const yoga = await post('quote', { service: 'yoga', start: at(540), memberCode: code });
  assert.deepEqual([yoga.total, yoga.memberVisits, yoga.lines[0].label], [0, 1, 'Yoga class: included in your membership']);
  const massage = await post('quote', { service: 'massage', memberCode: code });
  assert.deepEqual([massage.total, massage.lines.at(-1)], [8500, { label: 'Member price', cents: -1500 }]);
  const facial = await post('quote', { service: 'facial', memberCode: code });
  assert.deepEqual([facial.total, facial.lines.at(-1)], [7200, { label: 'Member discount, 10%', cents: -800 }]);
  assert.match((await post('quote', { service: 'restore' })).error, /Members only/);
  assert.equal((await post('quote', { service: 'restore', memberCode: code })).error, null);
  assert.deepEqual((await post('quote', { service: 'facial', memberCode: 'WRONGCODE1' })).member, { invalid: true, mismatch: false });
  // Booking: the code with someone else's email is refused; with theirs, an included class needs no payment.
  assert.match((await post('hold', { service: 'yoga', start: at(540), memberCode: code, name: 'Sam', email: 'sam@example.com' })).error, /belongs to another email/);
  const h = await post('hold', { service: 'yoga', start: at(540), memberCode: code, name: 'Rae Lin', email: 'rae@example.com' });
  assert.match(h.redirect, /\/b\/fern\/done/);
  const b = await row("SELECT * FROM bookings WHERE service_id = 'yoga'");
  assert.deepEqual([b.status, b.price_cents, b.member_visits, !!b.member_id], ['confirmed', 0, 1, true]);
  assert.match(mailTo('rae@example.com').at(-1).text, /Included in your membership \(1 visit\)/);
  const restore = await post('hold', { service: 'restore', start: at(720), memberCode: code, name: 'Rae Lin', email: 'rae@example.com' });
  assert.match(restore.redirect, /checkout\.test/, 'members-only, paid at the 10% member discount');
  assert.equal(fake.stripe.filter((x) => x.path === '/v1/checkout/sessions').at(-1).body['line_items[0][price_data][unit_amount]'], '2700');
  assert.match((await post('hold', { service: 'restore', start: at(720, 1), name: 'Sam', email: 'sam@example.com' })).error, /Members only/);
});

test('included visits: counted per calendar month, back when cancelled in time, kept when cancelled late', async () => {
  const code = codeIn('rae@example.com'), who = { memberCode: code, name: 'Rae Lin', email: 'rae@example.com' };
  await post('hold', { service: 'yoga', start: at(1080), ...who });
  assert.equal((await getJ(`/v1/fern/member?code=${code}&at=${at(540)}`)).left, 0);
  const third = await post('quote', { service: 'yoga', start: at(540, 1), memberCode: code });
  assert.deepEqual([third.memberVisits, third.total, third.lines.at(-1)], [0, 1800, { label: 'Member discount, 10%', cents: -200 }], 'out of visits: the discount still applies');
  // Cancelled in time: the visit comes back.
  const first = await row("SELECT manage_token FROM bookings WHERE service_id = 'yoga' AND start_ts = ?", at(540));
  await mf.dispatchFetch(`${ORIGIN}/m/${first.manage_token}/cancel`, { method: 'POST' });
  assert.match(mailTo('rae@example.com').at(-1).text, /The included visit is back in your membership/);
  assert.equal((await getJ(`/v1/fern/member?code=${code}&at=${at(540)}`)).left, 1);
  // Cancelled late (inside 24 hours): the visit stays used.
  await db.prepare("UPDATE bookings SET start_ts = ?, end_ts = ? WHERE service_id = 'yoga' AND start_ts = ?").bind(nowS() + 3 * 3600, nowS() + 4 * 3600, at(1080)).run();
  const late = await row("SELECT manage_token FROM bookings WHERE service_id = 'yoga' AND status = 'confirmed'");
  await mf.dispatchFetch(`${ORIGIN}/m/${late.manage_token}/cancel`, { method: 'POST' });
  assert.match(mailTo('rae@example.com').at(-1).text, /within the cancellation window, so the included visit is used/);
  assert.equal((await getJ(`/v1/fern/member?code=${code}`)).left, 1, 'that booking now starts in three hours: this month');
});

test('members book further ahead: the week view shows the extra days only with a member code', async () => {
  const far = addDays(local(nowS(), TZ).date, 40); // past the 30-day window, inside 30 + 20
  const plain = await getJ(`/v1/fern/week?service=massage&from=${far}`);
  assert.ok(plain.days.every((d) => !d.slots.length));
  const code = codeIn('rae@example.com');
  const member = await getJ(`/v1/fern/week?service=massage&from=${far}&member=${code}`);
  assert.ok(member.days.some((d) => d.slots.length));
  const start = member.days.find((d) => d.slots.length).slots[0].start;
  assert.match((await post('hold', { service: 'massage', start, name: 'Sam', email: 'sam@example.com' })).error, /taken|no longer|Pick/i);
  assert.ok((await post('hold', { service: 'massage', start, memberCode: code, name: 'Rae Lin', email: 'rae@example.com' })).redirect);
});

test('billing, renewals and cancellations come from Stripe: the portal, a renewal, a cancel at period end, a failed payment', async () => {
  const m = await row("SELECT * FROM members WHERE source = 'stripe'");
  const bill = await get(`/b/fern/member/billing?t=${m.token}`, { redirect: 'manual' });
  assert.equal(bill.headers.get('location'), 'https://billing.test/cus_stripe_1');
  assert.equal(fake.configs, 1, 'a portal configuration is made once on the business account');
  await get(`/b/fern/member/billing?t=${m.token}`, { redirect: 'manual' });
  assert.equal(fake.configs, 1);
  const sub = fake.subs[m.stripe_sub];
  // Renewed: the period moved on.
  sub.items.data[0].current_period_end = nowS() + 60 * 86400;
  await db.prepare('UPDATE members SET renews_at = ? WHERE id = ?').bind(nowS() - 10, m.id).run();
  await cron();
  assert.equal((await row('SELECT renews_at FROM members WHERE id = ?', m.id)).renews_at, sub.items.data[0].current_period_end);
  // Cancelled in Stripe's page: it ends at the period end, and the code works until then.
  Object.assign(sub, { cancel_at_period_end: true, cancel_at: nowS() + 60 * 86400 });
  await db.prepare('UPDATE members SET checked_at = 0 WHERE id = ?').bind(m.id).run();
  await cron();
  const c = await row('SELECT * FROM members WHERE id = ?', m.id);
  assert.deepEqual([c.status, c.renews_at, c.ends_at], ['active', null, sub.cancel_at]);
  assert.equal((await get(`/v1/fern/member?code=${c.code}`)).status, 200);
  // A failed renewal: past due keeps the perks while Stripe retries, and the page asks for a new card.
  Object.assign(sub, { status: 'past_due', cancel_at_period_end: false, cancel_at: null });
  await db.prepare('UPDATE members SET checked_at = 0 WHERE id = ?').bind(m.id).run();
  await cron();
  assert.equal((await row('SELECT status FROM members WHERE id = ?', m.id)).status, 'past_due');
  assert.match(await (await get(`/b/fern/member?t=${m.token}`)).text(), /Update your card/);
  sub.status = 'active';
  await db.prepare('UPDATE members SET checked_at = 0 WHERE id = ?').bind(m.id).run();
  await cron();
});

test('someone who pays and never comes back from Checkout still becomes a member: the cron activates them and emails the code', async () => {
  const plan = await row("SELECT id FROM plans WHERE name = 'Studio member'");
  const paid = await post('join', { plan: plan.id, name: 'Noor Aziz', email: 'noor@example.com' });
  const left = await post('join', { plan: plan.id, name: 'Omar Diaz', email: 'omar@example.com' });
  const session = (r) => r.redirect.split('/').pop();
  const p = await row('SELECT * FROM members WHERE checkout_session = ?', session(paid)), l = await row('SELECT * FROM members WHERE checkout_session = ?', session(left));
  fake.subs[`sub_${p.checkout_session}`] = { id: `sub_${p.checkout_session}`, status: 'active', customer: 'cus_stripe_noor', items: { data: [{ current_period_end: nowS() + 30 * 86400 }] } };
  fake.complete.add(p.checkout_session);
  await cron();
  assert.equal((await row('SELECT status FROM members WHERE id = ?', p.id)).status, 'pending', 'left alone for the first five minutes: they may still be on the welcome page');
  await db.prepare('UPDATE members SET created_at = created_at - 600 WHERE id IN (?, ?)').bind(p.id, l.id).run();
  await cron();
  assert.equal((await row('SELECT status FROM members WHERE id = ?', p.id)).status, 'active');
  assert.match(mailTo('noor@example.com').at(-1).text, /Your member code: [A-Z0-9]{10}/);
  await cron();
  assert.equal(mailTo('noor@example.com').length, 1, 'one welcome email');
  assert.equal((await row('SELECT status FROM members WHERE id = ?', l.id)).status, 'pending', 'unpaid stays pending');
  assert.equal(mailTo('omar@example.com').length, 0);
  await db.prepare('UPDATE members SET created_at = created_at - 3 * 86400 WHERE id = ?').bind(l.id).run();
  await cron();
  assert.equal(await row('SELECT id FROM members WHERE id = ?', l.id), null, 'and is dropped once its Checkout has expired');
  await form(`/app/member/${p.id}/endnow`); // out of the way of the tests that follow
});

test('the member page lists their history; the business adds members by hand, resends codes and ends memberships', async () => {
  const m = await row("SELECT * FROM members WHERE source = 'stripe'");
  await db.prepare("UPDATE bookings SET status = 'confirmed' WHERE service_id = 'massage'").run(); // as if paid at Checkout
  const page = await (await get(`/b/fern/member?t=${m.token}`)).text();
  assert.match(page, /<h2>Coming up<\/h2>[^]*Massage[^]*Change or cancel/);
  assert.match(page, /<h2>History<\/h2>[^]*Yoga class[^]*Cancelled/);
  // Added by hand: no billing, an optional end date, the code by email.
  const team = await row("SELECT id FROM plans WHERE name = 'Team'");
  assert.match(flash(await form('/app/members/add', { name: 'Kit Moss', email: 'kit@example.com', plan: team.id, ends: addDays(D, 60) })), /Kit Moss is a member/);
  const kit = codeIn('kit@example.com');
  assert.equal((await getJ(`/v1/fern/member?code=${kit}`)).left, -1, 'unlimited');
  assert.match(flash(await form('/app/members/add', { name: 'Kit Moss', email: 'kit@example.com', plan: team.id })), /kit@example\.com already has this membership/, 'not added twice');
  assert.equal(mailTo('kit@example.com').length, 1);
  const list = await (await get('/app/members', { headers: { cookie } })).text();
  assert.match(list, /Kit Moss[^]*Team, added by you[^]*Ends/);
  assert.match(list, /Rae Lin[^]*Studio member/);
  const kitRow = await row("SELECT id FROM members WHERE source = 'manual'");
  await form(`/app/member/${kitRow.id}/resend`);
  assert.equal(mailTo('kit@example.com').length, 2);
  assert.match(flash(await form(`/app/member/${kitRow.id}/endnow`)), /Membership ended/);
  assert.equal((await get(`/v1/fern/member?code=${kit}`)).status, 404);
  // Stop renewing a Stripe membership from the app.
  assert.match(flash(await form(`/app/member/${m.id}/end`)), /won't renew\. It ends/);
  assert.equal(fake.stripe.filter((x) => x.method === 'POST' && x.path === `/v1/subscriptions/${m.stripe_sub}`).at(-1).body.cancel_at_period_end, 'true');
  // A plan with members is kept for them and no longer offered.
  const plan = await row("SELECT id FROM plans WHERE name = 'Studio member'");
  assert.match(flash(await form(`/app/setup/plan/${plan.id}/remove`)), /kept for them and no longer offered/);
  assert.deepEqual((await getJ('/v1/fern/config')).plans, []);
  await db.prepare('UPDATE plans SET active = 1 WHERE id = ?').bind(plan.id).run();
});

test('a weekly series uses included visits month by month', async () => {
  const plan = await row("SELECT id FROM plans WHERE name = 'Studio member'");
  await form('/app/members/add', { name: 'Lee Park', email: 'lee@example.com', plan: plan.id });
  const code = codeIn('lee@example.com');
  const o = JSON.parse((await row("SELECT opts FROM services WHERE id = 'yoga'")).opts);
  await db.prepare("UPDATE services SET opts = ? WHERE id = 'yoga'").bind(JSON.stringify({ ...o, repeatMax: 4 })).run();
  const [y, mo] = local(nowS(), TZ).date.split('-').map(Number);
  const second = `${mo === 12 ? y + 1 : y}-${String(mo === 12 ? 1 : mo + 1).padStart(2, '0')}-02`; // three weeks from the 2nd stay inside next month
  const start = zonedTs(second, 540, TZ), who = { memberCode: code, name: 'Lee Park', email: 'lee@example.com' };
  const three = await post('hold', { service: 'yoga', start, repeat: 3, ...who });
  assert.match(three.error, new RegExp(`2 included visits left in ${new Date(start * 1000).toLocaleString('en-US', { month: 'long', timeZone: TZ })}, and this needs 3`));
  assert.match((await post('hold', { service: 'yoga', start, repeat: 2, ...who })).redirect, /\/done/);
  assert.equal((await row("SELECT SUM(member_visits) AS n FROM bookings WHERE member_id = (SELECT id FROM members WHERE customer_id = (SELECT id FROM customers WHERE email = 'lee@example.com'))")).n, 2);
});

test('privacy: exports carry memberships; a renewing membership blocks deletion and closing; deleting ends it and voids the code', async () => {
  const m = await row("SELECT * FROM members WHERE source = 'stripe'");
  const c = await row('SELECT id FROM customers WHERE email = ?', 'rae@example.com');
  const data = await (await get(`/app/client/${c.id}/export`, { headers: { cookie } })).json();
  assert.deepEqual(data.memberships.map((x) => [x.plan, x.member_code, x.paid]), [['Studio member', m.code, 'through Stripe']]);
  const all = await (await get('/app/export', { headers: { cookie } })).json();
  assert.deepEqual([all.plans.length, all.members.length], [2, 4]);
  assert.equal(JSON.stringify(all.members).includes(m.code), false, 'codes stay out of the business export');
  // Renewing: deletion and closing wait until it's cancelled.
  await db.prepare('UPDATE members SET ends_at = NULL WHERE id = ?').bind(m.id).run();
  await db.prepare("UPDATE bookings SET status = 'completed' WHERE business_id = 'bF'").run();
  assert.match(flash(await form(`/app/client/${c.id}/delete`, { sure: 'on' })), /membership is still renewing/);
  assert.match(flash(await form('/app/close', { confirm: 'fern' })), /1 member still pays/);
  await db.prepare('UPDATE members SET ends_at = ? WHERE id = ?').bind(nowS() + 86400, m.id).run();
  assert.match(flash(await form(`/app/client/${c.id}/delete`, { sure: 'on' })), /Client details deleted/);
  const gone = await row('SELECT * FROM members WHERE id = ?', m.id);
  assert.equal(gone.status, 'cancelled');
  assert.notEqual(gone.code, m.code);
  assert.equal((await get(`/v1/fern/member?code=${m.code}`)).status, 404);
  assert.equal((await get(`/b/fern/member?t=${m.token}`)).status, 404);
});

test('a membership\'s fee by invoice: only where the business and the plan allow it; the code comes once it\'s paid; past due, the invoice is voided and the subscription ended', async () => {
  await form('/app/setup/plans', { name: 'Lab yearly', price: '600', interval: 'year', invoice_join: 'on', blurb: 'For labs.' });
  const plan = await row("SELECT id FROM plans WHERE name = 'Lab yearly'"), card = await row("SELECT id FROM plans WHERE name = 'Studio member'");
  const cfgPlan = async (id) => (await getJ('/v1/fern/config')).plans.find((p) => p.id === id);
  assert.equal((await cfgPlan(plan.id)).invoiceDays, undefined, 'invoices are off for the business');
  assert.match((await post('join', { plan: plan.id, pay: 'invoice', name: 'Lia Lab', email: 'lia@example.com' })).error, /is paid by card/);
  await form('/app/setup/modules', { memberships: 'on', orders: 'on', invoices: 'on' });
  await form('/app/setup/invoices', { days: '14', template: 'inrtem_fern', memo: 'Welcome to the lab.', footer: 'Fern Studio', fields: 'Member terms: Net 14' });
  assert.equal((await cfgPlan(plan.id)).invoiceDays, 14);
  assert.equal((await cfgPlan(card.id)).invoiceDays, undefined, 'a plan without the switch stays card only');
  assert.match((await post('join', { plan: card.id, pay: 'invoice', name: 'Lia Lab', email: 'lia@example.com' })).error, /is paid by card/);
  fake.stripe.length = 0;
  const r = await post('join', { plan: plan.id, pay: 'invoice', name: 'Lia Lab', email: 'lia@example.com' });
  assert.deepEqual([r.ok, r.invoice], [true, true]);
  const sub = fake.stripe.find((x) => x.path === '/v1/subscriptions');
  assert.deepEqual([sub.account, sub.body.collection_method, sub.body.days_until_due, sub.body.application_fee_percent, sub.body['items[0][price_data][unit_amount]'], sub.body['items[0][price_data][recurring][interval]']],
    ['acct_F', 'send_invoice', '14', '1', '60000', 'year']);
  const cus = fake.stripe.find((x) => x.path === '/v1/customers').body;
  assert.deepEqual([cus['invoice_settings[rendering_options][template]'], cus['invoice_settings[footer]'], cus['invoice_settings[custom_fields][0][name]'], sub.body.description],
    ['inrtem_fern', 'Fern Studio', 'Member terms', 'Welcome to the lab.'], 'the look sits on the customer, so renewals keep it');
  const m = await row("SELECT * FROM members WHERE invoice_id IS NOT NULL");
  assert.deepEqual([m.status, m.invoice_url], ['pending', `https://invoice.test/${m.invoice_id}`]);
  const mail = mailTo('lia@example.com').at(-1);
  assert.match(mail.text, new RegExp(`Your invoice is \\$600\\.00, due [^.]+\\.\\nPay it here: https://invoice\\.test/${m.invoice_id}\\n\\nYour member code comes by email once it's paid\\.`));
  assert.doesNotMatch(mail.text, new RegExp(m.code), 'no code before it is paid');
  assert.equal((await get(`/v1/fern/member?code=${m.code}`)).status, 404, 'the code does nothing yet');
  // Unpaid and not due: kept, however old; paid: active, and the welcome email carries the code.
  await db.prepare('UPDATE members SET created_at = ?, checked_at = 0 WHERE id = ?').bind(nowS() - 5 * 86400, m.id).run();
  await cron();
  assert.equal((await row('SELECT status FROM members WHERE id = ?', m.id)).status, 'pending');
  fake.invoices[m.invoice_id].status = 'paid';
  await cron();
  assert.equal((await row('SELECT status FROM members WHERE id = ?', m.id)).status, 'pending', 'asked at most hourly');
  await db.prepare('UPDATE members SET checked_at = 0 WHERE id = ?').bind(m.id).run();
  await cron();
  const paid = await row('SELECT status, renews_at FROM members WHERE id = ?', m.id);
  assert.equal(paid.status, 'active');
  assert.ok(paid.renews_at > nowS() + 300 * 86400);
  assert.equal(codeIn('lia@example.com'), m.code);
  // Past due: void, then end the subscription now.
  await post('join', { plan: plan.id, pay: 'invoice', name: 'Pat Late', email: 'pat@example.com' });
  const late = await row("SELECT m.* FROM members m JOIN customers c ON c.id = m.customer_id WHERE c.email = 'pat@example.com'");
  await db.prepare('UPDATE members SET invoice_due = ?, checked_at = 0 WHERE id = ?').bind(nowS() - 60, late.id).run();
  await cron();
  assert.equal(fake.invoices[late.invoice_id].status, 'void');
  assert.ok(fake.stripe.some((x) => x.method === 'DELETE' && x.path === `/v1/subscriptions/${late.stripe_sub}`));
  assert.equal((await row('SELECT status FROM members WHERE id = ?', late.id)).status, 'cancelled');
  await form('/app/setup/modules', { memberships: 'on', orders: 'on' });
  assert.equal((await row("SELECT invoice_days FROM businesses WHERE slug = 'fern'")).invoice_days, 0, 'Invoices off');
});
