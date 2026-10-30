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
