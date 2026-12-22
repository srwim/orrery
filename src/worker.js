// Orrery: one Cloudflare Worker for booking pages, the booking API, the staff app, Twilio webhooks and the scheduled jobs.
import { isOn } from './modules.js';
import css from './style.css';
import editorJs from './editor.client.js';
import { FAVICON_ICO, ICON_SVG, TOUCH_PNG } from './icon.js';
import editorCss from './editor.css';
import bodoni from './fonts/bodoni-moda.woff2';
import hg300 from './fonts/host-grotesk-300.woff2';
import hg400 from './fonts/host-grotesk-400.woff2';
import hg500 from './fonts/host-grotesk-500.woff2';
import hg600 from './fonts/host-grotesk-600.woff2';
const FONTS = { 'bodoni-moda.woff2': bodoni, 'host-grotesk-300.woff2': hg300, 'host-grotesk-400.woff2': hg400, 'host-grotesk-500.woff2': hg500, 'host-grotesk-600.woff2': hg600 };
import { html, json, redirect, esc, money, validEmail, sign, verify, limited } from './util.js';
import { shell, bookingPage, donePage, managePage, dataRequestPage, dataManagePage, widgetConfig, memberExtras, WIDGET_JS, leavePage, memberPage, orderPage, resultsPage, labelsPage } from './pages.js';
import { placeOrder, confirmOrder, orderTick, orderByToken, orderByShare, orderFiles, fileResponse, cancelOrder, setShare, orderFeed, feedKeyHash } from './orders.js';
import { catalogList, catalogPut } from './catalog.js';
import { exportClient, deleteClient, deleteBlocker, expireOld } from './privacy.js';
import { send } from './mail.js';
import { noteContact, unsubscribe, crmTick } from './crm.js';
import { handleApp, googleCallback } from './app.js';
import { ahead, tzFor, MODE_SQL, meetOf, joinWaitlist, buyPack, confirmPack, loadBusiness, availability, availabilityRange, nightsRange, sessionsList, quote, hold, confirm, releaseHold, cancel, scheduled, ruleText, phoneNeed, clientInvite, details, count, STEPS, isReady } from './bookings.js';
import { notifyTick, voice } from './calls.js';
import { e164 } from './twilio.js';
import { plan } from './core.js';
import { priceText } from './opts.js';
import { fmtTime, fmtDay, fmtWhen, addDays, zonedTs, local } from './time.js';
import { findMember, visitsLeft, join, loadPlans, confirmJoin, memberView, endsText, perksText, intervalText, invoiceDays } from './members.js';
import * as stripe from './stripe.js';
import { impact, impactPage } from './impact.js';
import { handleSponsor, feed, feedKey, sponsorTick } from './sponsor.js';
import { VERSION, COMMIT } from './version.js';

const asset = (body, type, extra = {}) => new Response(body, { headers: { 'content-type': type, 'cache-control': 'public, max-age=300', ...extra } });

function sentence(biz, priceCents) {
  const p = plan({ priceCents, pct: biz.pct });
  if (p.nowCents === 0) return { nowCents: 0, sentence: `Nothing to pay today. Pay ${money(priceCents, biz.currency)} for {when} at your appointment.` };
  const why = { keep: 'non-refundable', refund: `refundable until ${ahead(biz.cutoff_hours)} before`, credit: `kept as credit if you cancel ${ahead(biz.cutoff_hours)} ahead` }[biz.refund_rule];
  return { nowCents: p.nowCents, sentence: `Pay ${money(p.nowCents, biz.currency)} today, ${why}, to hold {when}.${p.balanceCents ? ` Pay ${money(p.balanceCents, biz.currency)} when your appointment ends.` : ''}` };
}

async function bookingDetails(env, where, value) {
  return env.DB.prepare(`SELECT b.*, s.name AS service_name, t.name AS staff_name, c.email AS client_email, c.phone AS client_phone, z.currency, COALESCE(l.tz, z.tz) AS tz, ${MODE_SQL}, z.twilio_from FROM bookings b
    JOIN services s ON s.id = b.service_id JOIN staff t ON t.id = b.staff_id JOIN customers c ON c.id = b.customer_id JOIN businesses z ON z.id = b.business_id LEFT JOIN locations l ON l.id = t.location_id
    WHERE b.${where === 'token' ? 'manage_token' : 'id'} = ?`).bind(value).first();
}

// The order feed and the catalog API are server to server: no CORS header and no preflight, so no browser page can use them.
const FEED = /^\/v1\/([a-z0-9-]+)\/orders$/;
const CATALOG = /^\/v1\/([a-z0-9-]+)\/services(?:\/([A-Za-z0-9-]{1,32}))?$/;
const unauthorized = () => new Response(JSON.stringify({ error: 'unauthorized' }), { status: 401, headers: { 'content-type': 'application/json', 'www-authenticate': 'Bearer' } });

async function route(req, env) {
  const url = new URL(req.url), p = url.pathname, base = env.BASE_URL || url.origin;
  let m;
  if ((m = FEED.exec(p))) {
    if (req.method !== 'GET') return json({ error: 'Use GET, with the order feed key as a Bearer token.' }, 405);
    const biz = await env.DB.prepare('SELECT id, order_feed_hash FROM businesses WHERE slug = ?').bind(m[1]).first();
    if (!biz) return json({ error: 'not found' }, 404);
    const key = /^Bearer (\S{1,200})$/.exec(req.headers.get('authorization') || '')?.[1];
    if (!key || !biz.order_feed_hash || (await feedKeyHash(key)) !== biz.order_feed_hash) return unauthorized();
    const r = await orderFeed(env, biz.id, url.searchParams.get('since') || '', Math.min(100, Math.max(1, Number(env.ORDER_FEED_PAGE) || 100)));
    if (r.error) return json(r, 400);
    return new Response(JSON.stringify(r), { headers: { 'content-type': 'application/json', 'cache-control': 'no-store' } });
  }
  if ((m = CATALOG.exec(p))) {
    const put = req.method === 'PUT' && m[2], list = req.method === 'GET' && !m[2];
    if (!put && !list) return json({ error: 'GET /v1/<page>/services lists products; PUT /v1/<page>/services/<SKU> creates or updates one. Send the catalog key as a Bearer token.' }, 405);
    const biz = await env.DB.prepare('SELECT * FROM businesses WHERE slug = ?').bind(m[1]).first();
    if (!biz) return json({ error: 'not found' }, 404);
    const key = /^Bearer (\S{1,200})$/.exec(req.headers.get('authorization') || '')?.[1];
    if (!key || !biz.catalog_hash || (await feedKeyHash(key)) !== biz.catalog_hash) return unauthorized();
    if (list) return new Response(JSON.stringify(await catalogList(env, biz.id)), { headers: { 'content-type': 'application/json', 'cache-control': 'no-store' } });
    let body;
    try { body = await req.json(); } catch { return json({ error: 'Send a JSON body: { name, price_cents, sale, note, on, sort }.' }, 400); }
    const r = await catalogPut(env, biz, m[2], body);
    if (r.error) return json({ error: r.error }, r.status);
    return new Response(JSON.stringify(r), { status: r.created ? 201 : 200, headers: { 'content-type': 'application/json', 'cache-control': 'no-store' } });
  }
  if (req.method === 'OPTIONS' && p.startsWith('/v1/')) return new Response(null, { status: 204, headers: { 'access-control-allow-methods': 'GET, POST', 'access-control-allow-headers': 'content-type', 'access-control-max-age': '86400' } });

  if (p === '/static/orrery.css') return asset(css, 'text/css; charset=utf-8');
  if (p.startsWith('/static/fonts/') && FONTS[p.slice(14)]) return new Response(FONTS[p.slice(14)], { headers: { 'content-type': 'font/woff2', 'cache-control': 'public, max-age=31536000, immutable', 'access-control-allow-origin': '*' } });
  if (p === '/static/favicon.ico') return asset(FAVICON_ICO, 'image/x-icon', { 'cache-control': 'public, max-age=86400' }); // the staff app's icon (src/icon.js)
  if (p === '/static/icon.svg') return asset(ICON_SVG, 'image/svg+xml', { 'cache-control': 'public, max-age=86400' });
  if (p === '/static/apple-touch-icon.png') return asset(TOUCH_PNG, 'image/png', { 'cache-control': 'public, max-age=86400' });
  if (p === '/static/editor.js') return asset(editorJs, 'text/javascript; charset=utf-8'); // the page editor (editor/, built with Vite)
  if (p === '/static/editor.css') return asset(editorCss, 'text/css; charset=utf-8');
  if (p === '/static/book.js' || p === '/embed.js') return asset(WIDGET_JS, 'text/javascript; charset=utf-8', { 'access-control-allow-origin': '*' });
  m = /^\/p\/([\w-]+)$/.exec(p); // staff photos, stored as small WebP data URLs
  if (m) {
    const row = await env.DB.prepare('SELECT photo FROM staff WHERE id = ? AND active = 1').bind(m[1]).first();
    if (!row?.photo) return new Response('Not found', { status: 404 });
    const bytes = Uint8Array.from(atob(row.photo.split(',')[1]), (c) => c.charCodeAt(0));
    return new Response(bytes, { headers: { 'content-type': 'image/webp', 'cache-control': 'public, max-age=86400', 'access-control-allow-origin': '*' } });
  }
  m = /^\/a\/([a-z0-9-]+)\/(logo|cover)$/.exec(p); // a business's logo and cover photo
  if (m) {
    const row = await env.DB.prepare('SELECT a.data FROM assets a JOIN businesses z ON z.id = a.business_id WHERE z.slug = ? AND a.kind = ?').bind(m[1], m[2]).first();
    if (!row) return new Response('Not found', { status: 404 });
    const [, type, b64] = /^data:(image\/(?:webp|png|jpeg));base64,(.+)$/.exec(row.data) || [];
    if (!type) return new Response('Not found', { status: 404 });
    return new Response(Uint8Array.from(atob(b64), (c) => c.charCodeAt(0)), { headers: { 'content-type': type, 'cache-control': 'public, max-age=31536000, immutable', 'access-control-allow-origin': '*' } });
  }
  if (p === '/robots.txt') return asset('User-agent: *\nAllow: /b/\nDisallow: /app\nDisallow: /v1/\nDisallow: /m/\nDisallow: /d/\nDisallow: /o/\nDisallow: /r/\nDisallow: /voice/\nAllow: /s/\n', 'text/plain');
  if (p === '/version') return new Response(JSON.stringify({ version: VERSION, commit: COMMIT }), { headers: { 'content-type': 'application/json', 'cache-control': 'no-store' } }); // what's live; deploy.ps1 checks it
  if (p === '/') return redirect(env.HOME_URL || 'https://arok.ai/orrery/');
  if (p === '/impact' || p === '/v1/impact') { // public, aggregate only; see src/impact.js
    // ponytail: recomputed per request (two aggregate queries; GitHub cached for an hour); cache at the edge if traffic grows
    const d = await impact(env), cache = { 'cache-control': 'public, max-age=3600' };
    return p === '/impact' ? html(shell({ title: 'Impact: AROK.AI', description: 'Measured counts and sourced estimates of time and money saved by Orrery and AROK.', body: impactPage(d) }), 200, cache) : new Response(JSON.stringify(d), { headers: { 'content-type': 'application/json', ...cache } });
  }
  if (p.startsWith('/app')) return handleApp(req, env, url, base);
  m = /^\/s\/([a-z0-9-]+)(\/[a-z/]+)?$/.exec(p); // sponsorships: landing page, sign-in, the sponsor's portal
  if (m) return handleSponsor(req, env, url, base, m[1], m[2] || '');
  m = /^\/v1\/([a-z0-9-]+)\/sponsors$/.exec(p); // a publisher's approved campaigns for one day, for its newsletter
  if (m) {
    const biz = await env.DB.prepare('SELECT * FROM businesses WHERE slug = ?').bind(m[1]).first();
    const date = url.searchParams.get('date') || '';
    if (!biz || !isOn(biz, 'sponsorships') || url.searchParams.get('key') !== await feedKey(env, biz)) return json({ error: 'not found' }, 404);
    if (!/^\d{4}-\d{2}-\d{2}$/.test(date)) return json({ error: 'date must be YYYY-MM-DD' }, 400);
    return new Response(JSON.stringify(await feed(env, biz, date)), { headers: { 'content-type': 'application/json', 'cache-control': 'no-store' } });
  }
  if (p === '/oauth/google/callback') return googleCallback(env, url, base);

  m = /^\/b\/([a-z0-9-]+)(\/done|\/about\.txt|\/pack|\/leave|\/member|\/member\/welcome|\/member\/billing|\/order)?$/.exec(p);
  if (m) {
    const biz = await loadBusiness(env.DB, 'slug', m[1]);
    if (!biz) return html('No booking page here.', 404);
    if (m[2] === '/about.txt') return asset(`${biz.name}\n${biz.about}\n\nServices:\n${biz.services.map((s) => `- ${s.name}: ${priceText(s, s.o, (c) => money(c, biz.currency))}`).join('\n')}\n\nPaying: ${ruleText(biz)}\nBook: ${base}/b/${biz.slug}\n`, 'text/plain; charset=utf-8');
    if (m[2] === '/pack') { // back from buying a class pack
      let k = null;
      try { k = await confirmPack(env, biz, url.searchParams.get('p') || ''); } catch (e) { console.log(`[pack] ${e.message}`); }
      if (!k) return html('Pack not found.', 404);
      return html(bookingPage(biz, base, { notice: k.status === 'active' ? `Your pack of ${k.total} classes is ready. Your code is ${k.code}; it's in your email too. Enter it when you book and nothing is charged.` : 'Your payment is still going through. Your pack code will arrive by email in a minute.' }));
    }
    if (m[2] === '/order') { // back from Checkout for an order: confirm it, then the client's order page
      let o = null;
      try { o = await confirmOrder(env, biz, url.searchParams.get('o') || '', base); } catch (e) { console.log(`[order] ${e.message}`); }
      if (!o || o.business_id !== biz.id) return html('Order not found.', 404);
      return redirect(`/o/${o.token}`);
    }
    if (m[2] === '/member/welcome') { // back from joining: activate, then their member page
      let mb = null;
      try { mb = await confirmJoin(env, biz, url.searchParams.get('m') || '', base); } catch (e) { console.log(`[member] ${e.message}`); }
      if (!mb) return html('Membership not found.', 404);
      if (mb.status === 'pending') return html(bookingPage(biz, base, { notice: 'Your payment is still going through. Your member code arrives by email in a minute.', plans: await loadPlans(env, biz) }));
      return redirect(`/b/${biz.slug}/member?t=${mb.token}&welcome=1`);
    }
    if (m[2] === '/member') {
      const v = await memberView(env, biz, url.searchParams.get('t'));
      if (!v) return html('Membership not found. Use the link in your welcome email.', 404);
      return html(memberPage(biz, base, v, url.searchParams.get('welcome') ? `Welcome. Your member code is ${v.m.code}; it's in your email too.` : url.searchParams.get('flash') || ''));
    }
    if (m[2] === '/member/billing') { // Stripe's page for their card, invoices and cancelling
      const v = await memberView(env, biz, url.searchParams.get('t'));
      if (!v || v.m.source !== 'stripe' || !v.m.stripe_customer) return html('Membership not found.', 404);
      try {
        const portal = await stripe.billingPortal(env, biz.stripe_account, v.m.stripe_customer, `${base}/b/${biz.slug}/member?t=${v.m.token}`);
        return redirect(portal.url);
      } catch (e) {
        console.log(`[stripe] portal: ${e.message}`);
        return redirect(`/b/${biz.slug}/member?t=${v.m.token}&flash=${encodeURIComponent(`Billing can't be opened right now. Try again, or contact ${biz.name}.`)}`);
      }
    }
    if (m[2] === '/leave') {
      if (req.method === 'POST') {
        let token = '';
        try { token = String((await req.formData()).get('w') || ''); } catch { token = ''; }
        const r = await env.DB.prepare("UPDATE waitlist SET status = 'left' WHERE token = ? AND business_id = ? AND status IN ('waiting', 'offered')").bind(token, biz.id).run();
        return html(leavePage(biz, base, null, r.meta.changes > 0));
      }
      const w = await env.DB.prepare("SELECT w.token, w.start_ts, s.name AS service_name, COALESCE(l.tz, ?) AS tz FROM waitlist w JOIN services s ON s.id = w.service_id LEFT JOIN staff t ON t.id = w.staff_id LEFT JOIN locations l ON l.id = t.location_id WHERE w.token = ? AND w.business_id = ? AND w.status IN ('waiting', 'offered')").bind(biz.tz, url.searchParams.get('w') || '', biz.id).first();
      return html(leavePage(biz, base, w, false));
    }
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
    if (released) {
      const r = await releaseHold(env, biz.id, released, base);
      if (r === 'confirmed') return redirect(`${base}/b/${biz.slug}/done?b=${encodeURIComponent(released)}`);
      if (r === 'released') notice = 'Payment was not completed, so your time was released and nothing was charged.';
    }
    // A waitlist offer link opens the page on the place held for them.
    const offerTok = url.searchParams.get('offer');
    const w = offerTok && await env.DB.prepare("SELECT service_id, start_ts, qty, token, offer_until, status FROM waitlist WHERE token = ? AND business_id = ?").bind(offerTok, biz.id).first();
    if (offerTok && !(w && w.status === 'offered' && w.offer_until > Math.floor(Date.now() / 1000))) notice = w?.status === 'booked' ? "You've booked that place." : 'That offer has passed. The place went to the next person, but you can still book any open time.';
    const offer = w && w.status === 'offered' && w.offer_until > Math.floor(Date.now() / 1000) ? { service: w.service_id, start: w.start_ts, qty: w.qty, token: w.token, until: w.offer_until } : null;
    return html(bookingPage(biz, base, { embed: url.searchParams.get('embed') === '1', notice, offer, plans: await loadPlans(env, biz) }));
  }

  m = /^\/v1\/([a-z0-9-]+)\/(slots|hold|config|week|e|quote|nights|sessions|ask|pack|wait|member|join|order)$/.exec(p);
  if (m) {
    const biz = await loadBusiness(env.DB, 'slug', m[1]);
    if (!biz) return json({ error: 'Unknown business.' }, 404);
    if (m[2] === 'config') return json(widgetConfig(biz, base, await loadPlans(env, biz)));
    if (m[2] === 'e' && req.method === 'POST') { // sendBeacon from the widget: one word, no identifiers
      const step = (await req.text()).trim();
      if (STEPS.includes(step) && step !== 'booked') await count(env, biz.id, step);
      return new Response(null, { status: 204 });
    }
    const q = url.searchParams, service = biz.services.find((s) => s.id === q.get('service'));
    // The shape of what's being booked: length (with any extra minutes and the drive), the drive back, party size, place.
    const shape = { len: Math.min(24 * 60, Math.max(5, Number(q.get('len')) || service?.minutes || 60)), ret: Math.min(12 * 60, Math.max(0, Number(q.get('ret')) || 0)), qty: Math.min(500, Math.max(1, Number(q.get('qty')) || 1)), location: q.get('loc') || '' };
    // A member code on the week or nights view shows the extra days members can book ahead.
    if (q.get('member')) { const mb = await findMember(env, biz, q.get('member')); if (mb && !mb.mismatch) shape.aheadDays = mb.k.aheadDays; }
    if (m[2] === 'member' && req.method === 'GET') { // checking a member code typed into the booking form
      if (await limited(env.HOLD_LIMIT, req, 'member')) return json({ error: 'Too many tries from here. Wait a minute.' }, 429);
      const mb = await findMember(env, biz, q.get('code'), q.get('email'));   // with an email (a site's members-only block), it must be theirs
      if (!mb || mb.mismatch) return json({ error: "That code isn't a current membership here. Check your welcome email." }, 404);
      // Visits left in the month of `at` (a booking's start, up to a year out), or this month.
      const now = Math.floor(Date.now() / 1000), at = Number(q.get('at'));
      const left = await visitsLeft(env, mb, at > now && at < now + 366 * 86400 ? at : now, biz.tz);
      return json({ ...memberExtras(biz, mb.plan_id, await loadPlans(env, biz), base), planId: mb.plan_id, plan: mb.plan_name, prices: mb.k.prices, left: left === Infinity ? -1 : left, visitServices: mb.k.visitServices, aheadDays: mb.k.aheadDays, invoiceDays: invoiceDays(biz, mb.k), pct: mb.k.pct });
    }
    if (m[2] === 'order' && req.method === 'POST') {
      if (await limited(env.HOLD_LIMIT, req, 'order')) return json({ error: 'Too many tries from here. Wait a minute and try again; nothing was charged.' }, 429);
      let body;
      try { body = await req.json(); } catch { return json({ error: 'Bad request.' }, 400); }
      const name = String(body.name || '').trim().slice(0, 80), email = String(body.email || '').trim().toLowerCase();
      if (!name || !validEmail(email)) return json({ error: 'Add your name and a valid email.' }, 400);
      if (!isReady(biz)) return json({ error: `${biz.name} isn't taking online orders yet.` }, 409);
      if (biz.demo) return json({ demo: true });
      const r = await placeOrder(env, biz, { service: String(body.service || ''), name, email, phone: body.phone ? String(body.phone).slice(0, 30) : null, qty: body.qty, answers: body.answers, memberCode: body.memberCode, discount: body.discount ? String(body.discount).slice(0, 40) : '', waiver: body.waiver, pay: body.pay === 'invoice' ? 'invoice' : '' }, base);
      if (!r.error) await noteContact(env, biz, { name, email }, { source: 'order', news: !!body.news });
      return json(r, r.error ? 409 : 200);
    }
    if (m[2] === 'join' && req.method === 'POST') {
      if (await limited(env.MAIL_LIMIT, req, 'join')) return json({ error: 'Too many requests from here. Wait a minute and try again.' }, 429);
      let body;
      try { body = await req.json(); } catch { return json({ error: 'Bad request.' }, 400); }
      const name = String(body.name || '').trim().slice(0, 80), email = String(body.email || '').trim().toLowerCase();
      if (!name || !validEmail(email)) return json({ error: 'Add your name and a valid email.' }, 400);
      if (!isReady(biz)) return json({ error: `${biz.name} isn't taking online bookings yet.` }, 409);
      if (biz.demo) return json({ demo: true });
      const r = await join(env, biz, String(body.plan || ''), { name, email, pay: body.pay === 'invoice' ? 'invoice' : '' }, base);
      if (!r.error) await noteContact(env, biz, { name, email }, { source: 'membership', news: !!body.news });
      return json(r, r.error ? 409 : 200);
    }
    if (m[2] === 'quote' && req.method === 'POST') {
      let body;
      try { body = await req.json(); } catch { return json({ error: 'Bad request.' }, 400); }
      const svc = biz.services.find((s) => s.id === body.service);
      if (!svc) return json({ error: 'Pick a service.' }, 400);
      // Quotes for simple services are free to ask; ones that reach Maps or check a pack or discount code are limited, so codes can't be guessed
      // in bulk. Member codes aren't limited here: members re-quote as they browse, and a 10-letter code from 31 letters can't be guessed.
      if (await limited(env.HOLD_LIMIT, req, 'quote') && (svc.o.place !== 'here' || body.packCode || body.discount)) return json({ error: 'Too many tries from here. Wait a minute.' }, 429);
      const r = await quote(env, biz, svc, { ...body, email: undefined, start: Number.isInteger(body.start) ? body.start : undefined });
      return json({ lines: r.lines || [], total: r.total || 0, len: r.len, ret: r.ret, qty: r.qty, nights: r.nights, miles: r.miles, error: r.error || null, quote: !!r.quote, incomplete: r.incomplete || null, pack: r.pack || null, discount: r.discount ? (r.discount.id ? { pct: r.discount.pct } : { invalid: r.discount.why }) : null, member: r.member || null, memberVisits: r.memberVisits || 0 });
    }
    if ((m[2] === 'pack' || m[2] === 'wait') && req.method === 'POST') {
      if (await limited(env.MAIL_LIMIT, req, m[2])) return json({ error: 'Too many requests from here. Wait a minute and try again.' }, 429);
      let body;
      try { body = await req.json(); } catch { return json({ error: 'Bad request.' }, 400); }
      const svc = biz.services.find((s) => s.id === body.service);
      const name = String(body.name || '').trim().slice(0, 80), email = String(body.email || '').trim().toLowerCase();
      if (!svc || !name || !validEmail(email)) return json({ error: 'Add your name and a valid email.' }, 400);
      if (!isReady(biz)) return json({ error: `${biz.name} isn't taking online bookings yet.` }, 409);
      if (biz.demo) return json({ demo: true });
      const r = m[2] === 'pack' ? await buyPack(env, biz, svc, { name, email }, base) : await joinWaitlist(env, biz, svc, { start: Number(body.start), name, email, qty: Number(body.qty) || 1, location: String(body.location || '') });
      if (!r.error) await noteContact(env, biz, { name, email }, { source: m[2] === 'pack' ? 'pack' : 'waitlist', news: !!body.news });
      return json(r, r.error ? 409 : 200);
    }
    if (m[2] === 'nights' && req.method === 'GET') {
      const from = q.get('from') || '';
      if (!service || service.o.unit !== 'night' || !/^\d{4}-\d{2}-\d{2}$/.test(from)) return json({ error: 'Pick a stay and a month.' }, 400);
      return json({ from, days: await nightsRange(env, biz, service, from, Math.min(62, Number(q.get('days')) || 42), shape) });
    }
    if (m[2] === 'sessions' && req.method === 'GET') {
      if (!service || service.o.unit !== 'session') return json({ error: 'Pick a program.' }, 400);
      return json({ sessions: await sessionsList(env, biz, service) });
    }
    if (m[2] === 'ask' && req.method === 'POST') { // "Ask for a quote": the request goes to the business by email, from its own address
      if (await limited(env.MAIL_LIMIT, req, 'ask')) return json({ error: 'Too many requests from here. Wait a minute and try again.' }, 429);
      let body;
      try { body = await req.json(); } catch { return json({ error: 'Bad request.' }, 400); }
      const svc = biz.services.find((s) => s.id === body.service);
      const name = String(body.name || '').trim().slice(0, 80), email = String(body.email || '').trim().toLowerCase();
      if (!svc || !name || !validEmail(email)) return json({ error: 'Add your name and a valid email.' }, 400);
      if (biz.demo) return json({ demo: true });
      const owner = await env.DB.prepare("SELECT email FROM staff WHERE business_id = ? AND role = 'owner' AND active = 1 LIMIT 1").bind(biz.id).first();
      const facts = [...svc.o.fields.filter((f) => body.answers?.[f.id] !== undefined && body.answers?.[f.id] !== '').map((f) => `${f.label}: ${String(body.answers[f.id]).slice(0, 300)}${f.unit ? ` ${f.unit}` : ''}`),
        ...(['address', 'pickup', 'dropoff'].filter((k) => body[k]).map((k) => `${k[0].toUpperCase()}${k.slice(1)}: ${String(body[k]).slice(0, 300)}`)), ...(body.note ? [`Note: ${String(body.note).slice(0, 2000)}`] : [])];
      if (owner) await send(env, { via: biz, to: owner.email, replyTo: email, subject: `Quote request: ${svc.name}, ${name}`, text: `${name} <${email}> asked for a quote for ${svc.name}.\n\n${facts.join('\n')}\n\nReply to this email to answer them.` });
      await send(env, { via: biz, to: email, subject: `We got your request: ${biz.name}`, text: `${name},\n\nThanks for asking about ${svc.name}. ${biz.name} will reply to this address with a quote.\n\n${facts.join('\n')}\n\n${biz.name}` });
      await noteContact(env, biz, { name, email }, { source: 'quote', news: !!body.news, quote: { service: svc.name, facts } }); // a lead in the pipeline, under Clients
      return json({ ok: true });
    }
    if (m[2] === 'week' && req.method === 'GET') {
      const from = q.get('from') || '';
      if (!service || !/^\d{4}-\d{2}-\d{2}$/.test(from)) return json({ error: 'Pick a service and a week.' }, 400);
      const days = (await availabilityRange(env, biz, service, from, 7, shape)).map(({ date, slots }) => {
        const h = biz.hours[local(zonedTs(date, 720, biz.tz), biz.tz).weekday];
        const fixed = service.o.starts ? (service.o.starts[local(zonedTs(date, 720, biz.tz), biz.tz).weekday] || []).length : null;
        const max = Math.max(fixed ?? (h ? Math.floor((h[1] - h[0] - shape.len) / biz.step_minutes) + 1 : 0), slots.length); // open time in Google can add starts outside hours
        // Full set times can be waited on.
        const tz = tzFor(biz, shape.location), now = Math.floor(Date.now() / 1000);
        const full = service.o.waitlist && service.o.starts ? (service.o.starts[local(zonedTs(date, 720, tz), tz).weekday] || []).map((mm) => zonedTs(date, mm, tz))
          .filter((t) => t > now + biz.lead_minutes * 60 && !slots.some((x) => x.start === t)) : [];
        return { date, max, slots: slots.map((x) => ({ start: x.start, staff: x.staff })), full };
      });
      return json({ from, days });
    }
    if (m[2] === 'slots' && req.method === 'GET') {
      const date = q.get('date') || '';
      if (!service || !/^\d{4}-\d{2}-\d{2}$/.test(date)) return json({ error: 'Pick a service and a day.' }, 400);
      const staffFilter = url.searchParams.get('staff');
      const names = Object.fromEntries(biz.staff.map((s) => [s.id, s.name]));
      const list = (await availability(env, biz, service, date, shape))
        .map((s) => ({ ...s, staff: staffFilter ? s.staff.filter((x) => x === staffFilter) : s.staff })).filter((s) => s.staff.length)
        .map((s) => ({ start: s.start, label: fmtTime(s.start, biz.tz), when: fmtWhen(s.start, biz.tz), staff: s.staff[0], note: s.staff.length > 1 ? `${s.staff.length} people free` : `with ${names[s.staff[0]]}` }));
      let next = null;
      if (!list.length && !staffFilter) next = (await availabilityRange(env, biz, service, addDays(date, 1), 14, shape)).find((d) => d.slots.length)?.date || null;
      return json({ slots: list, plan: sentence(biz, service.price_cents), next, nextLabel: next ? fmtDay(zonedTs(next, 720, biz.tz), biz.tz) : null });
    }
    if (m[2] === 'hold' && req.method === 'POST') {
      if (await limited(env.HOLD_LIMIT, req, 'hold')) return json({ error: 'Too many tries from here. Wait a minute and try again; nothing was charged.' }, 429);
      let body;
      try { body = await req.json(); } catch { return json({ error: 'Bad request.' }, 400); }
      const name = String(body.name || '').trim().slice(0, 80), email = String(body.email || '').trim().toLowerCase();
      if (!name || !validEmail(email)) return json({ error: 'Add your name and a valid email.' }, 400);
      const start = body.start == null || body.start === '' ? null : Number(body.start);
      if (start !== null && !Number.isInteger(start)) return json({ error: 'Pick a time.' }, 400);
      const need = phoneNeed(biz, biz.services.find((s) => s.id === body.service)), phone = body.phone ? e164(body.phone) : null;
      if (body.phone && !phone) return json({ error: 'Check the phone number; include the country code if it is outside the US or Canada.' }, 400);
      if (need === 'required' && !phone) return json({ error: 'Add a phone number for the call.' }, 400);
      if (!isReady(biz)) return json({ error: `${biz.name} isn't taking online bookings yet.` }, 409);
      if (biz.demo) return json({ demo: true }); // showcase pages never save or charge
      const r = await hold(env, biz, {
        service: String(body.service || ''), start, staff: String(body.staff || ''), name, email, phone: need === 'none' ? null : phone, sms: need !== 'none' && !!body.sms,
        len: body.len, qty: body.qty, answers: body.answers, packCode: body.packCode, memberCode: body.memberCode, offer: body.offer, address: body.address, pickup: body.pickup, dropoff: body.dropoff, location: String(body.location || ''),
        checkin: String(body.checkin || ''), nights: body.nights, session: String(body.session || ''), repeat: body.repeat, waiver: body.waiver, guardian: !!body.guardian
      }, base);
      if (!r.error) await noteContact(env, biz, { name, email }, { source: 'booking', news: !!body.news });
      return json(r, r.error ? 409 : 200);
    }
    return json({ error: 'Not found.' }, 404);
  }

  m = /^\/u\/([\w.-]+)$/.exec(p); // the unsubscribe link in marketing email (src/crm.js)
  if (m && (req.method === 'GET' || req.method === 'POST')) return unsubscribe(env, req, m[1]);
  m = /^\/d\/([a-z0-9-]+)(\/v|\/export|\/delete)?$/.exec(p);
  if (m) {
    const biz = await loadBusiness(env.DB, 'slug', m[1]);
    if (!biz) return html('No booking page here.', 404);
    if (!m[2] && req.method === 'POST') {
      if (await limited(env.MAIL_LIMIT, req, 'data')) return html(dataRequestPage(biz, 'Too many requests from here. Wait a minute and try again.'), 429);
      const email = String((await req.formData()).get('email') || '').trim().toLowerCase();
      const c = validEmail(email) && await env.DB.prepare('SELECT id FROM customers WHERE business_id = ? AND email = ? AND deleted_at IS NULL').bind(biz.id, email).first();
      if (c) {
        const t = await sign(env.SIGNING_KEY, { dc: c.id, db: biz.id }, 3600);
        await send(env, { via: biz, to: email, subject: `Your data with ${biz.name}`, text: `Download or delete what Orrery holds about you for ${biz.name} (link works for one hour):\n${base}/d/${biz.slug}/v?t=${encodeURIComponent(t)}\n\nIf you didn't ask for this, ignore it.` });
      }
      return html(dataRequestPage(biz, `If ${biz.name} has details for that email, a link is on its way. It works for one hour.`));
    }
    if (!m[2]) return html(dataRequestPage(biz));
    const token = m[2] === '/delete' ? String((await req.formData()).get('t') || '') : url.searchParams.get('t');
    const t = await verify(env.SIGNING_KEY, token);
    if (!t || t.db !== biz.id) return html(dataRequestPage(biz, 'That link has expired. Ask for a new one from this page.'), 400);
    if (m[2] === '/export') {
      const data = await exportClient(env, biz.id, t.dc, 'client');
      if (!data) return html(dataManagePage(biz, null, token, { message: 'There are no details to download.' }), 404);
      return new Response(JSON.stringify(data, null, 2), { headers: { 'content-type': 'application/json', 'content-disposition': `attachment; filename="${biz.slug}-my-data.json"` } });
    }
    const c = await env.DB.prepare('SELECT id, email, deleted_at FROM customers WHERE id = ? AND business_id = ?').bind(t.dc, biz.id).first();
    if (!c || c.deleted_at) return html(dataManagePage(biz, null, token, { message: 'Your details have been deleted.' }));
    if (m[2] === '/delete' && req.method === 'POST') {
      const r = await deleteClient(env, biz.id, c.id, 'client');
      if (r.error) return html(dataManagePage(biz, c, token, { blocker: r.error }), 409);
      await send(env, { via: biz, to: c.email, subject: `Your details with ${biz.name} were deleted`, text: `Orrery has deleted your name, email, phone and saved card for ${biz.name}. Booking and payment amounts stay with ${biz.name} without your details.\n\nIf you didn't ask for this, reply to this email.` });
      // The controller has to hear about it so it can erase copies kept outside Orrery (GDPR Art. 17 and 19).
      const owner = await env.DB.prepare("SELECT email FROM staff WHERE business_id = ? AND role = 'owner' AND active = 1 LIMIT 1").bind(biz.id).first();
      if (owner) await send(env, { via: biz, to: owner.email, subject: 'A client deleted their details', text: `${c.email} used the Your data page to delete their details with ${biz.name}. Orrery has removed their name, email, phone and saved card; their bookings now show as Deleted client.\n\nIf you keep this person's details anywhere outside Orrery, delete them there too.` });
      return html(dataManagePage(biz, null, token, { message: 'Done. Your name, email, phone and saved card are deleted. A confirmation is on its way to your inbox.' }));
    }
    return html(dataManagePage(biz, c, token, { blocker: await deleteBlocker(env, c.id) || '' }));
  }

  if (p.startsWith('/voice/')) return voice(req, env, url, base);

  // The client's order page (/o/<token>) and results they chose to share (/r/<token>).
  m = /^\/o\/([\w-]+)(\/labels|\/cancel|\/share|\/file\/[\w-]+)?$/.exec(p);
  if (m) {
    const o = await orderByToken(env, m[1]);
    if (!o) return html('Order not found. Use the link in your order email.', 404);
    const biz = await loadBusiness(env.DB, 'id', o.business_id);
    const sub = m[2] || '';
    if (sub.startsWith('/file/')) return ['ready', 'closed'].includes(o.status) ? fileResponse(env, o.id, sub.slice(6)) : new Response('Not found', { status: 404 });
    if (sub === '/labels') return html(labelsPage(biz, base, o));
    if (sub === '/cancel' && req.method === 'POST') { const r = await cancelOrder(env, biz, o.id, 'client'); return html(orderPage(biz, base, await orderByToken(env, m[1]), await orderFiles(env, o.id), r.error || `Cancelled. ${r.said}`)); }
    if (sub === '/share' && req.method === 'POST') {
      let on = false; try { on = !!(await req.formData()).get('on'); } catch { on = false; }
      const r = await setShare(env, o, on);
      return html(orderPage(biz, base, await orderByToken(env, m[1]), await orderFiles(env, o.id), r.error || (on ? 'Public link made. Share it with anyone who needs the results.' : 'Public link turned off.')));
    }
    return html(orderPage(biz, base, o, await orderFiles(env, o.id)));
  }
  m = /^\/r\/([\w-]+)(\/file\/[\w-]+)?$/.exec(p);
  if (m) {
    const o = await orderByShare(env, m[1]);
    if (!o || !['ready', 'closed'].includes(o.status)) return html('This link has been turned off.', 404);
    if (m[2]) return fileResponse(env, o.id, m[2].slice(6));
    return html(resultsPage(await loadBusiness(env.DB, 'id', o.business_id), base, o, await orderFiles(env, o.id)));
  }

  m = /^\/m\/([\w-]+)(\/cancel|\/invite\.ics)?$/.exec(p);
  if (m) {
    const b = await bookingDetails(env, 'token', m[1]);
    if (!b) return html('Booking not found.', 404);
    if (m[2] === '/invite.ics') {
      const full = await details(env, b.id);
      return new Response(clientInvite(env, full, base, full.status === 'cancelled' ? 'CANCEL' : 'REQUEST').body, { headers: { 'content-type': 'text/calendar; charset=utf-8', 'content-disposition': 'attachment; filename="booking.ics"' } });
    }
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
    if (path.startsWith('/v1/') && !FEED.test(path) && !CATALOG.test(path)) out.headers.set('access-control-allow-origin', '*'); // the widget runs on businesses' own sites; the order feed and catalog are server to server
    if (/^\/(app|m|d|o|s|u)(\/|$)/.test(path)) out.headers.set('x-frame-options', path === '/app/page/preview' ? 'SAMEORIGIN' : 'DENY'); // pages with one-click actions are never framed
    // ponytail: the editor's preview is framed by the editor only (same origin); it has no one-click actions and posts nothing
    return out;
  },
  async scheduled(event, env, ctx) {
    // One cron, every minute, because Cloudflare's free plan allows five per account. Minutes ending in 2 or 7: payments,
    // Google sync, retention. All others: reminders and bridged calls. They never share a run, so each keeps its own CPU
    // and request limits. Start times step in 5 minutes, so calls fall due at 0 or 5; one at an odd time like 10:07 rings a minute late.
    const log = (e) => console.log(`[cron] ${e.stack || e.message}`);
    if (new Date(event.scheduledTime).getUTCMinutes() % 5 !== 2) ctx.waitUntil(notifyTick(env, env.BASE_URL).catch(log));
    else ctx.waitUntil(scheduled(env, env.BASE_URL).catch(log).then(() => orderTick(env, env.BASE_URL)).catch(log).then(() => expireOld(env)).catch(log).then(() => sponsorTick(env, env.BASE_URL)).catch(log).then(() => crmTick(env, env.BASE_URL)).catch(log));
  }
};
