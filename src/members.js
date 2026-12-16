// Memberships: plans a business sells (monthly or yearly through Stripe, on its own account) or gives (added by hand),
// and what they unlock: member prices, member-only services, included visits each month, and booking further ahead.
// A member proves who they are on any booking form with the code from their welcome email plus their email address.
import { isOn } from './modules.js';
import { id, nowTs, money } from './util.js';
import { local, zonedTs, fmtDay } from './time.js';
import * as stripe from './stripe.js';
import { send } from './mail.js';

const int = (v, d, lo = 0, hi = 1e9) => { const n = Math.round(Number(v)); return Number.isFinite(n) ? Math.min(hi, Math.max(lo, n)) : d; };
const json = (s, d) => { try { return s ? JSON.parse(s) : d; } catch { return d; } };
// Codes people type: no 0/O or 1/I/L to misread.
const ALPHA = 'ABCDEFGHJKMNPQRSTUVWXYZ23456789';
const newCode = () => Array.from(crypto.getRandomValues(new Uint8Array(10)), (b) => ALPHA[b % ALPHA.length]).join('');

/** A plan's perks, normalised: percent off, included visits a month (-1 unlimited) and for which services, extra days ahead. */
export function planPerks(raw) {
  const o = typeof raw === 'string' ? json(raw, {}) : raw || {};
  return {
    pct: int(o.pct, 0, 0, 100),
    visits: int(o.visits, 0, -1, 999),
    visitServices: Array.isArray(o.visitServices) ? o.visitServices.map(String) : [],
    aheadDays: int(o.aheadDays, 0, 0, 365),
    invoice: !!(o.invoice ?? o.invoiceDays),                                 // members may pay invoiceable orders by invoice (0.12 stored days here)
    invoiceJoin: !!o.invoiceJoin,                                            // the membership itself may be paid by invoice
    prices: o.prices !== false,                                             // members on this plan get services' member prices
    // Percent off by tab, in place of pct for that tab and on top of member prices: { Testing: 20 }.
    cats: Object.fromEntries(Object.entries(o.cats && typeof o.cats === 'object' ? o.cats : {}).map(([c, p]) => [String(c).slice(0, 40), int(p, 0, 0, 100)]).filter(([c, p]) => c && p))
  };
}
export const intervalText = (p) => p.interval === 'year' ? 'a year' : p.interval === 'month' ? 'a month' : '';

/** What a plan gives, in plain words, for the booking form and emails. */
export function perksText(plan, services, currency = 'usd') {
  const k = planPerks(plan.perks), out = [];
  const names = (ids) => services.filter((s) => ids.includes(s.id)).map((s) => s.name);
  if (k.visits) out.push(`${k.visits === -1 ? 'Unlimited' : `${k.visits} included`} ${names(k.visitServices).join(', ') || 'visits'}${k.visits === -1 ? '' : ' a month'}`);
  const priced = k.prices ? services.filter((s) => s.o.memberCents != null) : [];
  if (priced.length) out.push(`Member prices: ${priced.map((s) => `${s.name} ${money(s.o.memberCents, currency)}`).join(', ')}`);
  if (k.pct) out.push(`${k.pct}% off${priced.length ? ' everything else' : ''}`);
  for (const [c, p] of Object.entries(k.cats)) out.push(`${p}% off ${c}`);
  // Hidden services stay out of a plan's public description; the business names them in the plan's blurb if it wants to.
  const only = services.filter((s) => (s.o.membersOnly || s.o.plans.length) && !s.o.hidden && (!s.o.plans.length || s.o.plans.includes(plan.plan_id || plan.id)));
  if (only.length) out.push(`Members-only: ${only.map((s) => s.name).join(', ')}`);
  if (k.aheadDays) out.push(`Book ${k.aheadDays} days further ahead`);
  if (k.invoice) out.push('Pay orders by invoice');
  return out;
}

/** The plans a business offers, for the booking form. */
export async function loadPlans(env, biz, all = false) {
  const r = await env.DB.prepare(`SELECT * FROM plans WHERE business_id = ?${all ? '' : ' AND active = 1'} ORDER BY sort, price_cents`).bind(biz.id).all();
  return r.results.map((p) => ({ ...p, k: planPerks(p.perks) }));
}

/**
 * A current membership by its code; with an email, only if the email matches (a code alone can show prices, never book).
 * Returns null when there is none.
 */
export async function findMember(env, biz, code, email) {
  const c = String(code || '').trim().toUpperCase().replace(/[^A-Z0-9]/g, '');
  if (c.length < 6 || !isOn(biz, 'memberships')) return null;   // Memberships off: no code works
  const now = nowTs();
  const m = await env.DB.prepare(`SELECT m.*, p.name AS plan_name, p.perks, p.interval, p.price_cents AS plan_cents, c.email, c.name
      FROM members m JOIN plans p ON p.id = m.plan_id JOIN customers c ON c.id = m.customer_id
      WHERE m.business_id = ? AND m.code = ? AND m.status IN ('active', 'past_due') AND (m.ends_at IS NULL OR m.ends_at > ?)`).bind(biz.id, c, now).first();
  if (!m) return null;
  if (email != null && String(email).trim().toLowerCase() !== m.email) return { mismatch: true };
  return { ...m, k: planPerks(m.perks) };
}

/** Calendar month, in the business's time zone, that a time falls in: included visits reset on the 1st. */
export function monthOf(ts, tz) {
  const d = local(ts, tz).date, [y, mo] = d.split('-').map(Number);
  const next = mo === 12 ? `${y + 1}-01-01` : `${y}-${String(mo + 1).padStart(2, '0')}-01`;
  return { key: d.slice(0, 7), from: zonedTs(`${d.slice(0, 7)}-01`, 0, tz), to: zonedTs(next, 0, tz) };
}

/** Included visits left in the month of `ts` (Infinity for unlimited, 0 when the plan has none). */
export async function visitsLeft(env, member, ts, tz) {
  if (!member.k.visits) return 0;
  if (member.k.visits === -1) return Infinity;
  const m = monthOf(ts, tz);
  // Every booking that still holds its visits counts, cancelled late ones included; cancelling in time sets them to 0.
  const used = await env.DB.prepare(`SELECT (SELECT COALESCE(SUM(member_visits), 0) FROM bookings WHERE member_id = ?1 AND start_ts >= ?2 AND start_ts < ?3)
      + (SELECT COALESCE(SUM(member_visits), 0) FROM orders WHERE member_id = ?1 AND status != 'held' AND created_at >= ?2 AND created_at < ?3) AS n`).bind(member.id, m.from, m.to).first(); // orders count in the month they're placed
  return Math.max(0, member.k.visits - used.n);
}

/**
 * Member pricing on a quote: an included visit (nothing to pay), the service's member price, or the plan's percent off.
 * `needVisits` is how many visits the booking would use (party size); `left` comes from visitsLeft.
 */
export function memberPrice(service, member, q, { left = 0, needVisits = 1, parent } = {}) {
  const o = service.o, k = member.k;
  if (k.visits && k.visitServices.includes(service.id) && left >= needVisits) {
    return { lines: [{ label: `${service.name}: included in your membership`, cents: 0 }], total: 0, visits: needVisits };
  }
  const lines = [...q.lines], cat = k.cats[o.category] ?? (parent ? k.cats[parent] : undefined);   // a sub-tab takes its tab's discount unless it has its own
  let off = 0;
  if (k.prices && o.memberCents != null && !(o.tiers && o.tiers.length) && o.unit !== 'night') {
    off = Math.max(0, service.price_cents - o.memberCents) * (o.perPerson ? q.qty : 1);
    if (off) lines.push({ label: 'Member price', cents: -off });
  } else if (k.pct && cat == null) {
    off = Math.round(q.total * k.pct / 100);
    if (off) lines.push({ label: `Member discount, ${k.pct}%`, cents: -off });
  }
  if (cat) { // the tab's discount comes off the member price: $220 member, 20% off, $176
    const more = Math.round((q.total - off) * cat / 100);
    if (more) lines.push({ label: `${member.plan_name} discount, ${cat}%`, cents: -more });
    off += more;
  }
  return { lines, total: Math.max(0, q.total - off), visits: 0 };
}

/** Become a member: a pending row and Stripe Checkout for the subscription. The code is emailed once it's paid. */
export async function join(env, biz, planId, { name, email, pay }, base) {
  const plan = await env.DB.prepare("SELECT * FROM plans WHERE id = ? AND business_id = ? AND active = 1 AND interval IN ('month', 'year')").bind(planId, biz.id).first();
  if (!plan || !isOn(biz, 'memberships')) return { error: 'Pick a membership.' };
  if (!biz.stripe_ready) return { error: `${biz.name} is not taking online payments yet.` };
  let c = await env.DB.prepare('SELECT id FROM customers WHERE business_id = ? AND email = ?').bind(biz.id, email).first();
  if (!c) { c = { id: id('cus') }; await env.DB.prepare("INSERT INTO customers (id, business_id, name, email, created_at, seen_at, source) VALUES (?, ?, ?, ?, ?5, ?5, 'membership')").bind(c.id, biz.id, name, email, nowTs()).run(); }
  const current = await env.DB.prepare("SELECT 1 FROM members WHERE customer_id = ? AND plan_id = ? AND status IN ('active', 'past_due') AND (ends_at IS NULL OR ends_at > ?)").bind(c.id, plan.id, nowTs()).first();
  if (current) return { error: `${email} already has this membership. The code is in your welcome email; ${biz.name} can resend it.` };
  if (pay === 'invoice' && !joinByInvoice(biz, plan)) return { error: `${plan.name} is paid by card. Choose Join to pay with Stripe.` };
  const memberId = id('mb');
  await env.DB.prepare("INSERT INTO members (id, business_id, plan_id, customer_id, code, token, status, source, created_at) VALUES (?, ?, ?, ?, ?, ?, 'pending', 'stripe', ?)")
    .bind(memberId, biz.id, plan.id, c.id, newCode(), id('mt'), nowTs()).run();
  if (pay === 'invoice') {
    // A subscription billed by invoice: the code is emailed once the first invoice is paid (syncMembers), not before.
    try {
      const s = await stripe.subscribeByInvoice(env, biz.stripe_account, { amount: plan.price_cents, currency: biz.currency, interval: plan.interval, name: `${biz.name}: ${plan.name}`, email, customerName: name,
        days: biz.invoice_days, feePct: Number(env.FEE_BPS || 100) / 100, memberId, look: stripe.invoiceLook(biz) });
      await env.DB.prepare('UPDATE members SET stripe_sub = ?, stripe_customer = ?, invoice_id = ?, invoice_url = ?, invoice_due = ?, checked_at = ? WHERE id = ?').bind(s.sub, s.customer, s.invoice, s.url, s.due, nowTs(), memberId).run();
      await send(env, { via: biz, to: email, subject: `Your ${plan.name} invoice: ${biz.name}`, text: `${name},\n\nThanks for joining ${plan.name}. Your invoice is ${money(plan.price_cents, biz.currency)}, due ${fmtDay(s.due, biz.tz)}.\nPay it here: ${s.url}\n\nYour member code comes by email once it's paid.\n\n${biz.name}` });
      return { ok: true, invoice: true, due: s.due };
    } catch (e) {
      console.log(`[stripe] subscribe by invoice: ${e.message}`);
      await env.DB.prepare('DELETE FROM members WHERE id = ?').bind(memberId).run();
      return { error: 'The invoice could not be made. Nothing was charged; try again, or pay by card.' };
    }
  }
  try {
    const s = await stripe.subscribe(env, biz.stripe_account, { amount: plan.price_cents, currency: biz.currency, interval: plan.interval, name: `${biz.name}: ${plan.name}`, email, feePct: Number(env.FEE_BPS || 100) / 100, memberId,
      success: `${base}/b/${biz.slug}/member/welcome?m=${memberId}`, cancel: `${base}/b/${biz.slug}` });
    await env.DB.prepare('UPDATE members SET checkout_session = ? WHERE id = ?').bind(s.id, memberId).run();
    return { redirect: s.url };
  } catch (e) {
    console.log(`[stripe] subscribe: ${e.message}`);
    await env.DB.prepare('DELETE FROM members WHERE id = ?').bind(memberId).run();
    return { error: 'Payment could not be started. Nothing was charged; please try again.' };
  }
}

/** Days to pay an invoice, or 0: the business takes invoices, and this plan (and this service, when there is one) allows it. */
export const invoiceDays = (biz, k, service) => (biz.invoice_days && k?.invoice && (!service || service.o?.invoice) ? biz.invoice_days : 0);
/** Joining by invoice: the business takes invoices and the plan's fee may be invoiced. */
export const joinByInvoice = (biz, plan) => !!(biz.invoice_days && (biz.stripe_ready || biz.demo) && ['month', 'year'].includes(plan.interval) && planPerks(json(plan.perks, {})).invoiceJoin);

/** Back from Checkout: activate and send the welcome email. Safe to call more than once. */
export async function confirmJoin(env, biz, memberId, base) {
  const m = await env.DB.prepare('SELECT * FROM members WHERE id = ? AND business_id = ?').bind(memberId, biz.id).first();
  if (!m || m.status !== 'pending' || !m.checkout_session) return m;
  const s = await stripe.getSubscribeCheckout(env, biz.stripe_account, m.checkout_session);
  if (s.status !== 'complete' || !s.subscription) return m;
  const sub = typeof s.subscription === 'string' ? await stripe.getSubscription(env, biz.stripe_account, s.subscription) : s.subscription, st = stripe.subState(sub);
  const r = await env.DB.prepare("UPDATE members SET status = ?, stripe_sub = ?, stripe_customer = ?, renews_at = ?, ends_at = ?, checked_at = ? WHERE id = ? AND status = 'pending'")
    .bind(st.status === 'pending' ? 'active' : st.status, sub.id, typeof s.customer === 'string' ? s.customer : s.customer?.id || sub.customer, st.renewsAt, st.endsAt, nowTs(), memberId).run();
  if (r.meta.changes) await welcome(env, biz, memberId, base);
  return env.DB.prepare('SELECT * FROM members WHERE id = ?').bind(memberId).first();
}

/** The welcome email: code, what it unlocks, and the member page. Also used to resend. */
export async function welcome(env, biz, memberId, base) {
  const m = await env.DB.prepare('SELECT m.*, p.name AS plan_name, p.perks, p.interval, p.price_cents, c.email, c.name FROM members m JOIN plans p ON p.id = m.plan_id JOIN customers c ON c.id = m.customer_id WHERE m.id = ?').bind(memberId).first();
  if (!m) return;
  const perks = perksText(m, biz.services, biz.currency);
  await send(env, { via: biz, to: m.email, subject: `Welcome to ${m.plan_name}: ${biz.name}`, text: `${m.name},\n\nYou're a ${biz.name} member: ${m.plan_name}.${perks.length ? `\n\n${perks.map((x) => `- ${x}`).join('\n')}` : ''}\n\nYour member code: ${m.code}\n\nWhen you book, choose "Member? Add your code" and enter it with this email address. The booking form remembers it on that device. Keep it to yourself.\n\nYour membership, visits left and booking history: ${base}/b/${biz.slug}/member?t=${m.token}${m.source === 'stripe' ? '\nUpdate your card or cancel from there too.' : ''}\n\nBook: ${base}/b/${biz.slug}\n\n${biz.name}` });
}

/** Keep Stripe memberships current without webhooks: due renewals, and a daily look at the rest (cancellations made in Stripe's page). */
export async function syncMembers(env, base, loadBiz) {
  const now = nowTs();
  // Paid at Checkout but never came back to the welcome page (a closed tab, a dropped connection): activate and email the code.
  // Checked every run for the first hour, then hourly until the Checkout session has expired.
  const pending = await env.DB.prepare(`SELECT id, business_id FROM members WHERE status = 'pending' AND checkout_session IS NOT NULL AND created_at < ?
      AND (created_at > ? OR COALESCE(checked_at, 0) < ?) ORDER BY created_at LIMIT 10`).bind(now - 5 * 60, now - 3600, now - 3600).all();
  for (const m of pending.results) {
    try { await confirmJoin(env, await loadBiz(m.business_id), m.id, base); } catch (e) { console.log(`[stripe] pending member ${m.id}: ${e.message}`); }
    await env.DB.prepare("UPDATE members SET checked_at = ? WHERE id = ? AND status = 'pending'").bind(now, m.id).run();
  }
  const due = await env.DB.prepare(`SELECT m.id, m.stripe_sub, z.stripe_account FROM members m JOIN businesses z ON z.id = m.business_id
      WHERE m.source = 'stripe' AND m.stripe_sub IS NOT NULL AND m.status IN ('active', 'past_due') AND (m.renews_at < ? OR m.ends_at < ? OR COALESCE(m.checked_at, 0) < ?) LIMIT 25`).bind(now, now, now - 86400).all();
  for (const m of due.results) {
    try {
      const st = stripe.subState(await stripe.getSubscription(env, m.stripe_account, m.stripe_sub));
      await env.DB.prepare('UPDATE members SET status = ?, renews_at = ?, ends_at = ?, checked_at = ? WHERE id = ?').bind(st.status === 'pending' ? 'past_due' : st.status, st.renewsAt, st.endsAt, now, m.id).run();
    } catch (e) {
      console.log(`[stripe] member ${m.id}: ${e.message}`);
      await env.DB.prepare('UPDATE members SET checked_at = ? WHERE id = ?').bind(now, m.id).run(); // try again tomorrow, not every 5 minutes
    }
  }
  // Joined by invoice: hourly, ask whether the first invoice is paid (then the membership starts); past due, void it and end the subscription.
  const invoiced = await env.DB.prepare(`SELECT m.id, m.business_id, m.invoice_id, m.invoice_due, m.stripe_sub, z.stripe_account FROM members m JOIN businesses z ON z.id = m.business_id
      WHERE m.status = 'pending' AND m.invoice_id IS NOT NULL AND COALESCE(m.checked_at, 0) < ? ORDER BY m.checked_at LIMIT 25`).bind(now - 3600).all();
  for (const m of invoiced.results) {
    try {
      const inv = await stripe.getInvoice(env, m.stripe_account, m.invoice_id);
      if (inv.status === 'paid') {
        const st = stripe.subState(await stripe.getSubscription(env, m.stripe_account, m.stripe_sub));
        const r = await env.DB.prepare("UPDATE members SET status = 'active', renews_at = ?, ends_at = ?, checked_at = ? WHERE id = ? AND status = 'pending'").bind(st.renewsAt, st.endsAt, now, m.id).run();
        if (r.meta.changes) await welcome(env, await loadBiz(m.business_id), m.id, base);
      } else if (m.invoice_due < now) {
        if (inv.status === 'open') await stripe.voidInvoice(env, m.stripe_account, m.invoice_id);
        await stripe.cancelSubscription(env, m.stripe_account, m.stripe_sub, true);
        await env.DB.prepare("UPDATE members SET status = 'cancelled', ends_at = ?, checked_at = ? WHERE id = ?").bind(now, now, m.id).run();
      } else await env.DB.prepare('UPDATE members SET checked_at = ? WHERE id = ?').bind(now, m.id).run();
    } catch (e) { console.log(`[stripe] member invoice ${m.id}: ${e.message}`); await env.DB.prepare('UPDATE members SET checked_at = ? WHERE id = ?').bind(now, m.id).run(); }
  }
  // Checkout abandoned (its session lasts a day): drop the pending row. Invoiced ones wait for their invoice.
  await env.DB.prepare("DELETE FROM members WHERE status = 'pending' AND invoice_id IS NULL AND created_at < ?").bind(now - 2 * 86400).run();
}

/** Added by the business: an existing member, a comp, a staff perk. No billing; an optional end date. */
export async function addMember(env, biz, { planId, name, email, ends }, base) {
  const plan = await env.DB.prepare('SELECT * FROM plans WHERE id = ? AND business_id = ?').bind(planId, biz.id).first();
  if (!plan) return { error: 'Pick a plan.' };
  let c = await env.DB.prepare('SELECT id FROM customers WHERE business_id = ? AND email = ?').bind(biz.id, email).first();
  if (!c) { c = { id: id('cus') }; await env.DB.prepare("INSERT INTO customers (id, business_id, name, email, created_at, seen_at, source) VALUES (?, ?, ?, ?, ?5, ?5, 'staff')").bind(c.id, biz.id, name, email, nowTs()).run(); }
  const current = await env.DB.prepare("SELECT 1 FROM members WHERE customer_id = ? AND plan_id = ? AND status IN ('active', 'past_due') AND (ends_at IS NULL OR ends_at > ?)").bind(c.id, plan.id, nowTs()).first();
  if (current) return { error: `${email} already has this membership.` };
  const endsAt = /^\d{4}-\d{2}-\d{2}$/.test(ends || '') ? zonedTs(ends, 24 * 60, biz.tz) : null;
  const memberId = id('mb');
  await env.DB.prepare("INSERT INTO members (id, business_id, plan_id, customer_id, code, token, status, source, ends_at, created_at) VALUES (?, ?, ?, ?, ?, ?, 'active', 'manual', ?, ?)")
    .bind(memberId, biz.id, plan.id, c.id, newCode(), id('mt'), endsAt, nowTs()).run();
  await welcome(env, biz, memberId, base);
  return { ok: true, id: memberId };
}

/** End a membership. Stripe ones stop renewing (or end now); hand-added ones end now. */
export async function endMember(env, biz, memberId, { now: endNow = false } = {}) {
  const m = await env.DB.prepare('SELECT * FROM members WHERE id = ? AND business_id = ?').bind(memberId, biz.id).first();
  if (!m) return { error: 'No such membership.' };
  if (m.source === 'stripe' && m.stripe_sub && m.status !== 'cancelled') {
    try {
      const st = stripe.subState(await stripe.cancelSubscription(env, biz.stripe_account, m.stripe_sub, endNow));
      await env.DB.prepare('UPDATE members SET status = ?, renews_at = ?, ends_at = ?, checked_at = ? WHERE id = ?').bind(st.status, st.renewsAt, st.endsAt, nowTs(), m.id).run();
      return { ok: true, endsAt: st.endsAt };
    } catch (e) { console.log(`[stripe] cancel member: ${e.message}`); return { error: `Stripe didn't cancel it (${e.message}). Try again, or cancel it in your Stripe dashboard.` }; }
  }
  await env.DB.prepare("UPDATE members SET status = 'cancelled', ends_at = ? WHERE id = ?").bind(nowTs(), m.id).run();
  return { ok: true, endsAt: nowTs() };
}

/** A member's own page: their plan, visits left this month, and their bookings with this business. */
export async function memberView(env, biz, token) {
  const m = await env.DB.prepare('SELECT m.*, p.name AS plan_name, p.perks, p.interval, p.price_cents, c.email, c.name FROM members m JOIN plans p ON p.id = m.plan_id JOIN customers c ON c.id = m.customer_id WHERE m.token = ? AND m.business_id = ?').bind(String(token || ''), biz.id).first();
  if (!m) return null;
  m.k = planPerks(m.perks);
  const now = nowTs(), current = ['active', 'past_due'].includes(m.status) && (!m.ends_at || m.ends_at > now);
  const left = current ? await visitsLeft(env, m, now, biz.tz) : 0;
  const rows = await env.DB.prepare(`SELECT b.id, b.start_ts, b.end_ts, b.status, b.price_cents, b.qty, b.member_visits, b.manage_token, s.name AS service, t.name AS with_name
      FROM bookings b JOIN services s ON s.id = b.service_id JOIN staff t ON t.id = b.staff_id
      WHERE b.customer_id = ? AND b.status IN ('confirmed', 'completed', 'no_show', 'cancelled') ORDER BY b.start_ts DESC LIMIT 200`).bind(m.customer_id).all();
  const orders = (await env.DB.prepare(`SELECT o.number, o.status, o.qty, o.token, o.created_at, o.price_cents, s.name AS service FROM orders o JOIN services s ON s.id = o.service_id
      WHERE o.customer_id = ? AND o.status != 'held' ORDER BY o.created_at DESC LIMIT 200`).bind(m.customer_id).all()).results;
  return { m, current, left, orders, perks: perksText(m, biz.services, biz.currency), upcoming: rows.results.filter((b) => b.end_ts > now && b.status === 'confirmed').reverse(), past: rows.results.filter((b) => b.end_ts <= now || b.status !== 'confirmed') };
}

export const endsText = (m, tz) => m.ends_at ? `${m.ends_at > nowTs() ? 'Ends' : 'Ended'} ${fmtDay(m.ends_at, tz)}` : m.renews_at ? `Renews ${fmtDay(m.renews_at, tz)}` : '';
