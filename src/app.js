// Staff app: email sign-in, Today (bookings and Needs review), Setup (trade, money rules, services, hours, staff, connections).
import { esc, money, id, nowTs, sign, verify, seal, html, redirect, validEmail, limited } from './util.js';
import { shell, PRIVACY_URL, buttonSettings, onAccent } from './pages.js';
import { DPA_VERSION, exportBusiness, exportClient, deleteClient, deleteBlocker, closeBusiness } from './privacy.js';
import { unseal } from './util.js';
import { loadBusiness, cancel, noShow, retryBalance, markPaidInPerson, ruleText, details, pretty, missing, openCalendar } from './bookings.js';
import { ring } from './calls.js';
import * as twilio from './twilio.js';
import { TRADES } from './core.js';
import { fmtWhen, fmtTime, fmtDay, local } from './time.js';
import * as stripe from './stripe.js';
import * as google from './google.js';
import { send, hello as mailHello, smtpConfig } from './mail.js';
import { smtpSend } from './smtp.js';

const COOKIE = 'orrery_s';
const DPA_URL = 'https://arok.ai/orrery/dpa.html';
const TERMS_URL = 'https://arok.ai/orrery/terms.html';
const ZONES = ['America/New_York', 'America/Chicago', 'America/Denver', 'America/Phoenix', 'America/Los_Angeles', 'America/Anchorage', 'Pacific/Honolulu', 'Europe/London', 'Europe/Berlin', 'Australia/Sydney'];
const DAYS = ['Sunday', 'Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday'];
const toMin = (t) => { const m = /^(\d{1,2}):(\d{2})$/.exec(t || ''); return m ? Math.min(1440, +m[1] * 60 + +m[2]) : null; };
const ago = (ts) => { const m = Math.round((nowTs() - (ts || 0)) / 60); return !ts ? 'not yet' : m < 2 ? 'just now' : m < 120 ? `${m} minutes ago` : `${Math.round(m / 60)} hours ago`; };
/** Last sync, in green while it's current; a stale one says so and offers the fix to the person it belongs to. */
const syncChip = (s, mine = true) => {
  const stale = nowTs() - (s.google_synced_at || 0) > 30 * 60;
  return stale ? `<span class="chip chip-warn">Google last synced ${ago(s.google_synced_at)}</span>${mine ? '<a class="btn btn-quiet btn-sm" href="/app/google">Reconnect Google Calendar</a>' : ''}`
    : `<span class="chip chip-good">Google synced ${ago(s.google_synced_at)}</span>`;
};
const availSelect = (s) => `<select id="av-${esc(s.id)}" name="avail"><option value="hours"${s.avail !== 'calendar' ? ' selected' : ''}>Business hours</option><option value="calendar"${s.avail === 'calendar' ? ' selected' : ''}>Open time from Google</option></select>`;
const toHm = (m) => `${String(Math.floor(m / 60)).padStart(2, '0')}:${String(m % 60).padStart(2, '0')}`;
const int = (v, lo, hi, d) => { const n = parseInt(v, 10); return Number.isFinite(n) ? Math.min(hi, Math.max(lo, n)) : d; };

function page(title, current, body, flash = '') {
  const nav = [['Today', '/app'], ['Setup', '/app/setup']].map(([t, h]) => `<a href="${h}"${t === current ? ' aria-current="page"' : ''}>${t}</a>`).join('');
  return shell({
    title: `Orrery: ${title}`, theme: 'night',
    body: `<div class="app"><nav class="app-nav" aria-label="Staff"><span class="brand" style="padding:0 8px 16px"><svg width="28" height="28" viewBox="0 0 64 64" aria-hidden="true"><ellipse cx="32" cy="32" rx="28" ry="11" fill="none" stroke="var(--accent)" stroke-width="2" transform="rotate(-24 32 32)"/><circle cx="32" cy="32" r="12" fill="var(--sun)"/><circle cx="55.4" cy="22.5" r="4" fill="var(--accent)"/></svg><span class="brand-name">Orrery</span></span>${nav}<form method="post" action="/app/logout"><button class="btn btn-quiet btn-sm" type="submit" style="margin-top:16px">Sign out</button></form></nav>
<main class="app-main">${flash ? `<p class="notice" role="status">${esc(flash)}</p>` : ''}${body}</main></div>`,
    head: '<meta name="robots" content="noindex">'
  });
}

async function session(req, env) {
  const c = (req.headers.get('cookie') || '').split(/;\s*/).find((x) => x.startsWith(`${COOKIE}=`));
  const p = c && await verify(env.SIGNING_KEY, c.slice(COOKIE.length + 1));
  if (!p) return null;
  const me = await env.DB.prepare('SELECT * FROM staff WHERE id = ? AND active = 1').bind(p.staff).first();
  if (!me) return null;
  return { me, biz: await loadBusiness(env.DB, 'id', me.business_id) };
}

function loginPage(msg = '') {
  return shell({
    title: 'Orrery: sign in', theme: 'night', head: '<meta name="robots" content="noindex">',
    body: `<main class="wrap" style="max-width:520px;padding-block:72px;display:grid;gap:20px"><h1 class="display" style="font-size:48px">Orrery</h1>
${msg ? `<p class="notice" role="status">${esc(msg)}</p>` : ''}
<form method="post" action="/app/login" class="panel"><h2>Sign in or start</h2>
<label class="field" for="email">Your email<input id="email" name="email" type="email" required autocomplete="email"></label>
<label class="field" for="business">Business name <span class="small muted" style="font-weight:400">(only to start a new business)</span><input id="business" name="business" type="text" maxlength="80"></label>
<label class="consent"><input type="checkbox" class="check" name="dpa"><span>New business: I accept the <a href="${TERMS_URL}">Terms of Service</a> and the <a href="${DPA_URL}">Data Processing Agreement</a> on its behalf, and I've read the <a href="${PRIVACY_URL}">privacy policy</a>.</span></label>
<button class="btn btn-primary" type="submit">Email me a sign-in link</button></form></main>`
  });
}

const slugify = (s) => s.toLowerCase().normalize('NFKD').replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '').slice(0, 40) || 'business';

export async function handleApp(req, env, url, base) {
  const p = url.pathname, method = req.method;
  if (method === 'POST' && req.headers.get('origin') !== new URL(base).origin) return html('Cross-site request refused.', 403);
  const form = method === 'POST' ? Object.fromEntries(await req.formData()) : {};

  if (p === '/app/login' && method === 'GET') return html(loginPage());
  if (p === '/app/login' && method === 'POST') {
    if (await limited(env.MAIL_LIMIT, req, 'login')) return html(loginPage('Too many requests from here. Wait a minute and try again.'), 429);
    const email = String(form.email || '').trim().toLowerCase();
    if (!validEmail(email)) return html(loginPage('Enter a valid email address.'), 400);
    const staffRow = await env.DB.prepare('SELECT id FROM staff WHERE email = ? AND active = 1 ORDER BY role DESC LIMIT 1').bind(email).first();
    const name = String(form.business || '').trim().slice(0, 80);
    if (!staffRow && name && !form.dpa) return html(loginPage('To start a new business, accept the Terms of Service and the Data Processing Agreement.'), 400);
    // Links are single-use and last 20 minutes. A new business is only created once its owner's email is proven.
    if (staffRow) {
      const t = await sign(env.SIGNING_KEY, { login: staffRow.id, iat: Date.now() }, 20 * 60);
      await send(env, { to: email, subject: 'Your Orrery sign-in link', text: `Sign in to Orrery (link works once, for 20 minutes):\n${base}/app/auth?t=${encodeURIComponent(t)}\n\nIf you didn't ask for this, ignore it.` });
    } else if (name) {
      const t = await sign(env.SIGNING_KEY, { start: { email, name }, iat: Date.now() }, 20 * 60);
      await send(env, { to: email, subject: `Confirm your email to start ${name} on Orrery`, text: `Open this link to create ${name} on Orrery and sign in (works once, for 20 minutes):\n${base}/app/auth?t=${encodeURIComponent(t)}\n\nOpening it accepts the Orrery Terms of Service and Data Processing Agreement for ${name}: ${TERMS_URL} and ${DPA_URL}\n\nIf you didn't ask for this, ignore it.` });
    }
    return html(loginPage('If that email has an Orrery account, a sign-in link is on its way. New here? Add your business name to start.'));
  }
  if (p === '/app/auth') {
    const t = await verify(env.SIGNING_KEY, url.searchParams.get('t'));
    if (!t?.iat || !(t.login || t.start)) return html(loginPage('That link has expired. Ask for a new one.'), 400);
    let staffId = t.login;
    if (t.start) {
      if (await env.DB.prepare('SELECT 1 FROM staff WHERE email = ? AND active = 1').bind(t.start.email).first()) return html(loginPage('That email already has an Orrery account. Ask for a sign-in link.'), 400);
      let slug = slugify(t.start.name);
      if (await env.DB.prepare('SELECT 1 FROM businesses WHERE slug = ?').bind(slug).first()) slug = `${slug}-${id('x').slice(-4)}`;
      const bizId = id('biz'), d = TRADES.custom, now = nowTs();
      staffId = id('st');
      await env.DB.batch([
        env.DB.prepare('INSERT INTO businesses (id, slug, name, pct, refund_rule, cutoff_hours, dpa_version, dpa_accepted_at, dpa_accepted_by, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)').bind(bizId, slug, t.start.name, d.pct, d.refund_rule, d.cutoff_hours, DPA_VERSION, now, t.start.email, now),
        env.DB.prepare("INSERT INTO staff (id, business_id, name, email, role, login_at) VALUES (?, ?, ?, ?, 'owner', ?)").bind(staffId, bizId, t.start.email.split('@')[0], t.start.email, Date.now()),
        ...[2, 3, 4, 5, 6].map((wd) => env.DB.prepare('INSERT INTO hours (business_id, weekday, opens, closes) VALUES (?, ?, 540, 1020)').bind(bizId, wd))
      ]);
    } else {
      const used = await env.DB.prepare('UPDATE staff SET login_at = ? WHERE id = ? AND active = 1 AND COALESCE(login_at, 0) < ?').bind(Date.now(), t.login, t.iat).run();
      if (!used.meta.changes) return html(loginPage('That link was already used or has been replaced. Ask for a new one.'), 400);
    }
    const s = await sign(env.SIGNING_KEY, { staff: staffId }, 30 * 86400);
    return redirect(t.start ? '/app/setup' : '/app', { 'set-cookie': `${COOKIE}=${s}; Path=/; HttpOnly; Secure; SameSite=Lax; Max-Age=${30 * 86400}` });
  }
  if (p === '/app/logout') return redirect('/app/login', { 'set-cookie': `${COOKIE}=; Path=/; HttpOnly; Secure; SameSite=Lax; Max-Age=0` });

  const s = await session(req, env);
  if (!s) return redirect('/app/login');
  const { me, biz } = s, owner = me.role === 'owner';
  const back = (to, flash) => redirect(`${to}${flash ? `?flash=${encodeURIComponent(flash)}` : ''}`);
  const flash = url.searchParams.get('flash') || '';
  const mine = async (bookingId) => env.DB.prepare('SELECT id FROM bookings WHERE id = ? AND business_id = ?').bind(bookingId, biz.id).first();

  // Booking actions from Today.
  let m = /^\/app\/booking\/([\w-]+)\/(cancel|keep|noshow|retry|paid|call)$/.exec(p);
  if (m && method === 'POST') {
    if (!await mine(m[1])) return html('Not found', 404);
    if (m[2] === 'call') { const r = await ring(env, await details(env, m[1]), base); return back('/app', r.error ? `Couldn't ring: ${r.error}.` : 'Ringing your phone now. Press 1 to connect.'); }
    const r = m[2] === 'cancel' ? await cancel(env, m[1], { by: 'staff' }) : m[2] === 'keep' ? await cancel(env, m[1], { by: 'staff', keepDeposit: true })
      : m[2] === 'noshow' ? await noShow(env, m[1]) : m[2] === 'retry' ? await retryBalance(env, m[1]) : (await markPaidInPerson(env, m[1]), { ok: true });
    if (r.ok) await env.DB.prepare('UPDATE reviews SET resolved_at = ? WHERE booking_id = ? AND resolved_at IS NULL').bind(nowTs(), m[1]).run();
    return back('/app', r.error || r.message || (r.ok ? 'Done.' : 'The card was declined again.'));
  }
  m = /^\/app\/review\/([\w-]+)\/resolve$/.exec(p);
  if (m && method === 'POST') {
    await env.DB.prepare('UPDATE reviews SET resolved_at = ? WHERE id = ? AND business_id = ?').bind(nowTs(), m[1], biz.id).run();
    return back('/app', 'Marked as handled.');
  }

  if (p === '/app' || p === '/app/') return html(await today(env, biz, me, flash));

  // Google: each staff member connects their own calendar.
  if (p === '/app/google') {
    const state = await sign(env.SIGNING_KEY, { g: me.id }, 15 * 60);
    return redirect(google.authUrl(env, state, `${base}/oauth/google/callback`));
  }

  // Each person chooses when they can be booked; the owner can choose for anyone.
  m = /^\/app\/setup\/staff\/([\w-]+)\/avail$/.exec(p);
  if (m && method === 'POST') {
    const s = biz.staff.find((x) => x.id === m[1]);
    const to = owner ? '/app/setup#team' : '/app';
    if (!s || (!owner && s.id !== me.id)) return back(to, 'Only the owner can change when someone else can be booked.');
    const mode = form.avail === 'calendar' ? 'calendar' : 'hours';
    if (mode === 'calendar') {
      if (!s.google_token) return back(to, `${s.name} needs Google Calendar connected first: they sign in to Orrery and choose Connect your Google Calendar.`);
      try { await openCalendar(env, s, biz.name, biz.tz); } catch (e) { return back(to, `Couldn't set up the calendar in Google (${e.message}). Reconnecting Google Calendar usually fixes this.`); }
    }
    await env.DB.prepare('UPDATE staff SET avail = ? WHERE id = ? AND business_id = ?').bind(mode, s.id, biz.id).run();
    return back(to, mode === 'calendar'
      ? `Done. ${s.name}'s Google Calendar now has a calendar called "${biz.name}: open for bookings". Timed events on it are the times clients can book; anything busy on the main calendar still blocks.`
      : `${s.name} is bookable during your hours, minus anything busy in their Google Calendar.`);
  }
  if (!owner) return back('/app', 'Only the owner can change setup.');
  if (p === '/app/dpa' && method === 'POST') {
    await env.DB.prepare('UPDATE businesses SET dpa_version = ?, dpa_accepted_at = ?, dpa_accepted_by = ? WHERE id = ?').bind(DPA_VERSION, nowTs(), me.email, biz.id).run();
    return back('/app/setup', 'Data Processing Agreement accepted. Your booking page can go live.');
  }
  const attach = (data, name) => new Response(JSON.stringify(data, null, 2), { headers: { 'content-type': 'application/json', 'content-disposition': `attachment; filename="${name}"` } });
  if (p === '/app/export') return attach(await exportBusiness(env, biz, `staff:${me.id}`), `${biz.slug}-orrery-export.json`);
  if (p === '/app/client' && method === 'POST') {
    const c = await env.DB.prepare('SELECT id FROM customers WHERE business_id = ? AND email = ? AND deleted_at IS NULL').bind(biz.id, String(form.email || '').trim().toLowerCase()).first();
    return c ? redirect(`/app/client/${c.id}`) : back('/app/setup', 'No client with that email.');
  }
  m = /^\/app\/client\/([\w-]+)(\/export|\/delete|\/fix)?$/.exec(p);
  if (m) {
    const c = await env.DB.prepare('SELECT * FROM customers WHERE id = ? AND business_id = ? AND deleted_at IS NULL').bind(m[1], biz.id).first();
    if (!c) return back('/app/setup', 'That client\'s details are already deleted.');
    if (m[2] === '/export') return attach(await exportClient(env, biz.id, c.id, `staff:${me.id}`), `${biz.slug}-client-${c.id}.json`);
    if (m[2] === '/fix' && method === 'POST') {
      // Right to rectification: owner corrects name or email. ponytail: Google event text keeps the old name until the next change to that booking.
      const name = String(form.name || '').trim().slice(0, 120), email = String(form.email || '').trim().toLowerCase();
      if (!name || !validEmail(email)) return back(`/app/client/${c.id}`, 'Enter a name and a valid email.');
      if (email !== c.email && await env.DB.prepare('SELECT 1 FROM customers WHERE business_id = ? AND email = ?').bind(biz.id, email).first()) return back(`/app/client/${c.id}`, 'Another client already uses that email.');
      await env.DB.prepare('UPDATE customers SET name = ?, email = ? WHERE id = ?').bind(name, email, c.id).run();
      return back(`/app/client/${c.id}`, 'Details corrected.');
    }
    if (m[2] === '/delete' && method === 'POST') {
      const r = await deleteClient(env, biz.id, c.id, `staff:${me.id}`);
      return back('/app/setup', r.error || 'Client details deleted. Booking and payment amounts stay without them.');
    }
    const blocker = await deleteBlocker(env, c.id);
    const n = await env.DB.prepare('SELECT COUNT(*) AS n FROM bookings WHERE customer_id = ?').bind(c.id).first();
    return html(page('Client', 'Setup', `<h1 class="display" style="font-size:40px">${esc(c.name)}</h1><p class="muted" style="margin:0">${esc(c.email)} · ${n.n} booking${n.n === 1 ? '' : 's'}${c.credit_cents ? ` · ${money(c.credit_cents, biz.currency)} credit` : ''}</p>
<section class="panel"><h2>Their data</h2><p class="small muted" style="margin:0">Use these when a client asks you for their data or asks to be forgotten. Clients can also do this themselves at /d/${esc(biz.slug)}.</p>
<div class="actions"><a class="btn btn-quiet" href="/app/client/${esc(c.id)}/export">Download their data</a></div>
<form method="post" action="/app/client/${esc(c.id)}/fix" class="form-grid"><label class="field">Name<input name="name" value="${esc(c.name)}" required></label><label class="field">Email<input name="email" type="email" value="${esc(c.email)}" required></label><div class="actions"><button class="btn btn-quiet" type="submit">Correct their details</button></div></form>
${blocker ? `<p class="error" style="margin:0">${esc(blocker)}</p>` : `<form method="post" action="/app/client/${esc(c.id)}/delete" style="display:grid;gap:10px"><label class="consent"><input type="checkbox" class="check" name="sure" required>Delete ${esc(c.name)}'s name, email, phone and saved card. This can't be undone.</label><button class="btn btn-quiet" type="submit">Delete their details</button></form>`}</section>`, flash));
  }
  if (p === '/app/close' && method === 'POST') {
    if (String(form.confirm || '').trim() !== biz.slug) return back('/app/setup', `Type ${biz.slug} to confirm closing.`);
    const r = await closeBusiness(env, biz, `staff:${me.id}`);
    if (r.error) return back('/app/setup', r.error);
    return redirect('/app/login', { 'set-cookie': `${COOKIE}=; Path=/; HttpOnly; Secure; SameSite=Lax; Max-Age=0` });
  }
  if (p === '/app/setup' && method === 'GET') return html(setupPage(biz, base, me, flash));
  if (p === '/app/setup/business' && method === 'POST') {
    const slug = slugify(String(form.slug || biz.slug));
    if (slug !== biz.slug && await env.DB.prepare('SELECT 1 FROM businesses WHERE slug = ?').bind(slug).first()) return back('/app/setup', 'That web address is taken.');
    const trade = TRADES[form.trade] ? form.trade : 'custom', preset = trade !== biz.trade ? TRADES[trade] : null;
    const meet = preset?.video ? 'video' : ['in_person', 'video', 'bridge', 'own'].includes(form.meet) ? form.meet : 'in_person';
    await env.DB.prepare(`UPDATE businesses SET name = ?, slug = ?, about = ?, tz = ?, trade = ?, theme = ?, accent = ?, pct = ?, refund_rule = ?, cutoff_hours = ?, noshow_full = ?, video = ?, call_mode = ?, lead_minutes = ?, window_days = ?, step_minutes = ? WHERE id = ?`).bind(
      String(form.name || biz.name).slice(0, 80), slug, String(form.about || '').slice(0, 600), ZONES.includes(form.tz) ? form.tz : biz.tz, trade,
      form.theme === 'night' ? 'night' : 'bone', /^#[0-9a-f]{6}$/i.test(form.accent) ? form.accent : biz.accent,
      preset ? preset.pct : int(form.pct, 0, 100, biz.pct), preset ? preset.refund_rule : (['keep', 'refund', 'credit'].includes(form.refund_rule) ? form.refund_rule : biz.refund_rule),
      preset ? preset.cutoff_hours : int(form.cutoff_hours, 0, 720, biz.cutoff_hours), form.noshow_full ? 1 : 0, meet === 'video' ? 1 : 0, ['bridge', 'own'].includes(meet) ? meet : 'off',
      int(form.lead_minutes, 0, 20160, biz.lead_minutes), int(form.window_days, 1, 365, biz.window_days), [5, 10, 15, 20, 30, 60].includes(+form.step_minutes) ? +form.step_minutes : biz.step_minutes, biz.id).run();
    const warn = meet === 'bridge' && !biz.twilio_sid ? ' Connect Twilio under Connections so Orrery can place the calls.' : meet === 'video' && !me.google_token ? ' Meet links need Google Calendar connected.' : '';
    return back('/app/setup', (preset ? `Saved. ${TRADES[trade].label} defaults applied to the money rules.` : 'Saved.') + warn);
  }
  if (p === '/app/setup/service' && method === 'POST') {
    const minutes = int(form.minutes, 5, 720, 60), price = Math.round(parseFloat(form.price || '0') * 100);
    const vals = [String(form.name || '').slice(0, 80), minutes, Number.isFinite(price) && price >= 0 ? price : 0, int(form.buffer_before, 0, 240, 0), int(form.buffer_after, 0, 240, 0)];
    if (!vals[0]) return back('/app/setup', 'A service needs a name.');
    if (form.id) await env.DB.prepare('UPDATE services SET name = ?, minutes = ?, price_cents = ?, buffer_before = ?, buffer_after = ? WHERE id = ? AND business_id = ?').bind(...vals, form.id, biz.id).run();
    else await env.DB.prepare('INSERT INTO services (id, business_id, name, minutes, price_cents, buffer_before, buffer_after, sort) VALUES (?, ?, ?, ?, ?, ?, ?, ?)').bind(id('svc'), biz.id, ...vals, biz.services.length).run();
    return back('/app/setup', 'Service saved.');
  }
  m = /^\/app\/setup\/service\/([\w-]+)\/remove$/.exec(p);
  if (m && method === 'POST') {
    await env.DB.prepare('UPDATE services SET active = 0 WHERE id = ? AND business_id = ?').bind(m[1], biz.id).run();
    return back('/app/setup', 'Service removed. Existing bookings keep it.');
  }
  if (p === '/app/setup/hours' && method === 'POST') {
    const stmts = [env.DB.prepare('DELETE FROM hours WHERE business_id = ?').bind(biz.id)];
    for (let d = 0; d < 7; d++) {
      const o = toMin(form[`open${d}`]), c = toMin(form[`close${d}`]);
      if (form[`on${d}`] && o !== null && c !== null && c > o) stmts.push(env.DB.prepare('INSERT INTO hours (business_id, weekday, opens, closes) VALUES (?, ?, ?, ?)').bind(biz.id, d, o, c));
    }
    await env.DB.batch(stmts);
    return back('/app/setup', 'Hours saved.');
  }
  if (p === '/app/setup/staff' && method === 'POST') {
    const email = String(form.email || '').trim().toLowerCase();
    if (!validEmail(email) || !form.name) return back('/app/setup', 'Add a name and a valid email.');
    try { await env.DB.prepare('INSERT INTO staff (id, business_id, name, email) VALUES (?, ?, ?, ?)').bind(id('st'), biz.id, String(form.name).slice(0, 80), email).run(); }
    catch { return back('/app/setup', 'That email is already on the team.'); }
    await send(env, { to: email, subject: `${biz.name} added you to Orrery`, text: `Sign in with this email at ${base}/app/login to see your bookings and connect your Google Calendar.` });
    return back('/app/setup', 'Team member added and emailed.');
  }
  m = /^\/app\/setup\/staff\/([\w-]+)\/remove$/.exec(p);
  if (m && method === 'POST') {
    if (m[1] === me.id) return back('/app/setup', 'You cannot remove yourself.');
    const gone = await env.DB.prepare('SELECT google_token FROM staff WHERE id = ? AND business_id = ?').bind(m[1], biz.id).first();
    if (gone?.google_token) { try { await google.revoke(env, await unseal(env.SIGNING_KEY, gone.google_token)); } catch (e) { console.log(`[google] revoke: ${e.message}`); } }
    await env.DB.prepare('UPDATE staff SET active = 0, google_token = NULL WHERE id = ? AND business_id = ?').bind(m[1], biz.id).run();
    return back('/app/setup', 'Removed from the team. Their past bookings stay.');
  }
  if (p === '/app/setup/button' && method === 'POST') {
    const b = buttonSettings({ label: form.label, color: form.own_color ? form.color : '', shape: form.shape, size: form.size, side: form.side, icon: !!form.icon });
    await env.DB.prepare('UPDATE businesses SET button = ? WHERE id = ?').bind(JSON.stringify(b), biz.id).run();
    return back('/app/setup#book-button', 'Book button saved. Sites using it show the change on their next page load.');
  }
  if (p === '/app/mail' && method === 'POST') {
    const site = String(form.site || '').trim().replace(/\/+$/, ''), secret = String(form.secret || '').trim();
    if (!site || !secret) return back('/app/setup#email', 'Enter your WordPress site address and the shared secret from Settings, Orrery.');
    let h;
    try { h = await mailHello(/^https?:\/\//.test(site) ? site : `https://${site}`, secret); } catch (e) { return back('/app/setup#email', `Couldn't connect: ${e.message}.`); }
    await env.DB.prepare('UPDATE businesses SET mail_url = ?, mail_secret = ?, mail_from = ? WHERE id = ?').bind(h.url, await seal(env.SIGNING_KEY, secret), h.from || null, biz.id).run();
    await env.DB.prepare("UPDATE reviews SET resolved_at = ? WHERE business_id = ? AND kind = 'mail_failed' AND resolved_at IS NULL").bind(nowTs(), biz.id).run();
    await send(env, { via: { mail_url: h.url, mail_secret: await seal(env.SIGNING_KEY, secret) }, to: me.email, subject: `${biz.name}: Orrery email is connected`, text: `Orrery will now send ${biz.name}'s booking emails from ${new URL(h.url).host}${h.from ? `, as ${h.from}` : ''}.` });
    return back('/app/setup#email', `Connected. Booking emails now come from ${new URL(h.url).host}${h.from ? ` as ${h.from}` : ''}. A test is on its way to you.`);
  }
  if (p === '/app/mail/smtp' && method === 'POST') {
    // A mailbox login, tried with a real test message to the owner before anything is saved.
    const host = String(form.host || '').trim().toLowerCase(), port = [587, 2525].includes(Number(form.port)) ? Number(form.port) : 465;
    const user = String(form.user || '').trim(), pass = String(form.pass || ''), from = String(form.from || user).trim().toLowerCase();
    if (!/^[a-z0-9-]+(\.[a-z0-9-]+)+$/.test(host) || !user || !pass || !validEmail(from)) return back('/app/setup#email', 'Enter the mail server, your mailbox login and password, and the address to send from.');
    const url = `smtp://${host}:${port}`;
    try {
      await smtpSend(smtpConfig(new URL(url), { user, pass }, from), { fromName: biz.name, to: me.email, subject: `${biz.name}: Orrery can send from ${from}`, text: `Booking emails for ${biz.name} will now come from ${from}, through ${host}.` }, { plain: env.SMTP_PLAIN === '1' });
    } catch (e) { return back('/app/setup#email', `Couldn't send through ${host}: ${e.message}. Nothing was saved.`); }
    await env.DB.prepare('UPDATE businesses SET mail_url = ?, mail_secret = ?, mail_from = ? WHERE id = ?').bind(url, await seal(env.SIGNING_KEY, JSON.stringify({ user, pass })), from, biz.id).run();
    await env.DB.prepare("UPDATE reviews SET resolved_at = ? WHERE business_id = ? AND kind = 'mail_failed' AND resolved_at IS NULL").bind(nowTs(), biz.id).run();
    return back('/app/setup#email', `Connected. Booking emails now come from ${from} through ${host}. A test is in your inbox.`);
  }
  if (p === '/app/mail/remove' && method === 'POST') {
    await env.DB.prepare('UPDATE businesses SET mail_url = NULL, mail_secret = NULL, mail_from = NULL WHERE id = ?').bind(biz.id).run();
    return back('/app/setup#email', 'Disconnected. Your booking page is offline and no booking emails go out until you connect a site again.');
  }
  if (p === '/app/twilio' && method === 'POST') {
    const acct = { sid: String(form.sid || '').trim(), token: String(form.token || '').trim(), from: twilio.e164(form.from) };
    if (!/^AC[0-9a-f]{32}$/i.test(acct.sid) || !acct.token || !acct.from) return back('/app/setup', 'Enter the Account SID (starts with AC), the Auth Token and the Twilio number.');
    let numberSid;
    try { numberSid = await twilio.findNumber(env, acct, acct.from); } catch (e) { return back('/app/setup', `Twilio didn't accept those details: ${e.message}`); }
    if (!numberSid) return back('/app/setup', `${acct.from} isn't a number on that Twilio account.`);
    try { await twilio.routeNumber(env, acct, numberSid, `${base}/voice/in/${biz.id}`); } catch (e) { return back('/app/setup', `Couldn't set up incoming calls on that number: ${e.message}`); }
    await env.DB.prepare('UPDATE businesses SET twilio_sid = ?, twilio_token = ?, twilio_from = ? WHERE id = ?').bind(acct.sid, await seal(env.SIGNING_KEY, acct.token), acct.from, biz.id).run();
    return back('/app/setup', `Twilio connected. Texts and calls come from ${pretty(acct.from)}.`);
  }
  if (p === '/app/twilio/remove' && method === 'POST') {
    if (biz.twilio_sid) try { // hand the number's incoming calls back to the business
      const acct = { sid: biz.twilio_sid, token: await unseal(env.SIGNING_KEY, biz.twilio_token), from: biz.twilio_from }, n = await twilio.findNumber(env, acct, acct.from);
      if (n) await twilio.routeNumber(env, acct, n, '');
    } catch (e) { console.log(`[twilio] release number: ${e.message}`); }
    await env.DB.prepare("UPDATE businesses SET twilio_sid = NULL, twilio_token = NULL, twilio_from = NULL, call_mode = CASE call_mode WHEN 'bridge' THEN 'off' ELSE call_mode END WHERE id = ?").bind(biz.id).run();
    return back('/app/setup', 'Twilio disconnected. Texts and bridged calls are off, and the number no longer sends incoming calls to Orrery.');
  }
  m = /^\/app\/setup\/staff\/([\w-]+)\/photo$/.exec(p);
  if (m && method === 'POST') {
    const photo = String(form.photo || '');
    if (photo && (!/^data:image\/webp;base64,[A-Za-z0-9+/=]+$/.test(photo) || photo.length > 120000)) return back('/app/setup', 'That photo could not be used. Try a JPEG or PNG under 10 MB.');
    await env.DB.prepare('UPDATE staff SET photo = ? WHERE id = ? AND business_id = ?').bind(photo || null, m[1], biz.id).run();
    return back('/app/setup', photo ? 'Photo saved. It shows on your booking page.' : 'Photo removed.');
  }
  m = /^\/app\/setup\/staff\/([\w-]+)\/phone$/.exec(p);
  if (m && method === 'POST') {
    const phone = form.phone ? twilio.e164(form.phone) : null;
    if (form.phone && !phone) return back('/app/setup', 'Check that phone number.');
    await env.DB.prepare('UPDATE staff SET phone = ? WHERE id = ? AND business_id = ?').bind(phone, m[1], biz.id).run();
    return back('/app/setup', phone ? 'Phone saved.' : 'Phone removed.');
  }
  if (p === '/app/stripe') {
    let acct = biz.stripe_account;
    if (!acct) {
      acct = (await stripe.createAccount(env, { country: biz.country, email: me.email })).id;
      await env.DB.prepare('UPDATE businesses SET stripe_account = ? WHERE id = ?').bind(acct, biz.id).run();
    }
    const link = await stripe.accountLink(env, acct, `${base}/app/stripe`, `${base}/app/stripe/return`);
    return redirect(link.url);
  }
  if (p === '/app/stripe/return') {
    const ready = biz.stripe_account ? await stripe.accountReady(env, biz.stripe_account) : false;
    await env.DB.prepare('UPDATE businesses SET stripe_ready = ? WHERE id = ?').bind(ready ? 1 : 0, biz.id).run();
    return back('/app/setup', ready ? 'Stripe is connected. Card payments are on.' : 'Stripe still needs a few details before cards can be taken. Use Connect Stripe again to finish.');
  }
  return html('Not found', 404);
}

export async function googleCallback(env, url, base) {
  const st = await verify(env.SIGNING_KEY, url.searchParams.get('state'));
  if (!st?.g || !url.searchParams.get('code')) return redirect('/app?flash=' + encodeURIComponent('Google sign-in was cancelled.'));
  const tok = await google.exchange(env, url.searchParams.get('code'), `${base}/oauth/google/callback`);
  if (!tok.refresh_token) return redirect('/app?flash=' + encodeURIComponent('Google did not grant offline access. Try again.'));
  await env.DB.prepare('UPDATE staff SET google_token = ?, google_synced_at = ? WHERE id = ?').bind(await seal(env.SIGNING_KEY, tok.refresh_token), nowTs(), st.g).run();
  const s = await env.DB.prepare('SELECT t.*, z.name AS biz_name, z.tz FROM staff t JOIN businesses z ON z.id = t.business_id WHERE t.id = ?').bind(st.g).first();
  await env.DB.prepare("UPDATE reviews SET resolved_at = ? WHERE staff_id = ? AND kind = 'google_failed' AND resolved_at IS NULL").bind(nowTs(), s.id).run();
  if (s.avail === 'calendar') try { await openCalendar(env, s, s.biz_name, s.tz); } catch (e) { console.log(`[google] open calendar ${s.id}: ${e.message}`); }
  return redirect('/app?flash=' + encodeURIComponent(s.avail === 'calendar'
    ? 'Google Calendar connected. Bookings go to your calendar; clients can book the open time you add, minus anything busy.'
    : 'Google Calendar connected. Bookings go to your calendar, and anything busy in it blocks bookings. To set your own open time in Google instead, see Setup, Team.'));
}

const statusChip = (b) => {
  if (b.status === 'cancelled') return '<span class="chip">Cancelled</span>';
  if (b.status === 'no_show') return '<span class="chip chip-warn">No-show</span>';
  if (b.balance_status === 'failed') return '<span class="chip chip-critical">Balance failed</span>';
  if (b.balance_status === 'pending') return `<span class="chip chip-warn">${money(b.balance_cents, b.currency)} due at the end</span>`;
  if (b.balance_status === 'at_visit') return `<span class="chip">${money(b.balance_cents, b.currency)} to pay at the visit</span>`;
  return '<span class="chip chip-good">Paid</span>';
};

async function today(env, biz, me, flash) {
  const now = nowTs();
  const [bookings, reviews, funnelRows] = await env.DB.batch([
    env.DB.prepare(`SELECT b.*, s.name AS service_name, c.name AS client_name, c.email AS client_email, c.phone AS client_phone, t.name AS staff_name, z.currency, z.call_mode,
        (SELECT status FROM payments p WHERE p.booking_id = b.id AND p.kind = 'balance') AS balance_status
      FROM bookings b JOIN services s ON s.id = b.service_id JOIN customers c ON c.id = b.customer_id JOIN staff t ON t.id = b.staff_id JOIN businesses z ON z.id = b.business_id
      WHERE b.business_id = ? AND b.status IN ('confirmed', 'no_show', 'completed') AND b.end_ts > ? AND b.start_ts < ? ORDER BY b.start_ts`).bind(biz.id, now - 12 * 3600, now + 14 * 86400),
    env.DB.prepare('SELECT * FROM reviews WHERE business_id = ? AND resolved_at IS NULL ORDER BY created_at DESC').bind(biz.id),
    env.DB.prepare('SELECT step, SUM(n) AS n FROM funnel WHERE business_id = ? AND day >= ? GROUP BY step').bind(biz.id, new Date(Date.now() - 30 * 86400000).toISOString().slice(0, 10))
  ]);
  const f = Object.fromEntries(funnelRows.results.map((r) => [r.step, r.n]));
  const act = (bid, a, label, cls = 'btn-quiet') => `<form method="post" action="/app/booking/${esc(bid)}/${a}" class="inline"><button class="btn ${cls} btn-sm" type="submit">${label}</button></form>`;
  const reviewActions = (r) => r.kind === 'google_deleted' ? act(r.booking_id, 'cancel', 'Cancel and refund') + act(r.booking_id, 'keep', 'Cancel, keep deposit')
    : r.kind === 'balance_failed' ? act(r.booking_id, 'retry', 'Try the card again') + act(r.booking_id, 'paid', 'Mark paid in person')
    : r.kind === 'call_failed' ? act(r.booking_id, 'call', 'Ring me now')
    : r.kind === 'google_failed' && r.staff_id === me.id ? '<a class="btn btn-quiet btn-sm" href="/app/google">Reconnect my Google Calendar</a>'
    : r.kind === 'mail_failed' && me.role === 'owner' ? '<a class="btn btn-quiet btn-sm" href="/app/setup#email">Check email settings</a>' : '';
  const rv = reviews.results.map((r) => `<article><div style="display:grid;gap:4px;min-width:0;flex:1 1 320px"><span>${esc(r.message)}</span></div><div class="actions">${reviewActions(r)}<form method="post" action="/app/review/${esc(r.id)}/resolve" class="inline"><button class="btn btn-quiet btn-sm" type="submit">Mark handled</button></form></div></article>`).join('');
  let day = '';
  const list = bookings.results.map((b) => {
    const d = fmtDay(b.start_ts, biz.tz), head = d !== day ? `<h3 class="kicker" style="padding:16px 20px 4px;background:var(--ground)">${esc(d)}</h3>` : '';
    day = d;
    const callNow = b.status === 'confirmed' && b.call_mode === 'bridge' && b.start_ts - now < 1800 && b.end_ts > now ? act(b.id, 'call', 'Ring me now', 'btn-primary') : '';
    const actions = b.status === 'confirmed' ? callNow + (b.start_ts < now ? act(b.id, 'noshow', 'No-show') : '') + act(b.id, 'cancel', 'Cancel and refund') : '';
    return `${head}<div><span class="num" style="min-width:84px">${esc(fmtTime(b.start_ts, biz.tz))}</span><span style="flex:1 1 220px;min-width:0">${esc(b.client_name)}<span class="small muted" style="display:block">${esc(b.service_name)} with ${esc(b.staff_name)}${b.meet_url ? ` · <a href="${esc(b.meet_url)}">Meet</a>` : ''}${b.call_mode !== 'off' && b.client_phone ? ` · <a href="tel:${esc(b.client_phone)}">${esc(pretty(b.client_phone))}</a>` : ''}</span></span>${statusChip(b)}<span class="actions">${actions}</span></div>`;
  }).join('');
  const connected = `<div class="actions">${biz.stripe_ready ? '<span class="chip chip-good">Stripe connected</span>' : '<a class="chip chip-warn" href="/app/setup">Stripe not connected</a>'}${me.google_token ? syncChip(me) : '<a class="chip chip-warn" href="/app/google">Connect your Google Calendar</a>'}</div>${me.google_token ? `<form method="post" action="/app/setup/staff/${esc(me.id)}/avail" class="ctl"><label for="av-${esc(me.id)}">When clients can book you</label><span class="ctl-row">${availSelect(me)}<button class="btn btn-quiet btn-sm" type="submit">Save</button></span><span class="small muted">${me.avail === 'calendar' ? `Add timed events to the "${esc(biz.name)}: open for bookings" calendar in Google; clients can book inside them. Busy time on your main calendar still blocks.` : `Clients can book you in ${esc(biz.name)}'s hours. Anything busy in your Google Calendar blocks that time.`}</span></form>` : ''}`;
  return page('Today', 'Today', `${dpaBanner(biz, me)}${checklist(biz)}<header style="display:grid;gap:10px"><h1 class="display" style="font-size:40px">${esc(biz.name)}</h1>${connected}<p class="small muted" style="margin:0">Booking page: <a href="/b/${esc(biz.slug)}">/b/${esc(biz.slug)}</a></p></header>
${rv ? `<section style="display:grid;gap:12px"><h2 style="margin:0;font-size:16px">Needs review <span class="chip chip-warn">${reviews.results.length}</span></h2><div class="rows">${rv}</div></section>` : ''}
<section style="display:grid;gap:12px"><h2 style="margin:0;font-size:16px">Next two weeks</h2>${list ? `<div class="rows" style="padding:0">${list}</div>` : '<p class="muted">No bookings yet. Share your booking page or add the embed from Setup.</p>'}</section>
${f.view ? `<section class="funnel" aria-label="Booking page, last 30 days"><h2 style="margin:0;font-size:16px">Booking page, last 30 days</h2><ol>${[['view', 'Opened it'], ['time', 'Picked a time'], ['details', 'Started their details'], ['booked', 'Booked']].map(([k, label]) => `<li><span class="n">${f[k] || 0}</span><span class="small muted">${label}</span><span class="bar"><i style="width:${Math.max(2, Math.round((f[k] || 0) / f.view * 100))}%"></i></span></li>`).join('')}</ol><p class="small muted" style="margin:0">${Math.round((f.booked || 0) / f.view * 100)}% of visits became a booking. Counted without cookies or any visitor details.</p></section>` : ''}`, flash);
}

/** What still stands between the business and a live booking page. */
function checklist(biz) {
  const m = missing(biz).filter((x) => biz.dpa_accepted_at || !/Data Processing Agreement/.test(x));
  if (!m.length) return '';
  return `<section class="panel" style="border-color:var(--warn)"><h2>Before your booking page goes live</h2><ul style="margin:0;padding-left:20px;display:grid;gap:4px">${m.map((x) => `<li>${esc(x)}</li>`).join('')}</ul><p class="small muted" style="margin:0">Everything is in <a href="/app/setup">Setup</a>.</p></section>`;
}

function dpaBanner(biz, me) {
  if (biz.dpa_accepted_at) return '';
  return `<section class="panel" style="border-color:var(--warn)"><h2>Accept the Data Processing Agreement</h2><p class="small muted" style="margin:0">Orrery handles your clients' details on your behalf. Your booking page stays offline until the owner accepts the <a href="${TERMS_URL}">Terms of Service</a> and the <a href="${DPA_URL}">Data Processing Agreement</a> (version ${DPA_VERSION}).</p>
${me.role === 'owner' ? `<form method="post" action="/app/dpa"><button class="btn btn-primary" type="submit">Accept for ${esc(biz.name)}</button></form>` : ''}</section>`;
}

// Live preview for the Book button settings: mirrors the form into the sample button as it changes.
const BUTTON_JS = `<script>(function(){var f=document.querySelector('[data-button-form]');if(!f)return;var b=f.querySelector('.fab-demo');
function on(hex){var n=parseInt(hex.slice(1),16),c=[n>>16&255,n>>8&255,n&255].map(function(v){v/=255;return v<=.03928?v/12.92:Math.pow((v+.055)/1.055,2.4)});return .2126*c[0]+.7152*c[1]+.0722*c[2]>.32?'#17161a':'#fbf8f2'}
function sync(){var col=f.own_color.checked?f.color.value:f.dataset.accent;b.dataset.shape=f.shape.value;b.dataset.size=f.size.value;b.dataset.side=f.side.value;b.style.setProperty('--fab',col);b.style.setProperty('--on-fab',on(col));b.querySelector('[data-label]').textContent=f.label.value||'Book';b.querySelector('.mark').toggleAttribute('hidden',!f.icon.checked);f.color.disabled=!f.own_color.checked}
f.addEventListener('input',sync);f.addEventListener('change',sync);sync()})()</script>`;

function setupPage(biz, base, me, flash) {
  const meetNow = biz.video ? 'video' : biz.call_mode !== 'off' ? biz.call_mode : 'in_person';
  const opt = (v, cur, label) => `<option value="${esc(v)}"${v === cur ? ' selected' : ''}>${esc(label)}</option>`;
  const svc = biz.services.map((s) => `<form method="post" action="/app/setup/service" class="form-grid" style="padding:12px 0;border-bottom:1px solid var(--line)"><input type="hidden" name="id" value="${esc(s.id)}">
<label class="field">Name<input name="name" value="${esc(s.name)}" required></label><label class="field">Minutes<input type="number" name="minutes" value="${s.minutes}" min="5" max="720"></label><label class="field">Price<input type="number" name="price" value="${(s.price_cents / 100).toFixed(2)}" step="0.01" min="0"></label>
<label class="field">Buffer before<input type="number" name="buffer_before" value="${s.buffer_before}" min="0"></label><label class="field">Buffer after<input type="number" name="buffer_after" value="${s.buffer_after}" min="0"></label>
<div class="actions"><button class="btn btn-quiet btn-sm" type="submit">Save</button><button class="btn btn-quiet btn-sm" type="submit" formaction="/app/setup/service/${esc(s.id)}/remove">Remove</button></div></form>`).join('');
  const hours = [1, 2, 3, 4, 5, 6, 0].map((d) => { const h = biz.hours[d]; return `<div class="form-grid" style="grid-template-columns:140px repeat(2,minmax(0,160px))"><label class="consent"><input type="checkbox" class="check" name="on${d}"${h ? ' checked' : ''}>${DAYS[d]}</label><input type="time" name="open${d}" value="${toHm(h ? h[0] : 540)}" aria-label="${DAYS[d]} opens"><input type="time" name="close${d}" value="${toHm(h ? h[1] : 1020)}" aria-label="${DAYS[d]} closes"></div>`; }).join('');
  const team = biz.staff.map((s) => `<div class="member">
<div class="member-head"><span class="member-name">${s.photo_v ? `<img class="avatar" src="/p/${esc(s.id)}?v=${s.photo_v}" alt="">` : ''}${esc(s.name)} <span class="small muted">${esc(s.email)}${s.role === 'owner' ? ', owner' : ''}</span></span><span class="actions">${s.google_token ? syncChip(s, s.id === me.id) : s.id === me.id ? '<a class="chip chip-warn" href="/app/google">Connect your Google Calendar</a>' : '<span class="chip">Google not connected yet</span>'}${s.id !== me.id ? `<form method="post" action="/app/setup/staff/${esc(s.id)}/remove" class="inline"><button class="btn btn-quiet btn-sm" type="submit">Remove</button></form>` : ''}</span></div>
<div class="member-ctl"><form method="post" action="/app/setup/staff/${esc(s.id)}/avail" class="ctl"><label for="av-${esc(s.id)}">Can be booked</label><span class="ctl-row">${availSelect(s, biz)}<button class="btn btn-quiet btn-sm" type="submit">Save</button></span></form>
<form method="post" action="/app/setup/staff/${esc(s.id)}/phone" class="ctl"><label for="ph-${esc(s.id)}">Mobile, for calls and texts</label><span class="ctl-row"><input id="ph-${esc(s.id)}" name="phone" type="tel" value="${esc(s.phone || '')}" placeholder="+1 801 555 0100"><button class="btn btn-quiet btn-sm" type="submit">Save</button></span></form>
<form method="post" action="/app/setup/staff/${esc(s.id)}/photo" class="ctl" data-photo><span class="ctl-label">Photo on the booking page</span><span class="ctl-row"><input type="hidden" name="photo"><label class="btn btn-quiet btn-sm">${s.photo_v ? 'Change photo' : 'Add photo'}<input type="file" accept="image/*" hidden></label>${s.photo_v ? '<button class="btn btn-quiet btn-sm" type="submit">Remove photo</button>' : ''}</span></form></div></div>`).join('');
  const snippet = `<a href="${base}/b/${biz.slug}" data-orrery>Book with ${biz.name}</a>\n<script src="${base}/embed.js" defer></script>`;
  const button = `<a href="${base}/b/${biz.slug}" data-orrery="button">Book</a>\n<script src="${base}/embed.js" defer></script>`;
  const bs = buttonSettings(biz.button), sel = (v, cur, label) => `<option value="${v}"${v === cur ? ' selected' : ''}>${label}</option>`;
  // Photos are squared and shrunk in the browser to a 256px WebP before upload, so nothing large reaches the server.
  const photoJs = `<script>document.querySelectorAll('[data-photo] input[type=file]').forEach(function(i){i.addEventListener('change',function(){var f=i.files[0];if(!f)return;var img=new Image();img.onload=function(){var c=document.createElement('canvas'),s=Math.min(img.width,img.height);c.width=c.height=256;c.getContext('2d').drawImage(img,(img.width-s)/2,(img.height-s)/2,s,s,0,0,256,256);var form=i.closest('form');form.photo.value=c.toDataURL('image/webp',0.82);form.submit();};img.src=URL.createObjectURL(f);});});</script>`;
  return page('Setup', 'Setup', `${dpaBanner(biz, me)}${checklist(biz)}<h1 class="display" style="font-size:40px">Setup</h1>
<form method="post" action="/app/setup/business" class="panel"><h2>Business and money rules</h2>
<div class="form-grid"><label class="field">Business name<input name="name" value="${esc(biz.name)}" required></label><label class="field">Web address<input name="slug" value="${esc(biz.slug)}" pattern="[a-z0-9\\-]{3,40}" aria-describedby="slug-note"><span id="slug-note" class="small muted" style="font-weight:400">Changing it breaks links and embeds already on your site.</span></label>
<label class="field">Trade<select name="trade">${Object.entries(TRADES).map(([k, t]) => opt(k, biz.trade, t.label)).join('')}</select></label><label class="field">Time zone<select name="tz">${ZONES.map((z) => opt(z, biz.tz, z.replace('_', ' '))).join('')}</select></label></div>
<label class="field">About, shown on your booking page<textarea name="about" maxlength="600">${esc(biz.about)}</textarea></label>
<div class="form-grid"><label class="field">Due when they book (%)<input type="number" name="pct" value="${biz.pct}" min="0" max="100"></label>
<label class="field">If they cancel in time, that payment is<select name="refund_rule">${opt('keep', biz.refund_rule, 'Non-refundable')}${opt('refund', biz.refund_rule, 'Refunded')}${opt('credit', biz.refund_rule, 'Credit for another visit')}</select></label>
<label class="field">In time means at least (hours)<input type="number" name="cutoff_hours" value="${biz.cutoff_hours}" min="0" max="720"></label></div>
<label class="consent"><input type="checkbox" class="check" name="noshow_full"${biz.noshow_full ? ' checked' : ''}>Charge the balance when someone doesn't show up</label>
<label class="field">Sessions happen<select name="meet">${opt('in_person', meetNow, 'In person')}${opt('video', meetNow, 'On Google Meet (link in every booking)')}${opt('bridge', meetNow, 'By phone: Orrery rings you, then connects the client')}${opt('own', meetNow, 'By phone: you call from your own phone system')}</select></label>
<p class="small muted" style="margin:0">Phone and video sessions are for consulting, coaching and similar work. Orrery isn't built for HIPAA-covered therapy or other health care.</p>
<div class="form-grid"><label class="field">Earliest booking (minutes ahead)<input type="number" name="lead_minutes" value="${biz.lead_minutes}" min="0"></label><label class="field">Book up to (days ahead)<input type="number" name="window_days" value="${biz.window_days}" min="1" max="365"></label>
<label class="field">Start times every<select name="step_minutes">${[5, 10, 15, 20, 30, 60].map((n) => opt(String(n), String(biz.step_minutes), `${n} minutes`)).join('')}</select></label>
<label class="field">Page theme<select name="theme">${opt('bone', biz.theme, 'Light')}${opt('night', biz.theme, 'Dark')}</select></label><label class="field">Accent colour<input type="color" name="accent" value="${esc(biz.accent)}"></label></div>
<p class="small muted" style="margin:0">Clients read: ${esc(ruleText(biz))} Changing the trade applies its money defaults.</p>
<button class="btn btn-primary" type="submit">Save</button></form>
<section class="panel"><h2>Services</h2>${svc || '<p class="muted" style="margin:0">No services yet. Add your first below.</p>'}
<form method="post" action="/app/setup/service" class="form-grid"><label class="field">New service<input name="name" required placeholder="Cut and colour"></label><label class="field">Minutes<input type="number" name="minutes" value="60" min="5" max="720"></label><label class="field">Price<input type="number" name="price" value="0.00" step="0.01" min="0"></label><label class="field">Buffer after<input type="number" name="buffer_after" value="0" min="0"></label><button class="btn btn-primary" type="submit">Add service</button></form></section>
<form method="post" action="/app/setup/hours" class="panel"><h2>Hours</h2>${hours}<button class="btn btn-primary" type="submit">Save hours</button></form>
<section class="panel" id="team"><h2>Team</h2><p class="small muted" style="margin:0;max-width:70ch">Google Calendar sync runs both ways. Bookings appear in each person's calendar with the client's details; moving one there moves it for the client. For when each person can be booked, choose: <strong>Business hours</strong>, with anything busy in Google (a dentist visit, a school run) blocking that time, or <strong>Open time from Google</strong>, where Orrery gives them a calendar called "${esc(biz.name)}: open for bookings" and only the timed events on it can be booked (all-day events don't count). Busy time on their main calendar blocks either way.</p><div class="rows">${team}</div><form method="post" action="/app/setup/staff" class="form-grid"><label class="field">Name<input name="name" required></label><label class="field">Email<input type="email" name="email" required></label><button class="btn btn-quiet" type="submit">Add to team</button></form></section>
<section class="panel"><h2>Connections</h2><div class="actions">${biz.stripe_ready ? '<span class="chip chip-good">Stripe connected</span>' : '<a class="btn btn-primary" href="/app/stripe">Connect Stripe</a>'}${me.google_token ? syncChip(me) : '<a class="btn btn-quiet" href="/app/google">Connect your Google Calendar</a>'}</div>
<p class="small muted" style="margin:0">Card payments go to your own Stripe account. AROK.AI keeps 1% of what is collected; Stripe's fees are separate.</p>
${biz.twilio_sid ? `<div class="actions"><span class="chip chip-good">Twilio connected: ${esc(pretty(biz.twilio_from))}</span><form method="post" action="/app/twilio/remove" class="inline"><button class="btn btn-quiet btn-sm" type="submit">Disconnect Twilio</button></form></div>`
  : `<form method="post" action="/app/twilio" class="form-grid"><label class="field">Twilio Account SID<input name="sid" required pattern="AC[0-9a-fA-F]{32}" autocomplete="off"></label><label class="field">Auth Token<input name="token" type="password" required autocomplete="off"></label><label class="field">Twilio number<input name="from" type="tel" required placeholder="+1 801 555 0100"></label><button class="btn btn-quiet" type="submit">Connect Twilio</button></form>`}
<p class="small muted" style="margin:0">Twilio sends text reminders and places phone sessions from your own account and number; you pay Twilio directly. Use a number just for Orrery: clients who call it back are connected during their session. US texting needs your brand registered with Twilio (A2P 10DLC) first.</p>
<div id="email" style="display:grid;gap:12px;border-top:1px solid var(--line);padding-top:16px"><h3 style="margin:0;font-size:15px">Email</h3>
${biz.mail_url ? `<div class="actions"><span class="chip chip-good">${biz.mail_url.startsWith('smtp://') ? `From your mailbox: ${esc(biz.mail_from || '')} through ${esc(new URL(biz.mail_url).hostname)}` : `From your site: ${esc(new URL(biz.mail_url).host)}${biz.mail_from ? `, ${esc(biz.mail_from)}` : ''}`}</span><form method="post" action="/app/mail/remove" class="inline" onsubmit="return confirm('Disconnect? Your booking page goes offline and no booking emails are sent until you connect email again.')"><button class="btn btn-quiet btn-sm" type="submit">Disconnect</button></form></div>`
  : `<p class="small muted" style="margin:0">Booking emails go to your clients and team from your own address, so your booking page goes live once email is connected. Choose one.</p>
<h4 style="margin:0;font-size:14px">On WordPress</h4><p class="small muted" style="margin:0">Install the <a href="https://arok.ai/orrery/orrery-wordpress.zip">Orrery plugin</a>. It sends through your site's existing mail and adds your booking page and Book button. Enter your site and the secret shown under Settings, Orrery.</p>
<form method="post" action="/app/mail" class="form-grid"><label class="field">WordPress site<input name="site" type="text" inputmode="url" required placeholder="https://yoursite.com"></label><label class="field">Shared secret<input name="secret" type="password" required autocomplete="off"></label><button class="btn btn-quiet" type="submit">Connect</button></form>
<h4 style="margin:0;font-size:14px">Any other website</h4><p class="small muted" style="margin:0">Use your mailbox login from your email host (the outgoing or SMTP settings). Orrery sends a test to you first and saves nothing unless it arrives. The password is stored encrypted.</p>
<form method="post" action="/app/mail/smtp" class="form-grid"><label class="field">Mail server<input name="host" required placeholder="mail.yoursite.com" autocomplete="off"></label><label class="field">Port<select name="port"><option value="465">465 (SSL)</option><option value="587">587 (STARTTLS)</option><option value="2525">2525 (STARTTLS)</option></select></label><label class="field">Username<input name="user" required autocomplete="off" placeholder="you@yoursite.com"></label><label class="field">Password<input name="pass" type="password" required autocomplete="new-password"></label><label class="field">Send as<input name="from" type="email" placeholder="Same as username"></label><button class="btn btn-quiet" type="submit">Test and connect</button></form>`}</div></section>
<section class="panel"><h2>Data and privacy</h2>
<p class="small muted" style="margin:0">Client details are deleted automatically 3 years after their last appointment, or 30 days after a booking that was never completed. ${biz.dpa_accepted_at ? `Data Processing Agreement version ${esc(biz.dpa_version)} accepted by ${esc(biz.dpa_accepted_by)}.` : ''} <a href="${DPA_URL}">Agreement</a> · <a href="${PRIVACY_URL}">Privacy policy</a></p>
<div class="actions"><a class="btn btn-quiet" href="/app/export">Download all data (JSON)</a></div>
<form method="post" action="/app/client" class="form-grid"><label class="field">A client asked for their data<input type="email" name="email" required placeholder="their email"></label><button class="btn btn-quiet" type="submit">Find client</button></form>
<form method="post" action="/app/close" class="form-grid" style="border-top:1px solid var(--line);padding-top:16px"><label class="field">Close ${esc(biz.name)}: type <strong>${esc(biz.slug)}</strong> to delete everything Orrery holds for it<input name="confirm" autocomplete="off"></label><button class="btn btn-quiet" type="submit">Close and delete</button></form>
<p class="small muted" style="margin:0">Closing disconnects calendars and deletes all bookings, clients and settings from Orrery. Download your data first. Your Stripe account and its payment records stay yours. Database backups expire within 30 days.</p></section>
<section class="panel"><h2>Put booking on your site</h2><p class="small muted" style="margin:0">Paste this where the booking form should appear. It takes on your site's font and colours, and without JavaScript it stays a link to your booking page.</p><pre class="code">${esc(snippet)}</pre>
</section>
<form method="post" action="/app/setup/button" class="panel" id="book-button" data-button-form data-accent="${esc(biz.accent)}"><h2>Book button</h2>
<p class="small muted" style="margin:0">A floating button that opens booking in a side panel, on any page of your site. Changes here show on your site straight away; there's nothing to re-paste.</p>
<div class="button-preview" aria-hidden="true"><span class="fab-demo" data-shape="${bs.shape}" data-size="${bs.size}" data-side="${bs.side}" style="--fab:${esc(bs.color || biz.accent)};--on-fab:${onAccent(bs.color || biz.accent)}"><svg class="mark" viewBox="0 0 64 64"${bs.icon ? '' : ' hidden'}><ellipse cx="32" cy="32" rx="28" ry="11" fill="none" stroke="currentColor" stroke-width="3" transform="rotate(-24 32 32)"/><circle cx="32" cy="32" r="11" fill="currentColor"/></svg><span data-label>${esc(bs.label)}</span></span></div>
<div class="form-grid"><label class="field">Label<input name="label" value="${esc(bs.label)}" maxlength="40" required></label>
<label class="field">Shape<select name="shape">${sel('pill', bs.shape, 'Pill')}${sel('rounded', bs.shape, 'Rounded')}${sel('square', bs.shape, 'Square')}</select></label>
<label class="field">Size<select name="size">${sel('regular', bs.size, 'Regular')}${sel('large', bs.size, 'Large')}</select></label>
<label class="field">Corner<select name="side">${sel('right', bs.side, 'Bottom right')}${sel('left', bs.side, 'Bottom left')}</select></label></div>
<div class="actions" style="align-items:center;gap:16px"><label class="consent"><input type="checkbox" class="check" name="own_color"${bs.color ? ' checked' : ''}>Own colour</label><input type="color" name="color" value="${esc(bs.color || biz.accent)}" aria-label="Button colour"><label class="consent"><input type="checkbox" class="check" name="icon"${bs.icon ? ' checked' : ''}>Show the Orrery mark</label></div>
<p class="small muted" style="margin:0">Without its own colour, the button uses your accent colour. The text colour is picked for contrast.</p>
<button class="btn btn-primary" type="submit">Save button</button>
<p class="small muted" style="margin:0">Add it to your site once: put <code>data-orrery="button"</code> on any link and include the script. The link opens the panel too.</p><pre class="code">${esc(button)}</pre></form>
<section class="panel"><h2>Your booking page</h2>
<p class="small" style="margin:0"><a href="/b/${esc(biz.slug)}">${esc(base)}/b/${esc(biz.slug)}</a></p></section>${photoJs}${BUTTON_JS}`, flash);
}
