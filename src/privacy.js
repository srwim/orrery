// Privacy duties: client export and deletion, business export and closure, automatic expiry of old client details.
import { id, nowTs, unseal } from './util.js';
import * as google from './google.js';
import * as stripe from './stripe.js';
import * as twilio from './twilio.js';
import { forget } from './sync.js';

export const DPA_VERSION = '2026-11-04';
export const RETAIN_BOOKED_DAYS = 3 * 365;   // client details kept 3 years after their last appointment
export const RETAIN_UNBOOKED_DAYS = 30;      // details from a booking that was never completed

const iso = (ts) => (ts ? new Date(ts * 1000).toISOString() : null);

async function sha(text) {
  const d = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(String(text).toLowerCase()));
  return [...new Uint8Array(d)].map((b) => b.toString(16).padStart(2, '0')).join('');
}

export async function log(env, businessId, kind, email, actor) {
  await env.DB.prepare('INSERT INTO privacy_log (id, business_id, kind, subject, actor, created_at) VALUES (?, ?, ?, ?, ?, ?)')
    .bind(id('pl'), businessId, kind, email ? await sha(email) : null, actor, nowTs()).run();
}

/** Everything Orrery holds about one client of one business. */
export async function exportClient(env, businessId, customerId, actor) {
  const c = await env.DB.prepare('SELECT * FROM customers WHERE id = ? AND business_id = ?').bind(customerId, businessId).first();
  if (!c || c.deleted_at) return null;
  const [biz, bookings, payments, packs, waits, mems, ords, ofiles, events] = await env.DB.batch([
    env.DB.prepare('SELECT name, currency FROM businesses WHERE id = ?').bind(businessId),
    env.DB.prepare('SELECT b.id, s.name AS service, t.name AS with_staff, b.start_ts, b.end_ts, b.status, b.price_cents, b.now_cents, b.credit_used, b.balance_cents, b.meet_url, b.qty, b.answers, b.lines, b.hold_cents, b.hold_status, b.created_at FROM bookings b JOIN services s ON s.id = b.service_id JOIN staff t ON t.id = b.staff_id WHERE b.customer_id = ? ORDER BY b.start_ts').bind(customerId),
    env.DB.prepare('SELECT p.booking_id, p.kind, p.amount_cents, p.status, p.due_ts, p.created_at FROM payments p JOIN bookings b ON b.id = p.booking_id WHERE b.customer_id = ? ORDER BY p.created_at').bind(customerId),
    env.DB.prepare("SELECT k.code, s.name AS service, k.total, k.used, k.price_cents, k.expires_at, k.status, k.created_at FROM packs k JOIN services s ON s.id = k.service_id WHERE k.customer_id = ? AND k.status != 'held'").bind(customerId),
    env.DB.prepare('SELECT s.name AS service, w.start_ts, w.name, w.qty, w.status, w.offer_until, w.created_at FROM waitlist w JOIN services s ON s.id = w.service_id WHERE w.business_id = ? AND w.email = ?').bind(businessId, c.email),
    env.DB.prepare("SELECT p.name AS plan, m.code, m.status, m.source, m.renews_at, m.ends_at, m.created_at FROM members m JOIN plans p ON p.id = m.plan_id WHERE m.customer_id = ? AND m.status != 'pending'").bind(customerId),
    env.DB.prepare("SELECT o.id, o.number, s.name AS service, o.qty, o.status, o.answers, o.price_cents, o.tax_cents, o.created_at FROM orders o JOIN services s ON s.id = o.service_id WHERE o.customer_id = ? AND o.status != 'held' ORDER BY o.created_at").bind(customerId),
    env.DB.prepare("SELECT f.order_id, f.name, f.created_at FROM order_files f JOIN orders o ON o.id = f.order_id WHERE o.customer_id = ?").bind(customerId),
    env.DB.prepare('SELECT kind, body, at FROM crm_events WHERE customer_id = ? ORDER BY at').bind(customerId)
  ]);
  await log(env, businessId, 'export', c.email, actor);
  return {
    exported_at: iso(nowTs()),
    business: biz.results[0].name,
    held_by: 'Orrery (AROK.AI) on behalf of the business',
    client: { name: c.name, email: c.email, phone: c.phone, text_reminders: !!c.sms_ok, credit: c.credit_cents / 100, card_on_file_with_stripe: !!c.stripe_pm },
    bookings: bookings.results.map((b) => ({ id: b.id, service: b.service, with: b.with_staff, starts: iso(b.start_ts), ends: iso(b.end_ts), status: b.status, price: b.price_cents / 100, paid_at_booking: b.now_cents / 100, credit_used: b.credit_used / 100, balance: b.balance_cents / 100, video_link: b.meet_url, party: b.qty, details: b.answers ? JSON.parse(b.answers) : null, price_lines: b.lines ? JSON.parse(b.lines).map((l) => ({ label: l.label, amount: l.cents / 100 })) : null, damage_hold: b.hold_cents ? { amount: b.hold_cents / 100, status: b.hold_status } : null, booked_at: iso(b.created_at) })),
    payments: payments.results.map((p) => ({ booking: p.booking_id, kind: p.kind, amount: p.amount_cents / 100, status: p.status, due: iso(p.due_ts), recorded_at: iso(p.created_at) })),
    class_packs: packs.results.map((k) => ({ code: k.code, service: k.service, classes: k.total, used: k.used, price: k.price_cents / 100, expires: iso(k.expires_at), status: k.status, bought_at: iso(k.created_at) })),
    waitlists: waits.results.map((w) => ({ service: w.service, class_starts: iso(w.start_ts), name: w.name, places: w.qty, status: w.status, offer_held_until: w.offer_until ? iso(w.offer_until) : null, joined_at: iso(w.created_at) })),
    memberships: mems.results.map((m) => ({ plan: m.plan, member_code: m.code, status: m.status, paid: m.source === 'stripe' ? 'through Stripe' : 'added by the business', renews: m.renews_at ? iso(m.renews_at) : null, ends: m.ends_at ? iso(m.ends_at) : null, joined: iso(m.created_at) })),
    orders: ords.results.map((o) => ({ number: o.number, service: o.service, quantity: o.qty, status: o.status, details: o.answers ? JSON.parse(o.answers) : null, paid: (o.price_cents + o.tax_cents) / 100, tax: o.tax_cents / 100, ordered_at: iso(o.created_at),
      result_files: ofiles.results.filter((f) => f.order_id === o.id).map((f) => ({ name: f.name, added: iso(f.created_at) })) })),
    marketing_email: { subscribed: !!c.marketing, since: c.marketing ? iso(c.marketing_at) : null, last_changed: iso(c.marketing_at) },
    pipeline_stage: c.stage || null,
    history: events.results.map((e) => ({ what: e.kind, at: iso(e.at), details: e.body ? JSON.parse(e.body) : null })),
    currency: biz.results[0].currency,
    note: 'Card numbers are never stored by Orrery; they are held by Stripe for the business.'
  };
}

/** Why a client's details can't be deleted yet, or null when they can. */
export async function deleteBlocker(env, customerId) {
  const upcoming = await env.DB.prepare("SELECT COUNT(*) AS n FROM bookings WHERE customer_id = ? AND status IN ('held', 'confirmed') AND end_ts > ?").bind(customerId, nowTs()).first();
  if (upcoming.n) return 'There is an upcoming booking. Cancel it first, then delete.';
  const owed = await env.DB.prepare("SELECT COUNT(*) AS n FROM payments p JOIN bookings b ON b.id = p.booking_id WHERE b.customer_id = ? AND p.kind = 'balance' AND p.status IN ('pending', 'failed') AND b.status NOT IN ('cancelled')").bind(customerId).first();
  if (owed.n) return 'A balance is still unpaid. Settle it with the business first, then delete.';
  const paying = await env.DB.prepare("SELECT COUNT(*) AS n FROM members WHERE customer_id = ? AND source = 'stripe' AND status IN ('active', 'past_due') AND ends_at IS NULL").bind(customerId).first();
  const open = await env.DB.prepare("SELECT COUNT(*) AS n FROM orders WHERE customer_id = ? AND status IN ('ordered', 'received', 'in_progress')").bind(customerId).first();
  if (open.n) return 'An order is still being worked on. Finish or cancel it first, then delete.';
  if (paying.n) return 'A membership is still renewing. Cancel it first (from the member page, or by the business under Members), then delete.';
  return null;
}

/**
 * Delete a client's personal details. Booking and payment amounts stay, without the person, for the business's accounts.
 * Also removes their name from calendar events Orrery created and their saved card from the business's Stripe account.
 */
export async function deleteClient(env, businessId, customerId, actor, { kind = 'delete', force = false } = {}) {
  const c = await env.DB.prepare('SELECT c.*, z.stripe_account FROM customers c JOIN businesses z ON z.id = c.business_id WHERE c.id = ? AND c.business_id = ?').bind(customerId, businessId).first();
  if (!c || c.deleted_at) return { error: 'No details to delete.' };
  if (!force) { const why = await deleteBlocker(env, customerId); if (why) return { error: why }; }

  if (kind === 'delete') {
    const events = await env.DB.prepare('SELECT b.gcal_event, s.name AS service, t.google_token FROM bookings b JOIN services s ON s.id = b.service_id JOIN staff t ON t.id = b.staff_id WHERE b.customer_id = ? AND b.gcal_event IS NOT NULL AND t.google_token IS NOT NULL').bind(customerId).all();
    for (const e of events.results) {
      try {
        const access = await google.accessToken(env, await unseal(env.SIGNING_KEY, e.google_token));
        await google.patchEvent(env, access, e.gcal_event, { summary: `${e.service}: deleted client`, description: 'Client details deleted at their request.', location: '' });
      } catch (err) { console.log(`[privacy] calendar scrub: ${err.message}`); }
    }
    if (c.stripe_customer && c.stripe_account) {
      try { await stripe.deleteCustomer(env, c.stripe_account, c.stripe_customer); } catch (err) { console.log(`[privacy] stripe customer: ${err.message}`); }
    }
  }
  await forget(env, c); // their own Mailchimp or HubSpot list unsubscribes them too
  // Result files go from storage too; the order rows stay, without answers or a share link, for the business's accounts.
  const files = await env.DB.prepare('SELECT f.key FROM order_files f JOIN orders o ON o.id = f.order_id WHERE o.customer_id = ?').bind(customerId).all();
  if (env.FILES) for (const f of files.results) await env.FILES.delete(f.key);
  await env.DB.batch([
    env.DB.prepare('DELETE FROM order_files WHERE order_id IN (SELECT id FROM orders WHERE customer_id = ?)').bind(customerId),
    env.DB.prepare("UPDATE orders SET answers = CASE WHEN answers IS NULL THEN NULL ELSE '{\"deleted\":true}' END, share_token = NULL WHERE customer_id = ?").bind(customerId),
    env.DB.prepare("UPDATE customers SET name = 'Deleted client', email = ?, stripe_customer = NULL, stripe_pm = NULL, phone = NULL, sms_ok = 0, credit_cents = 0, marketing = 0, stage = NULL, deleted_at = ? WHERE id = ?").bind(`deleted-${customerId}@invalid`, nowTs(), customerId),
    env.DB.prepare('DELETE FROM crm_events WHERE customer_id = ?').bind(customerId),
    env.DB.prepare('DELETE FROM blast_to WHERE customer_id = ?').bind(customerId),
    env.DB.prepare('DELETE FROM reviews WHERE booking_id IN (SELECT id FROM bookings WHERE customer_id = ?)').bind(customerId),
    env.DB.prepare('DELETE FROM waitlist WHERE business_id = ? AND email = ?').bind(businessId, c.email),
    // A membership record stays for the books, ended and with a code nobody has.
    env.DB.prepare("UPDATE members SET status = 'cancelled', ends_at = COALESCE(MIN(ends_at, ?2), ?2), code = 'X' || id, token = 'X' || token WHERE customer_id = ?1").bind(customerId, nowTs()),
    env.DB.prepare("UPDATE bookings SET meet_url = NULL, answers = CASE WHEN answers IS NULL THEN NULL ELSE '{\"deleted\":true}' END WHERE customer_id = ?").bind(customerId)
  ]);
  await log(env, businessId, kind, c.email, actor);
  return { ok: true };
}

/**
 * Expire details Orrery no longer needs: 3 years after a client's last appointment, 30 days after the last contact for
 * people who never booked (a booking not completed, a waitlist, a quote request). Kept while they're subscribed.
 */
export async function expireOld(env) {
  const now = nowTs();
  const rows = await env.DB.prepare(`SELECT c.id, c.business_id, MAX(b.end_ts) AS last_end, MAX(b.status IN ('confirmed', 'completed', 'no_show')) AS booked
      FROM customers c LEFT JOIN bookings b ON b.customer_id = c.id WHERE c.deleted_at IS NULL AND c.marketing = 0 AND COALESCE(c.seen_at, 0) < ?2
        AND NOT EXISTS (SELECT 1 FROM packs k WHERE k.customer_id = c.id AND ((k.status = 'held' AND k.created_at > ?3) OR (k.status = 'active' AND k.expires_at > ?4)))
        AND NOT EXISTS (SELECT 1 FROM orders o WHERE o.customer_id = c.id AND (o.status IN ('ordered', 'received', 'in_progress', 'ready') OR o.created_at > ?4))
        AND NOT EXISTS (SELECT 1 FROM members m WHERE m.customer_id = c.id AND (m.status IN ('active', 'past_due') OR (m.status = 'pending' AND m.created_at > ?3) OR COALESCE(m.ends_at, m.created_at) > ?4))
      GROUP BY c.id
      HAVING (booked = 1 AND last_end < ?1) OR (COALESCE(booked, 0) = 0 AND COALESCE(last_end, 0) < ?2) LIMIT 200`)
    // A class pack counts like an appointment: kept while it can be used, then for the same 3 years after it expires.
    .bind(now - RETAIN_BOOKED_DAYS * 86400, now - RETAIN_UNBOOKED_DAYS * 86400, now - 86400, now - RETAIN_BOOKED_DAYS * 86400).all();
  let n = 0;
  // ponytail: waitlist entries aren't tied to a client record, so they go 30 days after the class on their own.
  await env.DB.prepare('DELETE FROM waitlist WHERE start_ts < ?').bind(now - RETAIN_UNBOOKED_DAYS * 86400).run();
  for (const r of rows.results) if ((await deleteClient(env, r.business_id, r.id, 'retention', { kind: 'expire', force: true })).ok) n++;
  return n;
}

/** The whole business as JSON, for the owner. Google tokens and internal secrets are left out. */
export async function exportBusiness(env, biz, actor) {
  const q = (sql) => env.DB.prepare(sql).bind(biz.id);
  const [staff, services, hours, customers, bookings, payments, reviews, packs, waits, plans, mems, ords, ofiles, codes, events, blasts] = await env.DB.batch([
    q('SELECT id, name, email, kind, capacity, location_id, role, phone, active, google_token IS NOT NULL AS google_connected FROM staff WHERE business_id = ?'),
    q('SELECT id, name, minutes, price_cents, buffer_before, buffer_after, opts, active FROM services WHERE business_id = ?'),
    q('SELECT weekday, opens, closes FROM hours WHERE business_id = ?'),
    q('SELECT id, name, email, phone, sms_ok, credit_cents, created_at, source, stage, marketing, marketing_at, deleted_at FROM customers WHERE business_id = ?'),
    q('SELECT id, staff_id, service_id, customer_id, start_ts, end_ts, status, price_cents, now_cents, credit_used, balance_cents, qty, answers, lines, series_id, hold_cents, hold_status, created_at FROM bookings WHERE business_id = ?'),
    q('SELECT p.id, p.booking_id, p.kind, p.amount_cents, p.status, p.due_ts, p.stripe_id, p.created_at FROM payments p JOIN bookings b ON b.id = p.booking_id WHERE b.business_id = ?'),
    q('SELECT kind, message, created_at, resolved_at FROM reviews WHERE business_id = ?'),
    q('SELECT id, service_id, customer_id, code, total, used, price_cents, expires_at, status, created_at FROM packs WHERE business_id = ?'),
    q('SELECT id, service_id, start_ts, name, email, qty, status, offer_until, created_at FROM waitlist WHERE business_id = ?'),
    q('SELECT id, name, blurb, price_cents, interval, perks, active, created_at FROM plans WHERE business_id = ?'),
    q("SELECT id, plan_id, customer_id, status, source, renews_at, ends_at, created_at FROM members WHERE business_id = ? AND status != 'pending'"),
    q("SELECT id, number, service_id, customer_id, member_id, qty, answers, lines, price_cents, tax_cents, status, created_at, updated_at FROM orders WHERE business_id = ? AND status != 'held'"),
    q('SELECT f.id, f.order_id, f.name, f.type, f.size, f.created_at FROM order_files f JOIN orders o ON o.id = f.order_id WHERE o.business_id = ?'),
    q('SELECT code, pct, max_uses, uses, ends_at, active, created_at FROM codes WHERE business_id = ?'),
    q('SELECT customer_id, kind, body, staff_id, at FROM crm_events WHERE business_id = ?'),
    q('SELECT id, subject, body, audience, total, sent, failed, status, created_at, done_at FROM blasts WHERE business_id = ?')
  ]);
  await log(env, biz.id, 'business_export', null, actor);
  const { services: _s, staff: _t, people: _p, resources: _r, locations: _l, closures: _c, hours: _h, twilio_token: _k, mail_secret: _m, maps_key: _g, order_feed_hash: _f, catalog_hash: _ck, has_codes: _d, marketing_key: _mk, ...b } = biz;
  b.order_feed_key = biz.order_feed_hash ? 'set' : 'not set'; // never the hash
  b.catalog_key = biz.catalog_hash ? 'set' : 'not set';
  return { exported_at: iso(nowTs()), business: b, staff: staff.results, services: services.results, hours: hours.results, customers: customers.results, bookings: bookings.results, payments: payments.results, needs_review: reviews.results, class_packs: packs.results, waitlists: waits.results, plans: plans.results, members: mems.results, orders: ords.results, order_files: ofiles.results, discount_codes: codes.results, client_history: events.results, marketing_emails: blasts.results, units: 'Money in cents; times in Unix seconds.' };
}

/** Close a business: disconnect calendars and delete everything Orrery holds for it. The Stripe account stays the owner's. */
export async function closeBusiness(env, biz, actor) {
  const upcoming = await env.DB.prepare("SELECT COUNT(*) AS n FROM bookings WHERE business_id = ? AND status IN ('held', 'confirmed') AND end_ts > ?").bind(biz.id, nowTs()).first();
  if (upcoming.n) return { error: `There ${upcoming.n === 1 ? 'is 1 upcoming booking' : `are ${upcoming.n} upcoming bookings`}. Cancel them first.` };
  const paying = await env.DB.prepare("SELECT COUNT(*) AS n FROM members WHERE business_id = ? AND source = 'stripe' AND status IN ('active', 'past_due') AND ends_at IS NULL").bind(biz.id).first();
  const openOrders = await env.DB.prepare("SELECT COUNT(*) AS n FROM orders WHERE business_id = ? AND status IN ('ordered', 'received', 'in_progress')").bind(biz.id).first();
  if (openOrders.n) return { error: `${openOrders.n === 1 ? '1 order is' : `${openOrders.n} orders are`} still being worked on. Finish or cancel ${openOrders.n === 1 ? 'it' : 'them'} first.` };
  if (paying.n) return { error: `${paying.n === 1 ? '1 member still pays' : `${paying.n} members still pay`} monthly or yearly through your Stripe account. End them under Members first.` };
  const staff = await env.DB.prepare('SELECT google_token FROM staff WHERE business_id = ? AND google_token IS NOT NULL').bind(biz.id).all();
  for (const s of staff.results) { try { await google.revoke(env, await unseal(env.SIGNING_KEY, s.google_token)); } catch (e) { console.log(`[privacy] revoke: ${e.message}`); } }
  if (biz.twilio_sid) try { // hand the business's number back: stop sending its calls to Orrery
    const acct = { sid: biz.twilio_sid, token: await unseal(env.SIGNING_KEY, biz.twilio_token), from: biz.twilio_from }, n = await twilio.findNumber(env, acct, acct.from);
    if (n) await twilio.routeNumber(env, acct, n, '');
  } catch (e) { console.log(`[privacy] twilio: ${e.message}`); }
  const del = (sql) => env.DB.prepare(sql).bind(biz.id);
  const keys = await env.DB.prepare('SELECT f.key FROM order_files f JOIN orders o ON o.id = f.order_id WHERE o.business_id = ?').bind(biz.id).all();
  if (env.FILES) for (const f of keys.results) await env.FILES.delete(f.key);
  await env.DB.batch([
    del('DELETE FROM occupancy WHERE booking_id IN (SELECT id FROM bookings WHERE business_id = ?)'),
    del('DELETE FROM payments WHERE booking_id IN (SELECT id FROM bookings WHERE business_id = ?)'),
    del('DELETE FROM reviews WHERE business_id = ?'),
    del('DELETE FROM packs WHERE business_id = ?'),
    del('DELETE FROM codes WHERE business_id = ?'),
    del('DELETE FROM blast_to WHERE blast_id IN (SELECT id FROM blasts WHERE business_id = ?)'),
    del('DELETE FROM blasts WHERE business_id = ?'),
    del('DELETE FROM crm_events WHERE business_id = ?'),
    del('DELETE FROM waitlist WHERE business_id = ?'),
    del('DELETE FROM assets WHERE business_id = ?'),
    del('DELETE FROM page_versions WHERE business_id = ?'),
    del('DELETE FROM order_files WHERE order_id IN (SELECT id FROM orders WHERE business_id = ?)'),
    del('DELETE FROM orders WHERE business_id = ?'),
    del('DELETE FROM members WHERE business_id = ?'),
    del('DELETE FROM plans WHERE business_id = ?'),
    del('DELETE FROM bookings WHERE business_id = ?'),
    del('DELETE FROM customers WHERE business_id = ?'),
    del('DELETE FROM services WHERE business_id = ?'),
    del('DELETE FROM hours WHERE business_id = ?'),
    del('DELETE FROM staff WHERE business_id = ?'),
    del('DELETE FROM locations WHERE business_id = ?'),
    del('DELETE FROM closures WHERE business_id = ?'),
    del('DELETE FROM privacy_log WHERE business_id = ?'),
    del('DELETE FROM funnel WHERE business_id = ?'),
    del('DELETE FROM businesses WHERE id = ?')
  ]);
  console.log(`[privacy] closed business ${biz.id} by ${actor}`);
  return { ok: true };
}
