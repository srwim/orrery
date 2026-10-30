// Booking life cycle against D1: availability, hold, confirm, cancel, no-show, and the scheduled jobs.
import { slots, units, blockSpan, plan, cancelOutcome, fee } from './core.js';
import { local, zonedTs, addDays, fmtWhen, fmtTime } from './time.js';
import { id, nowTs, money, unseal } from './util.js';
import * as stripe from './stripe.js';
import * as google from './google.js';
import { send } from './mail.js';
import * as twilio from './twilio.js';
import { invite } from './ics.js';

const bps = (env) => Number(env.FEE_BPS || 100);

export async function loadBusiness(db, where, value) {
  const biz = await db.prepare(`SELECT * FROM businesses WHERE ${where === 'id' ? 'id' : 'slug'} = ?`).bind(value).first();
  if (!biz) return null;
  const [services, staff, hours] = await db.batch([
    db.prepare('SELECT * FROM services WHERE business_id = ? AND active = 1 ORDER BY sort, name').bind(biz.id),
    db.prepare("SELECT id, name, email, role, phone, google_token, google_synced_at, avail, open_cal, CASE WHEN photo IS NULL THEN 0 ELSE length(photo) END AS photo_v FROM staff WHERE business_id = ? AND active = 1 ORDER BY (role = 'owner') DESC, name").bind(biz.id),
    db.prepare('SELECT weekday, opens, closes FROM hours WHERE business_id = ?').bind(biz.id)
  ]);
  biz.services = services.results;
  biz.staff = staff.results;
  biz.hours = Object.fromEntries(hours.results.map((h) => [h.weekday, [h.opens, h.closes]]));
  return biz;
}

/** Anonymous step counts per business per day (no cookies, no identifiers). */
export const STEPS = ['view', 'time', 'details', 'booked'];
export function count(env, businessId, step) {
  return env.DB.prepare('INSERT INTO funnel (business_id, day, step, n) VALUES (?, ?, ?, 1) ON CONFLICT (business_id, day, step) DO UPDATE SET n = n + 1')
    .bind(businessId, new Date().toISOString().slice(0, 10), step).run();
}

/** Taking bookings: agreements accepted, something to book, hours set, a way to be paid, and email from the business's own site (showcases need neither). */
export function missing(biz) {
  const m = [];
  if (!biz.dpa_accepted_at) m.push('Accept the Terms of Service and Data Processing Agreement.');
  if (!biz.services.length) m.push('Add a service.');
  if (!Object.keys(biz.hours).length && biz.staff.some((s) => s.avail !== 'calendar')) m.push('Set your hours.');
  if (!biz.demo && biz.pct > 0 && !biz.stripe_ready) m.push('Connect Stripe to take payments.');
  if (!biz.demo && !biz.mail_url) m.push('Connect your email (your WordPress site or your mailbox), so booking emails come from your own address.');
  return m;
}
export const isReady = (biz) => missing(biz).length === 0;

/** Phone on the booking form: required for phone sessions, optional (for texts) when Twilio is connected. */
export const phoneNeed = (biz) => biz.call_mode && biz.call_mode !== 'off' ? 'required' : biz.twilio_sid ? 'optional' : 'none';

export function ruleText(biz) {
  if (biz.pct === 0) return 'Nothing is due when you book.';
  const share = biz.pct === 100 ? 'The full price' : `${biz.pct}% of the price`;
  const r = { keep: 'is non-refundable', refund: `is refunded if you cancel at least ${biz.cutoff_hours} hours ahead`, credit: `becomes credit for another visit if you cancel at least ${biz.cutoff_hours} hours ahead` }[biz.refund_rule];
  const rest = biz.pct === 100 ? '' : ' The rest is charged to the same card when your appointment ends.';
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

/** Open starts on a local date for a service, with which staff are free at each. */
export async function availability(env, biz, service, date) {
  return (await availabilityRange(env, biz, service, date, 1))[0].slots;
}

/** A run of days from one occupancy query and one Google free/busy read per staff member. */
export async function availabilityRange(env, biz, service, fromDate, days) {
  const dates = Array.from({ length: days }, (_, i) => addDays(fromDate, i));
  const from = zonedTs(fromDate, 0, biz.tz), to = zonedTs(addDays(fromDate, days), 0, biz.tz);
  const staffIds = biz.staff.map((s) => s.id);
  if (!staffIds.length) return dates.map((date) => ({ date, slots: [] }));
  const rows = await env.DB.prepare(`SELECT staff_id, unit FROM occupancy WHERE unit >= ? AND unit < ? AND staff_id IN (${staffIds.map(() => '?').join(',')})`)
    .bind(Math.floor((from - 86400) / 300), Math.ceil((to + 86400) / 300), ...staffIds).all();
  const taken = new Set(rows.results.map((r) => `${r.staff_id}:${r.unit}`));
  // If Google can't be read: hours staff stay bookable on Orrery's own bookings (the sync cron flags it in Needs review);
  // staff whose open time lives in Google aren't bookable until it can be read again.
  const busy = {}, open = {};
  await Promise.all(biz.staff.map(async (s) => {
    const cal = s.avail === 'calendar' ? s.open_cal : null;
    if (s.avail === 'calendar') open[s.id] = [];
    const access = await googleAccess(env, s);
    if (!access) return;
    try {
      const r = await google.busy(env, access, from, to, cal ? ['primary', cal] : ['primary']);
      busy[s.id] = r.primary;
      if (cal) open[s.id] = r[cal];
    } catch (e) { console.log(`[google] busy ${s.id}: ${e.message}`); }
  }));
  const now = nowTs();
  return dates.map((date) => ({ date, slots: slots({ date, tz: biz.tz, hours: biz.hours, service, staff: staffIds, taken, busy, open, now, leadMinutes: biz.lead_minutes, windowDays: biz.window_days, step: biz.step_minutes }) }));
}

/**
 * Hold a time: re-check it server-side, write the booking and its occupancy in one batch
 * (a clash on the occupancy key fails the whole batch), then send the client to Checkout.
 */
export async function hold(env, biz, input, base) {
  const service = biz.services.find((s) => s.id === input.service);
  if (!service) return { error: 'That service is not offered.' };
  const date = local(input.start, biz.tz).date;
  const open = (await availability(env, biz, service, date)).find((s) => s.start === input.start);
  if (!open) return { error: 'That time was just booked by someone else. Pick another; nothing was charged.', taken: true };
  // "Anyone": the free person with the least booked that day, so work spreads across the team.
  let staffId = input.staff && open.staff.includes(input.staff) ? input.staff : open.staff[0];
  if (!input.staff && open.staff.length > 1) {
    const day0 = zonedTs(date, 0, biz.tz), load = await env.DB.prepare(`SELECT staff_id, COUNT(*) AS n FROM occupancy WHERE unit >= ? AND unit < ? AND staff_id IN (${open.staff.map(() => '?').join(',')}) GROUP BY staff_id`)
      .bind(Math.floor(day0 / 300), Math.floor((day0 + 86400) / 300), ...open.staff).all();
    const n = Object.fromEntries(load.results.map((r) => [r.staff_id, r.n]));
    staffId = open.staff.reduce((best, sid) => ((n[sid] || 0) < (n[best] || 0) ? sid : best), open.staff[0]);
  }
  if (input.staff && staffId !== input.staff) return { error: 'That person is no longer free at that time. Pick another time or anyone.', taken: true };
  if (biz.pct > 0 && !biz.stripe_ready) return { error: `${biz.name} is not taking online payments yet. Please contact them to book.` };

  const db = env.DB, now = nowTs();
  let customer = await db.prepare('SELECT * FROM customers WHERE business_id = ? AND email = ?').bind(biz.id, input.email).first();
  if (!customer) {
    customer = { id: id('cus'), credit_cents: 0 };
    await db.prepare('INSERT INTO customers (id, business_id, name, email, phone, sms_ok) VALUES (?, ?, ?, ?, ?, ?)').bind(customer.id, biz.id, input.name, input.email, input.phone || null, input.phone && input.sms ? 1 : 0).run();
  } else await db.prepare('UPDATE customers SET name = ?, phone = COALESCE(?, phone), sms_ok = ? WHERE id = ?').bind(input.name, input.phone || null, input.phone ? (input.sms ? 1 : 0) : customer.sms_ok, customer.id).run();

  const p = plan({ priceCents: service.price_cents, pct: biz.pct, credit: customer.credit_cents });
  const bookingId = id('bk'), end = input.start + service.minutes * 60;
  const rules = JSON.stringify({ pct: biz.pct, refund_rule: biz.refund_rule, cutoff_hours: biz.cutoff_hours, noshow_full: biz.noshow_full });
  const free = p.nowCents === 0;
  const stmts = [
    db.prepare(`INSERT INTO bookings (id, business_id, staff_id, service_id, customer_id, start_ts, end_ts, status, hold_expires, manage_token, price_cents, now_cents, credit_used, balance_cents, rules, created_at)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`).bind(bookingId, biz.id, staffId, service.id, customer.id, input.start, end, free ? 'confirmed' : 'held', free ? null : now + 35 * 60, id('mt'), service.price_cents, p.nowCents, p.creditUsed, p.balanceCents, rules, now),
    ...units(...blockSpan(input.start, service)).map((u) => db.prepare('INSERT INTO occupancy (staff_id, unit, booking_id) VALUES (?, ?, ?)').bind(staffId, u, bookingId))
  ];
  if (p.nowCents > 0) stmts.push(db.prepare("INSERT INTO payments (id, booking_id, kind, amount_cents, status, created_at) VALUES (?, ?, 'now', ?, 'pending', ?)").bind(id('pay'), bookingId, p.nowCents, now));
  // With nothing to pay now there's no Checkout and no saved card (unless one is on file from before): the balance is paid at the visit.
  const atVisit = free && !customer.stripe_pm;
  if (p.balanceCents > 0) stmts.push(db.prepare("INSERT INTO payments (id, booking_id, kind, amount_cents, status, due_ts, created_at) VALUES (?, ?, 'balance', ?, ?, ?, ?)").bind(id('pay'), bookingId, p.balanceCents, atVisit ? 'at_visit' : 'pending', end, now));
  try { await db.batch(stmts); }
  catch (e) {
    if (/UNIQUE|constraint/i.test(e.message)) return { error: 'That time was just booked by someone else. Pick another; nothing was charged.', taken: true };
    throw e;
  }

  if (free) { await afterConfirm(env, bookingId, base); return { redirect: `${base}/b/${biz.slug}/done?b=${bookingId}` }; }
  try {
    const session = await stripe.checkout(env, biz.stripe_account, {
      amount: p.nowCents, currency: biz.currency, name: `${service.name}, ${fmtWhen(input.start, biz.tz)}`, email: input.email,
      saveCard: p.balanceCents > 0 || biz.noshow_full, fee: fee(p.nowCents, bps(env)), bookingId,
      success: `${base}/b/${biz.slug}/done?b=${bookingId}&session={CHECKOUT_SESSION_ID}`, cancel: `${base}/b/${biz.slug}?released=${bookingId}`,
      expiresAt: now + 31 * 60
    });
    await db.prepare('UPDATE bookings SET checkout_session = ? WHERE id = ?').bind(session.id, bookingId).run();
    return { redirect: session.url };
  } catch (e) {
    await release(env, bookingId);
    console.log(`[stripe] checkout: ${e.message}`);
    return { error: 'Payment could not be started. Nothing was charged; please try again.' };
  }
}

async function release(env, bookingId) {
  await env.DB.batch([
    env.DB.prepare("UPDATE bookings SET status = 'cancelled', hold_expires = NULL WHERE id = ? AND status = 'held'").bind(bookingId),
    env.DB.prepare('DELETE FROM occupancy WHERE booking_id = ?').bind(bookingId),
    env.DB.prepare("UPDATE payments SET status = 'skipped' WHERE booking_id = ? AND status = 'pending'").bind(bookingId)
  ]);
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

/** Confirm a held booking once Checkout reports it paid. Safe to call more than once. */
export async function confirm(env, bookingId, base) {
  const b = await env.DB.prepare('SELECT b.*, z.stripe_account FROM bookings b JOIN businesses z ON z.id = b.business_id WHERE b.id = ?').bind(bookingId).first();
  if (!b) return null;
  if (b.status !== 'held') return b.status;
  if (!b.checkout_session) return 'held';
  const s = await stripe.getCheckout(env, b.stripe_account, b.checkout_session);
  if (s.payment_status !== 'paid') return 'held';
  const pi = s.payment_intent;
  const changed = await env.DB.prepare("UPDATE bookings SET status = 'confirmed', hold_expires = NULL, payment_intent = ? WHERE id = ? AND status = 'held'").bind(pi.id, bookingId).run();
  if (!changed.meta.changes) return 'confirmed';
  await env.DB.batch([
    env.DB.prepare("UPDATE payments SET status = 'paid', stripe_id = ? WHERE booking_id = ? AND kind = 'now'").bind(pi.id, bookingId),
    env.DB.prepare('UPDATE customers SET stripe_customer = ?, stripe_pm = ?, credit_cents = credit_cents - ? WHERE id = ?').bind(s.customer, pi.payment_method, b.credit_used, b.customer_id)
  ]);
  await afterConfirm(env, bookingId, base);
  return 'confirmed';
}

export async function details(env, bookingId) {
  return env.DB.prepare(`SELECT b.*, s.name AS service_name, s.minutes, c.name AS client_name, c.email AS client_email, c.stripe_customer, c.stripe_pm, c.phone AS client_phone, c.sms_ok,
      t.name AS staff_name, t.email AS staff_email, t.phone AS staff_phone, t.google_token, t.id AS staff_row, z.slug, z.name AS biz_name, z.tz, z.currency, z.video, z.stripe_account,
      z.call_mode, z.twilio_sid, z.twilio_token, z.twilio_from, z.mail_url, z.mail_secret, z.mail_from
    FROM bookings b JOIN services s ON s.id = b.service_id JOIN customers c ON c.id = b.customer_id JOIN staff t ON t.id = b.staff_id JOIN businesses z ON z.id = b.business_id WHERE b.id = ?`).bind(bookingId).first();
}

export function planLines(b) {
  const r = JSON.parse(b.rules), cur = b.currency;
  const lines = [];
  if (b.now_cents > 0 || b.credit_used > 0) {
    const label = { keep: 'Non-refundable deposit', refund: 'Refundable deposit', credit: 'Deposit, kept as credit if you cancel in time' }[r.refund_rule];
    lines.push({ when: 'Booking', label: r.pct === 100 ? 'Paid in full' : label, amount: money(b.now_cents, cur) + (b.credit_used ? ` (plus ${money(b.credit_used, cur)} credit)` : '') });
  }
  if (b.balance_cents > 0) lines.push({ when: fmtWhen(b.end_ts, b.tz), label: b.now_cents > 0 ? 'Balance, charged when your appointment ends' : 'Pay at your appointment', amount: money(b.balance_cents, cur) });
  return lines;
}

async function afterConfirm(env, bookingId, base) {
  const b = await details(env, bookingId);
  await count(env, b.business_id, 'booked');
  const access = await googleAccess(env, { id: b.staff_row, google_token: b.google_token });
  if (access) {
    try {
      const how = session(b);
      const ev = await google.insertEvent(env, access, {
        bookingId, summary: `${b.service_name}: ${b.client_name}`, location: how.location || undefined,
        description: `Booked through Orrery.\nClient: ${b.client_name} <${b.client_email}>${b.client_phone ? `\nPhone: ${b.client_phone}` : ''}${how.staff ? `\n${how.staff}` : ''}\nManage: ${base}/app`,
        start: b.start_ts, end: b.end_ts, meet: !!b.video
      });
      await env.DB.prepare('UPDATE bookings SET gcal_event = ?, meet_url = ? WHERE id = ?').bind(ev.id, ev.meet, bookingId).run();
      b.meet_url = ev.meet;
    } catch (e) { await review(env, b.business_id, bookingId, 'sync_error', `Could not add ${b.client_name}'s booking to ${b.staff_name}'s Google Calendar: ${e.message}`); }
  }
  const lines = planLines(b).map((l) => `  ${l.when}: ${l.label}, ${l.amount}`).join('\n'), how = session(b);
  await send(env, {
    via: b, to: b.client_email, replyTo: b.staff_email, ics: clientInvite(env, b, base, 'REQUEST'),
    subject: `Booked: ${b.service_name} with ${b.biz_name}, ${fmtWhen(b.start_ts, b.tz)}`,
    text: `${b.client_name},\n\nYou're booked for ${b.service_name} with ${b.staff_name} on ${fmtWhen(b.start_ts, b.tz)}.\n${how.client ? `\n${how.client}\n` : ''}\nPayment plan:\n${lines || '  Nothing to pay online.'}\n\nChange or cancel: ${base}/m/${b.manage_token}\n\n${b.biz_name}`
  });
  await send(env, { via: b, to: b.staff_email, subject: `New booking: ${b.client_name}, ${fmtWhen(b.start_ts, b.tz)}`, text: `${b.client_name} booked ${b.service_name} on ${fmtWhen(b.start_ts, b.tz)}.${how.staff ? `\n${how.staff}` : ''}\n${base}/app` });
  await textStaff(env, b, `Orrery: ${b.client_name} booked ${b.service_name}, ${fmtWhen(b.start_ts, b.tz)}.`);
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
    location: how.location, description: `${how.client ? `${how.client}\n\n` : ''}Change or cancel: ${base}/m/${b.manage_token}`,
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
export async function cancel(env, bookingId, { by, keepDeposit = false }) {
  const b = await details(env, bookingId);
  if (!b || b.status !== 'confirmed') return { error: 'This booking can no longer be cancelled here.' };
  // Claim the cancellation first, so a double click or a client and staff cancelling together can't refund or credit twice.
  const claimed = await env.DB.prepare("UPDATE bookings SET status = 'cancelled' WHERE id = ? AND status = 'confirmed'").bind(bookingId).run();
  if (!claimed.meta.changes) return { error: 'This booking can no longer be cancelled here.' };
  const rules = JSON.parse(b.rules), now = nowTs();
  const out = by === 'staff'
    ? { refund: keepDeposit ? 0 : b.now_cents, credit: 0, restoreCredit: keepDeposit ? 0 : b.credit_used, late: false }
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
  const what = out.refund ? `${money(out.refund, b.currency)} is on its way back to your card.` : out.credit ? `${money(out.credit, b.currency)} is saved as credit for your next visit.` : out.late ? 'It was within the cancellation window, so the deposit is kept.' : rules.refund_rule === 'keep' && b.now_cents ? 'The deposit was non-refundable.' : '';
  b.ics_seq = (b.ics_seq || 0) + 1;
  await env.DB.prepare('UPDATE bookings SET ics_seq = ? WHERE id = ?').bind(b.ics_seq, bookingId).run();
  await send(env, { via: b, to: b.client_email, ics: clientInvite(env, b, env.BASE_URL || '', 'CANCEL'), subject: `Cancelled: ${b.service_name}, ${fmtWhen(b.start_ts, b.tz)}`, text: `${b.client_name},\n\nYour ${b.service_name} on ${fmtWhen(b.start_ts, b.tz)} is cancelled. ${what}\n\n${b.biz_name}` });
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
    if (state === 'held') await release(env, h.id);
  }
  const due = await db.prepare("SELECT p.booking_id FROM payments p JOIN bookings b ON b.id = p.booking_id WHERE p.kind = 'balance' AND p.status = 'pending' AND p.due_ts <= ? AND b.status = 'confirmed' LIMIT 50").bind(now).all();
  for (const d of due.results) {
    const b = await details(env, d.booking_id);
    const r = await chargeBalance(env, b, 'balance');
    if (r.ok) await db.prepare("UPDATE bookings SET status = 'completed' WHERE id = ? AND status = 'confirmed'").bind(b.id).run();
  }
  await db.prepare("UPDATE bookings SET status = 'completed' WHERE status = 'confirmed' AND end_ts < ? AND id NOT IN (SELECT booking_id FROM payments WHERE kind = 'balance' AND status IN ('pending', 'failed'))").bind(now - 3600).run();
  await syncGoogle(env, base);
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
  const end = start + service.minutes * 60;
  try {
    await env.DB.batch([
      env.DB.prepare('DELETE FROM occupancy WHERE booking_id = ?').bind(b.id),
      ...units(...blockSpan(start, service)).map((u) => env.DB.prepare('INSERT INTO occupancy (staff_id, unit, booking_id) VALUES (?, ?, ?)').bind(b.staff_id, u, b.id)),
      env.DB.prepare('UPDATE bookings SET start_ts = ?, end_ts = ?, notified = 0, ics_seq = ics_seq + 1 WHERE id = ?').bind(start, end, b.id),
      env.DB.prepare("UPDATE payments SET due_ts = ? WHERE booking_id = ? AND kind = 'balance' AND status = 'pending'").bind(end, b.id)
    ]);
    return { start_ts: start, end_ts: end, ics_seq: (b.ics_seq || 0) + 1, notified: 0 };
  } catch (e) { if (/UNIQUE|constraint/i.test(e.message)) return false; throw e; }
}
