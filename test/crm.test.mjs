// Clients (the CRM) end to end: the list with leads from quote requests, waitlists and unpaid checkouts, the
// pipeline, a client's page and one-to-one email, marketing email that is opt in twice and sent by the cron with an
// unsubscribe link, sync to Mailchimp and HubSpot, and what exports, deletion and retention do with it all.
// The real worker, a local D1, fake Stripe, mail, Mailchimp and HubSpot.
import test, { before, after } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { createHmac } from 'node:crypto';
import { Miniflare } from 'miniflare';
import { seal } from '../src/util.js';
import { zonedTs, addDays, local } from '../src/time.js';

const TZ = 'America/Denver', KEY = 'test-signing-key-0123456789', ORIGIN = 'http://orrery.test';
const MC_KEY = 'abc123def456-us21', HS_KEY = 'pat-na1-secret';
const fake = { mail: [], mc: [], hs: [], n: 0 };
const jsonRes = (d, s = 200) => new Response(JSON.stringify(d), { status: s, headers: { 'content-type': 'application/json' } });
const nowS = () => Math.floor(Date.now() / 1000);
async function outbound(req) {
  const u = new URL(req.url), body = req.method === 'GET' ? null : await req.text();
  if (u.host === 'stripe.test') {
    if (u.pathname === '/v1/checkout/sessions' && req.method === 'POST') { const id = `cs_${++fake.n}`; return jsonRes({ id, url: `https://checkout.test/${id}` }); }
    return jsonRes({ id: u.pathname.split('/').pop(), status: 'open' });
  }
  if (u.host === 'mail.test') {
    const ts = req.headers.get('x-orrery-timestamp'), sig = req.headers.get('x-orrery-signature');
    if (sig !== createHmac('sha256', 'wp-mail-secret').update(`${ts}.${body}`).digest('hex')) return jsonRes({}, 401);
    fake.mail.push(JSON.parse(body)); return jsonRes({ sent: true });
  }
  if (u.host === 'mailchimp.test') {
    if (req.headers.get('authorization') !== `Basic ${btoa(`orrery:${MC_KEY}`)}`) return jsonRes({ title: 'API Key Invalid' }, 401);
    if (u.pathname === '/3.0/lists/L1' && req.method === 'GET') return jsonRes({ name: 'Cedar news' });
    if (u.pathname === '/3.0/lists/L1' && req.method === 'POST') { fake.mc.push(JSON.parse(body)); return jsonRes({ error_count: 0, errors: [] }); }
    return jsonRes({}, 404);
  }
  if (u.host === 'hubspot.test') {
    if (req.headers.get('authorization') !== `Bearer ${HS_KEY}`) return jsonRes({}, 401);
    fake.hs.push({ method: req.method, path: u.pathname + u.search, body: body ? JSON.parse(body || '{}') : null });
    return jsonRes({ status: 'COMPLETE', results: [] });
  }
  return new Response('unexpected outbound ' + req.url, { status: 599 });
}

let mf, db, D, cookie;
const at = (m, day = 0) => zonedTs(addDays(D, day), m, TZ);
const get = (path, init) => mf.dispatchFetch(ORIGIN + path, init);
const page = async (path) => (await get(path, { headers: { cookie } })).text();
const post = (what, data) => mf.dispatchFetch(`${ORIGIN}/v1/cedar/${what}`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(data) }).then((r) => r.json());
const row = (sql, ...b) => db.prepare(sql).bind(...b).first();
const all = async (sql, ...b) => (await db.prepare(sql).bind(...b).all()).results;
const mailTo = (email) => fake.mail.filter((m) => m.to[0] === email);
const form = (path, data = {}) => mf.dispatchFetch(`${ORIGIN}${path}`, { method: 'POST', redirect: 'manual', headers: { cookie, origin: ORIGIN }, body: new URLSearchParams(data) });
const flash = (r) => decodeURIComponent(r.headers.get('location') || '');
const cron = async () => (await mf.getWorker()).scheduled({ cron: '* * * * *', scheduledTime: new Date(Date.UTC(2026, 0, 1, 0, 2)) });
const who = (email) => row('SELECT * FROM customers WHERE email = ?', email);

before(async () => {
  mf = new Miniflare({
    modules: true, scriptPath: 'src/worker.js', modulesRoot: '.',
    modulesRules: [{ type: 'Text', include: ['**/*.client.js', '**/*.css'] }, { type: 'ESModule', include: ['**/*.js'] }, { type: 'Data', include: ['**/*.woff2'] }],
    compatibilityDate: '2026-09-01', d1Databases: ['DB'], outboundService: outbound,
    bindings: { SIGNING_KEY: KEY, STRIPE_SECRET_KEY: 'rk_test', STRIPE_API: 'http://stripe.test', FEE_BPS: '100', BASE_URL: ORIGIN, MAIL_FROM: 'Orrery <b@arok.ai>', WP_MAIL_URL: 'http://mail.test/wp-json/orrery/v1/mail', WP_MAIL_SECRET: 'wp-mail-secret',
      MAILCHIMP_API: 'http://mailchimp.test', HUBSPOT_API: 'http://hubspot.test' }
  });
  db = await mf.getD1Database('DB');
  for (const s of readFileSync('schema.sql', 'utf8').replace(/--.*$/gm, '').split(';').map((x) => x.trim()).filter(Boolean)) await db.prepare(s).run();
  D = addDays(local(nowS(), TZ).date, 3);
  await db.batch([
    db.prepare(`INSERT INTO businesses (id, slug, name, tz, pct, refund_rule, cutoff_hours, stripe_account, stripe_ready, dpa_version, dpa_accepted_at, mail_url, mail_secret, mail_from, step_minutes, lead_minutes, window_days, created_at)
      VALUES ('bC', 'cedar', 'Cedar Works', ?, 100, 'refund', 24, 'acct_C', 1, '2026-10-30', 1, 'http://mail.test/wp-json/orrery/v1/mail', ?, 'hello@cedar.test', 30, 60, 30, 0)`).bind(TZ, await seal(KEY, 'wp-mail-secret')),
    db.prepare("INSERT INTO staff (id, business_id, name, email, role) VALUES ('owner', 'bC', 'Cy', 'cy@cedar.test', 'owner'), ('sam', 'bC', 'Sam', 'sam@cedar.test', 'staff')"),
    db.prepare('INSERT INTO services (id, business_id, name, minutes, price_cents, opts) VALUES (?, ?, ?, ?, ?, ?)').bind('fit', 'bC', 'Fitting', 60, 5000, JSON.stringify({ who: ['sam'] })),
    db.prepare('INSERT INTO services (id, business_id, name, minutes, price_cents, opts) VALUES (?, ?, ?, ?, ?, ?)').bind('build', 'bC', 'Custom build', 60, 0, JSON.stringify({ who: ['sam'], quote: true })),
    ...[0, 1, 2, 3, 4, 5, 6].map((d) => db.prepare('INSERT INTO hours (business_id, weekday, opens, closes) VALUES (?, ?, 480, 1260)').bind('bC', d))
  ]);
  await mf.dispatchFetch(`${ORIGIN}/app/login`, { method: 'POST', body: new URLSearchParams({ email: 'cy@cedar.test' }), headers: { origin: ORIGIN } });
  const link = new URL(/https?:\/\/\S+/.exec(mailTo('cy@cedar.test').at(-1).text)[0]);
  cookie = (await get(link.pathname + link.search, { redirect: 'manual' })).headers.get('set-cookie').split(';')[0];
});
after(() => mf.dispose());

test('the list: a quote request and an unpaid checkout are leads, a paid booking is a client; search, filters and the pipeline', async () => {
  assert.match(await page('/app'), /<a href="\/app\/clients">Clients<\/a>/, 'Clients is in the side panel, on by default');
  assert.deepEqual(await post('ask', { service: 'build', name: 'Quinn Ask', email: 'quinn@example.com', note: 'A walnut bench, 6 feet', news: true }), { ok: true });
  const q = await who('quinn@example.com');
  assert.deepEqual([q.source, q.stage, q.marketing], ['quote', 'new', 0], 'a lead in the pipeline; marketing email is off, so the box changes nothing');
  assert.match((await row("SELECT body FROM crm_events WHERE customer_id = ? AND kind = 'quote'", q.id)).body, /A walnut bench/);
  assert.match((await post('hold', { service: 'fit', start: at(600), name: 'Hal Held', email: 'hal@example.com' })).redirect, /^https:\/\/checkout\.test\//);
  assert.match((await post('hold', { service: 'fit', start: at(720), name: 'Pat Paid', email: 'pat@example.com' })).redirect, /^https:\/\/checkout\.test\//);
  const pat = await who('pat@example.com');
  assert.equal(pat.source, 'booking');
  assert.ok(pat.created_at > 0 && pat.seen_at > 0);
  await db.batch([ // Pat paid and came in yesterday
    db.prepare("UPDATE bookings SET status = 'completed', start_ts = ?, end_ts = ? WHERE customer_id = ?").bind(nowS() - 86400, nowS() - 82800, pat.id),
    db.prepare("UPDATE payments SET status = 'paid' WHERE booking_id IN (SELECT id FROM bookings WHERE customer_id = ?)").bind(pat.id)
  ]);
  const list = await page('/app/clients');
  assert.match(list, /Quinn Ask[^]*Asked for a quote/);
  assert.match(list, /Hal Held[^]*Didn&#39;t finish checking out/);
  assert.match(list, /Pat Paid[^]*1 visit · last [^·]+ · \$50\.00 spent/);
  const leads = await page('/app/clients?show=leads'), clients = await page('/app/clients?show=clients');
  assert.ok(leads.includes('Quinn Ask') && leads.includes('Hal Held') && !leads.includes('Pat Paid'));
  assert.ok(clients.includes('Pat Paid') && !clients.includes('Quinn Ask'));
  const found = await page('/app/clients?q=quinn');
  assert.ok(found.includes('Quinn Ask') && !found.includes('Hal Held'));
  assert.match(await page('/app/clients?q=nobody'), /No one matches that/);
  // The pipeline: quote requests start in New; one press moves them on.
  assert.match(await page('/app/clients/pipeline'), /<h2>New <span class="small muted">1<\/span>[^]*Quinn Ask[^]*Custom build[^]*Move to Contacted/);
  assert.match(flash(await form(`/app/client/${q.id}/stage`, { stage: 'quoted', next: '/app/clients/pipeline' })), /^\/app\/clients\/pipeline\?flash=Quinn Ask: Quoted\./);
  assert.equal((await who('quinn@example.com')).stage, 'quoted');
  assert.match(await page('/app/clients/pipeline'), /<h2>Quoted <span class="small muted">1/);
  // Their page: the quote request with its details, the stage change and who made it.
  const prof = await page(`/app/client/${q.id}`);
  assert.match(prof, /Asked for a quote: Custom build[^]*A walnut bench, 6 feet/);
  assert.match(prof, /Pipeline: Quoted[^]*by Cy/);
  assert.match(prof, /Download their data[^]*Correct their details[^]*Delete their details/, 'the privacy tools stay on the page');
  assert.match(await page(`/app/client/${pat.id}`), /Fitting[^]*done[^]*\$50\.00/);
  assert.match(flash(await form(`/app/client/${pat.id}/stage`, { stage: 'won' })), /Pat Paid: Won\./);
  assert.match(flash(await form(`/app/client/${pat.id}/stage`, { stage: 'nonsense' })), /Pat Paid is out of the pipeline/);
});

test('one-to-one email: from the business\'s address with replies to the person sending, kept on their page; New moves to Contacted', async () => {
  await post('ask', { service: 'build', name: 'Nia Noor', email: 'nia@example.com', note: 'Shelves' });
  const n = await who('nia@example.com');
  assert.match(flash(await form(`/app/client/${n.id}/email`, { subject: 'Your shelves', text: 'Oak or maple?' })), /Sent to nia@example\.com/);
  const m = mailTo('nia@example.com').at(-1);
  assert.deepEqual([m.subject, m.text, m.reply_to], ['Your shelves', 'Oak or maple?', 'cy@cedar.test']);
  assert.equal((await who('nia@example.com')).stage, 'contacted');
  assert.match(await page(`/app/client/${n.id}`), /Email: Your shelves[^]*by Cy[^]*Oak or maple\?/);
  assert.match(flash(await form(`/app/client/${n.id}/email`, { subject: '', text: '' })), /Add a subject and a message/);
  assert.equal((await get('/app/client/cus_nobody', { headers: { cookie }, redirect: 'manual' })).headers.get('location'), '/app/clients?flash=That%20client\'s%20details%20are%20deleted.');
});

test('marketing email is opt in twice: the owner turns it on with a postal address, then each client ticks an unticked box', async () => {
  assert.equal((await (await get('/v1/cedar/config')).json()).news, '', 'off: no box on the booking form');
  assert.match(await page('/app/clients/email'), /Marketing email[^]*Off by default/);
  assert.match(flash(await form('/app/clients/settings', { on: 'on', address: '' })), /Add your postal address/);
  assert.match(flash(await form('/app/clients/settings', { on: 'on', address: '9 Grain St, Denver, CO 80202' })), /Marketing email is on/);
  assert.equal((await (await get('/v1/cedar/config')).json()).news, 'Email me news and offers from Cedar Works. I can unsubscribe any time.');
  await form('/app/clients/settings', { on: 'on', address: '9 Grain St, Denver, CO 80202', ask: 'Send me Cedar Works news.' });
  assert.equal((await (await get('/v1/cedar/config')).json()).news, 'Send me Cedar Works news.');
  await post('hold', { service: 'fit', start: at(840), name: 'Una Yes', email: 'una@example.com', news: true });
  await post('hold', { service: 'fit', start: at(900), name: 'Vic No', email: 'vic@example.com' });
  const una = await who('una@example.com');
  assert.deepEqual([una.marketing, (await who('vic@example.com')).marketing], [1, 0]);
  assert.ok(una.marketing_at > 0);
  assert.match(await page(`/app/client/${una.id}`), /Subscribed to news and offers[^]*when using the booking page \(booking\)/);
  await post('ask', { service: 'build', name: 'Quinn Ask', email: 'quinn@example.com', note: 'And a table', news: true });
  assert.equal((await who('quinn@example.com')).marketing, 1, 'ticked on a later visit');
  assert.match(await page('/app/clients?show=subscribed'), /Una Yes[^]*Quinn Ask|Quinn Ask[^]*Una Yes/);
});

test('sending to a list: only subscribers, in batches by the cron, with the postal address and an unsubscribe link that works', async () => {
  assert.match(flash(await form('/app/clients/email', { audience: 'all', subject: 'Winter hours', text: 'Open late on Thursdays.', test: '1' })), /Test sent to cy@cedar\.test/);
  assert.match(mailTo('cy@cedar.test').at(-1).subject, /^\[Test\] Winter hours/);
  assert.match(flash(await form('/app/clients/email', { audience: 'all', subject: 'Winter hours', text: 'Open late on Thursdays.' })), /Sending to 2 people/);
  assert.match(await page('/app/clients/email'), /Winter hours[^]*0 of 2 sent[^]*still sending/);
  await cron();
  for (const email of ['una@example.com', 'quinn@example.com']) {
    const m = mailTo(email).filter((x) => x.subject === 'Winter hours');
    assert.equal(m.length, 1, email);
    assert.match(m[0].text, /^Open late on Thursdays\.\n\nCedar Works, 9 Grain St, Denver, CO 80202\nYou're getting this because you asked Cedar Works for news and offers\. Unsubscribe: http:\/\/orrery\.test\/u\/\S+$/);
    assert.match(m[0].list_unsubscribe, /^http:\/\/orrery\.test\/u\//);
  }
  assert.equal(mailTo('vic@example.com').filter((x) => x.subject === 'Winter hours').length, 0, 'not subscribed: nothing');
  assert.deepEqual({ ...(await row("SELECT status, sent, total FROM blasts WHERE subject = 'Winter hours'")) }, { status: 'done', sent: 2, total: 2 });
  const una = await who('una@example.com');
  assert.match(await page(`/app/client/${una.id}`), /Marketing email: Winter hours/);
  // The link: GET asks, POST unsubscribes (also what a mail app's one-click unsubscribe sends).
  const link = new URL(/\/u\/\S+/.exec(mailTo('una@example.com').at(-1).text)[0], ORIGIN);
  const ask = await get(link.pathname);
  assert.equal(ask.headers.get('x-frame-options'), 'DENY');
  assert.match(await ask.text(), /Unsubscribe from Cedar Works\?[^]*una@example\.com/);
  const done = await get(link.pathname, { method: 'POST' });
  assert.equal(done.status, 200, await done.text());
  assert.match(await (await get(link.pathname)).text(), /You're unsubscribed/);
  assert.equal((await who('una@example.com')).marketing, 0);
  assert.match(await page(`/app/client/${una.id}`), /Unsubscribed from news and offers[^]*from the email link/);
  assert.equal((await get('/u/not-a-token')).status, 404);
  // A second email skips her; someone who unsubscribes while it waits is skipped too.
  await form('/app/clients/email', { audience: 'all', subject: 'Spring', text: 'New oak.' });
  assert.equal((await row("SELECT total FROM blasts WHERE subject = 'Spring'")).total, 1);
  const quinn = await who('quinn@example.com');
  await form(`/app/client/${quinn.id}/unsubscribe`);
  await cron();
  assert.equal(mailTo('quinn@example.com').filter((x) => x.subject === 'Spring').length, 0);
  assert.equal((await row("SELECT status FROM blast_to WHERE customer_id = ? AND blast_id = (SELECT id FROM blasts WHERE subject = 'Spring')", quinn.id)).status, 'skipped');
});

test('at most 500 marketing emails a day from the business\'s own address; the rest wait', async () => {
  // 500 sent in the last hour, made in SQL: one statement per table, not a thousand round trips.
  const n500 = 'WITH RECURSIVE n(i) AS (SELECT 0 UNION ALL SELECT i + 1 FROM n WHERE i < 499) SELECT i FROM n';
  await db.batch([
    db.prepare("INSERT INTO blasts (id, business_id, subject, body, audience, total, sent, status, created_at) VALUES ('blOld', 'bC', 'Earlier', 'x', 'everyone subscribed', 500, 500, 'done', ?)").bind(nowS() - 3600),
    db.prepare(`INSERT INTO customers (id, business_id, name, email, created_at, seen_at) SELECT 'cusOld' || i, 'bC', 'Old', 'old' || i || '@example.com', ?1, ?1 FROM (${n500})`).bind(nowS()),
    db.prepare(`INSERT INTO blast_to (blast_id, customer_id, status, sent_at) SELECT 'blOld', 'cusOld' || i, 'sent', ?1 FROM (${n500})`).bind(nowS() - 3600)
  ]);
  await db.prepare("UPDATE customers SET marketing = 1, marketing_at = ? WHERE email = 'vic@example.com'").bind(nowS()).run();
  await form('/app/clients/email', { audience: 'all', subject: 'Capped', text: 'Hi.' });
  await cron();
  assert.equal(mailTo('vic@example.com').filter((x) => x.subject === 'Capped').length, 0);
  assert.equal((await row("SELECT status FROM blasts WHERE subject = 'Capped'")).status, 'sending');
  await db.prepare("UPDATE blast_to SET sent_at = ? WHERE blast_id = 'blOld'").bind(nowS() - 90000).run(); // a day later
  await cron();
  assert.equal(mailTo('vic@example.com').filter((x) => x.subject === 'Capped').length, 1);
});

test('Mailchimp and HubSpot: connecting checks the key; the cron sends subscribes and unsubscribes, once each', async () => {
  assert.match(flash(await form('/app/clients/sync', { kind: 'mailchimp', key: 'nodash', list: 'L1' })), /doesn't look like a Mailchimp API key/);
  assert.match(flash(await form('/app/clients/sync', { kind: 'mailchimp', key: 'wrong-us21', list: 'L1' })), /didn't accept that API key/);
  assert.match(flash(await form('/app/clients/sync', { kind: 'mailchimp', key: MC_KEY, list: 'L1' })), /Connected to Mailchimp, audience Cedar news/);
  assert.equal((await row('SELECT marketing_key FROM businesses WHERE id = ?', 'bC')).marketing_key.includes(MC_KEY), false, 'the key is sealed');
  await cron();
  const sent = Object.fromEntries(fake.mc.flatMap((x) => x.members).map((m) => [m.email_address, m.status]));
  assert.deepEqual([sent['una@example.com'], sent['quinn@example.com'], sent['vic@example.com']], ['unsubscribed', 'unsubscribed', 'subscribed']);
  assert.equal(fake.mc[0].update_existing, true);
  assert.equal(sent['hal@example.com'], undefined, 'never asked: never sent');
  const n = fake.mc.length;
  await cron();
  assert.equal(fake.mc.length, n, 'nothing new: nothing sent');
  const vic = await who('vic@example.com');
  await form(`/app/client/${vic.id}/unsubscribe`);
  await cron();
  assert.deepEqual(fake.mc.at(-1).members.map((m) => [m.email_address, m.status, m.merge_fields.FNAME]), [['vic@example.com', 'unsubscribed', 'Vic']]);
  assert.match(await page('/app/clients/email'), /Connected to Mailchimp, audience Cedar news/);
  assert.match(flash(await form('/app/clients/sync/remove')), /Disconnected/);
  // HubSpot: subscribers are upserted by email; unsubscribes opt them out of all email.
  assert.match(flash(await form('/app/clients/sync', { kind: 'hubspot', key: HS_KEY })), /Connected to HubSpot/);
  await db.prepare("UPDATE customers SET marketing = 1, marketing_at = ? WHERE email = 'una@example.com'").bind(nowS()).run();
  fake.hs.length = 0;
  await cron();
  const up = fake.hs.find((x) => x.path === '/crm/v3/objects/contacts/batch/upsert');
  assert.deepEqual(up.body.inputs.map((i) => [i.id, i.idProperty, i.properties.firstname]), [['una@example.com', 'email', 'Una']]);
  assert.deepEqual(fake.hs.filter((x) => /unsubscribe-all/.test(x.path)).map((x) => x.path).sort(), ['/communication-preferences/v4/statuses/quinn%40example.com/unsubscribe-all?channel=EMAIL', '/communication-preferences/v4/statuses/vic%40example.com/unsubscribe-all?channel=EMAIL']);
});

test('privacy: the export has their history and consent; deleting removes it and unsubscribes them from the business\'s list; retention keeps subscribers', async () => {
  const una = await who('una@example.com');
  const ex = await (await get(`/app/client/${una.id}/export`, { headers: { cookie } })).json();
  assert.equal(ex.marketing_email.subscribed, true);
  assert.ok(ex.history.some((h) => h.what === 'blast' && h.details.subject === 'Winter hours'));
  assert.ok(ex.history.some((h) => h.what === 'unsubscribed' && h.details.via === 'link'));
  const all1 = await (await get('/app/export', { headers: { cookie } })).json();
  assert.ok(all1.client_history.length > 0 && all1.marketing_emails.some((b) => b.subject === 'Winter hours'));
  assert.equal(all1.business.marketing_key, undefined, 'never the key');
  await db.prepare("UPDATE bookings SET status = 'cancelled' WHERE customer_id = ?").bind(una.id).run();
  fake.hs.length = 0;
  assert.match(flash(await form(`/app/client/${una.id}/delete`, { sure: 'on' })), /Client details deleted/);
  assert.deepEqual(fake.hs.map((x) => x.path), ['/communication-preferences/v4/statuses/una%40example.com/unsubscribe-all?channel=EMAIL']);
  assert.equal((await row('SELECT COUNT(*) AS n FROM crm_events WHERE customer_id = ?', una.id)).n, 0);
  assert.equal((await row('SELECT COUNT(*) AS n FROM blast_to WHERE customer_id = ?', una.id)).n, 0);
  // Retention: people who never booked go 30 days after their last contact, unless they're subscribed.
  const old = nowS() - 40 * 86400, nia = await who('nia@example.com');
  await db.batch([
    db.prepare("UPDATE customers SET seen_at = ?, marketing = 0 WHERE email = 'nia@example.com'").bind(old),
    db.prepare("INSERT INTO customers (id, business_id, name, email, created_at, seen_at, marketing, marketing_at) VALUES ('cusSub', 'bC', 'Sue Sub', 'sue@example.com', ?1, ?1, 1, ?1)").bind(old),
    db.prepare("DELETE FROM blast_to WHERE customer_id LIKE 'cusOld%'"),
    db.prepare("DELETE FROM customers WHERE id LIKE 'cusOld%'")
  ]);
  await cron();
  assert.ok((await row('SELECT deleted_at FROM customers WHERE id = ?', nia.id)).deleted_at, 'a lead last seen 40 days ago is deleted');
  assert.equal((await who('sue@example.com')).deleted_at, null, 'subscribed: kept');
  assert.equal((await who('hal@example.com')).deleted_at, null, 'seen this week: kept');
});

test('Clients off: the side panel and the box on the booking form go; it stays on while a marketing email is going out', async () => {
  await db.prepare("INSERT INTO blasts (id, business_id, subject, body, audience, total, status, created_at) VALUES ('blRun', 'bC', 'Running', 'x', 'everyone subscribed', 1, 'sending', ?)").bind(nowS()).run();
  assert.match(flash(await form('/app/setup/modules', {})), /Clients stays on: A marketing email is still going out/);
  assert.match(flash(await form('/app/clients/email/blRun/stop')), /Stopped/);
  assert.match(flash(await form('/app/setup/modules', {})), /Modules saved/);
  assert.doesNotMatch(await page('/app'), /href="\/app\/clients"/);
  assert.equal((await (await get('/v1/cedar/config')).json()).news, '');
  assert.match(decodeURIComponent((await get('/app/clients', { headers: { cookie }, redirect: 'manual' })).headers.get('location')), /Clients is off for Cedar Works/);
  const vic = await who('vic@example.com');
  assert.equal((await get(`/app/client/${vic.id}`, { headers: { cookie } })).status, 200, 'a client\'s page still opens, for their data');
});
