// Sponsorships: the rate card's arithmetic and copy rules, passkey verification, and the whole flow on the real
// worker (sign-in link, passkeys, booking, double-booking, Checkout, review, refund, invoices, the newsletter feed).
import test, { before, after } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { createHmac, webcrypto as wc } from 'node:crypto';
import { Miniflare } from 'miniflare';
import { quote, checkCampaign, datesBetween } from '../src/sponsor-core.js';
import { verifyRegistration, verifyAssertion, derToRaw, ALGS } from '../src/passkey.js';
import { RATES } from '../src/sponsor-rates.js';
import { seal, sign, b64u } from '../src/util.js';
import { addDays, local } from '../src/time.js';

const subtle = wc.subtle, enc = new TextEncoder();
const sha = async (b) => new Uint8Array(await subtle.digest('SHA-256', typeof b === 'string' ? enc.encode(b) : b));

// ---- the rate card ----

test('quotes: per-issue price, section prices, length discounts at 7, 30 and 90 issues', () => {
  assert.deepEqual(quote('primary', null, 1), { unitCents: 2500, days: 1, subtotalCents: 2500, discountPct: 0, priceCents: 2500 });
  assert.equal(quote('primary', null, 6).discountPct, 0);
  assert.equal(quote('primary', null, 7).priceCents, 15750, '7 x $25 less 10%');
  assert.equal(quote('footer', null, 30).priceCents, 24000, '30 x $10 less 20%');
  assert.equal(quote('primary', null, 90).priceCents, 157500, '90 x $25 less 30%');
  assert.equal(quote('section', 'ai', 1).unitCents, 2000, 'a busier section has its own price');
  assert.equal(quote('section', 'space', 1).unitCents, 1500, 'otherwise the placement price');
  assert.equal(quote('banner', null, 3), null);
});

const today = '2026-11-18';
const good = { type: 'primary', title: 'Sol-Tek', body: 'Fractional CTO and AI leadership.', linkText: 'Book a call', url: 'https://sol-tek.us/', start: '2026-11-25', end: '2026-12-01' };

test('copy is checked against the placement limits, in characters people count', () => {
  assert.deepEqual(checkCampaign(good, today).errors, []);
  assert.equal(checkCampaign(good, today).c.days, 7);
  const long = checkCampaign({ ...good, title: 'x'.repeat(41) }, today).errors;
  assert.match(long.join(), /Sponsor name is 41 characters; the limit is 40/);
  assert.deepEqual(checkCampaign({ ...good, title: '🚀'.repeat(40) }, today).errors, [], 'an emoji is one character, not two');
  assert.match(checkCampaign({ ...good, title: '' }, today).errors.join(), /Sponsor name is required/);
  assert.match(checkCampaign({ ...good, body: 'Hi <script>' }, today).errors.join(), /can't contain < or >/);
  assert.equal(checkCampaign({ ...good, title: '  Sol-Tek \n\t LLC ' }, today).c.title, 'Sol-Tek LLC', 'whitespace tidied');
  const footer = checkCampaign({ ...good, type: 'footer', body: 'ignored for a footer' }, today);
  assert.deepEqual(footer.errors, []);
  assert.equal(footer.c.body, '', 'a field the placement does not have is never saved');
});

test('links must be https; dates need lead time and a sane range; sections need a section', () => {
  assert.match(checkCampaign({ ...good, url: 'http://sol-tek.us' }, today).errors.join(), /https:\/\//);
  assert.match(checkCampaign({ ...good, url: 'javascript:alert(1)' }, today).errors.join(), /https:\/\//);
  assert.match(checkCampaign({ ...good, start: '2026-11-19' }, today).errors.join(), /2026-11-21 at the earliest/);
  assert.match(checkCampaign({ ...good, end: '2026-11-24' }, today).errors.join(), /before the first/);
  assert.match(checkCampaign({ ...good, end: addDays(good.start, 200) }, today).errors.join(), /up to 180 issues/);
  assert.match(checkCampaign({ ...good, type: 'section', line: 'Hello', category: 'nope' }, today).errors.join(), /Choose the section/);
  assert.deepEqual(checkCampaign({ ...good, type: 'section', category: 'ai', line: 'AI leadership for small teams.' }, today).errors, []);
});

test('invoices only at or above the minimum', () => {
  assert.match(checkCampaign({ ...good, pay: 'invoice' }, today).errors.join(), /Invoices are for campaigns of \$1,000\.00 or more/);
  assert.deepEqual(checkCampaign({ ...good, pay: 'invoice', end: addDays(good.start, 89) }, today).errors, []);
  assert.equal(datesBetween('2026-12-30', '2027-01-02').length, 4);
});

// ---- passkeys ----

const ORIGIN = 'http://orrery.test', RP = 'orrery.test';
function rawToDer(raw) {
  const int = (b) => { let i = 0; while (i < b.length - 1 && b[i] === 0) i++; b = b.slice(i); return b[0] & 0x80 ? [0, ...b] : [...b]; };
  const r = int(raw.slice(0, 32)), s = int(raw.slice(32));
  return new Uint8Array([0x30, r.length + s.length + 4, 0x02, r.length, ...r, 0x02, s.length, ...s]);
}
async function authData({ rp = RP, flags = 0x05, count = 0, credId = null }) {
  const head = [...await sha(rp), credId ? flags | 0x40 : flags, (count >>> 24) & 255, (count >>> 16) & 255, (count >>> 8) & 255, count & 255];
  return new Uint8Array(credId ? [...head, ...new Uint8Array(16), credId.length >> 8, credId.length & 255, ...credId] : head);
}
const clientData = (type, challenge, origin = ORIGIN) => enc.encode(JSON.stringify({ type, challenge, origin, crossOrigin: false }));
async function device() {
  const kp = await subtle.generateKey({ name: 'ECDSA', namedCurve: 'P-256' }, true, ['sign', 'verify']);
  return { kp, spki: new Uint8Array(await subtle.exportKey('spki', kp.publicKey)), rawId: wc.getRandomValues(new Uint8Array(16)), count: 0 };
}
async function register(dev, challenge, opts = {}) {
  return { rawId: dev.rawId, clientDataJSON: clientData('webauthn.create', challenge, opts.origin), authenticatorData: await authData({ credId: dev.rawId, rp: opts.rp, flags: opts.flags }), publicKey: dev.spki, alg: ALGS.ES256 };
}
async function assertion(dev, challenge, opts = {}) {
  const cdj = clientData('webauthn.get', challenge, opts.origin), ad = await authData({ count: opts.count ?? ++dev.count, flags: opts.flags });
  const sig = new Uint8Array(await subtle.sign({ name: 'ECDSA', hash: 'SHA-256' }, dev.kp.privateKey, new Uint8Array([...ad, ...await sha(cdj)])));
  return { clientDataJSON: cdj, authenticatorData: ad, signature: rawToDer(sig) };
}

test('passkey registration checks the challenge, origin, relying party, flags and credential id', async () => {
  const dev = await device(), ok = await verifyRegistration({ ...await register(dev, 'ch1'), challenge: 'ch1', origin: ORIGIN, rpId: RP });
  assert.equal(ok.id, b64u(dev.rawId));
  const bad = async (reg, ch, why) => assert.rejects(verifyRegistration({ ...reg, challenge: ch, origin: ORIGIN, rpId: RP }), why);
  await bad(await register(dev, 'ch1'), 'other', /challenge/);
  await bad(await register(dev, 'ch1', { origin: 'https://evil.test' }), 'ch1', /origin/);
  await bad(await register(dev, 'ch1', { rp: 'evil.test' }), 'ch1', /relying party/);
  await bad(await register(dev, 'ch1', { flags: 0x01 }), 'ch1', /not verified/);
  await bad({ ...await register(dev, 'ch1'), rawId: new Uint8Array(16) }, 'ch1', /credential id/);
});

test('passkey sign-in checks the signature and that the counter moves forward', async () => {
  const dev = await device(), k = await verifyRegistration({ ...await register(dev, 'r'), challenge: 'r', origin: ORIGIN, rpId: RP });
  const stored = { public_key: k.publicKey, alg: k.alg, sign_count: 0 };
  const a = await assertion(dev, 'c1');
  assert.equal(await verifyAssertion({ ...a, stored, challenge: 'c1', origin: ORIGIN, rpId: RP }), 1);
  await assert.rejects(verifyAssertion({ ...a, stored: { ...stored, sign_count: 1 }, challenge: 'c1', origin: ORIGIN, rpId: RP }), /counter/);
  const other = await device(), forged = await assertion(other, 'c2');
  await assert.rejects(verifyAssertion({ ...forged, stored: { ...stored, sign_count: 1 }, challenge: 'c2', origin: ORIGIN, rpId: RP }), /bad signature/);
  await assert.rejects(verifyAssertion({ ...await assertion(dev, 'c3'), stored, challenge: 'c4', origin: ORIGIN, rpId: RP }), /challenge/);
  assert.equal(derToRaw(rawToDer(new Uint8Array(64).fill(1))).length, 64);
});

// ---- the flow, on the worker ----

const KEY = 'test-signing-key-0123456789';
const fake = { stripe: [], mail: [], paid: new Set(), invoices: {}, n: 0 };
const jsonRes = (d, s = 200) => new Response(JSON.stringify(d), { status: s, headers: { 'content-type': 'application/json' } });
async function outbound(req) {
  const u = new URL(req.url), body = req.method === 'GET' ? null : await req.text(), p = u.pathname;
  if (u.host === 'stripe.test') {
    fake.stripe.push({ method: req.method, path: p, body: body ? Object.fromEntries(new URLSearchParams(body)) : null, account: req.headers.get('stripe-account') });
    if (p === '/v1/checkout/sessions') { const id = `cs_${++fake.n}`; return jsonRes({ id, url: `https://checkout.test/${id}` }); }
    if (/\/expire$/.test(p)) return jsonRes({});
    if (p.startsWith('/v1/checkout/sessions/')) { const id = p.split('/').pop(); return jsonRes({ id, payment_status: fake.paid.has(id) ? 'paid' : 'unpaid', payment_intent: { id: `pi_${id}` } }); }
    if (p === '/v1/customers') return jsonRes({ id: 'cus_sp' });
    if (p === '/v1/invoices') { const id = `in_${++fake.n}`; fake.invoices[id] = 'draft'; return jsonRes({ id }); }
    if (p === '/v1/invoiceitems') return jsonRes({ id: 'ii_1' });
    if (/\/finalize$/.test(p)) { const id = p.split('/')[3]; fake.invoices[id] = 'open'; return jsonRes({ id, hosted_invoice_url: `https://invoice.test/${id}`, due_date: Math.floor(Date.now() / 1000) + 14 * 86400 }); }
    if (/\/void$/.test(p)) { if (fake.voidFails) return jsonRes({ error: { message: 'This invoice is already paid.' } }, 400); fake.invoices[p.split('/')[3]] = 'void'; return jsonRes({}); }
    if (p.startsWith('/v1/invoices/')) { const id = p.split('/').pop(); return jsonRes({ id, status: fake.invoices[id], payments: { data: fake.invoices[id] === 'paid' ? [{ status: 'paid', payment: { payment_intent: `pi_${id}` } }] : [] } }); }
    if (p === '/v1/refunds') return jsonRes({ id: 're_1' });
  }
  if (u.host === 'mail.test') {
    const ts = req.headers.get('x-orrery-timestamp'), sig = req.headers.get('x-orrery-signature');
    if (sig !== createHmac('sha256', 'wp-mail-secret').update(`${ts}.${body}`).digest('hex')) return jsonRes({}, 401);
    fake.mail.push(JSON.parse(body)); return jsonRes({ sent: true });
  }
  return new Response('unexpected outbound ' + req.url, { status: 599 });
}

let mf, db, TODAY;
const TZ = 'America/Denver';
const req = (path, { method = 'GET', cookie = '', form, body, origin = ORIGIN } = {}) => mf.dispatchFetch(ORIGIN + path, {
  method, redirect: 'manual',
  headers: { ...(cookie ? { cookie } : {}), ...(method === 'POST' ? { origin } : {}), ...(form ? { 'content-type': 'application/x-www-form-urlencoded' } : body ? { 'content-type': 'application/json' } : {}) },
  body: form ? new URLSearchParams(form).toString() : body ? JSON.stringify(body) : undefined
});
const cookieOf = (res) => (res.headers.get('set-cookie') || '').split(';')[0];
const row = (sql, ...b) => db.prepare(sql).bind(...b).first();
const cron = async () => (await mf.getWorker()).scheduled({ cron: '* * * * *', scheduledTime: new Date(Date.UTC(2026, 0, 1, 0, 2)) });
const linkFrom = (m) => /\/s\/nexus\/auth\?t=(\S+)/.exec(m.text)[1];

async function signIn(email) {
  fake.mail = [];
  await req('/s/nexus/signin', { method: 'POST', form: { email } });
  const t = decodeURIComponent(linkFrom(fake.mail.at(-1)));
  const res = await req('/s/nexus/auth', { method: 'POST', form: { t } });
  return { res, cookie: cookieOf(res), t };
}

before(async () => {
  mf = new Miniflare({
    modules: true, scriptPath: 'src/worker.js', modulesRoot: '.',
    modulesRules: [{ type: 'Text', include: ['**/*.client.js', '**/*.css'] }, { type: 'ESModule', include: ['**/*.js'] }, { type: 'Data', include: ['**/*.woff2'] }],
    compatibilityDate: '2026-09-01', d1Databases: ['DB'], outboundService: outbound,
    bindings: { SIGNING_KEY: KEY, STRIPE_SECRET_KEY: 'rk_test', STRIPE_API: 'http://stripe.test', WP_MAIL_URL: 'http://mail.test/wp-json/orrery/v1/mail', WP_MAIL_SECRET: 'wp-mail-secret', FEE_BPS: '100', BASE_URL: ORIGIN }
  });
  db = await mf.getD1Database('DB');
  for (const s of readFileSync('schema.sql', 'utf8').replace(/--.*$/gm, '').split(';').map((x) => x.trim()).filter(Boolean)) await db.prepare(s).run();
  TODAY = local(Math.floor(Date.now() / 1000), TZ).date;
  const sealed = await seal(KEY, 'wp-mail-secret');
  await db.batch([
    db.prepare("INSERT INTO businesses (id, slug, name, tz, stripe_account, stripe_ready, modules, sponsorships, sponsor_pitch, mail_url, mail_secret, created_at) VALUES ('bizN', 'nexus', 'NEXUS Daily Brief', ?, 'acct_nexus', 1, '{\"sponsorships\":true}', 1, 'A daily news brief read every morning.', 'http://mail.test/wp-json/orrery/v1/mail', ?, 0)").bind(TZ, sealed),
    db.prepare("INSERT INTO staff (id, business_id, name, email, role) VALUES ('stN', 'bizN', 'Robert', 'owner@nexus.test', 'owner')"),
    db.prepare("INSERT INTO businesses (id, slug, name, created_at) VALUES ('bizX', 'closed-shop', 'Closed', 0)")
  ]);
});
after(() => mf.dispose());

test('the landing page shows every placement, section and discount, with Powered by Orrery; closed programs 404', async () => {
  const page = await (await req('/s/nexus')).text();
  for (const t of Object.values(RATES.types)) assert.ok(page.includes(t.name), t.name);
  assert.match(page, /\$25\.00 <span class="small muted">per issue/);
  assert.match(page, /AI<\/span><span>\$20\.00/);
  assert.match(page, /30% off<\/strong> at 90\+ issues/);
  assert.match(page, /Powered by Orrery/);
  assert.match(page, /A daily news brief read every morning\./);
  assert.equal((await req('/s/closed-shop')).status, 404);
  assert.equal((await req('/s/nexus/portal')).headers.get('location'), '/s/nexus#start', 'the portal needs a session');
});

test('sign-in: a link that shows a button on GET, works once on POST, and refuses cross-site posts', async () => {
  const cross = await req('/s/nexus/signin', { method: 'POST', form: { email: 'a@b.test' }, origin: 'https://evil.test' });
  assert.equal(cross.status, 403);
  const { res, cookie, t } = await signIn('ads@sol-tek.test');
  assert.equal(res.headers.get('location'), '/s/nexus/portal');
  assert.match(res.headers.get('set-cookie'), /HttpOnly; Secure; SameSite=Lax/);
  assert.match(res.headers.get('set-cookie'), /Path=\/s\/nexus/);
  assert.match(await (await req(`/s/nexus/auth?t=${encodeURIComponent(t)}`)).text(), /Continue/, 'a GET (a mail scanner) only shows the button');
  assert.equal((await req('/s/nexus/auth', { method: 'POST', form: { t } })).status, 400, 'used once');
  assert.match(await (await req('/s/nexus/portal', { cookie })).text(), /Signed in as ads@sol-tek\.test/);
  assert.ok(await row("SELECT 1 FROM sponsors WHERE email = 'ads@sol-tek.test' AND business_id = 'bizN'"));
  const forged = await sign(KEY, { sp: 'nobody', biz: 'bizN' }, 60);
  assert.equal((await req('/s/nexus/portal', { cookie: `orrery_sp=${forged}` })).status, 303, 'a session for no sponsor is no session');
});

test('passkeys: add one while signed in, then sign in with it; a replayed challenge and another site are refused', async () => {
  const { cookie } = await signIn('pk@sol-tek.test');
  const sp = await row("SELECT id FROM sponsors WHERE email = 'pk@sol-tek.test'");
  const o = await (await req('/s/nexus/passkey/new', { method: 'POST', cookie })).json();
  assert.equal(o.rpId, 'orrery.test');
  assert.equal(o.user.id, b64u(enc.encode(sp.id)));
  const dev = await device(), reg = await register(dev, o.challenge);
  const save = await req('/s/nexus/passkey/save', { method: 'POST', cookie, body: { token: o.token, id: b64u(reg.rawId), clientDataJSON: b64u(reg.clientDataJSON), authenticatorData: b64u(reg.authenticatorData), publicKey: b64u(reg.publicKey), alg: reg.alg, label: 'Laptop' } });
  assert.equal(save.status, 200);
  assert.equal((await req('/s/nexus/passkey/save', { method: 'POST', cookie, body: { token: o.token, id: b64u(reg.rawId), clientDataJSON: b64u(reg.clientDataJSON), authenticatorData: b64u(reg.authenticatorData), publicKey: b64u(reg.publicKey), alg: reg.alg } })).status, 400, 'a challenge works once');

  const s = await (await req('/s/nexus/passkey/start', { method: 'POST' })).json();
  const a = await assertion(dev, s.challenge);
  const payload = { token: s.token, id: b64u(dev.rawId), clientDataJSON: b64u(a.clientDataJSON), authenticatorData: b64u(a.authenticatorData), signature: b64u(a.signature), userHandle: b64u(enc.encode(sp.id)) };
  const ok = await req('/s/nexus/passkey/finish', { method: 'POST', body: payload });
  assert.equal(ok.status, 200);
  assert.match(await (await req('/s/nexus/portal', { cookie: cookieOf(ok) })).text(), /Signed in as pk@sol-tek\.test/);
  assert.equal((await req('/s/nexus/passkey/finish', { method: 'POST', body: payload })).status, 400, 'a replayed assertion is refused');
  const s2 = await (await req('/s/nexus/passkey/start', { method: 'POST' })).json(), phish = await assertion(dev, s2.challenge, { origin: 'https://n3xus.test' });
  assert.equal((await req('/s/nexus/passkey/finish', { method: 'POST', body: { ...payload, token: s2.token, clientDataJSON: b64u(phish.clientDataJSON), authenticatorData: b64u(phish.authenticatorData), signature: b64u(phish.signature) } })).status, 400, 'a passkey used on another site is refused');
});

test('booking: dates are held, the same slot cannot be sold twice, Checkout carries the fee on the publisher account', async () => {
  const { cookie } = await signIn('buyer@sol-tek.test');
  const start = addDays(TODAY, 5), end = addDays(TODAY, 11);
  const form = { type: 'primary', company: 'Sol-Tek', title: 'Sol-Tek', body: 'Fractional CTO and AI leadership.', linkText: 'Book a call', url: 'https://sol-tek.us/', start, end, pay: 'card' };
  fake.stripe = [];
  const r = await req('/s/nexus/campaigns', { method: 'POST', cookie, form });
  assert.equal(r.headers.get('location'), 'https://checkout.test/cs_' + fake.n);
  const cs = fake.stripe.find((x) => x.path === '/v1/checkout/sessions');
  assert.equal(cs.account, 'acct_nexus');
  assert.equal(cs.body['line_items[0][price_data][unit_amount]'], '15750', '7 issues x $25 less 10%');
  assert.equal(cs.body['payment_intent_data[application_fee_amount]'], '158', '1% fee');
  const cmp = await row("SELECT * FROM campaigns WHERE sponsor_id = (SELECT id FROM sponsors WHERE email = 'buyer@sol-tek.test')");
  assert.equal(cmp.status, 'held');
  assert.equal((await row("SELECT COUNT(*) AS n FROM campaign_days WHERE campaign_id = ?", cmp.id)).n, 7);

  const other = await signIn('rival@other.test');
  const clash = await req('/s/nexus/campaigns', { method: 'POST', cookie: other.cookie, form: { ...form, start: addDays(TODAY, 10), end: addDays(TODAY, 12) } });
  assert.equal(clash.status, 400);
  assert.match(await clash.text(), new RegExp(`already sold for Primary: ${addDays(TODAY, 10)}, ${addDays(TODAY, 11)}`));
  assert.equal((await row("SELECT COUNT(*) AS n FROM campaigns WHERE sponsor_id = (SELECT id FROM sponsors WHERE email = 'rival@other.test')")).n, 0, 'nothing half-saved');
  const taken = await (await req(`/s/nexus/taken?slot=primary&from=${TODAY}&to=${addDays(TODAY, 30)}`)).json();
  assert.equal(taken.taken.length, 7);
  const footer = await req('/s/nexus/campaigns', { method: 'POST', cookie: other.cookie, form: { ...form, type: 'footer', title: 'Other', start: addDays(TODAY, 10), end: addDays(TODAY, 12) } });
  assert.match(footer.headers.get('location'), /checkout\.test/, 'another placement on the same days is fine');

  // Paid, back from Checkout: in review, owner told, Needs review item.
  fake.paid.add(cmp.checkout_session);
  fake.mail = [];
  assert.match(decodeURIComponent((await req(`/s/nexus/paid?c=${cmp.id}`, { cookie })).headers.get('location')), /Paid\. NEXUS Daily Brief will review/);
  assert.equal((await row('SELECT status FROM campaigns WHERE id = ?', cmp.id)).status, 'paid');
  assert.ok(fake.mail.some((m) => m.to[0] === 'owner@nexus.test' && /New sponsor campaign to review: Sol-Tek/.test(m.subject)));
  assert.ok(await row("SELECT 1 FROM reviews WHERE kind = 'sponsor' AND booking_id = ? AND resolved_at IS NULL", cmp.id));

  // Not in the feed until approved; wrong key is a 404.
  const key = createHmac('sha256', KEY).update('sponsor-feed:bizN').digest('hex').slice(0, 40);
  const feedFor = async (d, k = key) => req(`/v1/nexus/sponsors?key=${k}&date=${d}`);
  assert.equal((await feedFor(start, 'wrong')).status, 404);
  assert.equal((await (await feedFor(start)).json()).primary, null);

  // The owner approves on /app/sponsors.
  const staff = `orrery_s=${await sign(KEY, { staff: 'stN' }, 3600)}`;
  assert.match(await (await req('/app/sponsors', { cookie: staff })).text(), /Fractional CTO and AI leadership\./);
  await req('/app/sponsors/review', { method: 'POST', cookie: staff, form: { id: cmp.id, ok: '1' } });
  assert.equal((await row('SELECT status FROM campaigns WHERE id = ?', cmp.id)).status, 'approved');
  assert.ok(await row("SELECT 1 FROM reviews WHERE booking_id = ? AND resolved_at IS NOT NULL", cmp.id));
  const day = await (await feedFor(addDays(TODAY, 8))).json();
  assert.deepEqual(day.primary, { id: cmp.id, title: 'Sol-Tek', body: 'Fractional CTO and AI leadership.', linkText: 'Book a call', line: '', url: 'https://sol-tek.us/' });
  assert.equal((await (await feedFor(addDays(TODAY, 12))).json()).primary, null, 'after the last issue');
});

test('a rejected campaign is refunded in full and its dates are free again', async () => {
  const { cookie } = await signIn('reject@sol-tek.test');
  const start = addDays(TODAY, 40), end = addDays(TODAY, 40);
  await req('/s/nexus/campaigns', { method: 'POST', cookie, form: { type: 'section', category: 'ai', title: 'Acme', line: 'Acme does AI.', url: 'https://acme.test/', start, end } });
  const cmp = await row("SELECT * FROM campaigns WHERE sponsor_id = (SELECT id FROM sponsors WHERE email = 'reject@sol-tek.test')");
  assert.equal(cmp.price_cents, 2000);
  fake.paid.add(cmp.checkout_session);
  await req(`/s/nexus/paid?c=${cmp.id}`, { cookie });
  fake.stripe = []; fake.mail = [];
  const staff = `orrery_s=${await sign(KEY, { staff: 'stN' }, 3600)}`;
  await req('/app/sponsors/review', { method: 'POST', cookie: staff, form: { id: cmp.id, note: 'We do not run AI tools.' } });
  const after1 = await row('SELECT status, note FROM campaigns WHERE id = ?', cmp.id);
  assert.deepEqual({ ...after1 }, { status: 'rejected', note: 'We do not run AI tools.' });
  const refund = fake.stripe.find((x) => x.path === '/v1/refunds');
  assert.equal(refund.body.amount, '2000');
  assert.equal(refund.body.payment_intent, `pi_${cmp.checkout_session}`);
  assert.ok(fake.mail.some((m) => /wasn't approved/.test(m.subject) && /We do not run AI tools\./.test(m.text)));
  assert.equal((await (await req(`/s/nexus/taken?slot=section:ai&from=${start}&to=${end}`)).json()).taken.length, 0);
});

test('abandoned Checkout: dates come back at once on cancel, or after 30 minutes from the job', async () => {
  const { cookie } = await signIn('quitter@sol-tek.test');
  const form = { type: 'footer', title: 'Q', linkText: 'Go', url: 'https://q.test/', start: addDays(TODAY, 60), end: addDays(TODAY, 61) };
  await req('/s/nexus/campaigns', { method: 'POST', cookie, form });
  const c1 = await row("SELECT id FROM campaigns WHERE sponsor_id = (SELECT id FROM sponsors WHERE email = 'quitter@sol-tek.test') ORDER BY created_at DESC");
  assert.match(await (await req(`/s/nexus/portal?released=${c1.id}`, { cookie })).text(), /dates were released/);
  assert.equal((await row('SELECT status FROM campaigns WHERE id = ?', c1.id)).status, 'cancelled');
  await req('/s/nexus/campaigns', { method: 'POST', cookie, form });
  const c2 = await row("SELECT id FROM campaigns WHERE sponsor_id = (SELECT id FROM sponsors WHERE email = 'quitter@sol-tek.test') AND status = 'held'");
  await db.prepare('UPDATE campaigns SET created_at = created_at - 3600 WHERE id = ?').bind(c2.id).run();
  await cron();
  assert.equal((await row('SELECT status FROM campaigns WHERE id = ?', c2.id)).status, 'expired');
  assert.equal((await row('SELECT COUNT(*) AS n FROM campaign_days WHERE campaign_id = ?', c2.id)).n, 0);
});

test('invoices for large campaigns: made like order invoices, the link emailed by Orrery, dates held, paid by the hourly job, voided (then released) when overdue', async () => {
  const { cookie } = await signIn('big@corp.test');
  const form = { type: 'primary', title: 'BigCorp', linkText: 'See more', url: 'https://big.test/', start: addDays(TODAY, 100), end: addDays(TODAY, 189), pay: 'invoice' };
  fake.stripe = [];
  const r = await req('/s/nexus/campaigns', { method: 'POST', cookie, form });
  assert.match(decodeURIComponent(r.headers.get('location')), /Invoice sent to big@corp\.test/);
  const inv = fake.stripe.find((x) => x.path === '/v1/invoices');
  assert.equal(inv.body.collection_method, 'send_invoice');
  assert.equal(inv.body.application_fee_amount, '1575');
  assert.deepEqual([inv.body.days_until_due, inv.body.auto_advance, inv.account], ['14', 'false', 'acct_nexus']);
  assert.equal(fake.stripe.find((x) => x.path === '/v1/invoiceitems').body.amount, '157500');
  assert.ok(!fake.stripe.some((x) => /\/send$/.test(x.path)), 'Stripe does not email it; Orrery does');
  const cmp = await row("SELECT * FROM campaigns WHERE sponsor_id = (SELECT id FROM sponsors WHERE email = 'big@corp.test')");
  assert.equal(cmp.status, 'invoiced');
  assert.match(fake.mail.filter((m) => m.to[0] === 'big@corp.test').at(-1).text, new RegExp(`is \\$1,575\\.00, due [^.]+\\.\\nPay it here: https://invoice\\.test/${cmp.invoice_id}`));
  fake.invoices[cmp.invoice_id] = 'paid';
  await cron();
  assert.equal((await row('SELECT status FROM campaigns WHERE id = ?', cmp.id)).status, 'invoiced', 'checked at most hourly');
  await db.prepare('UPDATE campaigns SET invoice_checked = 0 WHERE id = ?').bind(cmp.id).run();
  await cron();
  const paid = await row('SELECT status, payment_intent FROM campaigns WHERE id = ?', cmp.id);
  assert.deepEqual({ ...paid }, { status: 'paid', payment_intent: `pi_${cmp.invoice_id}` });

  // A second one goes unpaid past its due date.
  await req('/s/nexus/campaigns', { method: 'POST', cookie, form: { ...form, type: 'footer', start: addDays(TODAY, 100), end: addDays(TODAY, 279) } }); // 180 issues: $1,260
  const late = await row("SELECT * FROM campaigns WHERE sponsor_id = (SELECT id FROM sponsors WHERE email = 'big@corp.test') AND status = 'invoiced'");
  const days = async () => (await row('SELECT COUNT(*) AS n FROM campaign_days WHERE campaign_id = ?', late.id)).n;
  assert.equal(await days(), 180);
  // Overdue, but the void fails (paid a moment ago, say): the dates stay held until a void succeeds.
  fake.voidFails = true;
  await db.prepare('UPDATE campaigns SET due_at = 1, invoice_checked = 0 WHERE id = ?').bind(late.id).run();
  await cron();
  assert.deepEqual([(await row('SELECT status FROM campaigns WHERE id = ?', late.id)).status, await days()], ['invoiced', 180], 'not released while the invoice is still open');
  fake.voidFails = false;
  await db.prepare('UPDATE campaigns SET invoice_checked = 0 WHERE id = ?').bind(late.id).run();
  await cron();
  assert.equal((await row('SELECT status FROM campaigns WHERE id = ?', late.id)).status, 'expired');
  assert.equal(fake.invoices[late.invoice_id], 'void');
  assert.equal(await days(), 0, 'released only after the void succeeded');
});
