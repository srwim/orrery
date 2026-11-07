import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { DatabaseSync } from 'node:sqlite';
import { ASSUMPTIONS, MIN_BUSINESSES, estimate, orreryCounts, releaseCounts, impact, impactPage } from '../src/impact.js';

/** The real schema in an in-memory SQLite, behind the slice of the D1 API that impact.js uses. */
function d1() {
  const db = new DatabaseSync(':memory:');
  db.exec(readFileSync(new URL('../schema.sql', import.meta.url), 'utf8'));
  db.exec('PRAGMA foreign_keys = OFF'); // fixtures skip staff/services/customers; these tests are about the aggregates
  return {
    raw: db,
    prepare: (sql) => ({ first: async () => db.prepare(sql).get(), bind: (...a) => ({ first: async () => db.prepare(sql).get(...a) }) })
  };
}

let seq = 0;
function biz(db, { demo = 0, currency = 'usd' } = {}) {
  const id = `biz${++seq}`;
  db.raw.prepare('INSERT INTO businesses (id, slug, name, demo, currency, created_at) VALUES (?, ?, ?, ?, ?, 0)').run(id, id, id, demo, currency);
  return id;
}
function booking(db, business, status, { notified = 0, price = 5000, paid = [] } = {}) {
  const id = `bk${++seq}`;
  db.raw.prepare(`INSERT INTO bookings (id, business_id, staff_id, service_id, customer_id, start_ts, end_ts, status, manage_token,
    price_cents, now_cents, balance_cents, rules, notified, created_at) VALUES (?, ?, 's', 'v', 'c', 0, 0, ?, ?, ?, 0, 0, '{}', ?, 0)`)
    .run(id, business, status, id, price, notified);
  for (const [kind, cents, st] of paid) {
    db.raw.prepare('INSERT INTO payments (id, booking_id, kind, amount_cents, status, created_at) VALUES (?, ?, ?, ?, ?, 0)').run(`p${++seq}`, id, kind, cents, st);
  }
}

const gh = (releases) => async (url) => {
  assert.match(url, /^https:\/\/api\.github\.com\/repos\/srwim\//);
  return new Response(JSON.stringify(releases));
};
const asset = (name, download_count) => ({ name, download_count });

test('the formula, worked by hand', () => {
  const counts = {
    orrery: { businesses: 3, handled: 100, reminded: 80, reminded_kept: 72, no_shows: 8, avg_price_cents: 5000, kept_cents: 12345 },
    arok_monitor: { downloads: 120, updates: 20, latest_updates: 15 }
  };
  const { orrery: o, arok_monitor: m } = estimate(counts);
  // 100 bookings × 106 s = 2.94 h; × $18.27 = $53.80
  assert.deepEqual(o.staff_hours_saved, { low: 1.7, expected: 2.9, high: 6.4 });
  assert.equal(o.staff_cost_saved_usd.expected, 53.8);
  // 80 reminded × 0.9 kept × (1 - 1/1.14) = 8.84 visits; × $50 = $442.11
  assert.equal(o.no_shows_prevented.expected, 8.8);
  assert.equal(o.revenue_recovered_usd.expected, 442.1);
  assert.ok(o.no_shows_prevented.low < o.no_shows_prevented.expected && o.no_shows_prevented.expected < o.no_shows_prevented.high);
  assert.equal(o.revenue_protected_usd, 123.45, 'measured, passed through');
  // installs = 120 - 20 updates; in use = 100 × 0.2 / 0.35 / 0.5, floored at 15
  assert.equal(m.installs, 100);
  assert.deepEqual(m.active_installs, { low: 20, expected: 35, high: 50 });
  assert.equal(m.hours_saved_per_month.expected, 8.8); // 35 × 1 × 15 min
  assert.equal(m.cost_saved_per_month_usd.expected, 264.6); // 8.75 h × $30.24
});

test('installs that took the latest update are a floor on installs in use', () => {
  const { arok_monitor: m } = estimate({ arok_monitor: { downloads: 140, updates: 40, latest_updates: 30 } });
  assert.deepEqual(m.active_installs, { low: 30, expected: 35, high: 50 });
});

test('withheld or missing sources produce no estimate, never a guess', () => {
  assert.deepEqual(estimate({ orrery: { businesses: 1, withheld: true } }), {});
  assert.deepEqual(estimate({}), {});
  const zero = estimate({ orrery: { businesses: 3, handled: 0, reminded: 0, reminded_kept: 0, avg_price_cents: 0, kept_cents: 0 } }).orrery;
  assert.equal(zero.no_shows_prevented.expected, 0, 'no reminded bookings, no division by zero');
});

test('every assumption has a range in order and a stated source', () => {
  for (const [k, a] of Object.entries(ASSUMPTIONS)) {
    assert.ok(a.low <= a.expected && a.expected <= a.high, k);
    assert.ok(a.unit && a.source, k);
  }
});

test('Orrery counts: real businesses only, reminded attendance, money kept net of refunds', async () => {
  const db = d1();
  const a = biz(db), b = biz(db), demo = biz(db, { demo: 1 }), eur = biz(db, { currency: 'eur' });
  booking(db, a, 'completed', { notified: 1, price: 4000 });
  booking(db, a, 'completed', { notified: 3, price: 6000 });
  booking(db, a, 'no_show', { notified: 1, paid: [['now', 2000, 'paid']] });
  booking(db, b, 'cancelled', { paid: [['now', 3000, 'paid'], ['refund', 3000, 'refunded']] });
  booking(db, b, 'cancelled', { paid: [['now', 1500, 'paid']] }); // late cancel, deposit kept
  booking(db, b, 'confirmed'); // upcoming: not handled yet
  booking(db, b, 'completed', { paid: [['now', 9999, 'paid']] }); // attended: not "kept"
  booking(db, demo, 'completed', { notified: 1, paid: [['now', 7777, 'paid']] });
  booking(db, eur, 'no_show', { paid: [['now', 5555, 'paid']] });
  const c = await orreryCounts(db);
  assert.deepEqual({ ...c }, { businesses: 2, handled: 6, reminded: 3, reminded_kept: 2, no_shows: 1, avg_price_cents: 5000, kept_cents: 3500 });
});

test('GitHub counters: installers vs update sidecars, drafts and prereleases ignored', async () => {
  const r = await releaseCounts(gh([
    { draft: true, prerelease: false, assets: [asset('AROK-Setup-9.exe', 999)] },
    { draft: false, prerelease: false, assets: [asset('AROK-Setup-2.exe', 50), asset('AROK-Setup-2.exe.sha256', 12)] },
    { draft: false, prerelease: true, assets: [asset('AROK-Setup-2b.exe', 999)] },
    { draft: false, prerelease: false, assets: [asset('AROK-Setup-1.exe', 70), asset('AROK-Setup-1.exe.sha256', 8)] }
  ]), 'srwim/AROK-monitor');
  assert.deepEqual(r, { releases: 2, downloads: 120, updates: 20, latest_updates: 12 });
  await assert.rejects(releaseCounts(async () => new Response('rate limited', { status: 403 }), 'srwim/x'), /HTTP 403/);
});

test('impact: business figures withheld below the threshold, unreachable sources reported', async () => {
  const db = d1();
  for (let i = 0; i < MIN_BUSINESSES - 1; i++) booking(db, biz(db), 'completed');
  const down = async () => new Response('', { status: 503 });
  const d = await impact({ DB: db }, down);
  assert.equal(d.counts.orrery.withheld, true);
  assert.equal(d.counts.orrery.handled, undefined, 'no business-derived number leaks');
  assert.equal(d.estimates.orrery, undefined);
  assert.equal(d.errors.length, 2);
  booking(db, biz(db), 'completed');
  const ok = await impact({ DB: db }, gh([{ draft: false, prerelease: false, assets: [asset('a.exe', 10)] }]));
  assert.equal(ok.counts.orrery.handled, MIN_BUSINESSES);
  assert.ok(ok.estimates.orrery && ok.estimates.arok_monitor);
  assert.deepEqual(ok.errors, []);
});

test('impact page shows figures, ranges, sources and nothing unescaped', async () => {
  const db = d1();
  for (let i = 0; i < MIN_BUSINESSES; i++) booking(db, biz(db), 'completed', { notified: 1 });
  const d = await impact({ DB: db }, gh([{ draft: false, prerelease: false, assets: [asset('a.exe', 200), asset('a.exe.sha256', 40)] }]));
  const page = impactPage(d);
  assert.match(page, /What our tools saved/);
  assert.match(page, /Bookings handled without a phone call<\/dt><dd>3</);
  assert.match(page, /Installs<\/dt><dd>160</);
  assert.match(page, /In use \(estimated\)<\/dt><dd>56 <span class="muted">\(40 to 80\)/, 'ranges are shown');
  assert.match(page, /pubmed\.ncbi\.nlm\.nih\.gov\/24310741/);
  const withheld = impactPage(await impact({ DB: d1() }, async () => new Response('', { status: 500 })));
  assert.match(withheld, /Figures appear once 3 businesses/);
  assert.doesNotMatch(page + withheld, /<script/);
});
