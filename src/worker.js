// Orrery 0.1: one Cloudflare Worker for booking pages, the booking API, the staff app and the 5-minute jobs.
import css from './style.css';
import { html, json, redirect, esc, money, validEmail } from './util.js';
import { bookingPage, donePage, managePage, BOOK_JS, EMBED_JS } from './pages.js';
import { handleApp, googleCallback } from './app.js';
import { loadBusiness, availability, hold, confirm, releaseHold, cancel, scheduled, ruleText } from './bookings.js';
import { plan } from './core.js';
import { fmtTime, fmtDay, fmtWhen, addDays, zonedTs } from './time.js';

const asset = (body, type) => new Response(body, { headers: { 'content-type': type, 'cache-control': 'public, max-age=300' } });

function sentence(biz, priceCents) {
  const p = plan({ priceCents, pct: biz.pct });
  if (p.nowCents === 0) return { nowCents: 0, sentence: `Nothing to pay today. Pay ${money(priceCents, biz.currency)} for {when} at your appointment.` };
  const why = { keep: 'non-refundable', refund: `refundable until ${biz.cutoff_hours} hours before`, credit: `kept as credit if you cancel ${biz.cutoff_hours} hours ahead` }[biz.refund_rule];
  return { nowCents: p.nowCents, sentence: `Pay ${money(p.nowCents, biz.currency)} today, ${why}, to hold {when}.${p.balanceCents ? ` Pay ${money(p.balanceCents, biz.currency)} when your appointment ends.` : ''}` };
}

async function bookingDetails(env, where, value) {
  return env.DB.prepare(`SELECT b.*, s.name AS service_name, t.name AS staff_name, c.email AS client_email, z.currency, z.tz FROM bookings b
    JOIN services s ON s.id = b.service_id JOIN staff t ON t.id = b.staff_id JOIN customers c ON c.id = b.customer_id JOIN businesses z ON z.id = b.business_id
    WHERE b.${where === 'token' ? 'manage_token' : 'id'} = ?`).bind(value).first();
}

async function route(req, env) {
  const url = new URL(req.url), p = url.pathname, base = env.BASE_URL || url.origin;

  if (p === '/static/orrery.css') return asset(css, 'text/css; charset=utf-8');
  if (p === '/static/book.js') return asset(BOOK_JS, 'text/javascript; charset=utf-8');
  if (p === '/embed.js') return asset(EMBED_JS, 'text/javascript; charset=utf-8');
  if (p === '/robots.txt') return asset('User-agent: *\nAllow: /b/\nDisallow: /app\nDisallow: /v1/\nDisallow: /m/\n', 'text/plain');
  if (p === '/') return redirect(env.HOME_URL || 'https://arok.ai/orrery/');
  if (p.startsWith('/app')) return handleApp(req, env, url, base);
  if (p === '/oauth/google/callback') return googleCallback(env, url, base);

  let m = /^\/b\/([a-z0-9-]+)(\/done|\/about\.txt)?$/.exec(p);
  if (m) {
    const biz = await loadBusiness(env.DB, 'slug', m[1]);
    if (!biz) return html('No booking page here.', 404);
    if (m[2] === '/about.txt') return asset(`${biz.name}\n${biz.about}\n\nServices:\n${biz.services.map((s) => `- ${s.name}: ${money(s.price_cents, biz.currency)}, ${s.minutes} minutes`).join('\n')}\n\nPaying: ${ruleText(biz)}\nBook: ${base}/b/${biz.slug}\n`, 'text/plain; charset=utf-8');
    if (m[2] === '/done') {
      const bid = url.searchParams.get('b') || '';
      const b0 = await bookingDetails(env, 'id', bid);
      if (!b0 || b0.business_id !== biz.id) return html('Booking not found.', 404);
      let state = b0.status;
      if (state === 'held') { try { state = await confirm(env, bid, base); } catch (e) { console.log(`[done] ${e.message}`); } }
      return html(donePage(biz, await bookingDetails(env, 'id', bid), state, base));
    }
    let notice = '';
    const released = url.searchParams.get('released');
    if (released) { await releaseHold(env, released); notice = 'Payment was not completed, so your time was released and nothing was charged.'; }
    return html(bookingPage(biz, base, { embed: url.searchParams.get('embed') === '1', notice }));
  }

  m = /^\/v1\/([a-z0-9-]+)\/(slots|hold)$/.exec(p);
  if (m) {
    const biz = await loadBusiness(env.DB, 'slug', m[1]);
    if (!biz) return json({ error: 'Unknown business.' }, 404);
    if (m[2] === 'slots' && req.method === 'GET') {
      const service = biz.services.find((s) => s.id === url.searchParams.get('service'));
      const date = url.searchParams.get('date') || '';
      if (!service || !/^\d{4}-\d{2}-\d{2}$/.test(date)) return json({ error: 'Pick a service and a day.' }, 400);
      const staffFilter = url.searchParams.get('staff');
      const names = Object.fromEntries(biz.staff.map((s) => [s.id, s.name]));
      const list = (await availability(env, biz, service, date))
        .map((s) => ({ ...s, staff: staffFilter ? s.staff.filter((x) => x === staffFilter) : s.staff })).filter((s) => s.staff.length)
        .map((s) => ({ start: s.start, label: fmtTime(s.start, biz.tz), when: fmtWhen(s.start, biz.tz), staff: s.staff[0], note: s.staff.length > 1 ? `${s.staff.length} people free` : `with ${names[s.staff[0]]}` }));
      let next = null;
      if (!list.length && !staffFilter) { // ponytail: up to 14 sequential day checks; cache if this gets slow
        for (let i = 1; i <= 14 && !next; i++) { const dd = addDays(date, i); if ((await availability(env, biz, service, dd)).length) next = dd; }
      }
      return json({ slots: list, plan: sentence(biz, service.price_cents), next, nextLabel: next ? fmtDay(zonedTs(next, 720, biz.tz), biz.tz) : null });
    }
    if (m[2] === 'hold' && req.method === 'POST') {
      let body;
      try { body = await req.json(); } catch { return json({ error: 'Bad request.' }, 400); }
      const name = String(body.name || '').trim().slice(0, 80), email = String(body.email || '').trim().toLowerCase();
      if (!name || !validEmail(email)) return json({ error: 'Add your name and a valid email.' }, 400);
      const start = Number(body.start);
      if (!Number.isInteger(start)) return json({ error: 'Pick a time.' }, 400);
      const r = await hold(env, biz, { service: String(body.service || ''), start, staff: String(body.staff || ''), name, email }, base);
      return json(r, r.error ? 409 : 200);
    }
    return json({ error: 'Not found.' }, 404);
  }

  m = /^\/m\/([\w-]+)(\/cancel)?$/.exec(p);
  if (m) {
    const b = await bookingDetails(env, 'token', m[1]);
    if (!b) return html('Booking not found.', 404);
    const biz = await loadBusiness(env.DB, 'id', b.business_id);
    if (m[2] && req.method === 'POST') {
      const r = await cancel(env, b.id, { by: 'client' });
      return html(managePage(biz, await bookingDetails(env, 'token', m[1]), base, r.error || r.message));
    }
    return html(managePage(biz, b, base));
  }
  return html('Not found.', 404);
}

const SECURE = { 'x-content-type-options': 'nosniff', 'referrer-policy': 'strict-origin-when-cross-origin' };

export default {
  async fetch(req, env) {
    let res;
    try { res = await route(req, env); }
    catch (e) { console.log(`[error] ${req.method} ${req.url}: ${e.stack || e.message}`); res = html(`<p style="font-family:sans-serif;padding:24px">Something went wrong on our side. Nothing was charged. Please try again in a minute.</p>`, 500); }
    const out = new Response(res.body, res);
    for (const [k, v] of Object.entries(SECURE)) out.headers.set(k, v);
    const path = new URL(req.url).pathname;
    if (path.startsWith('/app') || path.startsWith('/m/')) out.headers.set('x-frame-options', 'DENY');
    return out;
  },
  async scheduled(_event, env, ctx) {
    ctx.waitUntil(scheduled(env, env.BASE_URL));
  }
};
