// Booking life cycle against D1: availability, quotes, hold, confirm, cancel, no-show, holds, closures and the jobs.
import { slots, units, blockSpan, plan, cancelOutcome, fee, nights } from './core.js';
import { local, zonedTs, addDays, fmtWhen, fmtTime, fmtDay } from './time.js';
import { id, nowTs, money, unseal } from './util.js';
import { serviceOpts, price, lengthText, surchargeLines, answerText } from './opts.js';
import { trip as tripFor } from './place.js';
import * as stripe from './stripe.js';
import * as google from './google.js';
import { send } from './mail.js';
import * as twilio from './twilio.js';
import { invite } from './ics.js';
import { findMember, visitsLeft, memberPrice, monthOf, syncMembers, invoiceDays } from './members.js';

const bps = (env) => Number(env.FEE_BPS || 100);
const LIVE = "('held', 'confirmed', 'completed', 'no_show')"; // statuses that occupy time
const str = (v, max = 300) => String(v ?? '').trim().slice(0, max);
const json = (s, d) => { try { return s ? JSON.parse(s) : d; } catch { return d; } };
const fmtMonth = (key) => new Date(`${key}-15T12:00:00Z`).toLocaleString('en-US', { month: 'long', timeZone: 'UTC' });

/** Sales in their window today (the business's time zone): price_cents becomes the sale price and regular_cents keeps
 *  the old one, so every public price, quote and checkout uses the sale. For public loads and the page editor's preview
 *  only; staff views and the editor's own fields keep the regular price. */
export function applySales(services, tz) {
  const today = local(nowTs(), tz).date;
  for (const s of services) if (s.o.sale && s.o.sale.from <= today && today <= s.o.sale.until) { s.regular_cents = s.price_cents; s.price_cents = s.o.sale.cents; }
  return services;
}

export async function loadBusiness(db, where, value) {
  const biz = await db.prepare(`SELECT * FROM businesses WHERE ${where === 'id' ? 'id' : 'slug'} = ?`).bind(value).first();
  if (!biz) return null;
  const [services, staff, hours, locations, codes] = await db.batch([
    db.prepare('SELECT * FROM services WHERE business_id = ? AND active = 1 ORDER BY sort, name').bind(biz.id),
    db.prepare("SELECT id, name, email, kind, capacity, location_id, role, phone, google_token, google_synced_at, avail, open_cal, CASE WHEN photo IS NULL THEN 0 ELSE length(photo) END AS photo_v FROM staff WHERE business_id = ? AND active = 1 ORDER BY kind = 'resource', (role = 'owner') DESC, name").bind(biz.id),
    db.prepare('SELECT weekday, opens, closes FROM hours WHERE business_id = ?').bind(biz.id),
    db.prepare('SELECT * FROM locations WHERE business_id = ? ORDER BY sort, name').bind(biz.id),
    db.prepare('SELECT COUNT(*) AS n FROM codes WHERE business_id = ? AND active = 1 AND (ends_at IS NULL OR ends_at > ?) AND (max_uses IS NULL OR uses < max_uses)').bind(biz.id, nowTs())
  ]);
  biz.has_codes = codes.results[0].n > 0; // the booking form offers a code field only when there's a code to use
  biz.services = services.results.map((s) => ({ ...s, o: serviceOpts(s.opts) }));
  if (where !== 'id') {
    biz.services = biz.services.filter((s) => !s.o.off); // public pages and the booking API never see a service turned off
    applySales(biz.services, biz.tz);
  }
  biz.staff = staff.results;
  biz.people = biz.staff.filter((s) => s.kind !== 'resource');
  biz.resources = biz.staff.filter((s) => s.kind === 'resource');
  biz.hours = Object.fromEntries(hours.results.map((h) => [h.weekday, [h.opens, h.closes]]));
  biz.locations = locations.results.map((l) => ({ ...l, hours: json(l.hours, null) }));
  biz.geoOpts = json(biz.geo, {});
  biz.cats = json(biz.categories, []).filter((c) => c && c.name).map((c) => ({ name: String(c.name).slice(0, 40), blurb: String(c.blurb || '').slice(0, 200), ...(c.parent ? { parent: String(c.parent).slice(0, 40) } : {}) }));
  return biz;
}

/** The time zone a location keeps, or the business's. */
// A location's own time zone; with a single location the widget sends none, so that one is meant.
export const tzFor = (biz, location) => (biz.locations.find((l) => l.id === location) || (biz.locations.length === 1 ? biz.locations[0] : null))?.tz || biz.tz;

/** Who or what a service books, optionally at one location (people and things without a location work at all of them). */
export function eligible(biz, service, location = '') {
  const pool = service.o.who ? biz.staff.filter((s) => service.o.who.includes(s.id)) : biz.people;
  return pool.filter((s) => !location || !s.location_id || s.location_id === location).map((s) => s.id);
}

/** Something the booking page can offer: someone to book, or an order, which needs nobody. */
export const bookable = (biz, service) => service.o.unit === 'order' || eligible(biz, service).length > 0;

/** Anonymous step counts per business per day (no cookies, no identifiers). */
export const STEPS = ['view', 'time', 'details', 'booked'];
export function count(env, businessId, step) {
  return env.DB.prepare('INSERT INTO funnel (business_id, day, step, n) VALUES (?, ?, ?, 1) ON CONFLICT (business_id, day, step) DO UPDATE SET n = n + 1')
    .bind(businessId, new Date().toISOString().slice(0, 10), step).run();
}

/** Taking bookings: agreements accepted, something to book, hours set, a way to be paid, and email from the business's own address (showcases need neither). */
export function missing(biz) {
  const m = [];
  if (!biz.dpa_accepted_at) m.push('Accept the Terms of Service and Data Processing Agreement.');
  if (!biz.services.length) m.push('Add a service.');
  else if (biz.services.every((s) => s.o.off)) m.push('Turn on a service: every one is off.');
  const needsHours = biz.services.some((s) => s.o.unit === 'slot' && !s.o.starts) && biz.staff.some((s) => s.avail !== 'calendar');
  if (!Object.keys(biz.hours).length && needsHours) m.push('Set your hours.');
  // One service without anyone to book (say its only therapist left) is hidden, not a reason to close the whole page.
  if (biz.services.some((s) => !s.o.off) && !biz.services.some((s) => !s.o.off && bookable(biz, s))) m.push('Choose who or what your services book.');
  if (!biz.demo && biz.pct > 0 && !biz.stripe_ready) m.push('Connect Stripe to take payments.');
  if (!biz.demo && !biz.mail_url) m.push('Connect your email (your WordPress site or your mailbox), so booking emails come from your own address.');
  return m;
}
export const isReady = (biz) => missing(biz).length === 0;
/** Services the booking page leaves out because nobody active can take them. */
export const unbookable = (biz) => biz.services.filter((s) => !s.o.off && !bookable(biz, s)).map((s) => s.name);

/** How a service happens: its own setting, or the business's (video, phone with Orrery ringing, phone from their own line, in person). */
import { meetOf, MODE_SQL } from './opts.js';
export { meetOf, MODE_SQL };

/** Phone on the booking form: required for phone sessions, optional (for texts) when Twilio is connected. */
export const phoneNeed = (biz, service) => ['bridge', 'own'].includes(meetOf(biz, service)) ? 'required' : biz.twilio_sid ? 'optional' : 'none';

/** "24 hours", "7 days": a cancellation window as people say it. */
export const ahead = (h) => h >= 48 && h % 24 === 0 ? `${h / 24} days` : `${h} hour${h === 1 ? '' : 's'}`;

export function ruleText(biz) {
  if (biz.pct === 0) return 'Nothing is due when you book.';
  const share = biz.pct === 100 ? 'The full price' : `${biz.pct}% of the price`;
  const stays = biz.services.length && biz.services.every((s) => s.o.unit === 'night');
  const r = { keep: 'is non-refundable', refund: `is refunded if you cancel at least ${ahead(biz.cutoff_hours)} ahead`, credit: `becomes credit for another ${stays ? 'stay' : 'visit'} if you cancel at least ${ahead(biz.cutoff_hours)} ahead` }[biz.refund_rule];
  const rest = biz.pct === 100 ? '' : ` The rest is charged to the same card ${stays ? 'when you check out' : 'when your appointment ends'}.`;
  return `${share} is due when you book and ${r}.${rest}`;
}

// Access tokens last an hour; keep them per isolate so every widget load isn't a token exchange per person.
const accessCache = new Map();
async function googleAccess(env, staffRow) {
  if (!staffRow?.google_token) return null;
  const hit = accessCache.get(staffRow.google_token);
  if (hit && hit.exp > Date.now()) return hit.access;
  try {
    const access = await google.accessToken(env, await unseal(env.SIGNING_KEY, staffRow.google_token));
    accessCache.set(staffRow.google_token, { access, exp: Date.now() + 50 * 60 * 1000 });
    return access;
  } catch (e) { // a refused sign-in isn't retried on every page load; the sync job keeps trying and flags it
    console.log(`[google] token for ${staffRow.id}: ${e.message}`);
    accessCache.set(staffRow.google_token, { access: null, exp: Date.now() + 5 * 60 * 1000 });
    return null;
  }
}

/** Make sure a staff member's open-time calendar exists in their Google account (it may be new, or deleted). */
export async function openCalendar(env, s, bizName, tz) {
  const access = await googleAccess(env, s);
  if (!access) throw new Error('Google Calendar isn\'t connected');
  if (s.open_cal) {
    try { await google.busy(env, access, nowTs(), nowTs() + 60, [s.open_cal]); return s.open_cal; }
    catch (e) { if (!/notFound|missing/.test(e.message)) throw e; } // deleted, or another Google account: make a new one; any other error keeps it
  }
  const cal = await google.createCalendar(env, access, `${bizName}: open for bookings`, tz);
  await env.DB.prepare('UPDATE staff SET open_cal = ? WHERE id = ?').bind(cal, s.id).run();
  return cal;
}

/** The client's choices, cleaned: length, party size, answers to the service's questions. */
export function shapeOf(service, input = {}) {
  const o = service.o;
  let len = service.minutes;
  if (o.tiers.length) len = (o.tiers.find((t) => t.minutes === Number(input.len)) || o.tiers.find((t) => t.minutes === service.minutes) || o.tiers[0]).minutes;
  else if (o.flexMax) {
    const want = Number(input.len) || service.minutes;
    len = Math.min(o.flexMax, Math.max(service.minutes, service.minutes + Math.round((want - service.minutes) / o.flexStep) * o.flexStep));
  }
  const qty = Math.min(o.partyMax, Math.max(1, Math.round(Number(input.qty) || 1)));
  const raw = input.answers && typeof input.answers === 'object' ? input.answers : {};
  const answers = Object.fromEntries(o.fields.map((f) => [f.id, f.type === 'check' ? !!raw[f.id] : f.type === 'multi' ? (Array.isArray(raw[f.id]) ? raw[f.id] : []).map((x) => str(x, 60)).filter((x) => f.options.some((y) => y.label === x)) : f.type === 'number' ? (raw[f.id] === '' || raw[f.id] == null ? '' : Number(raw[f.id])) : str(raw[f.id], f.type === 'long' ? 4000 : 500)]));
  const n = Math.round(Number(input.nights) || o.nightsMin);
  return { len, qty, answers, nights: Math.min(o.nightsMax, Math.max(o.nightsMin, n)) };
}

// Discount codes (Setup, Business and money): letters, digits and hyphens; a percent off an order.
export const CODE = /^[A-Z0-9-]{3,32}$/;
/** A code as typed at checkout: { id, pct } when it can be used now, else { why }. */
export async function codeFor(env, biz, raw) {
  const code = String(raw || '').trim().toUpperCase();
  const c = CODE.test(code) ? await env.DB.prepare('SELECT * FROM codes WHERE business_id = ? AND code = ? AND active = 1').bind(biz.id, code).first() : null;
  if (!c) return { why: "That code isn't valid here." };
  if (c.ends_at && c.ends_at < nowTs()) return { why: 'That code has expired.' };
  if (c.max_uses != null && c.uses >= c.max_uses) return { why: 'That code has been used up.' };
  return { id: c.id, pct: c.pct, code };
}

/**
 * Price and length for what the client chose. Distances come from the business's own Maps key or its ZIP zones.
 * Returns { lines, total, len, ret, qty, nights, answers, miles, error, quote }: len is the full time the booking takes
 * (chosen length, extra minutes from answers, the drive for a delivery); ret is the drive back.
 */
export async function quote(env, biz, service, input = {}) {
  const o = service.o, sh = shapeOf(service, input);
  let trip = null;
  if (o.place !== 'here') {
    let key = null;
    if (biz.maps_key) try { key = await unseal(env.SIGNING_KEY, biz.maps_key); } catch { key = null; }
    const loc = biz.locations.find((l) => l.id === input.location);
    try {
      trip = await tripFor(env, { geo: biz.geoOpts, key, origin: loc?.address || biz.geoOpts.base, place: o.place, address: str(input.address), pickup: str(input.pickup), dropoff: str(input.dropoff), driveMinutes: o.driveMinutes });
    } catch (e) {
      console.log(`[maps] ${e.message}`);
      return { error: "We couldn't work out the distance for that address. Check it, or ask for a quote.", quote: true };
    }
    if (trip.error) return { error: trip.error, quote: !!trip.quote };
  }
  const at = Number.isInteger(input.start) ? local(input.start, tzFor(biz, input.location)) : null;
  const code = str(input.packCode, 40).toUpperCase();
  const pk = code ? await env.DB.prepare("SELECT total, used, expires_at FROM packs WHERE code = ? AND business_id = ? AND service_id = ? AND status = 'active'").bind(code, biz.id, service.id).first() : null;
  const packInfo = code ? (pk && pk.expires_at > nowTs() ? { left: pk.total - pk.used, expires: pk.expires_at } : { invalid: true }) : null;
  // Members: the code shows member prices; with an email (when booking) it must be theirs.
  const member = str(input.memberCode) ? await findMember(env, biz, input.memberCode, input.email ?? null) : null;
  const valid = member && !member.mismatch ? member : null;
  const p = price(service, o, { len: sh.len, nights: sh.nights, qty: sh.qty, answers: sh.answers, start: at ? input.start : null, weekday: at?.weekday, minute: at?.minutes, trip, plan: valid?.plan_id || null, memberPrices: !!valid?.k.prices });
  let memberInfo = str(input.memberCode) ? { invalid: true, mismatch: !!member?.mismatch } : null, visits = 0;
  if ((o.membersOnly || o.plans.length) && !valid && !p.error) p.error = 'Members only. Add your member code, or become a member.';
  if (valid && o.plans.length && !o.plans.includes(valid.plan_id) && !p.error) p.error = `Not included in ${valid.plan_name}.`;
  if (valid) {
    const left = await visitsLeft(env, valid, Number.isInteger(input.start) ? input.start : nowTs(), tzFor(biz, input.location));
    memberInfo = { plan: valid.plan_name, left: left === Infinity ? -1 : left, aheadDays: valid.k.aheadDays, invoiceDays: invoiceDays(biz, valid.k, service), visits: valid.k.visitServices.includes(service.id) ? valid.k.visits : 0 };
    if (!p.error && !p.quote) { const mp = memberPrice(service, valid, p, { left, needVisits: sh.qty, parent: (biz.cats || []).find((c) => c.name === o.category)?.parent }); p.lines = mp.lines; p.total = mp.total; visits = mp.visits; }
  }
  if (p.surcharges.length && p.total > 0) { const add = surchargeLines(p.surcharges, p.total); p.lines.push(...add); p.total += add.reduce((a, l) => a + l.cents, 0); }
  // A discount code, on orders: a percent off what's due, shown as its own line.
  let discount = null;
  if (o.unit === 'order' && str(input.discount)) {
    discount = await codeFor(env, biz, input.discount);
    if (discount.id && !p.error && !p.quote && p.total > 0) { const off = Math.round(p.total * discount.pct / 100); p.lines.push({ label: `Code ${discount.code}, ${discount.pct}% off`, cents: -off }); p.total -= off; }
  }
  return { lines: p.lines, total: p.total, member: memberInfo, memberId: valid?.id || null, memberVisits: visits, aheadDays: valid?.k.aheadDays || 0, len: sh.len + p.extraMinutes + (o.place === 'route' ? trip.minutes : 0), ret: o.place === 'route' ? trip.ret : 0,
    qty: sh.qty, nights: sh.nights, answers: sh.answers, miles: trip?.miles || 0, error: p.error, quote: p.quote, incomplete: p.incomplete, pack: packInfo, discount };
}

/** Closures and Google busy time for each id over [from, to). */
async function blocked(env, biz, ids, from, to) {
  const busy = {}, open = {};
  const add = (sid, span) => (busy[sid] = busy[sid] || []).push(span);
  const cl = await env.DB.prepare('SELECT staff_id, from_ts, to_ts FROM closures WHERE business_id = ? AND to_ts > ? AND from_ts < ?').bind(biz.id, from, to).all();
  for (const c of cl.results) for (const sid of c.staff_id ? [c.staff_id] : ids) add(sid, [c.from_ts, c.to_ts]);
  // If Google can't be read: hours staff stay bookable on Orrery's own bookings (the sync cron flags it in Needs review);
  // staff whose open time lives in Google aren't bookable until it can be read again.
  await Promise.all(biz.staff.filter((s) => ids.includes(s.id)).map(async (s) => {
    const cal = s.avail === 'calendar' ? s.open_cal : null;
    if (s.avail === 'calendar') open[s.id] = [];
    const access = await googleAccess(env, s);
    if (!access) return;
    try {
      const r = await google.busy(env, access, from, to, cal ? ['primary', cal] : ['primary']);
      for (const span of r.primary) add(s.id, span);
      if (cal) open[s.id] = r[cal];
    } catch (e) { console.log(`[google] busy ${s.id}: ${e.message}`); }
  }));
  return { busy, open };
}

/** Open starts on a local date for a service, with who or what is free at each. */
export async function availability(env, biz, service, date, shape = {}) {
  return (await availabilityRange(env, biz, service, date, 1, shape))[0].slots;
}

/** A run of days from one occupancy query and one Google read per person. shape: { len, ret, qty, location } from quote(). */
export async function availabilityRange(env, biz, service, fromDate, days, shape = {}) {
  const o = service.o, dates = Array.from({ length: days }, (_, i) => addDays(fromDate, i)), tz = tzFor(biz, shape.location);
  const from = zonedTs(fromDate, 0, tz), to = zonedTs(addDays(fromDate, days), 0, tz);
  const ids = eligible(biz, service, shape.location);
  const alsoIds = o.also ? biz.staff.filter((x) => o.also.includes(x.id) && (!shape.location || !x.location_id || x.location_id === shape.location)).map((x) => x.id) : [];
  if (!ids.length || (o.also && !alsoIds.length)) return dates.map((date) => ({ date, slots: [] }));
  const all = [...ids, ...alsoIds];
  const rows = await env.DB.prepare(`SELECT staff_id, unit, COUNT(*) AS n FROM occupancy WHERE unit >= ? AND unit < ? AND staff_id IN (${all.map(() => '?').join(',')}) GROUP BY staff_id, unit`)
    .bind(Math.floor((from - 86400) / 300), Math.ceil((to + 86400) / 300), ...all).all();
  const taken = new Map(rows.results.map((r) => [`${r.staff_id}:${r.unit}`, r.n]));
  await heldForWaitlist(env, biz, service, from - 86400, to + 86400, taken, shape.offer);
  const { busy, open } = await blocked(env, biz, all, from - 86400, to + 86400);
  // Someone who leads a class with set times is busy then for everything else they do, booked or not.
  for (const c of biz.services) {
    if (c.id === service.id || !c.o.leader || !c.o.starts || !all.includes(c.o.leader)) continue;
    for (let d = -1; d <= days; d++) {
      const date = addDays(fromDate, d);
      for (const mm of c.o.starts[local(zonedTs(date, 720, tz), tz).weekday] || []) (busy[c.o.leader] = busy[c.o.leader] || []).push(blockSpan(zonedTs(date, mm, tz), c));
    }
  }
  // And a class whose leader is away (closed time) doesn't run.
  const leaderOff = o.leader ? (await env.DB.prepare('SELECT from_ts, to_ts FROM closures WHERE business_id = ? AND (staff_id = ? OR staff_id IS NULL) AND to_ts > ? AND from_ts < ?').bind(biz.id, o.leader, from - 86400, to + 86400).all()).results : [];
  const cap = Object.fromEntries(biz.staff.map((s) => [s.id, s.capacity || 1]));
  const locHours = Object.fromEntries(biz.locations.filter((l) => l.hours).map((l) => [l.id, l.hours]));
  const staffHours = Object.fromEntries(biz.staff.filter((s) => locHours[s.location_id]).map((s) => [s.id, locHours[s.location_id]]));
  const now = nowTs();
  const run = (staff, date) => slots({
    date, tz, hours: biz.hours, staffHours, service, len: shape.len || service.minutes, window: o.window, ret: shape.ret || 0,
    fixed: o.starts ? o.starts[local(zonedTs(date, 720, tz), tz).weekday] || [] : null,
    staff, taken, cap, need: shape.qty || 1, busy, open, now, leadMinutes: biz.lead_minutes, windowDays: biz.window_days + (shape.aheadDays || 0), step: biz.step_minutes
  });
  return dates.map((date) => {
    const main = run(ids, date).filter((x) => !leaderOff.some((c) => c.from_ts < x.end && c.to_ts > x.start));
    if (!o.also) return { date, slots: main };
    // A person and a resource together: only times when both are free; the resource is picked at booking.
    const side = new Map(run(alsoIds, date).map((x) => [x.start, x.staff]));
    return { date, slots: main.filter((x) => side.has(x.start)).map((x) => ({ ...x, also: side.get(x.start) })) };
  });
}

/** Seats held for someone offered a waitlist opening, so others can't take them for the two hours. */
async function heldForWaitlist(env, biz, service, from, to, taken, except) {
  const rows = await env.DB.prepare("SELECT w.staff_id, w.start_ts, w.qty, w.token FROM waitlist w WHERE w.business_id = ? AND w.status = 'offered' AND w.offer_until > ? AND w.start_ts >= ? AND w.start_ts < ?").bind(biz.id, nowTs(), from, to).all();
  for (const w of rows.results) {
    if (w.token === except || !w.staff_id) continue;
    for (const u of units(...blockSpan(w.start_ts, service))) taken.set(`${w.staff_id}:${u}`, (taken.get(`${w.staff_id}:${u}`) || 0) + w.qty);
  }
}

/** Nightly stays: for each check-in date in the run, which cabins, rooms or sites are free that night. */
export async function nightsRange(env, biz, service, fromDate, days, shape = {}) {
  const o = service.o, ids = eligible(biz, service, shape.location), dates = Array.from({ length: days }, (_, i) => addDays(fromDate, i)), tz = tzFor(biz, shape.location);
  const from = zonedTs(fromDate, 0, tz) - 2 * 86400, to = zonedTs(addDays(fromDate, days + 1), 0, tz) + 2 * 86400;
  if (!ids.length) return dates.map((date) => ({ date, free: [] }));
  const rows = await env.DB.prepare(`SELECT staff_id, start_ts, end_ts, qty FROM bookings WHERE status IN ${LIVE} AND end_ts > ? AND start_ts < ? AND staff_id IN (${ids.map(() => '?').join(',')})`).bind(from, to, ...ids).all();
  const { busy } = await blocked(env, biz, ids, from, to);
  for (const r of rows.results) (busy[r.staff_id] = busy[r.staff_id] || []).push([r.start_ts, r.end_ts, r.qty]);
  const now = nowTs(), cap = Object.fromEntries(biz.staff.map((s) => [s.id, s.capacity || 1]));
  return nights({ dates, tz, checkin: o.checkin, checkout: o.checkout, staff: ids, spans: busy, turnover: service.buffer_after, cap, need: shape.qty || 1 })
    .map((d) => { const t = zonedTs(d.date, o.checkin, tz), out = zonedTs(d.date, o.checkout, tz); return { date: d.date, in: t, out, free: t < now + biz.lead_minutes * 60 || t > now + (biz.window_days + (shape.aheadDays || 0)) * 86400 ? [] : d.free }; });
}

/** Sessions (camps, courses) still open, with spots left across everyone and everything that runs them. */
export async function sessionsList(env, biz, service) {
  const o = service.o, ids = eligible(biz, service), now = nowTs();
  const seats = biz.staff.filter((s) => ids.includes(s.id)).reduce((a, s) => a + (s.capacity || 1), 0);
  const out = [];
  for (const x of o.sessions) {
    const start = zonedTs(x.start, x.from, biz.tz), end = zonedTs(addDays(x.start, x.days - 1), x.to, biz.tz);
    if (start < now + biz.lead_minutes * 60) continue;
    const n = await env.DB.prepare(`SELECT COALESCE(SUM(qty), 0) AS n FROM bookings WHERE service_id = ? AND start_ts = ? AND status IN ${LIVE}`).bind(service.id, start).first();
    out.push({ id: x.id, label: x.label, start, end, days: x.days, from: x.from, to: x.to, spots: Math.max(0, seats - n.n) });
  }
  return out;
}

/** Fill a booking's 5-minute units for one seat with one statement, however long it runs. */
const fill = (db, staffId, seat, bookingId, [bs, be]) => db.prepare(
  'WITH RECURSIVE u(x) AS (SELECT ? UNION ALL SELECT x + 1 FROM u WHERE x + 1 < ?) INSERT INTO occupancy (staff_id, unit, seat, booking_id) SELECT ?, x, ?, ? FROM u'
).bind(Math.floor(bs / 300), Math.ceil(be / 300), staffId, seat, bookingId);

/** Free seats on one bookable across every unit of the blocks, or null. People and single resources have one seat. */
async function seatsFor(env, row, need, blocks) {
  const cap = row.capacity || 1;
  if (cap <= 1) return [0];
  if (need > cap) return null;
  const us = blocks.flatMap(([a, b]) => units(a, b));
  const lo = Math.min(...us), hi = Math.max(...us);
  const rows = await env.DB.prepare('SELECT unit, seat FROM occupancy WHERE staff_id = ? AND unit >= ? AND unit <= ?').bind(row.id, lo, hi).all();
  const used = new Set(rows.results.map((r) => `${r.unit}:${r.seat}`));
  const free = [];
  for (let seat = 0; seat < cap && free.length < need; seat++) if (us.every((u) => !used.has(`${u}:${seat}`))) free.push(seat);
  return free.length === need ? free : null;
}

const TAKEN = { error: 'That time was just booked by someone else. Pick another; nothing was charged.', taken: true };

/**
 * Hold a time: re-check it server-side, write the booking(s) and their occupancy in one batch
 * (a clash on the occupancy key fails the whole batch), then send the client to Checkout.
 */
export async function hold(env, biz, input, base) {
  const service = biz.services.find((s) => s.id === input.service);
  if (!service) return { error: 'That service is not offered.' };
  const o = service.o, now = nowTs(), db = env.DB, tz = tzFor(biz, input.location);
  const q = await quote(env, biz, service, input);
  if (q.error || q.incomplete) return { error: q.error || q.incomplete, quote: !!q.quote };
  if (q.quote) return { error: 'This one needs a quote first. Use Ask for a quote and we reply by email.', quote: true };
  if (q.member?.mismatch) return { error: "That member code belongs to another email. Use the email your membership is under." };
  if (q.member?.invalid) return { error: "That member code isn't current. Check your welcome email, or book without it." };
  if (o.waiver && str(input.waiver).length < 3) return { error: 'Type your full name to sign the waiver.' };
  if (o.guardian && !input.guardian) return { error: "Confirm you're the parent or guardian." };
  // A class pack pays instead of a card: the code from the purchase email, enough classes left, not expired.
  let pack = null;
  if (str(input.packCode)) {
    pack = await db.prepare("SELECT * FROM packs WHERE code = ? AND business_id = ? AND service_id = ? AND status = 'active'").bind(str(input.packCode, 40).toUpperCase(), biz.id, service.id).first();
    if (!pack) return { error: "That pack code isn't valid for this class. Check the email you got when you bought it." };
    if (pack.expires_at < now) return { error: 'That pack has expired.' };
  }
  if (!pack && biz.pct > 0 && !biz.stripe_ready) return { error: `${biz.name} is not taking online payments yet. Please contact them to book.` };
  // Someone offered a waitlist opening books the place held for them.
  const offer = str(input.offer) ? await db.prepare("SELECT * FROM waitlist WHERE token = ? AND business_id = ? AND status = 'offered' AND offer_until > ?").bind(str(input.offer, 60), biz.id, now).first() : null;
  const byId = Object.fromEntries(biz.staff.map((s) => [s.id, s]));
  const want = input.staff && byId[input.staff] ? input.staff : '';

  // Which bookable, when, and what it blocks. One plan per booking (a weekly series has several).
  let plans = [];
  if (o.unit === 'night') {
    if (!/^\d{4}-\d{2}-\d{2}$/.test(input.checkin || '')) return { error: 'Pick your check-in date.' };
    if (Number(input.nights) < o.nightsMin) return { error: `Stays here are at least ${o.nightsMin} nights.` };
    const run = await nightsRange(env, biz, service, input.checkin, q.nights, { location: input.location, qty: q.qty, aheadDays: q.aheadDays });
    const free = run.reduce((acc, d) => acc.filter((x) => d.free.includes(x)), run[0].free);
    const sid = want ? (free.includes(want) ? want : null) : free[0];
    if (!sid) return { error: 'Those dates were just booked. Pick others; nothing was charged.', taken: true };
    const start = zonedTs(input.checkin, o.checkin, tz), end = zonedTs(addDays(input.checkin, q.nights), o.checkout, tz);
    plans = [{ sid, start, end, blocks: [[start, end + service.buffer_after * 60]] }];
  } else if (o.unit === 'session') {
    const x = o.sessions.find((s) => s.id === input.session);
    if (!x) return { error: 'Pick a session.' };
    const start = zonedTs(x.start, x.from, tz), end = zonedTs(addDays(x.start, x.days - 1), x.to, tz);
    if (start < now + biz.lead_minutes * 60) return { error: 'That session has closed for booking.' };
    const blocks = Array.from({ length: x.days }, (_, d) => [zonedTs(addDays(x.start, d), x.from, tz), zonedTs(addDays(x.start, d), x.to, tz)]);
    plans = [{ sid: null, start, end, blocks, pool: want ? [want] : eligible(biz, service) }];
  } else {
    if (!Number.isInteger(input.start)) return { error: 'Pick a time.' };
    const shape = { len: q.len, ret: q.ret, qty: q.qty, location: input.location, aheadDays: q.aheadDays, offer: offer && offer.service_id === service.id && offer.start_ts === input.start ? offer.token : null };
    const date = local(input.start, tz).date, minute = local(input.start, tz).minutes;
    const open = (await availability(env, biz, service, date, shape)).find((s) => s.start === input.start);
    if (!open) return TAKEN;
    // "Anyone": the free one with the least booked that day, so work spreads across the team or the courts.
    let sid = want && open.staff.includes(want) ? want : open.staff[0];
    if (want && sid !== want) return { error: 'That one is no longer free at that time. Pick another time or anyone.', taken: true };
    if (!want && open.staff.length > 1) {
      const day0 = zonedTs(date, 0, tz), load = await db.prepare(`SELECT staff_id, COUNT(*) AS n FROM occupancy WHERE unit >= ? AND unit < ? AND staff_id IN (${open.staff.map(() => '?').join(',')}) GROUP BY staff_id`)
        .bind(Math.floor(day0 / 300), Math.floor((day0 + 86400) / 300), ...open.staff).all();
      const n = Object.fromEntries(load.results.map((r) => [r.staff_id, r.n]));
      sid = open.staff.reduce((best, x) => ((n[x] || 0) < (n[best] || 0) ? x : best), open.staff[0]);
    }
    // With a person and a resource together (a coach and a court), the least-used free resource goes with them.
    const pickAlso = (list, prefer) => !o.also ? null : list.includes(prefer) ? prefer : list[0];
    const mk = (start, who, also) => ({ sid: who, also, start, end: start + (o.window + q.len) * 60, blocks: [blockSpan(start, service, { len: q.len, window: o.window, ret: q.ret })] });
    plans = [mk(input.start, sid, pickAlso(open.also || [], null))];
    // A weekly series: the same time each week, with the same one when it's free.
    const weeks = Math.min(Math.max(1, Math.round(Number(input.repeat) || 1)), Math.max(1, o.repeatMax));
    for (let k = 1; k < weeks; k++) {
      const d = addDays(date, 7 * k), start = zonedTs(d, minute, tz);
      const slot = (await availability(env, biz, service, d, shape)).find((s) => s.start === start);
      const who = slot && (slot.staff.includes(sid) ? sid : want ? null : slot.staff[0]);
      if (who) { plans.push(mk(start, who, pickAlso(slot.also || [], plans[0].also))); continue; }
      return { error: `${fmtDay(start, tz)} is already taken. Try fewer weeks or another time; nothing was charged.`, taken: true };
    }
  }

  // Seats: a fleet of six kayaks or a class of twenty takes as many as the party needs.
  for (const p of plans) {
    for (const sid of p.pool || [p.sid]) {
      const seats = await seatsFor(env, byId[sid], q.qty, p.blocks);
      if (seats) { p.sid = sid; p.seats = seats; break; }
    }
    if (!p.seats) return o.unit === 'session' ? { error: 'That session just filled up. Pick another; nothing was charged.', taken: true } : TAKEN;
    if (p.also) { p.alsoSeats = await seatsFor(env, byId[p.also], q.qty, p.blocks); if (!p.alsoSeats) return TAKEN; }
  }
  // Included visits: a weekly series may cross into another month, and each month has its own allowance.
  // ponytail: two bookings at the same moment can both see the last visit; the second still pays nothing. A counter row would close it.
  if (q.memberVisits && !pack) {
    const member = await findMember(env, biz, input.memberCode, input.email), need = {};
    for (const p of plans) { const m = monthOf(p.start, tz); (need[m.key] = need[m.key] || { n: 0, at: p.start }).n += q.qty; }
    for (const [key, x] of Object.entries(need)) {
      const left = await visitsLeft(env, member, x.at, tz);
      if (left < x.n) return { error: `Your membership has ${left} included visit${left === 1 ? '' : 's'} left in ${fmtMonth(key)}, and this needs ${x.n}. Book fewer weeks, or without your code to pay for it.` };
    }
  }
  const classes = pack ? q.qty * plans.length : 0;
  if (pack) {
    const took = await db.prepare('UPDATE packs SET used = used + ? WHERE id = ? AND used + ? <= total').bind(classes, pack.id, classes).run();
    if (!took.meta.changes) return { error: `That pack has ${pack.total - pack.used} class${pack.total - pack.used === 1 ? '' : 'es'} left, and this needs ${classes}.` };
  }

  let customer = await db.prepare('SELECT * FROM customers WHERE business_id = ? AND email = ?').bind(biz.id, input.email).first();
  if (!customer) {
    customer = { id: id('cus'), credit_cents: 0 };
    await db.prepare("INSERT INTO customers (id, business_id, name, email, phone, sms_ok, created_at, seen_at, source) VALUES (?, ?, ?, ?, ?, ?, ?7, ?7, 'booking')").bind(customer.id, biz.id, input.name, input.email, input.phone || null, input.phone && input.sms ? 1 : 0, nowTs()).run();
  } else await db.prepare('UPDATE customers SET name = ?, phone = COALESCE(?, phone), sms_ok = ? WHERE id = ?').bind(input.name, input.phone || null, input.phone ? (input.sms ? 1 : 0) : customer.sms_ok, customer.id).run();

  const loc = biz.locations.find((l) => l.id === (byId[plans[0].sid].location_id || input.location));
  const answers = {
    fields: o.fields.map((f) => ({ label: f.label, value: answerText(f, q.answers[f.id]) })).filter((x) => x.value),
    ...(o.place === 'client' ? { address: str(input.address) } : {}), ...(o.place === 'route' ? { pickup: str(input.pickup), dropoff: str(input.dropoff) } : {}),
    ...(q.miles ? { miles: q.miles } : {}), ...(loc ? { location: `${loc.name}${loc.address ? `, ${loc.address}` : ''}` } : {}),
    ...(o.waiver ? { waiver: { name: str(input.waiver, 120), at: now, text: o.waiver } } : {}),
    ...(o.guardian ? { guardian: { name: input.name, at: now } } : {})
  };
  const rules = JSON.stringify({ pct: biz.pct, refund_rule: biz.refund_rule, cutoff_hours: biz.cutoff_hours, noshow_full: biz.noshow_full });
  const seriesId = plans.length > 1 ? id('bk') : null;
  let credit = customer.credit_cents, nowTotal = 0, later = false;
  const stmts = [], made = [];
  for (const [i, p] of plans.entries()) {
    const bookingId = i === 0 && seriesId ? seriesId : id('bk');
    const pl = pack ? { nowCents: 0, creditUsed: 0, balanceCents: 0 } : plan({ priceCents: q.total, pct: biz.pct, credit });
    credit -= pl.creditUsed; nowTotal += pl.nowCents; later = later || pl.balanceCents > 0;
    made.push({ id: bookingId, ...pl });
    stmts.push(db.prepare(`INSERT INTO bookings (id, business_id, staff_id, service_id, customer_id, start_ts, end_ts, status, hold_expires, manage_token, price_cents, now_cents, credit_used, balance_cents, rules, qty, answers, lines, series_id, hold_cents, also_id, pack_id, member_id, member_visits, created_at)
      VALUES (?, ?, ?, ?, ?, ?, ?, 'held', ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`).bind(bookingId, biz.id, p.sid, service.id, customer.id, p.start, p.end, now + 35 * 60, id('mt'), pack ? 0 : q.total, pl.nowCents, pl.creditUsed, pl.balanceCents, rules, q.qty, JSON.stringify(answers),
      JSON.stringify(pack ? [{ label: `${q.qty} class${q.qty === 1 ? '' : 'es'} from your pack`, cents: 0 }] : q.lines), seriesId, o.holdCents * (o.perPerson ? q.qty : 1), p.also || null, pack?.id || null, pack ? null : q.memberId, pack ? 0 : q.memberVisits, now));
    for (const seat of p.seats) for (const blk of p.blocks) stmts.push(fill(db, p.sid, seat, bookingId, blk));
    for (const seat of p.alsoSeats || []) for (const blk of p.blocks) stmts.push(fill(db, p.also, seat, bookingId, blk));
    if (pl.nowCents > 0) stmts.push(db.prepare("INSERT INTO payments (id, booking_id, kind, amount_cents, status, created_at) VALUES (?, ?, 'now', ?, 'pending', ?)").bind(id('pay'), bookingId, pl.nowCents, now));
    p.balance = pl.balanceCents; p.id = bookingId;
  }
  // With nothing to pay now and no card needed, there's no Checkout: the balance is paid at the visit.
  const needCard = nowTotal > 0 || o.holdCents > 0;
  for (const p of plans) if (p.balance > 0) stmts.push(db.prepare("INSERT INTO payments (id, booking_id, kind, amount_cents, status, due_ts, created_at) VALUES (?, ?, 'balance', ?, ?, ?, ?)").bind(id('pay'), p.id, p.balance, !needCard && !customer.stripe_pm ? 'at_visit' : 'pending', p.end, now));
  try { await db.batch(stmts); }
  catch (e) {
    if (pack) await db.prepare('UPDATE packs SET used = used - ? WHERE id = ?').bind(classes, pack.id).run(); // nothing was booked, so nothing is used
    if (/UNIQUE|constraint/i.test(e.message)) return TAKEN;
    throw e;
  }
  if (offer) await db.prepare("UPDATE waitlist SET status = 'booked' WHERE id = ?").bind(offer.id).run();

  const first = made[0].id;
  if (!needCard) {
    await db.prepare("UPDATE bookings SET status = 'confirmed', hold_expires = NULL WHERE id = ? OR series_id = ?").bind(first, first).run();
    for (const m of made) await afterConfirm(env, m.id, base);
    return { redirect: `${base}/b/${biz.slug}/done?b=${first}` };
  }
  try {
    const when = o.unit === 'night' ? `${q.nights} nights from ${fmtDay(plans[0].start, tz)}` : fmtWhen(plans[0].start, tz);
    const back = { success: `${base}/b/${biz.slug}/done?b=${first}&session={CHECKOUT_SESSION_ID}`, cancel: `${base}/b/${biz.slug}?released=${first}`, expiresAt: now + 31 * 60 };
    const session = nowTotal > 0
      ? await stripe.checkout(env, biz.stripe_account, { amount: nowTotal, currency: biz.currency, name: `${service.name}, ${when}${plans.length > 1 ? `, and ${plans.length - 1} more weeks` : ''}`, email: input.email, saveCard: later || !!biz.noshow_full || o.holdCents > 0, fee: fee(nowTotal, bps(env)), bookingId: first, ...back })
      : await stripe.setupCheckout(env, biz.stripe_account, { currency: biz.currency, email: input.email, bookingId: first, ...back });
    await db.prepare('UPDATE bookings SET checkout_session = ? WHERE id = ? OR series_id = ?').bind(session.id, first, first).run();
    return { redirect: session.url };
  } catch (e) {
    await release(env, first);
    console.log(`[stripe] checkout: ${e.message}`);
    return { error: 'Payment could not be started. Nothing was charged; please try again.' };
  }
}

async function release(env, bookingId) {
  const mine = '(SELECT id FROM bookings WHERE id = ?1 OR series_id = ?1)';
  const freed = (await env.DB.prepare("SELECT business_id, service_id, start_ts, staff_id FROM bookings WHERE (id = ?1 OR series_id = ?1) AND status = 'held'").bind(bookingId).all()).results;
  await env.DB.batch([
    env.DB.prepare(`DELETE FROM occupancy WHERE booking_id IN ${mine} AND booking_id IN (SELECT id FROM bookings WHERE status = 'held')`).bind(bookingId),
    env.DB.prepare(`UPDATE payments SET status = 'skipped' WHERE booking_id IN ${mine} AND status = 'pending' AND booking_id IN (SELECT id FROM bookings WHERE status = 'held')`).bind(bookingId),
    env.DB.prepare("UPDATE bookings SET status = 'cancelled', hold_expires = NULL, member_visits = 0 WHERE (id = ?1 OR series_id = ?1) AND status = 'held'").bind(bookingId)
  ]);
  for (const f of freed) await offerOpening(env, f);
}

/**
 * Let go of a hold the client backed out of. The Checkout session is closed first, so the client can't go
 * forward in their browser and pay for a time that was given up; if they had already paid, it is confirmed instead.
 */
export async function releaseHold(env, businessId, bookingId, base) {
  const b = await env.DB.prepare("SELECT b.id, b.checkout_session, z.stripe_account FROM bookings b JOIN businesses z ON z.id = b.business_id WHERE b.id = ? AND b.business_id = ? AND b.status = 'held'").bind(bookingId, businessId).first();
  if (!b) return null;
  if (b.checkout_session) {
    if (await confirm(env, bookingId, base) === 'confirmed') return 'confirmed';
    try { await stripe.expireCheckout(env, b.stripe_account, b.checkout_session); }
    catch (e) { // already expired is fine; anything else keeps the hold for the 5-minute job to settle
      if (!/expire|status/i.test(e.message)) { console.log(`[stripe] expire: ${e.message}`); return 'held'; }
    }
  }
  await release(env, bookingId);
  return 'released';
}

/** Confirm held booking(s) once Checkout reports them paid, or the card saved. Safe to call more than once. */
export async function confirm(env, bookingId, base) {
  const b = await env.DB.prepare('SELECT b.*, z.stripe_account FROM bookings b JOIN businesses z ON z.id = b.business_id WHERE b.id = ?').bind(bookingId).first();
  if (!b) return null;
  if (b.status !== 'held') return b.status;
  if (!b.checkout_session) return 'held';
  const s = await stripe.getCheckout(env, b.stripe_account, b.checkout_session);
  const setup = s.mode === 'setup';
  if (setup ? s.status !== 'complete' : s.payment_status !== 'paid') return 'held';
  const pi = setup ? null : s.payment_intent, pm = setup ? s.setup_intent?.payment_method : pi.payment_method;
  const group = await env.DB.prepare("SELECT id, credit_used, customer_id FROM bookings WHERE checkout_session = ? AND status = 'held'").bind(b.checkout_session).all();
  const changed = await env.DB.prepare("UPDATE bookings SET status = 'confirmed', hold_expires = NULL, payment_intent = ? WHERE checkout_session = ? AND status = 'held'").bind(pi?.id || null, b.checkout_session).run();
  if (!changed.meta.changes) return 'confirmed';
  const creditUsed = group.results.reduce((a, r) => a + r.credit_used, 0);
  await env.DB.batch([
    env.DB.prepare("UPDATE payments SET status = 'paid', stripe_id = ? WHERE kind = 'now' AND booking_id IN (SELECT id FROM bookings WHERE checkout_session = ?)").bind(pi?.id || null, b.checkout_session),
    env.DB.prepare('UPDATE customers SET stripe_customer = ?, stripe_pm = ?, credit_cents = credit_cents - ? WHERE id = ?').bind(typeof s.customer === 'string' ? s.customer : s.customer?.id, pm, creditUsed, b.customer_id)
  ]);
  for (const r of group.results) await afterConfirm(env, r.id, base);
  return 'confirmed';
}

export async function details(env, bookingId) {
  return env.DB.prepare(`SELECT b.*, s.name AS service_name, s.minutes, s.opts AS service_opts, c.name AS client_name, c.email AS client_email, c.stripe_customer, c.stripe_pm, c.phone AS client_phone, c.sms_ok,
      t.name AS staff_name, t.kind AS staff_kind, t.phone AS staff_phone, t.google_token, t.id AS staff_row, l.name AS location_name, l.address AS location_address,
      COALESCE(t.email, (SELECT o.email FROM staff o WHERE o.business_id = b.business_id AND o.role = 'owner' AND o.active = 1 LIMIT 1)) AS staff_email,
      z.slug, z.name AS biz_name, COALESCE(l.tz, z.tz) AS tz, z.currency, z.stripe_account, (SELECT a.name FROM staff a WHERE a.id = b.also_id) AS also_name,
      ${MODE_SQL}, z.twilio_sid, z.twilio_token, z.twilio_from, z.mail_url, z.mail_secret, z.mail_from
    FROM bookings b JOIN services s ON s.id = b.service_id JOIN customers c ON c.id = b.customer_id JOIN staff t ON t.id = b.staff_id JOIN businesses z ON z.id = b.business_id
    LEFT JOIN locations l ON l.id = t.location_id WHERE b.id = ?`).bind(bookingId).first();
}

/** What was booked beyond the time: answers, addresses, the waiver, in plain lines for emails and calendars. */
export function extras(b) {
  const a = json(b.answers, {}), out = [];
  if (b.qty > 1) out.push(`Party: ${b.qty}`);
  if (b.also_name) out.push(`On: ${b.also_name}`);
  if (b.pack_id) out.push('Paid with a class pack');
  if (b.member_visits) out.push(`Included in your membership (${b.member_visits} visit${b.member_visits === 1 ? '' : 's'})`);
  else if (b.member_id) out.push('Member price');
  for (const f of a.fields || []) out.push(`${f.label}: ${f.value}`);
  if (a.address) out.push(`Address: ${a.address}`);
  if (a.pickup) out.push(`Pickup: ${a.pickup}`, `Dropoff: ${a.dropoff}${a.miles ? ` (${a.miles} mi)` : ''}`);
  if (a.location) out.push(`Where: ${a.location}`);
  if (a.waiver) out.push(`Waiver signed by ${a.waiver.name}`);
  if (a.guardian) out.push(`Parent or guardian: ${a.guardian.name}`);
  return out;
}
/** Where it happens, for a calendar event. */
export function where(b) {
  const a = json(b.answers, {});
  return a.address || (a.pickup ? `${a.pickup} to ${a.dropoff}` : b.location_address || '');
}

export function planLines(b) {
  const r = JSON.parse(b.rules), cur = b.currency;
  const lines = [];
  if (b.now_cents > 0 || b.credit_used > 0) {
    const label = { keep: 'Non-refundable deposit', refund: 'Refundable deposit', credit: 'Deposit, kept as credit if you cancel in time' }[r.refund_rule];
    lines.push({ when: 'Booking', label: r.pct === 100 ? 'Paid in full' : label, amount: money(b.now_cents, cur) + (b.credit_used ? ` (plus ${money(b.credit_used, cur)} credit)` : '') });
  }
  if (b.hold_cents > 0) lines.push({ when: fmtWhen(b.start_ts - 86400, b.tz), label: 'Card hold for damage, released after you leave unless something is damaged', amount: money(b.hold_cents, cur) });
  if (b.balance_cents > 0) lines.push({ when: fmtWhen(b.end_ts, b.tz), label: b.now_cents > 0 || b.hold_cents > 0 ? 'Balance, charged when your appointment ends' : 'Pay at your appointment', amount: money(b.balance_cents, cur) });
  return lines;
}

async function afterConfirm(env, bookingId, base) {
  const b = await details(env, bookingId);
  const later = b.series_id && b.series_id !== b.id; // the rest of a weekly series: calendar only, the first booking's email covers it
  if (!later) await count(env, b.business_id, 'booked');
  const more = extras(b), place = where(b);
  const access = await googleAccess(env, { id: b.staff_row, google_token: b.google_token });
  if (access) {
    try {
      const how = session(b);
      const ev = await google.insertEvent(env, access, {
        bookingId, summary: `${b.service_name}: ${b.client_name}`, location: how.location || place || undefined,
        description: `Booked through Orrery.\nClient: ${b.client_name} <${b.client_email}>${b.client_phone ? `\nPhone: ${b.client_phone}` : ''}${how.staff ? `\n${how.staff}` : ''}${more.length ? `\n${more.join('\n')}` : ''}\nManage: ${base}/app`,
        start: b.start_ts, end: b.end_ts, meet: !!b.video
      });
      await env.DB.prepare('UPDATE bookings SET gcal_event = ?, meet_url = ? WHERE id = ?').bind(ev.id, ev.meet, bookingId).run();
      b.meet_url = ev.meet;
    } catch (e) { await review(env, b.business_id, bookingId, 'sync_error', `Could not add ${b.client_name}'s booking to ${b.staff_name}'s Google Calendar: ${e.message}`); }
  }
  if (later) return;
  const series = b.series_id ? (await env.DB.prepare('SELECT start_ts, manage_token FROM bookings WHERE series_id = ? ORDER BY start_ts').bind(b.series_id).all()).results : [];
  const lines = planLines(b).map((l) => `  ${l.when}: ${l.label}, ${l.amount}`).join('\n'), how = session(b);
  const priced = json(b.lines, []), breakdown = priced.length > 1 ? priced.map((l) => `  ${l.label}: ${money(l.cents, b.currency)}`).join('\n') : '';
  const with_ = b.staff_kind === 'resource' ? '' : ` with ${b.staff_name}${b.also_name ? ` on ${b.also_name}` : ''}`, onWhat = b.staff_kind === 'resource' ? ` (${b.staff_name})` : b.also_name ? ` (${b.also_name})` : '';
  await send(env, {
    via: b, to: b.client_email, replyTo: b.staff_email, ics: clientInvite(env, b, base, 'REQUEST'),
    subject: `Booked: ${b.service_name}${with_ ? ` with ${b.biz_name}` : `, ${b.biz_name}`}, ${fmtWhen(b.start_ts, b.tz)}`,
    text: `${b.client_name},\n\nYou're booked for ${b.service_name}${with_}${onWhat} on ${fmtWhen(b.start_ts, b.tz)}${b.end_ts - b.start_ts >= 86400 ? ` to ${fmtWhen(b.end_ts, b.tz)}` : ''}.\n` +
      `${series.length > 1 ? `\nEvery week, ${series.length} times:\n${series.map((x) => `  ${fmtWhen(x.start_ts, b.tz)}: ${base}/m/${x.manage_token}`).join('\n')}\n` : ''}` +
      `${how.client ? `\n${how.client}\n` : ''}${more.length ? `\n${more.join('\n')}\n` : ''}${breakdown ? `\nPrice${series.length > 1 ? ', each week' : ''}:\n${breakdown}\n` : ''}\nPayment plan:\n${lines || '  Nothing to pay online.'}\n\nChange or cancel: ${base}/m/${b.manage_token}\n\n${b.biz_name}`
  });
  await send(env, { via: b, to: b.staff_email, subject: `New booking: ${b.client_name}, ${fmtWhen(b.start_ts, b.tz)}${onWhat}`, text: `${b.client_name} booked ${b.service_name}${onWhat} on ${fmtWhen(b.start_ts, b.tz)}${series.length > 1 ? `, every week for ${series.length} weeks` : ''}.${how.staff ? `\n${how.staff}` : ''}${more.length ? `\n${more.join('\n')}` : ''}\n${base}/app` });
  await textStaff(env, b, `Orrery: ${b.client_name} booked ${b.service_name}${onWhat}, ${fmtWhen(b.start_ts, b.tz)}.`);
}

export const pretty = (n) => /^\+1\d{10}$/.test(n || '') ? `(${n.slice(2, 5)}) ${n.slice(5, 8)}-${n.slice(8)}` : n;

/** How the session happens, in words for the client, the staff member and a calendar location. */
export function session(b) {
  if (b.meet_url) return { client: `Join on Google Meet: ${b.meet_url}`, staff: `Google Meet: ${b.meet_url}`, location: b.meet_url, short: `Join: ${b.meet_url}` };
  if (b.call_mode === 'bridge' && b.client_phone) return { client: `${b.staff_name} will call you at ${pretty(b.client_phone)} from ${pretty(b.twilio_from)}. To reach them during your session, call that number.`, staff: `Phone session: Orrery rings ${b.staff_phone ? pretty(b.staff_phone) : 'your phone (add it in Setup)'} at the start time; press 1 to connect ${b.client_name}.`, location: 'Phone call', short: `${b.staff_name} will call you from ${pretty(b.twilio_from)}.` };
  if (b.call_mode === 'own' && b.client_phone) return { client: `${b.staff_name} will call you at ${pretty(b.client_phone)}.`, staff: `Phone session: call ${b.client_name} at tel:${b.client_phone}`, location: 'Phone call', short: `${b.staff_name} will call you at ${pretty(b.client_phone)}.` };
  return { client: '', staff: '', location: '', short: '' };
}

const fromEmail = (env) => (/<([^>]+)>/.exec(env.MAIL_FROM || '') || [])[1] || env.MAIL_FROM || 'bookings@arok.ai';
export function clientInvite(env, b, base, method) {
  const how = session(b);
  return { method, body: invite({ uid: `${b.id}@orrery.arok.ai`, seq: b.ics_seq || 0, method, start: b.start_ts, end: b.end_ts, summary: `${b.service_name} with ${b.biz_name}`,
    location: how.location || where(b), description: `${how.client ? `${how.client}\n\n` : ''}Change or cancel: ${base}/m/${b.manage_token}`,
    organizer: { name: b.biz_name, email: b.mail_from || fromEmail(env) }, attendee: { name: b.client_name, email: b.client_email } }) };
}

async function account(env, b) {
  if (!b.twilio_sid || !b.twilio_token) return null;
  return { sid: b.twilio_sid, token: await unseal(env.SIGNING_KEY, b.twilio_token), from: b.twilio_from };
}
/** Texts never block a booking: failures are logged. */
export async function textTo(env, b, to, body) {
  const acct = to && await account(env, b);
  if (!acct) return false;
  try { await twilio.text(env, acct, to, body); return true; } catch (e) { console.log(`[twilio] text: ${e.message}`); return false; }
}
const textStaff = (env, b, body) => textTo(env, b, b.staff_phone, body);
export const textClient = (env, b, body) => b.sms_ok ? textTo(env, b, b.client_phone, body) : false;
export { account as twilioAccount };

export async function review(env, businessId, bookingId, kind, message) {
  const open = await env.DB.prepare('SELECT id FROM reviews WHERE business_id = ? AND booking_id IS ? AND kind = ? AND resolved_at IS NULL').bind(businessId, bookingId, kind).first();
  if (!open) await env.DB.prepare('INSERT INTO reviews (id, business_id, booking_id, kind, message, created_at) VALUES (?, ?, ?, ?, ?, ?)').bind(id('rv'), businessId, bookingId, kind, message, nowTs()).run();
}

/** Cancel by the client (rules apply) or by staff (full refund of what was paid, unless keepDeposit). */
export async function cancel(env, bookingId, { by, keepDeposit = false, asCredit = false, reason = '' }) {
  const b = await details(env, bookingId);
  if (!b || b.status !== 'confirmed') return { error: 'This booking can no longer be cancelled here.' };
  // Claim the cancellation first, so a double click or a client and staff cancelling together can't refund or credit twice.
  const claimed = await env.DB.prepare("UPDATE bookings SET status = 'cancelled' WHERE id = ? AND status = 'confirmed'").bind(bookingId).run();
  if (!claimed.meta.changes) return { error: 'This booking can no longer be cancelled here.' };
  const rules = JSON.parse(b.rules), now = nowTs();
  const out = by === 'staff'
    ? asCredit ? { refund: 0, credit: b.now_cents, restoreCredit: b.credit_used, late: false }
      : { refund: keepDeposit ? 0 : b.now_cents, credit: 0, restoreCredit: keepDeposit ? 0 : b.credit_used, late: false }
    : cancelOutcome({ rules, start: b.start_ts, now, nowPaid: b.now_cents, creditUsed: b.credit_used });
  if (out.refund > 0) {
    try { await stripe.refund(env, b.stripe_account, b.payment_intent, out.refund, `refund-${bookingId}`); }
    catch (e) { // put it back as it was; nothing has changed for the client
      await env.DB.prepare("UPDATE bookings SET status = 'confirmed' WHERE id = ?").bind(bookingId).run();
      console.log(`[stripe] refund ${bookingId}: ${e.message}`);
      return { error: `The refund didn't go through (${e.message}), so the booking is still on. Try again in a minute.` };
    }
    await env.DB.prepare("INSERT INTO payments (id, booking_id, kind, amount_cents, status, stripe_id, created_at) VALUES (?, ?, 'refund', ?, 'refunded', ?, ?)").bind(id('pay'), bookingId, out.refund, b.payment_intent, now).run();
  }
  await env.DB.batch([
    env.DB.prepare('DELETE FROM occupancy WHERE booking_id = ?').bind(bookingId),
    env.DB.prepare("UPDATE payments SET status = 'skipped' WHERE booking_id = ? AND kind = 'balance' AND status IN ('pending', 'failed', 'at_visit')").bind(bookingId),
    env.DB.prepare('UPDATE customers SET credit_cents = credit_cents + ? WHERE id = ?').bind(out.credit + out.restoreCredit, b.customer_id)
  ]);
  const access = b.gcal_event ? await googleAccess(env, { id: b.staff_row, google_token: b.google_token }) : null;
  if (access) try { await google.deleteEvent(env, access, b.gcal_event); } catch (e) { console.log(`[google] delete: ${e.message}`); }
  if (b.hold_status === 'held') await letGo(env, b);
  // A pack class comes back when cancelled in time (or by the business); the place goes to the waitlist.
  let packBack = false;
  if (b.pack_id && (by === 'staff' || !out.late)) { await env.DB.prepare('UPDATE packs SET used = MAX(0, used - ?) WHERE id = ?').bind(b.qty, b.pack_id).run(); packBack = true; }
  // An included visit comes back the same way; cancelled late, it stays used (the booking keeps counting toward the month).
  const visitBack = b.member_visits > 0 && (by === 'staff' || !out.late);
  if (visitBack) await env.DB.prepare('UPDATE bookings SET member_visits = 0 WHERE id = ?').bind(bookingId).run();
  await offerOpening(env, { business_id: b.business_id, service_id: b.service_id, start_ts: b.start_ts, staff_id: b.staff_id });
  const what = packBack ? `The class${b.qty > 1 ? 'es are' : ' is'} back in your pack.` : b.pack_id ? 'It was within the cancellation window, so the class from your pack is used.'
    : visitBack ? 'The included visit is back in your membership.' : b.member_visits ? 'It was within the cancellation window, so the included visit is used.' : out.refund ? `${money(out.refund, b.currency)} is on its way back to your card.` : out.credit ? `${money(out.credit, b.currency)} is saved as credit for your next visit.` : out.late ? 'It was within the cancellation window, so the deposit is kept.' : rules.refund_rule === 'keep' && b.now_cents ? 'The deposit was non-refundable.' : '';
  b.ics_seq = (b.ics_seq || 0) + 1;
  await env.DB.prepare('UPDATE bookings SET ics_seq = ? WHERE id = ?').bind(b.ics_seq, bookingId).run();
  await send(env, { via: b, to: b.client_email, ics: clientInvite(env, b, env.BASE_URL || '', 'CANCEL'), subject: `Cancelled: ${b.service_name}, ${fmtWhen(b.start_ts, b.tz)}`, text: `${b.client_name},\n\nYour ${b.service_name} on ${fmtWhen(b.start_ts, b.tz)} is cancelled${reason ? ` (${reason})` : ''}. ${what}\n\n${b.biz_name}` });
  if (by === 'client') {
    await send(env, { via: b, to: b.staff_email, subject: `Cancelled by client: ${b.client_name}, ${fmtWhen(b.start_ts, b.tz)}`, text: `${b.client_name} cancelled. ${what}` });
    await textStaff(env, b, `Orrery: ${b.client_name} cancelled ${b.service_name}, ${fmtWhen(b.start_ts, b.tz)}.`);
  }
  return { ok: true, ...out, message: `Cancelled. ${what}`.trim() };
}

async function chargeBalance(env, b, reason) {
  const pay = await env.DB.prepare("SELECT * FROM payments WHERE booking_id = ? AND kind = 'balance' AND status IN ('pending', 'failed')").bind(b.id).first();
  if (!pay) return { ok: true, nothing: true };
  try {
    if (!b.stripe_customer || !b.stripe_pm) throw new Error('No saved card on this booking');
    const pi = await stripe.chargeSaved(env, b.stripe_account, { customer: b.stripe_customer, paymentMethod: b.stripe_pm, amount: pay.amount_cents, currency: b.currency, fee: fee(pay.amount_cents, bps(env)), description: `${b.service_name}, ${reason}`, idem: `balance-${pay.id}-${pay.attempts}` });
    await env.DB.prepare("UPDATE payments SET status = 'paid', stripe_id = ?, attempts = attempts + 1 WHERE id = ?").bind(pi.id, pay.id).run();
    return { ok: true };
  } catch (e) {
    await env.DB.prepare("UPDATE payments SET status = 'failed', attempts = attempts + 1, last_error = ? WHERE id = ?").bind(e.message, pay.id).run();
    await review(env, b.business_id, b.id, 'balance_failed', `${b.client_name}'s ${money(pay.amount_cents, b.currency)} balance for ${b.service_name} on ${fmtWhen(b.start_ts, b.tz)} did not go through: ${e.message}`);
    await send(env, { via: b, to: b.client_email, subject: `Payment didn't go through: ${b.biz_name}`, text: `${b.client_name},\n\nThe ${money(pay.amount_cents, b.currency)} balance for ${b.service_name} on ${fmtWhen(b.start_ts, b.tz)} didn't go through on your card. ${b.biz_name} will be in touch, or you can reply to this email.` });
    return { ok: false, error: e.message };
  }
}

/** Staff marks a no-show: the balance is charged now when the rules say so. */
export async function noShow(env, bookingId) {
  const b = await details(env, bookingId);
  if (!b || b.status !== 'confirmed') return { error: 'Only a confirmed booking can be marked as a no-show.' };
  const rules = JSON.parse(b.rules);
  const claimed = await env.DB.prepare("UPDATE bookings SET status = 'no_show' WHERE id = ? AND status = 'confirmed'").bind(bookingId).run();
  if (!claimed.meta.changes) return { error: 'Only a confirmed booking can be marked as a no-show.' };
  if (!rules.noshow_full) { await env.DB.prepare("UPDATE payments SET status = 'skipped' WHERE booking_id = ? AND kind = 'balance' AND status = 'pending'").bind(bookingId).run(); return { ok: true }; }
  return chargeBalance(env, b, 'missed appointment');
}

export async function retryBalance(env, bookingId) { return chargeBalance(env, await details(env, bookingId), 'balance'); }

export async function markPaidInPerson(env, bookingId) {
  await env.DB.batch([
    env.DB.prepare("UPDATE payments SET status = 'paid', stripe_id = 'in_person' WHERE booking_id = ? AND kind = 'balance' AND status IN ('pending', 'failed', 'at_visit')").bind(bookingId),
    env.DB.prepare("UPDATE reviews SET resolved_at = ? WHERE booking_id = ? AND kind = 'balance_failed' AND resolved_at IS NULL").bind(nowTs(), bookingId)
  ]);
}

/** Every 5 minutes: settle holds, charge balances that are due, read changes made in Google. */
export async function scheduled(env, base) {
  const now = nowTs(), db = env.DB;
  const holds = await db.prepare("SELECT id FROM bookings WHERE status = 'held' AND hold_expires < ?").bind(now).all();
  for (const h of holds.results) {
    let state = 'held';
    try { state = await confirm(env, h.id, base); } catch (e) { console.log(`[cron] confirm ${h.id}: ${e.message}`); }
    if (state === 'held') try { await release(env, h.id); } catch (e) { console.log(`[cron] release ${h.id}: ${e.message}`); }
  }
  const due = await db.prepare("SELECT p.booking_id FROM payments p JOIN bookings b ON b.id = p.booking_id WHERE p.kind = 'balance' AND p.status = 'pending' AND p.due_ts <= ? AND b.status = 'confirmed' LIMIT 50").bind(now).all();
  for (const d of due.results) {
    try { // one booking that can't be charged must not hold up the rest
      const b = await details(env, d.booking_id);
      const r = await chargeBalance(env, b, 'balance');
      if (r.ok) await db.prepare("UPDATE bookings SET status = 'completed' WHERE id = ? AND status = 'confirmed'").bind(b.id).run();
    } catch (e) { console.log(`[cron] balance ${d.booking_id}: ${e.stack || e.message}`); }
  }
  await db.prepare("UPDATE bookings SET status = 'completed' WHERE status = 'confirmed' AND end_ts < ? AND id NOT IN (SELECT booking_id FROM payments WHERE kind = 'balance' AND status IN ('pending', 'failed'))").bind(now - 3600).run();
  // Each stage on its own: a failure in one (a Stripe outage, one bad row) is logged and the others still run.
  const stage = async (name, f) => { try { await f(); } catch (e) { console.log(`[cron] ${name}: ${e.stack || e.message}`); } };
  await stage('damage holds', () => damageHolds(env));
  await stage('waitlist', () => waitlistTick(env));
  await stage('members', () => syncMembers(env, base, (bizId) => loadBusiness(db, 'id', bizId)));
  // Pack purchases abandoned at Checkout (its session lasts 31 minutes).
  await stage('packs', () => db.prepare("DELETE FROM packs WHERE status = 'held' AND created_at < ?").bind(nowTs() - 86400).run());
  await stage('google', () => syncGoogle(env, base));
}

/**
 * Damage holds: the card is authorised a day before the start and the hold let go two days after the end. A card
 * authorisation lapses after about 7 days, so a long stay's hold is let go by then whatever happens.
 */
async function damageHolds(env) {
  const now = nowTs(), db = env.DB;
  const due = await db.prepare("SELECT id FROM bookings WHERE status = 'confirmed' AND hold_cents > 0 AND hold_status IS NULL AND start_ts BETWEEN ? AND ? LIMIT 50").bind(now, now + 86400).all();
  for (const { id: bid } of due.results) {
    const claimed = await db.prepare("UPDATE bookings SET hold_status = 'placing' WHERE id = ? AND hold_status IS NULL").bind(bid).run();
    if (!claimed.meta.changes) continue;
    const b = await details(env, bid);
    try {
      if (!b.stripe_customer || !b.stripe_pm) throw new Error('No saved card on this booking');
      const pi = await stripe.authorize(env, b.stripe_account, { customer: b.stripe_customer, paymentMethod: b.stripe_pm, amount: b.hold_cents, currency: b.currency, description: `Damage hold: ${b.service_name}`, idem: `hold-${bid}` });
      await db.prepare("UPDATE bookings SET hold_status = 'held', hold_pi = ? WHERE id = ?").bind(pi.id, bid).run();
    } catch (e) {
      await db.prepare("UPDATE bookings SET hold_status = 'failed' WHERE id = ?").bind(bid).run();
      await review(env, b.business_id, bid, 'hold_failed', `The ${money(b.hold_cents, b.currency)} damage hold for ${b.client_name} (${fmtWhen(b.start_ts, b.tz)}) didn't go through: ${e.message}`);
      await send(env, { via: b, to: b.client_email, subject: `Card hold didn't go through: ${b.biz_name}`, text: `${b.client_name},\n\nWe couldn't place the ${money(b.hold_cents, b.currency)} damage hold on your card for ${b.service_name} on ${fmtWhen(b.start_ts, b.tz)}. ${b.biz_name} will be in touch, or you can reply to this email.` });
    }
  }
  const old = await db.prepare("SELECT id FROM bookings WHERE hold_status = 'held' AND (end_ts + 2 * 86400 < ? OR start_ts + 5 * 86400 < ?) LIMIT 50").bind(now, now).all();
  for (const { id: bid } of old.results) await letGo(env, await details(env, bid));
}
async function letGo(env, b) {
  try { await stripe.releaseHold(env, b.stripe_account, b.hold_pi); } catch (e) { if (!/cancel|status/i.test(e.message)) { console.log(`[stripe] release hold: ${e.message}`); return false; } }
  await env.DB.prepare("UPDATE bookings SET hold_status = 'released' WHERE id = ? AND hold_status = 'held'").bind(b.id).run();
  return true;
}
/** Staff take some or all of a damage hold; the rest is let go. */
export async function claimHold(env, bookingId, cents) {
  const b = await details(env, bookingId);
  if (!b || b.hold_status !== 'held') return { error: 'There is no hold on this booking right now.' };
  const amount = Math.min(b.hold_cents, Math.max(1, Math.round(cents)));
  const claimed = await env.DB.prepare("UPDATE bookings SET hold_status = 'claiming' WHERE id = ? AND hold_status = 'held'").bind(bookingId).run();
  if (!claimed.meta.changes) return { error: 'There is no hold on this booking right now.' };
  try { await stripe.capture(env, b.stripe_account, b.hold_pi, amount, fee(amount, bps(env))); }
  catch (e) { await env.DB.prepare("UPDATE bookings SET hold_status = 'held' WHERE id = ?").bind(bookingId).run(); return { error: `Stripe refused: ${e.message}` }; }
  await env.DB.batch([
    env.DB.prepare("UPDATE bookings SET hold_status = 'claimed' WHERE id = ?").bind(bookingId),
    env.DB.prepare("INSERT INTO payments (id, booking_id, kind, amount_cents, status, stripe_id, created_at) VALUES (?, ?, 'hold', ?, 'paid', ?, ?)").bind(id('pay'), bookingId, amount, b.hold_pi, nowTs())
  ]);
  await send(env, { via: b, to: b.client_email, subject: `${money(amount, b.currency)} taken from your hold: ${b.biz_name}`, text: `${b.client_name},\n\n${b.biz_name} has taken ${money(amount, b.currency)} of the ${money(b.hold_cents, b.currency)} hold for ${b.service_name} on ${fmtWhen(b.start_ts, b.tz)}${amount < b.hold_cents ? '; the rest is released' : ''}. Reply to this email with any questions.` });
  return { ok: true, message: `Took ${money(amount, b.currency)} from the hold.` };
}
export async function releaseDamageHold(env, bookingId) {
  const b = await details(env, bookingId);
  if (!b || b.hold_status !== 'held') return { error: 'There is no hold on this booking right now.' };
  return await letGo(env, b) ? { ok: true, message: 'Hold released.' } : { error: 'Stripe could not release it yet; try again in a minute.' };
}

/**
 * Close a court, a room, a person or everything for a while (rain-out, repairs, a holiday). Bookings already in that
 * time can be left, refunded, or turned into credit; each client is emailed with the reason.
 */
export async function closeTime(env, biz, { staffId = null, from, to, reason = '', bookings = 'leave' }) {
  await env.DB.prepare('INSERT INTO closures (id, business_id, staff_id, from_ts, to_ts, reason) VALUES (?, ?, ?, ?, ?, ?)').bind(id('cl'), biz.id, staffId, from, to, reason).run();
  if (bookings === 'leave') return { closed: true, cancelled: 0 };
  const hit = await env.DB.prepare(`SELECT id FROM bookings WHERE business_id = ? AND status = 'confirmed' AND start_ts < ? AND end_ts > ?${staffId ? ' AND staff_id = ?' : ''}`).bind(...[biz.id, to, from, ...(staffId ? [staffId] : [])]).all();
  let n = 0;
  for (const r of hit.results) if ((await cancel(env, r.id, { by: 'staff', asCredit: bookings === 'credit', reason })).ok) n++;
  return { closed: true, cancelled: n, of: hit.results.length };
}

/** Read Orrery's events back from each connected calendar: moves apply when free, deletions wait for review. */
export async function syncGoogle(env, base) {
  const staff = await env.DB.prepare('SELECT * FROM staff WHERE google_token IS NOT NULL AND active = 1').all();
  for (const s of staff.results) {
    const access = await googleAccess(env, s);
    const since = (s.google_synced_at || nowTs() - 86400) - 120, started = nowTs();
    let events;
    try {
      if (!access) throw new Error('sign-in refused');
      events = await google.changedEvents(env, access, since);
      if (s.avail === 'calendar') await google.busy(env, access, started, started + 60, ['primary', s.open_cal]);
    } catch (e) { console.log(`[google] poll ${s.id}: ${e.message}`); await googleTrouble(env, s); continue; }
    for (const ev of events) {
      if (!ev.booking) continue;
      const b = await details(env, ev.booking);
      if (!b || b.status !== 'confirmed' || b.staff_id !== s.id) continue;
      if (ev.cancelled) {
        await review(env, b.business_id, b.id, 'google_deleted', `${b.client_name}'s ${fmtTime(b.start_ts, b.tz)} on ${fmtWhen(b.start_ts, b.tz).split(',')[0]} was deleted in Google Calendar. Nothing has changed in Orrery yet.`);
      } else if (ev.start && ev.start !== b.start_ts) {
        const moved = await move(env, b, ev.start);
        if (moved) {
          Object.assign(b, moved);
          await send(env, { via: b, to: b.client_email, ics: clientInvite(env, b, base, 'REQUEST'), subject: `New time: ${b.service_name} with ${b.biz_name}`, text: `${b.client_name},\n\nYour ${b.service_name} has moved to ${fmtWhen(ev.start, b.tz)}.\n\nChange or cancel: ${base}/m/${b.manage_token}\n\n${b.biz_name}` });
          await textClient(env, b, `${b.biz_name}: your ${b.service_name} moved to ${fmtWhen(ev.start, b.tz)}.`);
        }
        else await review(env, b.business_id, b.id, 'google_moved', `${b.client_name}'s booking was moved in Google Calendar to ${fmtWhen(ev.start, b.tz)}, but that time is taken. Orrery still has ${fmtWhen(b.start_ts, b.tz)}.`);
      }
    }
    await env.DB.batch([ // synced again: any alert about this calendar is settled
      env.DB.prepare('UPDATE staff SET google_synced_at = ? WHERE id = ?').bind(started, s.id),
      env.DB.prepare("UPDATE reviews SET resolved_at = ? WHERE staff_id = ? AND kind = 'google_failed' AND resolved_at IS NULL").bind(started, s.id)
    ]);
  }
}

/** One open Needs review item per person while their calendar can't be read; resolved when they reconnect. */
async function googleTrouble(env, s) {
  const stale = nowTs() - (s.google_synced_at || 0);
  if (stale < 30 * 60) return; // a blip; the next runs may well work
  const what = s.avail === 'calendar' ? 'their open time can\'t be read, so clients can\'t book them' : 'their Google events aren\'t blocking bookings and moves in Google aren\'t coming back';
  const since = stale < 2 * 3600 ? `${Math.round(stale / 60)} minutes` : `${Math.round(stale / 3600)} hours`;
  const open = await env.DB.prepare("SELECT 1 FROM reviews WHERE staff_id = ? AND kind = 'google_failed' AND resolved_at IS NULL").bind(s.id).first();
  if (!open) await env.DB.prepare("INSERT INTO reviews (id, business_id, staff_id, kind, message, created_at) VALUES (?, ?, ?, 'google_failed', ?, ?)")
    .bind(id('rv'), s.business_id, s.id, `${s.name}'s Google Calendar hasn't synced for ${since}: ${what}. ${s.name} can fix it by signing in to Orrery and choosing Reconnect Google Calendar on Today.`, nowTs()).run();
}

async function move(env, b, start) {
  const service = await env.DB.prepare('SELECT * FROM services WHERE id = ?').bind(b.service_id).first();
  const end = start + (b.end_ts - b.start_ts); // same length, new start
  const held = (await env.DB.prepare('SELECT DISTINCT staff_id, seat FROM occupancy WHERE booking_id = ?').bind(b.id).all()).results;
  const seats = held.filter((r) => r.staff_id === b.staff_id).map((r) => r.seat), alsoSeats = held.filter((r) => r.staff_id === b.also_id).map((r) => r.seat);
  if (!seats.length) seats.push(0);
  try {
    await env.DB.batch([
      env.DB.prepare('DELETE FROM occupancy WHERE booking_id = ?').bind(b.id),
      ...seats.map((seat) => fill(env.DB, b.staff_id, seat, b.id, blockSpan(start, service, { len: (b.end_ts - b.start_ts) / 60 }))),
      ...alsoSeats.map((seat) => fill(env.DB, b.also_id, seat, b.id, blockSpan(start, service, { len: (b.end_ts - b.start_ts) / 60 }))), // the court moves with the coach, if it's free
      env.DB.prepare('UPDATE bookings SET start_ts = ?, end_ts = ?, notified = 0, ics_seq = ics_seq + 1 WHERE id = ?').bind(start, end, b.id),
      env.DB.prepare("UPDATE payments SET due_ts = ? WHERE booking_id = ? AND kind = 'balance' AND status = 'pending'").bind(end, b.id)
    ]);
    return { start_ts: start, end_ts: end, ics_seq: (b.ics_seq || 0) + 1, notified: 0 };
  } catch (e) { if (/UNIQUE|constraint/i.test(e.message)) return false; throw e; }
}

// ---- Waitlists ---------------------------------------------------------------------------------------------------
/** Someone joins the waitlist for a full time. */
export async function joinWaitlist(env, biz, service, { start, name, email, qty, location }) {
  const tz = tzFor(biz, location);
  if (!service.o.waitlist) return { error: 'This one has no waitlist.' };
  if (!Number.isInteger(start) || start < nowTs()) return { error: 'Pick a time that is still to come.' };
  const dup = await env.DB.prepare("SELECT id FROM waitlist WHERE service_id = ? AND start_ts = ? AND email = ? AND status IN ('waiting', 'offered')").bind(service.id, start, email).first();
  if (dup) return { ok: true, already: true };
  const token = `${id('w')}${id('t').slice(-8)}`;
  await env.DB.prepare('INSERT INTO waitlist (id, business_id, service_id, start_ts, name, email, qty, token, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)')
    .bind(id('wl'), biz.id, service.id, start, name, email, Math.max(1, Math.min(service.o.partyMax, qty || 1)), token, nowTs()).run();
  const base = env.BASE_URL || '';
  await send(env, { via: biz, to: email, subject: `You're on the waitlist: ${service.name}, ${fmtWhen(start, tz)}`, text: `${name},\n\nYou're on the waitlist for ${service.name} on ${fmtWhen(start, tz)}. If a place opens, we email you and hold it for you for two hours.\n\nLeave the waitlist: ${base}/b/${biz.slug}/leave?w=${token}\n\n${biz.name}` });
  return { ok: true };
}

/**
 * Places opened: offer them to the people waiting, in order, holding each offer for two hours (less when the start is
 * near). Only what is really free is offered: the resource's capacity, less the busiest moment of the class and any
 * places already held for others. A party bigger than what opened keeps its place in line for the next opening.
 */
export async function offerOpening(env, f) {
  if (!f.staff_id) return;
  const svc = await env.DB.prepare(`SELECT s.name, s.opts, s.minutes, s.buffer_before, s.buffer_after, z.slug, z.name AS biz_name, COALESCE(l.tz, z.tz) AS tz, z.mail_url, z.mail_secret, z.mail_from, z.id AS business_id, t.capacity
      FROM services s JOIN businesses z ON z.id = s.business_id LEFT JOIN staff t ON t.id = ? LEFT JOIN locations l ON l.id = t.location_id WHERE s.id = ?`).bind(f.staff_id, f.service_id).first();
  if (!svc || !serviceOpts(svc.opts).waitlist) return;
  const now = nowTs();
  if (f.start_ts - now < 3600) return; // too close to be useful
  const us = units(...blockSpan(f.start_ts, svc));
  const [used, held, line] = await env.DB.batch([
    env.DB.prepare('SELECT COALESCE(MAX(n), 0) AS n FROM (SELECT COUNT(*) AS n FROM occupancy WHERE staff_id = ? AND unit BETWEEN ? AND ? GROUP BY unit)').bind(f.staff_id, us[0], us.at(-1)),
    env.DB.prepare("SELECT COALESCE(SUM(qty), 0) AS n FROM waitlist WHERE staff_id = ? AND start_ts = ? AND status = 'offered' AND offer_until > ?").bind(f.staff_id, f.start_ts, now),
    env.DB.prepare("SELECT * FROM waitlist WHERE service_id = ? AND start_ts = ? AND status = 'waiting' ORDER BY created_at LIMIT 50").bind(f.service_id, f.start_ts)
  ]);
  let free = (svc.capacity || 1) - used.results[0].n - held.results[0].n;
  const until = Math.min(now + 2 * 3600, f.start_ts - 1800), base = env.BASE_URL || '';
  for (const next of line.results) {
    if (free <= 0) break;
    if (next.qty > free) continue;
    const took = await env.DB.prepare("UPDATE waitlist SET status = 'offered', offer_until = ?, staff_id = ? WHERE id = ? AND status = 'waiting'").bind(until, f.staff_id, next.id).run();
    if (!took.meta.changes) continue;
    free -= next.qty;
    await send(env, { via: svc, to: next.email, subject: `A place opened: ${svc.name}, ${fmtWhen(f.start_ts, svc.tz)}`, text: `${next.name},\n\nA place${next.qty > 1 ? ` for ${next.qty}` : ''} opened for ${svc.name} on ${fmtWhen(f.start_ts, svc.tz)}. It's held for you until ${fmtTime(until, svc.tz)}:\n${base}/b/${svc.slug}?offer=${next.token}\n\nIf you don't want it, do nothing and it goes to the next person.\n\n${svc.biz_name}` });
  }
}

/** Offers nobody took go to the next in line. */
export async function waitlistTick(env) {
  const gone = await env.DB.prepare("SELECT * FROM waitlist WHERE status = 'offered' AND offer_until <= ? LIMIT 50").bind(nowTs()).all();
  for (const w of gone.results) {
    const r = await env.DB.prepare("UPDATE waitlist SET status = 'expired' WHERE id = ? AND status = 'offered'").bind(w.id).run();
    if (r.meta.changes) await offerOpening(env, w);
  }
}

// ---- Class packs -------------------------------------------------------------------------------------------------
/** Buy a pack: a held row and Checkout for the pack's price. The code is emailed once it's paid. */
export async function buyPack(env, biz, service, { name, email }, base) {
  const p = service.o.pack;
  if (!p) return { error: 'There is no pack for this one.' };
  if (!biz.stripe_ready) return { error: `${biz.name} is not taking online payments yet.` };
  let c = await env.DB.prepare('SELECT id FROM customers WHERE business_id = ? AND email = ?').bind(biz.id, email).first();
  if (!c) { c = { id: id('cus') }; await env.DB.prepare("INSERT INTO customers (id, business_id, name, email, created_at, seen_at, source) VALUES (?, ?, ?, ?, ?5, ?5, 'pack')").bind(c.id, biz.id, name, email, nowTs()).run(); }
  const packId = id('pk'), code = crypto.randomUUID().replace(/[^a-f0-9]/g, '').slice(0, 10).toUpperCase(), now = nowTs();
  await env.DB.prepare("INSERT INTO packs (id, business_id, service_id, customer_id, code, total, price_cents, expires_at, status, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, 'held', ?)")
    .bind(packId, biz.id, service.id, c.id, code, p.count, p.cents, now + p.days * 86400, now).run();
  try {
    const s = await stripe.checkout(env, biz.stripe_account, { amount: p.cents, currency: biz.currency, name: `${p.count} classes: ${service.name}`, email, saveCard: false, fee: fee(p.cents, bps(env)), bookingId: packId,
      success: `${base}/b/${biz.slug}/pack?p=${packId}`, cancel: `${base}/b/${biz.slug}`, expiresAt: now + 31 * 60 });
    await env.DB.prepare('UPDATE packs SET checkout_session = ? WHERE id = ?').bind(s.id, packId).run();
    return { redirect: s.url };
  } catch (e) { console.log(`[stripe] pack: ${e.message}`); return { error: 'Payment could not be started. Nothing was charged; please try again.' }; }
}
/** After Checkout: activate the pack and email its code. Safe to call more than once. */
export async function confirmPack(env, biz, packId) {
  const k = await env.DB.prepare('SELECT k.*, s.name AS service_name, c.email, c.name AS client_name FROM packs k JOIN services s ON s.id = k.service_id JOIN customers c ON c.id = k.customer_id WHERE k.id = ? AND k.business_id = ?').bind(packId, biz.id).first();
  if (!k || k.status === 'active' || !k.checkout_session) return k;
  const s = await stripe.getCheckout(env, biz.stripe_account, k.checkout_session);
  if (s.payment_status !== 'paid') return k;
  const r = await env.DB.prepare("UPDATE packs SET status = 'active', payment_intent = ?, expires_at = ? + (expires_at - created_at) WHERE id = ? AND status = 'held'").bind(s.payment_intent?.id || null, nowTs(), packId).run();
  const fresh = await env.DB.prepare('SELECT k.*, s.name AS service_name, c.email, c.name AS client_name FROM packs k JOIN services s ON s.id = k.service_id JOIN customers c ON c.id = k.customer_id WHERE k.id = ?').bind(packId).first();
  if (r.meta.changes) await send(env, { via: biz, to: fresh.email, subject: `Your ${fresh.total}-class pack: ${biz.name}`, text: `${fresh.client_name},\n\nYour pack of ${fresh.total} ${fresh.service_name} classes is ready. Use it by ${fmtDay(fresh.expires_at, biz.tz)}.\n\nPack code: ${fresh.code}\n\nEnter the code when you book and nothing is charged. Cancel in time and the class goes back in your pack. Keep the code to yourself: anyone with it can book from your pack.\n\nBook: ${env.BASE_URL || ''}/b/${biz.slug}\n\n${biz.name}` });
  return fresh;
}
