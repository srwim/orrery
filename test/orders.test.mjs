// Orders end to end: a service bought with no calendar, Checkout (with Stripe Tax when turned on), the order page and its
// labels with a QR code, staff moving it along from the Orders board, result files in R2, the client's downloads and a
// public link they turn on and off, cancelling with the business's refund rule, member prices on orders, the cron that
// confirms paid orders nobody came back from, and exports and deletion. The real worker, local D1 and R2, fake Stripe.
import test, { before, after } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { createHmac, createHash } from 'node:crypto';
import { Miniflare } from 'miniflare';
import { seal } from '../src/util.js';

const TZ = 'America/Denver', KEY = 'test-signing-key-0123456789', ORIGIN = 'http://orrery.test';
const fake = { stripe: [], mail: [], paid: new Set(), n: 0, tax: 0 };
const jsonRes = (d, s = 200) => new Response(JSON.stringify(d), { status: s, headers: { 'content-type': 'application/json' } });
async function outbound(req) {
  const u = new URL(req.url), body = req.method === 'GET' ? null : await req.text();
  if (u.host === 'stripe.test') {
    const f = body ? Object.fromEntries(new URLSearchParams(body)) : null, p = u.pathname;
    fake.stripe.push({ path: p, body: f, account: req.headers.get('stripe-account') });
    if (p === '/v1/checkout/sessions') { const id = `cs_${++fake.n}`; return jsonRes({ id, url: `https://checkout.test/${id}` }); }
    if (p.startsWith('/v1/checkout/sessions/')) { const id = p.split('/').pop(); return jsonRes({ id, mode: 'payment', payment_status: fake.paid.has(id) ? 'paid' : 'unpaid', payment_intent: { id: `pi_${id}` }, total_details: { amount_tax: fake.tax } }); }
    if (p === '/v1/refunds') return jsonRes({ id: 're_1' });
    if (p === '/v1/invoice_rendering_templates') return jsonRes({ data: [{ id: 'inrtem_lab', nickname: 'Lab invoice', status: 'active', version: 2 }] });
    if (p === '/v1/customers') return jsonRes({ id: `cus_${++fake.n}` });
    if (p === '/v1/invoices') return jsonRes({ id: `in_${++fake.n}` });
    if (p === '/v1/invoiceitems') return jsonRes({ id: `ii_${++fake.n}` });
    const inv = /^\/v1\/invoices\/(in_\d+)(\/finalize|\/void)?$/.exec(p);
    if (inv && inv[2] === '/finalize') return jsonRes({ id: inv[1], hosted_invoice_url: `https://invoice.test/${inv[1]}`, due_date: 1900000000 });
    if (inv && inv[2] === '/void') { fake.voided = [...(fake.voided || []), inv[1]]; return jsonRes({ id: inv[1], status: 'void' }); }
    if (inv) return jsonRes({ id: inv[1], status: fake.paid.has(inv[1]) ? 'paid' : 'open', payment_intent: `pi_${inv[1]}`, status_transitions: { paid_at: 1800000000 } });
  }
  if (u.host === 'mail.test') {
    const ts = req.headers.get('x-orrery-timestamp'), sig = req.headers.get('x-orrery-signature');
    if (sig !== createHmac('sha256', 'wp-mail-secret').update(`${ts}.${body}`).digest('hex')) return jsonRes({}, 401);
    fake.mail.push(JSON.parse(body)); return jsonRes({ sent: true });
  }
  return new Response('unexpected outbound ' + req.url, { status: 599 });
}

let mf, db, cookie, staffCookie;
const get = (path, init) => mf.dispatchFetch(ORIGIN + path, init);
const getJ = async (path) => (await get(path)).json();
const post = (what, data) => mf.dispatchFetch(`${ORIGIN}/v1/kestrel/${what}`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(data) }).then((r) => r.json());
const row = (sql, ...b) => db.prepare(sql).bind(...b).first();
const mailTo = (email) => fake.mail.filter((m) => m.to[0] === email);
const form = (path, data = {}, c = cookie) => mf.dispatchFetch(`${ORIGIN}${path}`, { method: 'POST', redirect: 'manual', headers: { cookie: c, origin: ORIGIN }, body: data instanceof FormData ? data : new URLSearchParams(data) });
const flash = (r) => decodeURIComponent(r.headers.get('location') || '');
const cron = async () => (await mf.getWorker()).scheduled({ cron: '* * * * *', scheduledTime: new Date(Date.UTC(2026, 0, 1, 0, 2)) });
const who = (email = 'ada@example.com') => ({ name: 'Ada Ruiz', email });
const pdf = (text = 'result') => new File([`%PDF-1.4\n${text}\n%%EOF`], 'potency-results.pdf', { type: 'application/pdf' });
async function signIn(email) {
  await mf.dispatchFetch(`${ORIGIN}/app/login`, { method: 'POST', body: new URLSearchParams({ email }), headers: { origin: ORIGIN } });
  const link = new URL(/https?:\/\/\S+/.exec(mailTo(email).filter((m) => /sign-in link/.test(m.subject)).at(-1).text)[0]);
  return (await get(link.pathname + link.search, { redirect: 'manual' })).headers.get('set-cookie').split(';')[0];
}

before(async () => {
  mf = new Miniflare({
    modules: true, scriptPath: 'src/worker.js', modulesRoot: '.',
    modulesRules: [{ type: 'Text', include: ['**/*.client.js', '**/*.css'] }, { type: 'ESModule', include: ['**/*.js'] }, { type: 'Data', include: ['**/*.woff2'] }],
    compatibilityDate: '2026-09-01', d1Databases: ['DB'], r2Buckets: ['FILES'], outboundService: outbound,
    bindings: { SIGNING_KEY: KEY, STRIPE_SECRET_KEY: 'rk_test', STRIPE_API: 'http://stripe.test', FEE_BPS: '100', BASE_URL: ORIGIN, MAIL_FROM: 'Orrery <b@arok.ai>', WP_MAIL_URL: 'http://mail.test/wp-json/orrery/v1/mail', WP_MAIL_SECRET: 'wp-mail-secret', ORDER_FEED_PAGE: '2' }   // the feed pages by 2 here, so paging is exercised
  });
  db = await mf.getD1Database('DB');
  for (const s of readFileSync('schema.sql', 'utf8').replace(/--.*$/gm, '').split(';').map((x) => x.trim()).filter(Boolean)) await db.prepare(s).run();
  const svc = (id, name, cents, o) => db.prepare('INSERT INTO services (id, business_id, name, minutes, price_cents, opts) VALUES (?, ?, ?, 60, ?, ?)').bind(id, 'bK', name, cents, JSON.stringify(o));
  await db.batch([
    db.prepare(`INSERT INTO businesses (id, slug, name, tz, pct, refund_rule, cutoff_hours, stripe_account, stripe_ready, dpa_version, dpa_accepted_at, mail_url, mail_secret, mail_from, created_at)
      VALUES ('bK', 'kestrel', 'Kestrel Analytical', ?, 50, 'refund', 24, 'acct_K', 1, '2026-11-02', 1, 'http://mail.test/wp-json/orrery/v1/mail', ?, 'lab@kestrel.test', 0)`).bind(TZ, await seal(KEY, 'wp-mail-secret')),
    db.prepare("INSERT INTO staff (id, business_id, name, email, role) VALUES ('own', 'bK', 'Kai', 'kai@kestrel.test', 'owner'), ('tech', 'bK', 'Tam', 'tam@kestrel.test', 'staff')"),
    svc('potency', 'Potency panel', 12000, { unit: 'order', partyMax: 10, perPerson: true, orderNote: 'Ship samples cold to 12 Lab Way, Salt Lake City. Write the order number on each.', shareResults: true,
      fields: [{ label: 'Turnaround', type: 'choice', options: [{ label: 'Standard' }, { label: 'Rush', cents: 4000 }] }, { label: 'Sample type', type: 'text' }] }),
    svc('micro', 'Microbial screen', 9000, { unit: 'order' }),
    svc('consult', 'Consultation', 5000, { who: ['own'] }),
    ...[1, 2, 3, 4, 5].map((d) => db.prepare('INSERT INTO hours (business_id, weekday, opens, closes) VALUES (?, ?, 540, 1020)').bind('bK', d))
  ]);
  cookie = await signIn('kai@kestrel.test');
  staffCookie = await signIn('tam@kestrel.test');
});
after(() => mf.dispose());

test('an ordered service on the booking form: no calendar, priced per sample with options, paid in full even with a 50% deposit rule', async () => {
  const cfg = await getJ('/v1/kestrel/config');
  const p = cfg.services.find((s) => s.id === 'potency');
  assert.deepEqual([p.unit, p.phone, p.sessionText], ['order', 'none', '']);
  assert.match(cfg.orderRule, /paid in full\. Cancel online before we receive your sample for a full refund/);
  assert.match(await (await get('/b/kestrel')).text(), /\$120\.00 each, ordered online/);
  const q = await post('quote', { service: 'potency', qty: 3, answers: { turnaround: 'Rush', sample_type: 'Flower' } });
  assert.equal(q.total, 3 * 12000 + 4000);
  const r = await post('order', { service: 'potency', qty: 3, answers: { turnaround: 'Rush', sample_type: 'Flower' }, ...who() });
  assert.match(r.redirect, /^https:\/\/checkout\.test\//);
  const call = fake.stripe.filter((x) => x.path === '/v1/checkout/sessions').at(-1);
  assert.deepEqual([call.account, call.body['line_items[0][price_data][unit_amount]'], call.body['payment_intent_data[application_fee_amount]'], call.body['automatic_tax[enabled]']], ['acct_K', '40000', '400', undefined]);
  const o = await row("SELECT * FROM orders WHERE status = 'held'");
  assert.equal(o.qty, 3);
  assert.match(o.number, /^[A-Z2-9]{6}$/);
  assert.equal((await post('order', { service: 'consult', ...who() })).error, "That isn't something to order here.");
});

test('back from Checkout: ordered, the client gets the number and what to do next, the owner hears of it; the order page has labels with a QR code', async () => {
  const o = await row("SELECT * FROM orders WHERE status = 'held'");
  fake.paid.add(o.checkout_session);
  const back = await get(`/b/kestrel/order?o=${o.id}`, { redirect: 'manual' });
  assert.equal(back.headers.get('location'), `/o/${o.token}`);
  await get(`/b/kestrel/order?o=${o.id}`, { redirect: 'manual' });
  assert.equal(mailTo('ada@example.com').length, 1, 'confirmed once');
  const m = mailTo('ada@example.com')[0];
  assert.match(m.subject, new RegExp(`Order ${o.number}: Potency panel, Kestrel Analytical`));
  assert.match(m.text, /Paid: \$400\.00[^]*Turnaround: Rush[^]*What to do next:\nShip samples cold/);
  assert.match(mailTo('kai@kestrel.test').at(-1).subject, new RegExp(`New order ${o.number}`));
  const page = await (await get(`/o/${o.token}`)).text();
  assert.match(page, /<li class="now">Ordered<\/li>/);
  assert.match(page, /Print labels/);
  const labels = await (await get(`/o/${o.token}/labels`)).text();
  assert.equal((labels.match(/class="label"/g) || []).length, 3);
  assert.match(labels, /Sample 3 of 3/);
  assert.match(labels, /<svg[^>]*viewBox/);
  assert.equal((await get('/robots.txt').then((r) => r.text())).includes('Disallow: /o/'), true);
});

test('staff move it along from the Orders board; results need a file first; the client is emailed at each step and downloads the file', async () => {
  const o = await row("SELECT * FROM orders WHERE status = 'ordered'");
  const board = await (await get('/app/orders', { headers: { cookie: staffCookie } })).text();
  assert.match(board, new RegExp(`${o.number}</strong> Potency panel × 3[^]*Mark received`));
  // The QR code on a label opens the order in the app.
  const scanned = await (await get(`/app/order/${o.id}`, { headers: { cookie: staffCookie } })).text();
  assert.match(scanned, /Mark the sample received/);
  assert.match(flash(await form(`/app/order/${o.id}/received`, { from: 'board' }, staffCookie)), /received\. The client has been told/);
  assert.match(mailTo('ada@example.com').at(-1).subject, /We have your samples: order/);
  assert.match(flash(await form(`/app/order/${o.id}/in_progress`, {}, staffCookie)), /in progress/);
  assert.match(flash(await form(`/app/order/${o.id}/ready`, {}, staffCookie)), /Add the result files first/);
  const bad = new FormData(); bad.set('file', new File(['<script>'], 'x.html', { type: 'text/html' }));
  assert.match(flash(await form(`/app/order/${o.id}/file`, bad, staffCookie)), /PDF, PNG, JPEG, CSV/);
  const up = new FormData(); up.set('file', pdf('THC 21.4%'));
  assert.match(flash(await form(`/app/order/${o.id}/file`, up, staffCookie)), /potency-results\.pdf added/);
  assert.doesNotMatch(await (await get(`/o/${o.token}`)).text(), /potency-results\.pdf/, 'not shown to the client until marked ready');
  const early = (await row('SELECT id FROM order_files WHERE order_id = ?', o.id)).id;
  assert.equal((await get(`/o/${o.token}/file/${early}`)).status, 404);
  assert.match(flash(await form(`/app/order/${o.id}/ready`, {}, staffCookie)), /results ready/);
  assert.match(mailTo('ada@example.com').at(-1).text, new RegExp(`Download them: ${ORIGIN}/o/${o.token}`));
  const page = await (await get(`/o/${o.token}`)).text();
  const fid = /\/file\/(of_\w+)/.exec(page)[1];
  const file = await get(`/o/${o.token}/file/${fid}`);
  assert.deepEqual([file.headers.get('content-type'), file.headers.get('content-disposition'), file.headers.get('x-content-type-options')], ['application/pdf', 'attachment; filename="potency-results.pdf"', 'nosniff']);
  assert.match(await file.text(), /THC 21\.4%/);
  assert.equal((await get(`/o/${o.token}/file/of_nope`)).status, 404);
  // A file name in another script still downloads: an ASCII name for old clients, the real one in filename*.
  const uni = new FormData(); uni.set('file', new File(['%PDF-1.4\nx\n%%EOF'], '结果 final.pdf', { type: 'application/pdf' }));
  assert.match(flash(await form(`/app/order/${o.id}/file`, uni, staffCookie)), /added/);
  const uid = (await row("SELECT id FROM order_files WHERE name LIKE '%final%'")).id, u = await get(`/o/${o.token}/file/${uid}`);
  assert.equal(u.status, 200);
  assert.equal(u.headers.get('content-disposition'), `attachment; filename="__ final.pdf"; filename*=UTF-8''${encodeURIComponent('结果 final.pdf')}`);
  await form(`/app/order/${o.id}/file/${uid}/remove`, {}, staffCookie);
  assert.equal((await get(`/o/${o.token}/file/${uid}`)).status, 404, 'removed by staff');
});

test('a public results link: turned on by the client, shows only the order and files, and stops working when turned off', async () => {
  const o = await row("SELECT * FROM orders WHERE status = 'ready'");
  const on = await (await mf.dispatchFetch(`${ORIGIN}/o/${o.token}/share`, { method: 'POST', body: new URLSearchParams({ on: '1' }) })).text();
  assert.match(on, /Public link made/);
  const share = (await row('SELECT share_token FROM orders WHERE id = ?', o.id)).share_token;
  const pub = await (await get(`/r/${share}`)).text();
  assert.match(pub, /Results shared from Kestrel Analytical[^]*potency-results\.pdf/);
  assert.doesNotMatch(pub, /Ada|ada@example\.com/);
  assert.equal((await get(`/r/${share}/file/${(await row('SELECT id FROM order_files')).id}`)).status, 200);
  await mf.dispatchFetch(`${ORIGIN}/o/${o.token}/share`, { method: 'POST', body: new URLSearchParams({ on: '' }) });
  assert.equal((await get(`/r/${share}`)).status, 404);
  // A service that doesn't allow sharing can't be shared.
  await db.prepare("UPDATE services SET opts = json_set(opts, '$.shareResults', json('false')) WHERE id = 'potency'").run();
  assert.match(await (await mf.dispatchFetch(`${ORIGIN}/o/${o.token}/share`, { method: 'POST', body: new URLSearchParams({ on: '1' }) })).text(), /isn&#39;t offered|isn't offered/);
  await db.prepare("UPDATE services SET opts = json_set(opts, '$.shareResults', json('true')) WHERE id = 'potency'").run();
  assert.match(flash(await form(`/app/order/${o.id}/closed`, { from: 'board' }, staffCookie)), /closed\.$/);
  assert.match(await (await get('/app/orders?show=done', { headers: { cookie } })).text(), new RegExp(o.number));
});

test('cancelling: the client can before the sample arrives (refund rule applies); staff can later, with a full refund', async () => {
  const r = await post('order', { service: 'micro', ...who('bo@example.com') });
  const o = await row("SELECT * FROM orders WHERE checkout_session = ?", r.redirect.split('/').pop());
  fake.paid.add(o.checkout_session);
  await get(`/b/kestrel/order?o=${o.id}`, { redirect: 'manual' });
  const page = await (await mf.dispatchFetch(`${ORIGIN}/o/${o.token}/cancel`, { method: 'POST' })).text();
  assert.match(page, /Cancelled\. \$90\.00 is on its way back to your card/);
  assert.equal(fake.stripe.filter((x) => x.path === '/v1/refunds').at(-1).body.amount, '9000');
  // Once received, only staff can cancel; it's refunded in full.
  const r2 = await post('order', { service: 'micro', ...who('bo@example.com') });
  const o2 = await row("SELECT * FROM orders WHERE checkout_session = ?", r2.redirect.split('/').pop());
  fake.paid.add(o2.checkout_session);
  await get(`/b/kestrel/order?o=${o2.id}`, { redirect: 'manual' });
  await form(`/app/order/${o2.id}/received`, {}, staffCookie);
  assert.match(await (await mf.dispatchFetch(`${ORIGIN}/o/${o2.token}/cancel`, { method: 'POST' })).text(), /can&#39;t be cancelled online|can't be cancelled online/);
  assert.match(flash(await form(`/app/order/${o2.id}/cancel`, {}, staffCookie)), /cancelled\. \$90\.00 is on its way back/);
});

test('Stripe Tax: turned on in Setup, Checkout collects tax and the order records it', async () => {
  assert.match(flash(await form('/app/setup/tax', { on: 'on' })), /Stripe Tax is on/);
  const r = await post('order', { service: 'micro', ...who('cy@example.com') });
  const call = fake.stripe.filter((x) => x.path === '/v1/checkout/sessions').at(-1);
  assert.deepEqual([call.body['automatic_tax[enabled]'], call.body.billing_address_collection], ['true', 'required']);
  const o = await row("SELECT * FROM orders WHERE checkout_session = ?", r.redirect.split('/').pop());
  fake.paid.add(o.checkout_session); fake.tax = 657;
  await get(`/b/kestrel/order?o=${o.id}`, { redirect: 'manual' });
  assert.equal((await row('SELECT tax_cents FROM orders WHERE id = ?', o.id)).tax_cents, 657);
  assert.match(mailTo('cy@example.com').at(-1).text, /Paid: \$96\.57 \(\$6\.57 tax\)/);
  fake.tax = 0;
  await form('/app/setup/tax', {});
});

test('the cron confirms an order paid by someone who never came back, and drops one abandoned at Checkout', async () => {
  const paid = await post('order', { service: 'micro', ...who('di@example.com') });
  const left = await post('order', { service: 'micro', ...who('ed@example.com') });
  const p = await row("SELECT * FROM orders WHERE checkout_session = ?", paid.redirect.split('/').pop());
  const l = await row("SELECT * FROM orders WHERE checkout_session = ?", left.redirect.split('/').pop());
  fake.paid.add(p.checkout_session);
  await db.prepare('UPDATE orders SET created_at = created_at - 3600 WHERE id IN (?, ?)').bind(p.id, l.id).run();
  await cron();
  assert.equal((await row('SELECT status FROM orders WHERE id = ?', p.id)).status, 'ordered');
  assert.equal(mailTo('di@example.com').length, 1);
  assert.equal(await row('SELECT id FROM orders WHERE id = ?', l.id), null);
  // Cut off before Checkout was created: it has a price and no session, so it is never confirmed, and is swept.
  await db.prepare("INSERT INTO orders (id, business_id, service_id, customer_id, number, qty, answers, lines, price_cents, status, token, updated_at, created_at) SELECT 'or_orphan', business_id, service_id, customer_id, 'ORPHAN', 1, '{}', '[]', 4500, 'held', 'ot_orphan', created_at, created_at FROM orders WHERE id = ?").bind(p.id).run();
  assert.equal((await get('/b/kestrel/order?o=or_orphan', { redirect: 'manual' })).status, 303);
  assert.equal((await row("SELECT status FROM orders WHERE id = 'or_orphan'")).status, 'held', 'opening its link does not confirm it');
  await cron();
  assert.equal(await row("SELECT id FROM orders WHERE id = 'or_orphan'"), null);
});

test('member prices apply to orders, and an order the membership covers needs no payment', async () => {
  await form('/app/setup/plans', { name: 'Partner lab', interval: 'none', pct: '20', visits: '1', visit_micro: 'on' });
  const plan = await row("SELECT id FROM plans WHERE name = 'Partner lab'");
  await form('/app/members/add', { name: 'Fay Lab', email: 'fay@example.com', plan: plan.id });
  const code = /member code: (\w+)/.exec(mailTo('fay@example.com').at(-1).text)[1];
  const q = await post('quote', { service: 'potency', qty: 2, answers: { turnaround: 'Standard', sample_type: 'Oil' }, memberCode: code });
  assert.equal(q.total, Math.round(24000 * 0.8));
  const free = await post('order', { service: 'micro', memberCode: code, name: 'Fay Lab', email: 'fay@example.com' });
  assert.match(free.redirect, /\/b\/kestrel\/order\?o=/, 'included: no Checkout');
  const o = await row("SELECT * FROM orders WHERE customer_id = (SELECT id FROM customers WHERE email = 'fay@example.com')");
  assert.deepEqual([o.status, o.price_cents, !!o.member_id], ['ordered', 0, true]);
  const again = await post('quote', { service: 'micro', memberCode: code });
  assert.deepEqual([again.total, again.memberVisits], [7200, 0], 'the month\'s one included order is used; 20% off applies');
});

test('privacy: a client\'s export lists their orders and files; deleting them waits for open orders, then removes files and answers', async () => {
  const c = await row("SELECT id FROM customers WHERE email = 'ada@example.com'");
  const data = await (await get(`/app/client/${c.id}/export`, { headers: { cookie } })).json();
  assert.deepEqual(data.orders.map((o) => [o.service, o.quantity, o.status, o.result_files.map((f) => f.name)]), [['Potency panel', 3, 'closed', ['potency-results.pdf']]]);
  const all = await (await get('/app/export', { headers: { cookie } })).json();
  assert.ok(all.orders.length >= 4 && all.order_files.length === 1);
  const fay = await row("SELECT id FROM customers WHERE email = 'fay@example.com'");
  assert.match(flash(await form(`/app/client/${fay.id}/delete`, { sure: 'on' })), /An order is still being worked on/);
  assert.match(flash(await form(`/app/client/${c.id}/delete`, { sure: 'on' })), /Client details deleted/);
  assert.equal((await row('SELECT COUNT(*) AS n FROM order_files')).n, 0);
  const bucket = await mf.getR2Bucket('FILES');
  assert.equal((await bucket.list()).objects.length, 0);
  assert.equal((await row("SELECT answers FROM orders WHERE customer_id = ?", c.id)).answers, '{"deleted":true}');
  assert.match(flash(await form('/app/close', { confirm: 'kestrel' })), /still being worked on/);
});

test('a form, not a sample: submitted, in review, reviewed; no labels, no payment, documents optional', async () => {
  await db.prepare('INSERT INTO services (id, business_id, name, minutes, price_cents, opts) VALUES (?, ?, ?, 60, 0, ?)').bind('verify', 'bK', 'ISO 22196 verification', JSON.stringify({ unit: 'order', form: true,
    orderNote: 'We review it within five business days.', fields: [{ label: 'Lab email', type: 'text' }, { label: 'I ran the internal control', type: 'choice', options: [{ label: 'Yes' }, { label: 'No' }] }] })).run();
  const cfg = await getJ('/v1/kestrel/config');
  assert.equal(cfg.services.find((s) => s.id === 'verify').form, true);
  const r = await post('order', { service: 'verify', answers: { lab_email: 'qa@lab.test', i_ran_the_internal_control: 'Yes' }, name: 'Lee Lab', email: 'lee@example.com' });
  assert.match(r.redirect, /\/b\/kestrel\/order\?o=/, 'nothing to pay: no Checkout');
  const o = await row("SELECT o.* FROM orders o WHERE o.service_id = 'verify'");
  assert.equal(o.status, 'ordered');
  const m = mailTo('lee@example.com').at(-1);
  assert.match(m.subject, new RegExp(`^Received ${o.number}: ISO 22196 verification`));
  assert.match(m.text, /Your ISO 22196 verification is in\. Reference [A-Z2-9]{6}\.\n\nWe review it within five business days\./);
  assert.doesNotMatch(m.text, /Paid|Labels|sample/i);
  assert.match(mailTo('kai@kestrel.test').at(-1).subject, /^New submission /);
  const page = await (await get(`/o/${o.token}`)).text();
  assert.match(page, /<li class="now">Submitted<\/li><li class="">In review<\/li><li class="">Reviewed<\/li>/);
  assert.match(page, /<h2>Your answers<\/h2>[^]*I ran the internal control[^]*Yes/);
  assert.doesNotMatch(page, /Print labels|<h2>Paid|Received<\/li>/);
  const admin = await (await get(`/app/order/${o.id}`, { headers: { cookie } })).text();
  assert.match(admin, /Start the review/);
  assert.doesNotMatch(admin, /\/labels"|nothing to pay|Mark the sample received/);
  assert.match(flash(await form(`/app/order/${o.id}/in_progress`)), /in review/);
  assert.match(mailTo('lee@example.com').at(-1).subject, /^In review: order /);
  assert.match(flash(await form(`/app/order/${o.id}/ready`)), /reviewed\. The client has been told/, 'no files needed to mark a form reviewed');
  assert.match(mailTo('lee@example.com').at(-1).text, /has been reviewed\./);
  assert.match(flash(await form(`/app/order/${o.id}/received`)), /already|reviewed/, 'a form has no received step');
});

test('a digital order (a course): paid and delivered by email; no labels, nothing to send, closed by staff in one step', async () => {
  await db.prepare('INSERT INTO services (id, business_id, name, minutes, price_cents, opts) VALUES (?, ?, ?, 60, 0, ?)').bind('lab-course', 'bK', 'Lab safety course', JSON.stringify({ unit: 'order', digital: true,
    orderNote: 'Your sign-in link is on its way to this email address.' })).run();
  const cfg = await getJ('/v1/kestrel/config');
  assert.equal(cfg.services.find((s) => s.id === 'lab-course').digital, true);
  const r = await post('order', { service: 'lab-course', name: 'Dee Course', email: 'dee@example.com' });
  assert.match(r.redirect, /\/b\/kestrel\/order\?o=/);
  const o = await row("SELECT o.* FROM orders o WHERE o.service_id = 'lab-course'");
  assert.equal(o.status, 'ordered');
  const m = mailTo('dee@example.com').at(-1);
  assert.match(m.subject, new RegExp(`^Order ${o.number}: Lab safety course`));
  assert.match(m.text, /Thanks for your order: Lab safety course\. Order number [A-Z2-9]{6}\.\n\nYour sign-in link is on its way to this email address\.\n\nYour order and receipt: /);
  assert.doesNotMatch(m.text, /Labels|sample|moves along|What to do next/i);
  const page = await (await get(`/o/${o.token}`)).text();
  assert.match(page, /<li class="now">Paid<\/li><li class="">Closed<\/li>/);
  assert.doesNotMatch(page, /Print labels|Received<\/li>/);
  const admin = await (await get(`/app/order/${o.id}`, { headers: { cookie } })).text();
  assert.match(admin, />Close<\/button>/);
  assert.doesNotMatch(admin, /\/labels"|Mark the sample received/);
  assert.match(flash(await form(`/app/order/${o.id}/received`)), /already|closed|isn/i, 'a digital order has no received step');
  await form(`/app/order/${o.id}/closed`);
  assert.equal((await row('SELECT status FROM orders WHERE id = ?', o.id)).status, 'closed');
});

test('a service is a form or digital, never both', async () => {
  const { serviceOpts } = await import('../src/opts.js');
  assert.deepEqual([serviceOpts({ unit: 'order', form: true, digital: true }).digital, serviceOpts({ unit: 'order', digital: true }).digital], [false, true]);
});

test('discount codes: made in Setup, a percent off orders, limited uses and a last day; 100% off places the order with nothing to pay', async () => {
  assert.match(flash(await form('/app/setup/codes', { do: 'add', code: 'x', pct: '100' })), /3 to 32 letters/);
  assert.match(flash(await form('/app/setup/codes', { do: 'add', code: 'FREE', pct: '0' })), /1 to 100/);
  assert.match(flash(await form('/app/setup/codes', { do: 'add', code: 'FREE', pct: '100', ends: '2001-01-01' })), /has passed/);
  assert.equal((await getJ('/v1/kestrel/config')).codes, false, 'no code yet: no code field');
  assert.match(flash(await form('/app/setup/codes', { do: 'add', code: 'friend-100', pct: '100', uses: '2' })), /FRIEND-100 added: 100% off orders, 2 uses\./);
  assert.match(flash(await form('/app/setup/codes', { do: 'add', code: 'FRIEND-100', pct: '50' })), /already have FRIEND-100/);
  assert.equal((await getJ('/v1/kestrel/config')).codes, true);

  const q = await post('quote', { service: 'micro', discount: 'friend-100' });
  assert.deepEqual([q.total, q.lines.at(-1), q.discount], [0, { label: 'Code FRIEND-100, 100% off', cents: -9000 }, { pct: 100 }]);
  assert.deepEqual((await post('quote', { service: 'micro', discount: 'NOPE-1' })).discount, { invalid: "That code isn't valid here." });

  const before = fake.stripe.filter((x) => x.path === '/v1/checkout/sessions').length;
  for (const email of ['c1@example.com', 'c2@example.com']) {
    const r = await post('order', { service: 'micro', discount: 'FRIEND-100', ...who(email) });
    assert.match(r.redirect, /\/b\/kestrel\/order\?o=/, 'nothing to pay: no Checkout');
  }
  assert.equal(fake.stripe.filter((x) => x.path === '/v1/checkout/sessions').length, before);
  const free = await row("SELECT o.* FROM orders o JOIN customers c ON c.id = o.customer_id WHERE c.email = 'c1@example.com'");
  assert.deepEqual([free.status, free.price_cents], ['ordered', 0]);
  assert.match(free.lines, /Code FRIEND-100, 100% off/);
  assert.equal((await row("SELECT uses FROM codes WHERE code = 'FRIEND-100'")).uses, 2);
  assert.match((await post('order', { service: 'micro', discount: 'FRIEND-100', ...who('c3@example.com') })).error, /used up/);
  assert.equal((await getJ('/v1/kestrel/config')).codes, false, 'the only code is used up');

  await form('/app/setup/codes', { do: 'add', code: 'HALF', pct: '50' });
  const r = await post('order', { service: 'micro', discount: 'HALF', ...who('h@example.com') });
  assert.match(r.redirect, /^https:\/\/checkout\.test\//);
  assert.equal(fake.stripe.filter((x) => x.path === '/v1/checkout/sessions').at(-1).body['line_items[0][price_data][unit_amount]'], '4500');

  const half = await row("SELECT id FROM codes WHERE code = 'HALF'");
  assert.match(flash(await form('/app/setup/codes', { do: 'off', id: half.id })), /turned off/);
  assert.match((await post('order', { service: 'micro', discount: 'HALF', ...who('h2@example.com') })).error, /isn't valid/);
  await db.prepare("UPDATE codes SET active = 1, ends_at = ? WHERE id = ?").bind(Math.floor(Date.now() / 1000) - 60, half.id).run();
  assert.deepEqual((await post('quote', { service: 'micro', discount: 'HALF' })).discount, { invalid: 'That code has expired.' });

  const setup = await (await get('/app/setup', { headers: { cookie } })).text();
  assert.match(setup, /FRIEND-100<\/strong> 100% off<\/span>\s*<span class="small muted">2 of 2 used · Used up/);
  assert.match(setup, /HALF<\/strong> 50% off[^]*Expired/);
});

test('a sale: the sale price from the first day through the last, with the regular price struck through; Checkout charges the sale price; outside the days, the regular price', async () => {
  const micro = await row("SELECT opts FROM services WHERE id = 'micro'");
  const day = (n) => new Date(Date.now() + n * 864e5).toISOString().slice(0, 10);
  const sale = (from, until) => db.prepare('UPDATE services SET opts = ? WHERE id = ?').bind(JSON.stringify({ ...JSON.parse(micro.opts), sale: { cents: 6000, from, until } }), 'micro').run();
  const svc = async () => (await getJ('/v1/kestrel/config')).services.find((x) => x.id === 'micro');
  try {
    await sale(day(-2), day(2));
    assert.deepEqual(await svc().then(({ price, was, saleUntil }) => ({ price, was, saleUntil })), { price: 6000, was: 9000, saleUntil: day(2) });
    const q = await post('quote', { service: 'micro' });
    assert.deepEqual([q.total, q.lines[0].label.endsWith(', sale')], [6000, true]);
    assert.match((await post('order', { service: 'micro', ...who('sale@example.com') })).redirect, /^https:\/\/checkout\.test\//);
    assert.equal(fake.stripe.filter((x) => x.path === '/v1/checkout/sessions').at(-1).body['line_items[0][price_data][unit_amount]'], '6000');
    assert.equal((await row("SELECT price_cents FROM services WHERE id = 'micro'")).price_cents, 9000, 'the stored price stays the regular one');

    await sale(day(3), day(9));
    assert.deepEqual(await svc().then(({ price, was }) => ({ price, was })), { price: 9000, was: undefined }, 'not started yet');
    await sale('', day(-3));
    assert.equal((await svc()).price, 9000, 'over');
    await sale('', 'soon');
    assert.equal((await svc()).was, undefined, 'no last day: no sale');
  } finally { await db.prepare('UPDATE services SET opts = ? WHERE id = ?').bind(micro.opts, 'micro').run(); }
});

test('pay by invoice: only when the business takes invoices, the service is invoiceable and the member\'s plan allows it; the invoice is made on the business\'s Stripe account and its link emailed; a past-due one means card only', async () => {
  await form('/app/setup/plans', { name: 'Lab member', interval: 'none', pct: '0', invoice: 'on' });
  const plan = await row("SELECT id, perks FROM plans WHERE name = 'Lab member'");
  assert.deepEqual([JSON.parse(plan.perks).invoice, JSON.parse(plan.perks).invoiceJoin], [true, false]);
  await form('/app/members/add', { name: 'Ida Lab', email: 'ida@example.com', plan: plan.id });
  const code = /member code: (\w+)/.exec(mailTo('ida@example.com').at(-1).text)[1];
  const ida = { service: 'micro', pay: 'invoice', memberCode: code, name: 'Ida Lab', email: 'ida@example.com' };
  // Each switch, off: no invoice.
  assert.equal((await getJ(`/v1/kestrel/member?code=${code}`)).invoiceDays, 0, 'the business takes no invoices yet');
  assert.match((await post('order', ida)).error, /can't be paid by invoice on your membership/);
  assert.match(flash(await form('/app/setup/invoices', { days: '30' })), /Turn on Invoices in Modules first/);
  assert.match(flash(await form('/app/setup/modules', { memberships: 'on', orders: 'on', invoices: 'on' })), /Modules saved\. On: Memberships, Orders and forms, Invoices\./);
  assert.match(flash(await form('/app/setup/invoices', { days: '30' })), /Invoices saved: due in 30 days\./);
  // How they look: a template from the business's Stripe account, a memo, a footer and custom fields.
  assert.match(await (await get('/app/setup', { headers: { cookie } })).text(), /<option value="inrtem_lab">Lab invoice<\/option>/);
  assert.match(flash(await form('/app/setup/invoices', { days: '30', template: 'inrtem_nope' })), /isn't an active one on your Stripe account/);
  assert.match(flash(await form('/app/setup/invoices', { days: '30', fields: 'a: 1\nb: 2\nc: 3\nd: 4\ne: 5' })), /up to four custom fields/);
  assert.match(flash(await form('/app/setup/invoices', { days: '30', fields: 'No colon here' })), /write a custom field as "Name: value"/);
  assert.match(flash(await form('/app/setup/invoices', { days: '30', template: 'inrtem_lab', memo: 'Thank you.', footer: 'Kestrel Labs, 1 Main St', fields: 'Tax ID: 12-3456789\nTerms: Net 30' })), /with your Stripe template/);
  assert.match(await (await get('/app/setup', { headers: { cookie } })).text(), /<option value="inrtem_lab" selected>Lab invoice<\/option>[^]*Thank you\.[^]*Tax ID: 12-3456789\nTerms: Net 30/);
  assert.equal((await getJ(`/v1/kestrel/member?code=${code}`)).invoiceDays, 30);
  const setup = await (await get('/app/setup', { headers: { cookie } })).text();
  assert.match(setup, /Due in \(days\)<input type="number" name="days" min="1" max="90" value="30"/);
  assert.match(setup, /name="invoices" checked>/);
  assert.match((await post('order', ida)).error, /can't be paid by invoice/, 'the service isn\'t marked invoiceable');
  await db.prepare("UPDATE services SET opts = json_set(opts, '$.invoice', json('true')) WHERE id = 'micro'").run();
  assert.equal((await getJ('/v1/kestrel/config')).services.find((s) => s.id === 'micro').invoice, true);
  assert.match((await post('order', { service: 'micro', pay: 'invoice', ...who('nope@example.com') })).error, /can't be paid by invoice\. Pay by card/, 'not a member');
  const planForm = { name: 'Lab member', interval: 'none', pct: '0', has_active: '1', active: 'on' };
  await form(`/app/setup/plan/${plan.id}`, planForm);
  assert.equal(JSON.parse((await row('SELECT perks FROM plans WHERE id = ?', plan.id)).perks).invoice, false);
  assert.match((await post('order', ida)).error, /can't be paid by invoice on your membership/, 'the plan doesn\'t allow it');
  await form(`/app/setup/plan/${plan.id}`, { ...planForm, invoice: 'on' });
  fake.stripe.length = 0;
  const r = await post('order', { service: 'micro', pay: 'invoice', memberCode: code, name: 'Ida Lab', email: 'ida@example.com' });
  assert.match(r.redirect, /\/b\/kestrel\/order\?o=/, 'no Checkout');
  const calls = fake.stripe.map((x) => x.path);
  assert.deepEqual(calls.filter((x) => !x.startsWith('/v1/invoices/in_') || /finalize/.test(x)).map((x) => x.replace(/in_\d+/, 'in')), ['/v1/customers', '/v1/invoices', '/v1/invoiceitems', '/v1/invoices/in/finalize']);
  const made = fake.stripe.find((x) => x.path === '/v1/invoices').body;
  assert.deepEqual([made.collection_method, made.days_until_due, made.application_fee_amount, made.auto_advance, fake.stripe[1].account], ['send_invoice', '30', '90', 'false', 'acct_K']);
  assert.deepEqual([made['rendering[template]'], made.footer, made['custom_fields[0][name]'], made['custom_fields[0][value]'], made['custom_fields[1][name]'], made.description.endsWith('\n\nThank you.')],
    ['inrtem_lab', 'Kestrel Labs, 1 Main St', 'Tax ID', '12-3456789', 'Terms', true], 'the invoice carries the page\'s look');
  assert.equal(fake.stripe.find((x) => x.path === '/v1/invoiceitems').body.amount, '9000');
  const o = await row("SELECT * FROM orders WHERE invoice_id IS NOT NULL");
  assert.deepEqual([o.status, o.price_cents, o.invoice_url, o.invoice_paid], ['ordered', 9000, `https://invoice.test/${o.invoice_id}`, null]);
  assert.match(mailTo('ida@example.com').at(-1).text, new RegExp(`Invoice: \\$90\\.00, due [^.]+\\. Pay it here: https://invoice\\.test/${o.invoice_id}`));
  assert.match(await (await get(`/o/${o.token}`)).text(), /<h2>Invoice<\/h2>[^]*\$90\.00 · due[^]*Pay the invoice/);
  assert.match(await (await get('/app/orders', { headers: { cookie } })).text(), /invoice open/);
  // Past due: the next order needs a card; the cron marks the invoice paid once Stripe says so.
  await db.prepare('UPDATE orders SET invoice_due = 1000 WHERE id = ?').bind(o.id).run();
  assert.match((await post('order', { service: 'micro', pay: 'invoice', memberCode: code, name: 'Ida Lab', email: 'ida@example.com' })).error, new RegExp(`invoice for order ${o.number} is past due`));
  assert.match(await (await get(`/app/order/${o.id}`, { headers: { cookie } })).text(), /past due/);
  assert.match((await post('order', { service: 'micro', memberCode: code, name: 'Ida Lab', email: 'ida@example.com' })).redirect, /^https:\/\/checkout\.test\//, 'a card still works');
  fake.paid.add(o.invoice_id);
  await cron();
  assert.equal((await row('SELECT invoice_paid FROM orders WHERE id = ?', o.id)).invoice_paid, null, 'asked about at most once an hour');
  await db.prepare('UPDATE orders SET invoice_checked = 0 WHERE id = ?').bind(o.id).run();
  await cron();
  const paid = await row('SELECT invoice_paid, payment_intent FROM orders WHERE id = ?', o.id);
  assert.deepEqual([paid.invoice_paid, paid.payment_intent], [1800000000, `pi_${o.invoice_id}`]);
  // An open invoice is voided when the order is cancelled.
  await db.prepare('UPDATE orders SET invoice_due = 1900000000 WHERE id = ?').bind(o.id).run();
  const r2 = await post('order', { service: 'micro', pay: 'invoice', memberCode: code, name: 'Ida Lab', email: 'ida@example.com' });
  const o2 = await row('SELECT * FROM orders WHERE invoice_id IS NOT NULL AND id != ? ORDER BY created_at DESC', o.id);
  assert.ok(r2.redirect && o2);
  await get(`/o/${o2.token}/cancel`, { method: 'POST', redirect: 'manual', headers: { origin: ORIGIN } });
  assert.deepEqual([(await row('SELECT status FROM orders WHERE id = ?', o2.id)).status, fake.voided], ['cancelled', [o2.invoice_id]]);
  assert.match(mailTo('ida@example.com').at(-1).text, /The invoice is cancelled; nothing is owed\./);
});

test('a sub-tab takes its tab\'s member discount unless it has its own', async () => {
  await db.prepare("UPDATE businesses SET categories = ? WHERE id = 'bK'").bind(JSON.stringify([{ name: 'Testing' }, { name: 'Micro', parent: 'Testing' }, { name: 'Potency', parent: 'Testing' }])).run();
  await db.prepare("UPDATE services SET opts = json_set(opts, '$.category', 'Micro') WHERE id = 'micro'").run();
  await db.prepare("UPDATE services SET opts = json_set(opts, '$.category', 'Potency') WHERE id = 'potency'").run();
  await form('/app/setup/plans', { name: 'Tab member', interval: 'none', cats: 'Testing 25%\nPotency 10%' });
  const plan = await row("SELECT id FROM plans WHERE name = 'Tab member'");
  await form('/app/members/add', { name: 'Tom Tab', email: 'tom@example.com', plan: plan.id });
  const code = /member code: (\w+)/.exec(mailTo('tom@example.com').at(-1).text)[1];
  assert.equal((await post('quote', { service: 'micro', memberCode: code })).total, 6750, 'Micro has none of its own: Testing\'s 25%');
  assert.equal((await post('quote', { service: 'potency', answers: { turnaround: 'Standard', sample_type: 'Oil' }, memberCode: code })).total, 10800, 'Potency\'s own 10%');
  // Setup writes and reads the same "Testing > Micro" lines.
  assert.match(flash(await form('/app/setup/categories', { categories: 'Testing | Lab tests\nTesting > Micro\nOdor > Gas tube' })), /Tabs saved: Testing, Micro, Odor, Gas tube/);
  assert.deepEqual(JSON.parse((await row("SELECT categories FROM businesses WHERE id = 'bK'")).categories), [{ name: 'Testing', blurb: 'Lab tests' }, { name: 'Micro', blurb: '', parent: 'Testing' }, { name: 'Odor', blurb: '' }, { name: 'Gas tube', blurb: '', parent: 'Odor' }]);
  assert.deepEqual((await (await get('/app/page/state', { headers: { cookie } })).json()).live.cats.map((c) => c.parent ? `${c.parent} > ${c.name}` : c.name), ['Testing', 'Testing > Micro', 'Odor', 'Odor > Gas tube'], 'the page editor shows the same tabs, nested');
});

// ---- The order feed: AROK Academy's course platform polls it, server to server, for orders of services with a SKU.
const feed = (key, since = '', slug = 'kestrel', init = {}) => get(`/v1/${slug}/orders?since=${encodeURIComponent(since)}`, { ...init, headers: { ...(key ? { authorization: `Bearer ${key}` } : {}), ...(init.headers || {}) } });
async function feedAll(key, since = '', slug = 'kestrel') {
  const all = [], sizes = [];
  for (let i = 0; i < 50; i++) {
    const r = await (await feed(key, since, slug)).json();
    sizes.push(r.orders.length); all.push(...r.orders);
    if (!r.orders.length) return { orders: all, next: r.next, sizes };
    since = r.next;
  }
  throw new Error('feed did not end');
}
const keyFrom = async (res) => /ofk_[0-9a-f]{64}/.exec(await res.text())[0];
// The feed only shows changes at least 2 seconds old (settling), so after each change the test really waits that out.
const settle = () => new Promise((r) => setTimeout(r, 2100));
const at = async (id) => (await row('SELECT updated_at FROM orders WHERE id = ?', id)).updated_at;
let feedKey;

test('order feed key: owners create, replace and remove it in Setup; only its hash is kept; the export says set or not set', async () => {
  assert.match(flash(await form('/app/setup/order-feed', { do: 'create' }, staffCookie)), /Only the owner can/, 'staff can\'t');
  assert.equal((await row("SELECT order_feed_hash FROM businesses WHERE id = 'bK'")).order_feed_hash, null);
  const first = await form('/app/setup/order-feed', { do: 'create' });
  assert.equal(first.headers.get('cache-control'), 'no-store');
  const k1 = await keyFrom(first);
  const stored = (await row("SELECT order_feed_hash FROM businesses WHERE id = 'bK'")).order_feed_hash;
  assert.equal(stored, createHash('sha256').update(k1).digest('hex'), 'a SHA-256 hash, never the key');
  assert.match(await (await get('/app/setup', { headers: { cookie } })).text(), /Key set[^]*Replace key[^]*Remove key/);
  assert.equal((await feed(k1)).status, 200);
  for (const bad of [undefined, 'ofk_nope', k1 + 'x']) assert.equal((await feed(bad)).status, 401);
  assert.equal((await get('/v1/kestrel/orders', { headers: { authorization: `Basic ${k1}` } })).status, 401);
  assert.equal((await feed(k1, '', 'nobody-here')).status, 404);
  const replacedPage = await (await form('/app/setup/order-feed', { do: 'create' })).text();
  const k2 = /ofk_[0-9a-f]{64}/.exec(replacedPage)[0];
  assert.match(replacedPage, /The old key stopped working just now/);
  assert.deepEqual([(await feed(k1)).status, (await feed(k2)).status], [401, 200], 'replaced: the old key stops at once');
  const exp = await (await get('/app/export', { headers: { cookie } })).json();
  assert.equal(exp.business.order_feed_key, 'set');
  assert.ok(!JSON.stringify(exp).includes((await row("SELECT order_feed_hash FROM businesses WHERE id = 'bK'")).order_feed_hash), 'the hash never leaves');
  assert.match(flash(await form('/app/setup/order-feed', { do: 'remove' })), /Order feed key removed/);
  assert.equal((await feed(k2)).status, 401);
  assert.equal((await (await get('/app/export', { headers: { cookie } })).json()).business.order_feed_key, 'not set');
  feedKey = await keyFrom(await form('/app/setup/order-feed', { do: 'create' }));
});

test('order feed: server to server, so no CORS header on any answer, not even a preflight', async () => {
  for (const r of [await feed(feedKey), await feed(undefined), await feed(feedKey, '', 'nobody-here'), await feed(feedKey, 'not-a-cursor'),
    await get('/v1/kestrel/orders', { method: 'OPTIONS', headers: { origin: 'https://evil.test', 'access-control-request-method': 'GET', 'access-control-request-headers': 'authorization' } })]) {
    assert.equal(r.headers.get('access-control-allow-origin'), null, `${r.status}`);
    assert.equal(r.headers.get('access-control-allow-headers'), null);
  }
  assert.equal((await get('/v1/kestrel/orders', { method: 'OPTIONS' })).status, 405, 'not the preflight path');
  assert.equal((await feed(feedKey, 'not-a-cursor')).status, 400);
  assert.equal((await get('/v1/kestrel/config')).headers.get('access-control-allow-origin'), '*', 'the widget\'s routes keep theirs');
  assert.equal((await feed(feedKey)).headers.get('cache-control'), 'no-store');
});

// ---- The catalog API: AROK Academy puts its curricula on the page by SKU, server to server, with the catalog key.
const cat = (key, sku, body, slug = 'kestrel') => get(`/v1/${slug}/services${sku ? '/' + sku : ''}`, { method: body === undefined ? 'GET' : 'PUT', headers: { ...(key ? { authorization: `Bearer ${key}` } : {}), 'content-type': 'application/json' }, ...(body === undefined ? {} : { body: typeof body === 'string' ? body : JSON.stringify(body) }) });

test('catalog API: owners manage its key; it creates and updates digital ordered services by SKU, with sales, and lists them', async () => {
  assert.match(flash(await form('/app/setup/catalog-key', { do: 'create' }, staffCookie)), /Only the owner can/, 'staff can\'t');
  const created = await form('/app/setup/catalog-key', { do: 'create' });
  assert.equal(created.headers.get('cache-control'), 'no-store');
  const ck = /ock_[0-9a-f]{64}/.exec(await created.text())[0];
  assert.equal((await row("SELECT catalog_hash FROM businesses WHERE id = 'bK'")).catalog_hash, createHash('sha256').update(ck).digest('hex'));
  assert.equal((await cat(feedKey, null)).status, 401, 'the order feed key reads orders; it can\'t change the catalog');
  for (const bad of [undefined, 'ock_nope', ck + 'x']) assert.equal((await cat(bad, 'AI-INTRO', { name: 'x', price_cents: 1 })).status, 401);
  assert.equal((await cat(ck, null, undefined, 'nobody-here')).status, 404);
  assert.equal((await cat(ck, 'AI-INTRO', 'not json')).status, 400);
  for (const bad of [{ price_cents: 1000 }, { name: 'Intro to AI', price_cents: -1 }, { name: 'Intro to AI', price_cents: 1000, sale: { cents: 1000, until: '2026-12-31' } },
    { name: 'Intro to AI', price_cents: 1000, sale: { cents: 100, until: 'soon' } }, { name: 'Intro to AI', price_cents: 1000, sale: { cents: 100, from: '2027-01-02', until: '2027-01-01' } }]) {
    assert.equal((await cat(ck, 'AI-INTRO', bad)).status, 400, JSON.stringify(bad));
  }
  assert.equal((await cat(ck, 'not ok!', { name: 'x', price_cents: 1 })).status, 404, 'not a SKU: not a catalog path');
  // Created: a digital ordered service with the SKU, the sale and the note; it's on the booking page.
  const note = 'Your sign-in link for arok.ai/academy is on its way to this email address.';
  const r1 = await cat(ck, 'ai-intro', { name: 'Intro to AI', price_cents: 1000, sale: { cents: 100, until: '2099-12-31' }, note, sort: 1 });
  assert.equal(r1.status, 201);
  const s1 = (await r1.json()).service;
  assert.deepEqual([s1.sku, s1.name, s1.price_cents, s1.sale, s1.note, s1.on, s1.digital, s1.sort], ['AI-INTRO', 'Intro to AI', 1000, { cents: 100, from: '', until: '2099-12-31' }, note, true, true, 1]);
  const o1 = JSON.parse((await row('SELECT opts FROM services WHERE id = ?', s1.id)).opts);
  assert.deepEqual([o1.unit, o1.digital, o1.sku], ['order', true, 'AI-INTRO']);
  const cfg = await getJ('/v1/kestrel/config');
  const shown = cfg.services.find((x) => x.id === s1.id);
  assert.ok(shown, 'on the booking page');
  assert.deepEqual([shown.price, shown.was], [100, 1000], 'at the sale price, the regular one struck through');
  // Updated in place, by SKU: same service, new name and price, sale ended, hidden; the note kept when not sent.
  const r2 = await cat(ck, 'AI-INTRO', { name: 'Intro to AI (2027)', price_cents: 1500, sale: null, on: false });
  assert.equal(r2.status, 200);
  const s2 = (await r2.json()).service;
  assert.deepEqual([s2.id, s2.name, s2.price_cents, s2.sale, s2.note, s2.on, s2.sort], [s1.id, 'Intro to AI (2027)', 1500, null, note, false, 1]);
  assert.ok(!(await getJ('/v1/kestrel/config')).services.some((x) => x.id === s1.id), 'hidden: off the booking page');
  await cat(ck, 'AI-INTRO', { name: 'Intro to AI', price_cents: 1000, on: true });
  // Listed: only services with a SKU.
  const list = await (await cat(ck, null)).json();
  assert.ok(list.services.some((x) => x.sku === 'AI-INTRO' && x.on) && list.services.every((x) => x.sku), JSON.stringify(list));
  // A calendar service that happens to carry a SKU is never turned into an order.
  await db.prepare("INSERT INTO services (id, business_id, name, minutes, price_cents, opts) VALUES ('cat-consult', 'bK', 'Consult', 60, 9000, '{\"sku\":\"CONSULT-1\"}')").run();
  const r3 = await cat(ck, 'CONSULT-1', { name: 'Consult', price_cents: 1 });
  assert.equal(r3.status, 409);
  assert.match((await r3.json()).error, /booked on a calendar/);
  assert.equal((await row("SELECT price_cents FROM services WHERE id = 'cat-consult'")).price_cents, 9000);
  await db.prepare("UPDATE services SET active = 0 WHERE id IN ('cat-consult', ?)").bind(s1.id).run();
  // Server to server: no CORS header; the export says set, never the hash; removing the key stops it.
  assert.equal((await cat(ck, null)).headers.get('access-control-allow-origin'), null);
  const exp = await (await get('/app/export', { headers: { cookie } })).json();
  assert.equal(exp.business.catalog_key, 'set');
  assert.ok(!JSON.stringify(exp).includes((await row("SELECT catalog_hash FROM businesses WHERE id = 'bK'")).catalog_hash));
  assert.match(flash(await form('/app/setup/catalog-key', { do: 'remove' })), /Catalog key removed/);
  assert.equal((await cat(ck, null)).status, 401);
});

test('order feed: only services with a SKU; card orders go held (unpaid), then ordered (paid), then cancelled, each newer', async () => {
  await db.prepare("INSERT INTO services (id, business_id, name, minutes, price_cents, opts) VALUES ('course', 'bK', 'Governance 101', 60, 4900, '{\"unit\":\"order\"}')").run();
  assert.match(flash(await form('/app/setup/service/course/opts', { unit: 'order', place: 'here', sku: 'not ok!' })), /A SKU is up to 32 letters, digits and hyphens/);
  assert.match(flash(await form('/app/setup/service/course/opts', { unit: 'order', place: 'here', sku: 'gov-101' })), /options saved/);
  assert.equal(JSON.parse((await row("SELECT opts FROM services WHERE id = 'course'")).opts).sku, 'GOV-101');
  assert.equal((await (await get('/app/page/state', { headers: { cookie } })).json()).live.services.find((x) => x.id === 'course').opts.sku, 'GOV-101', 'and the page editor shows it');
  const before = await feedAll(feedKey);
  assert.deepEqual(before.orders, [], 'micro and potency have no SKU: none of those clients appear');
  // Held, at Checkout: not paid. Fresh changes wait out the settling time.
  await post('order', { service: 'course', name: 'Pat Buyer', email: 'pat@example.com' });
  const o = await row("SELECT * FROM orders WHERE service_id = 'course'");
  assert.deepEqual((await feedAll(feedKey, before.next)).orders, [], 'not yet: a change shows once it is 2 seconds old');
  await settle();
  let page = await feedAll(feedKey, before.next);
  assert.deepEqual(page.orders, [{ id: o.id, number: o.number, sku: 'GOV-101', status: 'held', paid: false, email: 'pat@example.com', name: 'Pat Buyer', qty: 1, updated_at: await at(o.id) }]);
  // Back from Checkout: ordered and paid, newer.
  const t0 = await at(o.id);
  fake.paid.add(o.checkout_session);
  await get(`/b/kestrel/order?o=${o.id}`, { redirect: 'manual' });
  await settle();
  page = await feedAll(feedKey, page.next);
  assert.deepEqual(page.orders.map((x) => [x.id, x.status, x.paid]), [[o.id, 'ordered', true]]);
  assert.ok(page.orders[0].updated_at > t0, 'newer than when it was held');
  // Cancelled by the client before the lab has it: cancelled, newer again.
  const t1 = await at(o.id);
  await get(`/o/${o.token}/cancel`, { method: 'POST', redirect: 'manual', headers: { origin: ORIGIN } });
  await settle();
  page = await feedAll(feedKey, page.next);
  assert.deepEqual(page.orders.map((x) => [x.id, x.status]), [[o.id, 'cancelled']]);
  assert.ok(page.orders[0].updated_at > t1);
});

test('order feed: an invoiced order is unpaid until the invoice check finds it paid, then comes round again, newer and paid', async () => {
  await db.prepare("UPDATE services SET opts = json_set(opts, '$.invoice', json('true')) WHERE id = 'course'").run();
  const code = (await row("SELECT m.code FROM members m JOIN customers c ON c.id = m.customer_id WHERE c.email = 'ida@example.com' AND m.status = 'active'")).code;
  const start = (await feedAll(feedKey)).next;
  const r = await post('order', { service: 'course', pay: 'invoice', memberCode: code, name: 'Ida Lab', email: 'ida@example.com' });
  assert.ok(r.redirect, JSON.stringify(r));
  const o = await row("SELECT * FROM orders WHERE service_id = 'course' AND invoice_id IS NOT NULL");
  await settle();
  let page = await feedAll(feedKey, start);
  assert.deepEqual(page.orders.map((x) => [x.id, x.status, x.paid, x.email]), [[o.id, 'ordered', false, 'ida@example.com']], 'waiting on its invoice');
  const t0 = await at(o.id);
  fake.paid.add(o.invoice_id);
  await db.prepare('UPDATE orders SET invoice_checked = 0 WHERE id = ?').bind(o.id).run();
  await cron();
  await settle();
  page = await feedAll(feedKey, page.next);
  assert.deepEqual(page.orders.map((x) => [x.id, x.status, x.paid]), [[o.id, 'ordered', true]], 'the paid invoice reaches the feed');
  assert.ok(page.orders[0].updated_at > t0);
});

test('order feed: orders that share an updated_at all arrive across pages of 2, with no repeats or gaps; an empty page echoes the cursor', async () => {
  for (const email of ['a1@example.com', 'a2@example.com', 'a3@example.com']) await post('order', { service: 'course', name: 'Same Second', email });
  const T = Math.floor(Date.now() / 1000) - 1000; // settled
  await db.prepare("UPDATE orders SET updated_at = ? WHERE service_id = 'course' AND status = 'held'").bind(T).run();
  const ids = (await db.prepare("SELECT id FROM orders WHERE service_id = 'course' AND updated_at = ? ORDER BY id").bind(T).all()).results.map((x) => x.id);
  assert.equal(ids.length, 3);
  const all = await feedAll(feedKey);
  assert.ok(all.sizes.every((n) => n <= 2) && all.sizes.length >= 3, `pages of at most 2: ${all.sizes}`);
  assert.equal(new Set(all.orders.map((x) => x.id)).size, all.orders.length, 'no repeats');
  assert.deepEqual(all.orders.filter((x) => x.updated_at === T).map((x) => x.id), ids, 'all three, in id order');
  const sorted = [...all.orders].sort((a, b) => a.updated_at - b.updated_at || (a.id < b.id ? -1 : 1));
  assert.deepEqual(all.orders, sorted, 'oldest change first');
  // From inside the shared second: the rest of it, nothing skipped.
  const mid = await (await feed(feedKey, `${T}.${ids[0]}`)).json();
  assert.deepEqual(mid.orders.map((x) => x.id), ids.slice(1));
  assert.equal(mid.next, `${T}.${ids[2]}`);
  const empty = await (await feed(feedKey, all.next)).json();
  assert.deepEqual(empty, { orders: [], next: all.next });
});

test('order feed: another business\'s orders never appear, and its key opens only its own page', async () => {
  await db.batch([
    db.prepare("INSERT INTO businesses (id, slug, name, tz, created_at, order_feed_hash) VALUES ('bO', 'other-lab', 'Other Lab', ?, 0, ?)").bind(TZ, createHash('sha256').update('ofk_other').digest('hex')),
    db.prepare("INSERT INTO services (id, business_id, name, minutes, price_cents, opts) VALUES ('osku', 'bO', 'Their course', 60, 100, '{\"unit\":\"order\",\"sku\":\"GOV-101\"}')"),
    db.prepare("INSERT INTO customers (id, business_id, name, email) VALUES ('cO', 'bO', 'Olly', 'olly@example.com')"),
    db.prepare("INSERT INTO orders (id, business_id, service_id, customer_id, number, qty, price_cents, status, token, updated_at, created_at) VALUES ('or_other', 'bO', 'osku', 'cO', 'OTHER1', 1, 100, 'ordered', 'tok_other', 1, 1)")
  ]);
  const mine = await feedAll(feedKey);
  assert.ok(mine.orders.length > 0 && !mine.orders.some((x) => x.id === 'or_other' || x.email === 'olly@example.com'));
  assert.equal((await feed('ofk_other')).status, 401, 'a valid key for a different page');
  assert.equal((await feed(feedKey, '', 'other-lab')).status, 401);
  const theirs = await feedAll('ofk_other', '', 'other-lab');
  assert.deepEqual(theirs.orders.map((x) => x.id), ['or_other']);
});
