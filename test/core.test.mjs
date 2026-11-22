import test from 'node:test';
import assert from 'node:assert/strict';
import { zonedTs, local, fmtWhen, offsetMin, addDays } from '../src/time.js';
import { slots, plan, cancelOutcome, units, fee } from '../src/core.js';

const TZ = 'America/Denver';

test('wall time to instant, both sides of DST', () => {
  // 4 March 2027 10:30 MST (UTC-7) = 17:30Z
  assert.equal(zonedTs('2027-03-04', 630, TZ), Date.UTC(2027, 2, 4, 17, 30) / 1000);
  // 20 March 2027 10:30 MDT (UTC-6) = 16:30Z (DST starts 14 March 2027)
  assert.equal(zonedTs('2027-03-20', 630, TZ), Date.UTC(2027, 2, 20, 16, 30) / 1000);
  assert.equal(offsetMin(Date.UTC(2027, 6, 1) / 1000, TZ), -360);
  assert.equal(fmtWhen(zonedTs('2027-03-04', 630, TZ), TZ), 'Thu 4 March, 10:30 am');
  assert.equal(local(zonedTs('2027-03-04', 0, TZ), TZ).date, '2027-03-04');
  assert.equal(addDays('2027-02-28', 1), '2027-03-01');
});

const base = {
  date: '2027-03-04', tz: TZ, hours: { 4: [540, 720] }, // Thursday 9:00 to 12:00
  service: { minutes: 60, buffer_before: 0, buffer_after: 15 }, staff: ['a', 'b'],
  now: zonedTs('2027-03-01', 0, TZ), leadMinutes: 120, windowDays: 60, step: 30
};

test('slots fit inside hours, step and buffers', () => {
  const s = slots({ ...base, taken: new Set() });
  assert.deepEqual(s.map((x) => x.start), [540, 570, 600, 630, 660].map((m) => zonedTs('2027-03-04', m, TZ)));
  assert.deepEqual(s[0].staff, ['a', 'b']);
});

test('taken units remove a staff member; buffers count', () => {
  const t = zonedTs('2027-03-04', 600, TZ); // a is booked 10:00 to 10:05
  const taken = new Set(units(t, t + 300).map((u) => `a:${u}`));
  const s = slots({ ...base, taken });
  const at = (m) => s.find((x) => x.start === zonedTs('2027-03-04', m, TZ));
  assert.deepEqual(at(540).staff, ['b']); // 9:00 to 10:00 plus 15 min buffer reaches 10:15
  assert.deepEqual(at(630).staff, ['a', 'b']);
});

test('google busy blocks a staff member; closed days and lead time', () => {
  const b = zonedTs('2027-03-04', 540, TZ);
  const s = slots({ ...base, taken: new Set(), busy: { b: [[b, b + 3600]] } });
  assert.deepEqual(s[0].staff, ['a']);
  assert.equal(slots({ ...base, date: '2027-03-05', taken: new Set() }).length, 0);
  assert.equal(slots({ ...base, now: zonedTs('2027-03-04', 480, TZ), taken: new Set() })[0].start, zonedTs('2027-03-04', 600, TZ));
});

test('open time from Google: only inside windows, hours ignored, busy still blocks, empty list means none', () => {
  const t = (m) => zonedTs('2027-03-04', m, TZ);
  const open = { b: [[t(780), t(900)]] }; // b set 1:00 to 3:00 pm as open, outside business hours
  const s = slots({ ...base, taken: new Set(), open });
  const who = (m) => s.find((x) => x.start === t(m))?.staff;
  assert.deepEqual(who(540), ['a']); // a still follows business hours; b isn't open in the morning
  assert.deepEqual([780, 810, 840].map(who), [['b'], ['b'], ['b']]);
  assert.equal(who(870), undefined); // 2:30 to 3:30 runs past the window
  const busy = slots({ ...base, taken: new Set(), open, busy: { b: [[t(810), t(840)]] } });
  assert.deepEqual(busy.filter((x) => x.start >= t(780)).map((x) => x.start), [t(840)]); // main calendar busy blocks inside open time
  assert.ok(slots({ ...base, taken: new Set(), open: { b: [] } }).every((x) => x.staff.join() === 'a'));
  assert.equal(slots({ ...base, taken: new Set(), open: { a: [], b: [] } }).length, 0);
  assert.equal(slots({ ...base, hours: {}, staff: ['b'], taken: new Set(), open: { b: [[t(785), t(845)]] } })[0].start, t(785)); // odd start, no hours set at all
});

test('plan splits due now and balance, credit first', () => {
  assert.deepEqual(plan({ priceCents: 15500, pct: 50 }), { dueCents: 7750, creditUsed: 0, nowCents: 7750, balanceCents: 7750 });
  assert.deepEqual(plan({ priceCents: 15500, pct: 50, credit: 2000 }), { dueCents: 7750, creditUsed: 2000, nowCents: 5750, balanceCents: 7750 });
  assert.equal(plan({ priceCents: 10000, pct: 0 }).nowCents, 0);
  assert.equal(fee(7750, 100), 78);
});

test('cancellation follows the rules snapshot', () => {
  const start = 1_000_000, early = start - 2 * 86400, late = start - 3600;
  const r = (rule) => ({ refund_rule: rule, cutoff_hours: 24 });
  assert.deepEqual(cancelOutcome({ rules: r('refund'), start, now: early, nowPaid: 5000, creditUsed: 0 }), { refund: 5000, credit: 0, restoreCredit: 0, late: false });
  assert.deepEqual(cancelOutcome({ rules: r('credit'), start, now: early, nowPaid: 5000, creditUsed: 1000 }), { refund: 0, credit: 5000, restoreCredit: 1000, late: false });
  assert.equal(cancelOutcome({ rules: r('keep'), start, now: early, nowPaid: 5000, creditUsed: 0 }).refund, 0);
  assert.equal(cancelOutcome({ rules: r('refund'), start, now: late, nowPaid: 5000, creditUsed: 0 }).late, true);
});

import { createHmac } from 'node:crypto';
import { invite } from '../src/ics.js';
import { e164, validSignature } from '../src/twilio.js';

test('calendar invite: escaped text, folded lines, CANCEL marks it cancelled', () => {
  const args = { uid: 'bk_1@orrery.arok.ai', seq: 2, start: 1803000000, end: 1803003600, summary: 'Strategy call with Northlight, LLC', location: 'Phone call',
    description: 'Ava will call you at (801) 555-0199 from (801) 555-0100; to reach her during your session call that number.\nChange or cancel: https://orrery.arok.ai/m/mt_x',
    organizer: { name: 'Northlight', email: 'bookings@arok.ai' }, attendee: { name: 'Pat Lee', email: 'pat@example.com' } };
  const req = invite({ ...args, method: 'REQUEST' });
  assert.match(req, /^BEGIN:VCALENDAR\r\n/);
  assert.match(req, /METHOD:REQUEST\r\n/);
  assert.match(req, /SUMMARY:Strategy call with Northlight\\, LLC\r\n/);
  assert.match(req, /SEQUENCE:2\r\n/);
  assert.ok(req.split('\r\n').every((l) => new TextEncoder().encode(l).length <= 75), 'every line folded to 75 octets');
  assert.ok(req.replace(/\r\n /g, '').includes('DESCRIPTION:Ava will call you at (801) 555-0199 from (801) 555-0100\\; to reach her'), 'unfolds to the escaped description');
  const cancel = invite({ ...args, method: 'CANCEL' });
  assert.match(cancel, /METHOD:CANCEL\r\n/);
  assert.match(cancel, /STATUS:CANCELLED\r\n/);
});

test('phone numbers to E.164', () => {
  assert.equal(e164('(801) 555-0199'), '+18015550199');
  assert.equal(e164('1 801 555 0199'), '+18015550199');
  assert.equal(e164('+44 20 7946 0958'), '+442079460958');
  assert.equal(e164('555-0199'), null);
  assert.equal(e164(''), null);
});

test('Twilio request signature matches an independent HMAC-SHA1', async () => {
  const url = 'https://orrery.arok.ai/voice/bk_1/connect?t=abc.def', params = { Digits: '1', CallSid: 'CA123', From: '+18015550100' }, token = 'secret-token';
  const sig = createHmac('sha1', token).update(url + Object.keys(params).sort().map((k) => k + params[k]).join('')).digest('base64');
  assert.equal(await validSignature(token, url, params, sig), true);
  assert.equal(await validSignature(token, url, { ...params, Digits: '2' }, sig), false);
  assert.equal(await validSignature(token, url, params, null), false);
});

import { limited } from '../src/util.js';
test('rate limit helper: keyed by scope and visitor IP, off without a binding', async () => {
  const seen = [];
  const binding = { limit: async ({ key }) => { seen.push(key); return { success: seen.length < 3 }; } };
  const req = new Request('https://x.test', { headers: { 'cf-connecting-ip': '203.0.113.9' } });
  assert.equal(await limited(binding, req, 'hold'), false);
  assert.equal(await limited(binding, req, 'hold'), false);
  assert.equal(await limited(binding, req, 'hold'), true);
  assert.deepEqual(seen, ['hold:203.0.113.9', 'hold:203.0.113.9', 'hold:203.0.113.9']);
  assert.equal(await limited(undefined, req, 'hold'), false);
});

// ---- Resources, capacity, nights, pricing, plain lines ----
import { nights } from '../src/core.js';
import { serviceOpts, price, parseFields, formatFields, parseStarts, formatStarts, parsePeak, formatPeak, parseSessions, formatSessions, parseZones, formatZones, parseHours, formatHours, zipOf } from '../src/opts.js';
import { PRESETS } from '../src/presets.js';

test('capacity: a fleet takes as many parties as it has seats; fixed start times; arrival windows and the drive back block time', () => {
  const t = (m) => zonedTs('2027-03-04', m, TZ), unit = (m) => Math.floor(t(m) / 300);
  const taken = new Map(); for (let m = 540; m < 660; m += 5) taken.set(`k:${unit(m)}`, 4); // four of six kayaks out 9 to 11
  const kay = { ...base, staff: ['k'], cap: { k: 6 }, taken };
  assert.ok(slots({ ...kay, need: 2 }).some((x) => x.start === t(540)));
  assert.ok(!slots({ ...kay, need: 3 }).some((x) => x.start === t(540)));
  assert.ok(slots({ ...kay, need: 3 }).some((x) => x.start === t(660)));
  assert.deepEqual(slots({ ...base, taken: new Set(), fixed: [600, 1080] }).map((x) => x.start), [t(600), t(1080)]); // set times ignore hours
  // A 60-minute job in a 2-hour arrival window needs the whole 3 hours inside 9 to 12.
  assert.deepEqual(slots({ ...base, taken: new Set(), window: 120 }).map((x) => x.start), [t(540)]);
  const busyAfter = { b: [[t(690), t(720)]], a: [[t(690), t(720)]] }; // something at 11:30
  assert.ok(slots({ ...base, taken: new Set(), busy: busyAfter, ret: 30 }).every((x) => x.start + (60 + 30 + 15) * 60 <= t(690))); // the drive back counts
});

test('nights: one cabin per range, kennel blocks by places, cleaning time between stays', () => {
  const dates = ['2027-03-04', '2027-03-05', '2027-03-06'], at = (d, m) => zonedTs(d, m, TZ);
  const spans = { A: [[at('2027-03-05', 960), at('2027-03-06', 660)]] };
  const r = nights({ dates, tz: TZ, checkin: 960, checkout: 660, staff: ['A', 'B'], spans });
  assert.deepEqual(r.map((d) => d.free), [['A', 'B'], ['B'], ['A', 'B']]);
  const tight = nights({ dates: ['2027-03-04'], tz: TZ, checkin: 960, checkout: 660, staff: ['A'], spans: { A: [[at('2027-03-05', 780), at('2027-03-06', 660)]] }, turnover: 180 });
  assert.deepEqual(tight[0].free, []); // checkout 11 am plus 3 hours cleaning runs into a 1 pm check-in
  const kennel = { K: [[at('2027-03-04', 900), at('2027-03-06', 660), 8]] };
  assert.deepEqual(nights({ dates: ['2027-03-04'], tz: TZ, checkin: 900, checkout: 660, staff: ['K'], spans: kennel, cap: { K: 10 }, need: 2 })[0].free, ['K']);
  assert.deepEqual(nights({ dates: ['2027-03-04'], tz: TZ, checkin: 900, checkout: 660, staff: ['K'], spans: kennel, cap: { K: 10 }, need: 3 })[0].free, []);
});

test('price: length, peak, per person, answers, distance and zones, nights', () => {
  const court = { name: 'Court time', minutes: 60, price_cents: 3000 };
  const co = serviceOpts({ flexMax: 180, flexStep: 30, extraCents: 1500, partyMax: 4, peak: [{ days: [4], from: 1020, to: 1320, cents: 4000 }] });
  assert.equal(price(court, co, { len: 120 }).total, 6000);
  assert.equal(price(court, co, { len: 120, start: 1, weekday: 4, minute: 1080 }).total, 7000); // peak base, extra steps unchanged
  assert.equal(price(court, co, { len: 60, start: 1, weekday: 4, minute: 600 }).total, 3000);
  const tour = serviceOpts({ partyMax: 8, perPerson: true });
  assert.equal(price({ name: 'Tour', minutes: 120, price_cents: 3500 }, tour, { qty: 3 }).total, 10500);
  const van = { name: 'Local delivery', minutes: 30, price_cents: 3500 };
  const vo = serviceOpts({ place: 'route', mileCents: 175, fields: parseFields('Weight | number | lb | max 300 | quote over 150 | $0.25 per lb over 50\nWhat it is | choice | Parcels, Furniture +$60 +30 min, Piano (quote), Hazardous materials (no)\nStairs | check | +$25 +15 min\nNotes | text | optional') });
  const p = price(van, vo, { answers: { weight: 90, what_it_is: 'Furniture', stairs: true }, trip: { miles: 12.4 } });
  assert.deepEqual(p.lines.map((l) => l.cents), [3500, 1000, 6000, 2500, 2170]);
  assert.equal(p.extraMinutes, 45);
  assert.equal(p.error, null);
  assert.equal(price(van, vo, { answers: { weight: 200, what_it_is: 'Parcels' }, trip: { miles: 1 } }).quote, true);
  assert.match(price(van, vo, { answers: { weight: 400, what_it_is: 'Parcels' } }).error, /up to 300 lb/);
  assert.match(price(van, vo, { answers: { weight: 10, what_it_is: 'Hazardous materials' } }).error, /not something we can take/);
  assert.equal(price(van, vo, { answers: { weight: 10, what_it_is: 'Piano' } }).quote, true);
  assert.match(price(van, vo, { answers: { what_it_is: 'Parcels' } }).incomplete, /Add weight/);
  const visit = serviceOpts({ place: 'client', freeMiles: 10, mileCents: 150 });
  assert.equal(price({ name: 'Detail', minutes: 180, price_cents: 22000 }, visit, { trip: { miles: 16 } }).total, 22900);
  assert.equal(price({ name: 'Clean', minutes: 180, price_cents: 14000 }, serviceOpts({ place: 'client' }), { trip: { zoneCents: 1500, zoneLabel: 'Travel, nearby' } }).total, 15500);
  assert.equal(price({ name: 'Stay', minutes: 60, price_cents: 18000 }, serviceOpts({ unit: 'night' }), { nights: 3 }).total, 54000);
  assert.equal(price({ name: 'Boarding', minutes: 60, price_cents: 5500 }, serviceOpts({ unit: 'night', perPerson: true, partyMax: 3 }), { nights: 2, qty: 2 }).total, 22000);
});

test('plain lines for Setup read back the way they were written, and say what is wrong', () => {
  const fields = 'Weight | number | lb | max 300 | quote over 150 | $0.25 per lb over 50\nWhat it is | choice | Parcels, Furniture +$60 +30 min, Piano (quote), Hazardous (no)\nStairs | check | +$25 +15 min\nGate code | text | optional';
  assert.equal(formatFields(parseFields(fields)), fields);
  assert.equal(formatStarts(parseStarts('Mon, Wed 6 pm, 7:30 pm\nSat 10 am')), 'Mon 6:00 pm, 7:30 pm\nWed 6:00 pm, 7:30 pm\nSat 10:00 am');
  assert.deepEqual(parseStarts('Mon-Fri 7:30 am'), { 1: [450], 2: [450], 3: [450], 4: [450], 5: [450] });
  assert.equal(formatPeak(parsePeak('Mon-Fri 5 pm to 10 pm $40')), 'Mon, Tue, Wed, Thu, Fri 5:00 pm to 10:00 pm $40');
  assert.deepEqual(parsePeak('Sat-Sun 8 am to 8 pm $40')[0].days, [0, 6]);
  assert.equal(formatSessions(parseSessions('2027-06-14, 5 days, 9 am to 3 pm, Week 1')), '2027-06-14, 5 days, 9:00 am to 3:00 pm, Week 1');
  assert.equal(formatZones(parseZones('84101 84102: $0\n84106: $15 Travel, nearby')), '84101 84102: $0\n84106: $15 Travel, nearby');
  assert.deepEqual(parseHours('Mon-Fri 9 am to 5 pm\nSat 10 am to 2 pm'), { 1: [540, 1020], 2: [540, 1020], 3: [540, 1020], 4: [540, 1020], 5: [540, 1020], 6: [600, 840] });
  assert.equal(formatHours({ 6: [600, 840] }), 'Sat 10:00 am to 2:00 pm');
  assert.equal(zipOf('12 Elm St, Salt Lake City, UT 84102'), '84102');
  assert.throws(() => parseFields('Weight | numbr'), /Questions/);
  assert.throws(() => parseFields('Size | choice'), /list the choices/);
  assert.throws(() => parsePeak('weekdays evenings $40'), /Peak prices/);
  assert.throws(() => parseHours('Mon 5 pm to 9 am'), /Hours/);
});

test('every preset is well formed: money rules, examples that book something, questions that parse', () => {
  for (const [key, p] of Object.entries(PRESETS)) {
    assert.ok(p.label && [0, 25, 30, 50, 100].includes(p.pct) && ['keep', 'refund', 'credit'].includes(p.refund_rule), key);
    const names = (p.resources || []).map((r) => r.name);
    for (const s of p.services) {
      for (const r of s.res || []) assert.ok(names.includes(r), `${key}: ${s.name} books ${r}`);
      const o = serviceOpts(s.opts);
      assert.ok(s.minutes > 0 && s.price >= 0, `${key}: ${s.name}`);
      if (o.unit === 'session') assert.ok(p.sessions, `${key}: sessions`);
    }
  }
  const camp = PRESETS.camps.sessions('2026-10-30');
  assert.equal(camp[0].start, '2027-06-07'); // first Monday in June next year
  assert.equal(camp.length, 4);
});

test('fixed fees on every booking, written as plain lines', async () => {
  const { parseFees, formatFees } = await import('../src/opts.js');
  assert.equal(formatFees(parseFees('Cleaning fee $90\nBooking fee $4.50')), 'Cleaning fee $90\nBooking fee $4.50');
  const o = serviceOpts({ unit: 'night', fees: parseFees('Cleaning fee $90') });
  assert.equal(price({ name: 'Stay', minutes: 60, price_cents: 15000 }, o, { nights: 3 }).total, 54000);
  assert.throws(() => parseFees('Cleaning'), /Fees/);
});

test('a bridged phone service without a Twilio number falls back to staff calling the client', async () => {
  const { meetOf, MODE_SQL } = await import('../src/opts.js');
  const svc = { o: { meet: 'bridge' } };
  assert.equal(meetOf({ twilio_from: null }, svc), 'own');
  assert.equal(meetOf({ twilio_from: '+18015550100' }, svc), 'bridge');
  assert.equal(meetOf({ call_mode: 'bridge', twilio_from: null }, {}), 'own');
  const { DatabaseSync } = await import('node:sqlite');
  const db = new DatabaseSync(':memory:');
  const mode = (meet, call, from) => db.prepare(`SELECT ${MODE_SQL} FROM (SELECT ? AS opts) s, (SELECT ? AS call_mode, ? AS twilio_from, 0 AS video) z`).get(JSON.stringify(meet ? { meet } : {}), call, from).call_mode;
  assert.equal(mode('bridge', 'off', null), 'own');
  assert.equal(mode('bridge', 'off', '+18015550100'), 'bridge');
  assert.equal(mode('', 'bridge', null), 'own');
  assert.equal(mode('', 'bridge', '+18015550100'), 'bridge');
  assert.equal(mode('own', 'off', null), 'own');
});

test('questions for forms and price lists: sections, ticked lists with member prices, percent extras for some plans, must-tick boxes', () => {
  const plans = { Laboratory: 'pl_lab', Corporate: 'pl_corp' };
  const text = 'Company name\n## Tests\nTests | multi | ISO 22196 +$278 member $195, JIS Z2801 +$278 member $195\nWashes | number | wash | $2.02 per wash member $1.45 | optional\nPriority | choice | Normal, Priority +30% | for Corporate | optional | note Front of the queue\n## Samples\nSamples | long\nDouble-checked | check | required';
  const f = parseFields(text, plans);
  assert.equal(formatFields(f, plans), text.replace('Company name', 'Company name | text'), 'reads back the way it was written');
  assert.deepEqual(f.map((x) => [x.type, x.section, x.required]), [['text', '', true], ['multi', 'Tests', true], ['number', '', false], ['choice', '', false], ['long', 'Samples', true], ['check', '', false]]);
  assert.deepEqual([f[3].plans, f[3].options[1].pct, f[1].options[0].memberCents, f[2].memberPerUnitCents, f[5].mustTick], [['pl_corp'], 30, 19500, 145, true]);
  assert.throws(() => parseFields('Priority | choice | Normal | for Gold', plans), /no membership called "Gold"/);
  // Long questions that start the same way keep their own answers.
  const o = serviceOpts({ fields: [{ label: 'I calculated the percent reduction from the start' }, { label: 'I calculated the percent reduction again, by hand' }] });
  assert.equal(new Set(o.fields.map((x) => x.id)).size, 2);
  // Price: ticked items are the price (no $0 base line); member prices with a plan; percent extras wait for member pricing; plan-only questions are skipped for others.
  const svc = { name: 'Request', minutes: 60, price_cents: 0 }, so = serviceOpts({ unit: 'order', fields: f });
  const answers = { company_name: 'Acme', tests: ['ISO 22196', 'JIS Z2801'], washes: 10, priority: 'Priority', samples: '#1', double_checked: true };
  const list = price(svc, so, { answers });
  assert.deepEqual([list.lines.map((l) => l.cents), list.total, list.surcharges, list.incomplete], [[27800, 27800, 2020], 57620, [], null], 'Priority is not asked of non-members');
  const corp = price(svc, so, { answers, plan: 'pl_corp' });
  assert.deepEqual([corp.total, corp.surcharges], [19500 * 2 + 1450, [{ label: 'Priority: Priority, +30%', pct: 30 }]]);
  assert.match(price(svc, so, { answers: { ...answers, double_checked: false } }).incomplete, /Tick "Double-checked"/);
  assert.match(price(svc, so, { answers: { ...answers, tests: [] } }).incomplete, /Choose tests/);
  assert.match(price(svc, so, { answers: { ...answers, tests: ['ISO 9999'] } }).error, /pick from the choices/);
});

test('price lists in groups: {Group} starts a group in Setup\'s plain lines, and reads back the same', () => {
  const line = 'Tests | multi | {AATCC} AATCC TM100 +$315 member $220, AATCC TM147 +$198, {ISO} ISO 22196 +$278';
  const [f] = parseFields(line);
  assert.deepEqual(f.options.map((o) => [o.label, o.group]), [['AATCC TM100', 'AATCC'], ['AATCC TM147', 'AATCC'], ['ISO 22196', 'ISO']]);
  assert.equal(formatFields([f]), line);
  assert.deepEqual(serviceOpts({ fields: [f] }).fields[0].options.map((o) => o.group), ['AATCC', 'AATCC', 'ISO'], 'kept when saved');
});
