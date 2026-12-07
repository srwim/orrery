// Staff app: email sign-in, Today (bookings and Needs review), Setup (trade, money rules, services, hours, staff, connections).
import { sponsorsAppPage, sponsorsAppAction } from './sponsor.js';
import { MODULES, isOn, setStatements, blocker, offRoute } from './modules.js';
import { esc, money, id, nowTs, sign, verify, seal, html, redirect, validEmail, limited } from './util.js';
import { shell, PRIVACY_URL, buttonSettings, onAccent } from './pages.js';
import { DPA_VERSION, exportBusiness, exportClient, deleteClient, deleteBlocker, closeBusiness } from './privacy.js';
import { unseal } from './util.js';
import { loadBusiness, cancel, noShow, retryBalance, markPaidInPerson, ruleText, details, pretty, missing, unbookable, openCalendar, MODE_SQL, claimHold, releaseDamageHold, closeTime, extras, eligible } from './bookings.js';
import { ring } from './calls.js';
import * as twilio from './twilio.js';
import { PRESETS, TRADES } from './presets.js';
import { serviceOpts, SKU, parseFields, formatFields, parseFees, formatFees, parseTiers, formatTiers, parseStarts, formatStarts, parsePeak, formatPeak, parseSessions, formatSessions, parseZones, formatZones, parseHours, formatHours, parseTime } from './opts.js';
import { fmtWhen, fmtTime, fmtDay, local, zonedTs, addDays } from './time.js';
import * as stripe from './stripe.js';
import * as google from './google.js';
import { send, hello as mailHello, smtpConfig } from './mail.js';
import { smtpSend } from './smtp.js';
import { loadOrder, advance, cancelOrder, addFile, removeFile, fileResponse, orderFiles, STEP_TEXT, FILE_TYPES, flow, isForm, isDigital, newFeedKey, feedKeyHash, CODE } from './orders.js';
import { newCatalogKey } from './catalog.js';
import { guide, guideBanner } from './wizard.js';
import { handleEditor } from './editor.js';
import { APP_ICONS } from './icon.js';
import { COMMIT } from './version.js';
import { loadPlans, planPerks, perksText, addMember, endMember, welcome, endsText, visitsLeft, intervalText } from './members.js';

const COOKIE = 'orrery_s';
const DPA_URL = 'https://arok.ai/orrery/dpa.html';
const TERMS_URL = 'https://arok.ai/orrery/terms.html';
export const ZONES = ['America/New_York', 'America/Chicago', 'America/Denver', 'America/Phoenix', 'America/Los_Angeles', 'America/Anchorage', 'Pacific/Honolulu', 'Europe/London', 'Europe/Berlin', 'Australia/Sydney'];
const DAYS = ['Sunday', 'Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday'];
const toMin = (t) => { const m = /^(\d{1,2}):(\d{2})$/.exec(t || ''); return m ? Math.min(1440, +m[1] * 60 + +m[2]) : null; };
const ago = (ts) => { const m = Math.round((nowTs() - (ts || 0)) / 60); return !ts ? 'not yet' : m < 2 ? 'just now' : m < 120 ? `${m} minutes ago` : `${Math.round(m / 60)} hours ago`; };
/** Last sync, in green while it's current; a stale one says so and offers the fix to the person it belongs to. */
export const syncChip = (s, mine = true) => {
  const stale = nowTs() - (s.google_synced_at || 0) > 30 * 60;
  return stale ? `<span class="chip chip-warn">Google last synced ${ago(s.google_synced_at)}</span>${mine ? '<a class="btn btn-quiet btn-sm" href="/app/google">Reconnect Google Calendar</a>' : ''}`
    : `<span class="chip chip-good">Google synced ${ago(s.google_synced_at)}</span>${mine ? '<a class="btn btn-quiet btn-sm" href="/app/google">Reconnect</a>' : ''}`;
};
export const availSelect = (s) => `<select id="av-${esc(s.id)}" name="avail"><option value="hours"${s.avail !== 'calendar' ? ' selected' : ''}>Business hours</option><option value="calendar"${s.avail === 'calendar' ? ' selected' : ''}>Open time from Google</option></select>`;
const toHm = (m) => `${String(Math.floor(m / 60)).padStart(2, '0')}:${String(m % 60).padStart(2, '0')}`;
export const hoursGrid = (biz) => [1, 2, 3, 4, 5, 6, 0].map((d) => { const h = biz.hours[d]; return `<div class="form-grid hours-row"><label class="consent"><input type="checkbox" class="check" name="on${d}"${h ? ' checked' : ''}>${DAYS[d]}</label><input type="time" name="open${d}" value="${toHm(h ? h[0] : 540)}" aria-label="${DAYS[d]} opens"><input type="time" name="close${d}" value="${toHm(h ? h[1] : 1020)}" aria-label="${DAYS[d]} closes"></div>`; }).join('');
/** Weekly hours from the grid's fields; days left unticked are closed. */
export async function saveHours(env, biz, form) {
  const stmts = [env.DB.prepare('DELETE FROM hours WHERE business_id = ?').bind(biz.id)];
  for (let d = 0; d < 7; d++) {
    const o = toMin(form[`open${d}`]), c = toMin(form[`close${d}`]);
    if (form[`on${d}`] && o !== null && c !== null && c > o) stmts.push(env.DB.prepare('INSERT INTO hours (business_id, weekday, opens, closes) VALUES (?, ?, ?, ?)').bind(biz.id, d, o, c));
  }
  await env.DB.batch(stmts);
}
const int = (v, lo, hi, d) => { const n = parseInt(v, 10); return Number.isFinite(n) ? Math.min(hi, Math.max(lo, n)) : d; };

// Light or dark, remembered on this device (the app is dark until someone chooses).
const THEME_TOGGLE = `<script>(function(){var r=document.documentElement,b=document.querySelector('[data-theme-toggle]');if(!b)return;b.addEventListener('click',function(){r.dataset.theme=r.dataset.theme==='bone'?'night':'bone';try{localStorage.setItem('orrery-app-theme',r.dataset.theme)}catch(e){}})})()</script>`;
export function page(title, current, body, flash = '', biz = null) {
  // The side panel lists only the modules this page uses (src/modules.js); without a page, the usual ones.
  const mods = MODULES.filter((m) => m.nav && (biz ? isOn(biz, m.k) : m.k !== 'sponsorships')).map((m) => m.nav);
  const nav = [['Today', '/app'], ...mods, ['Page', '/app/page'], ['Setup', '/app/setup']].map(([t, h]) => `<a href="${h}"${t === current ? ' aria-current="page"' : ''}>${t}</a>`).join('');
  return shell({
    title: `Orrery: ${title}`, theme: 'night',
    body: `<div class="app"><nav class="app-nav" aria-label="Staff"><span class="brand" style="padding:0 8px 16px"><svg width="28" height="28" viewBox="0 0 64 64" aria-hidden="true"><ellipse cx="32" cy="32" rx="28" ry="11" fill="none" stroke="var(--accent)" stroke-width="2" transform="rotate(-24 32 32)"/><circle cx="32" cy="32" r="12" fill="var(--sun)"/><circle cx="55.4" cy="22.5" r="4" fill="var(--accent)"/></svg><span class="brand-name">Orrery</span></span>${nav}${biz?.pages || ''}<div class="app-nav-foot"><form method="post" action="/app/logout"><button class="btn btn-quiet btn-sm" type="submit">Sign out</button></form><button type="button" class="btn btn-quiet btn-sm btn-icon" data-theme-toggle aria-label="Switch light or dark" title="Switch light or dark"><svg class="icon" viewBox="0 0 24 24" aria-hidden="true"><path d="M12 3a6 6 0 0 0 9 9 9 9 0 1 1-9-9z"/></svg></button></div></nav>
<main class="app-main">${flash ? `<p class="notice" role="status">${esc(flash)}</p>` : ''}${body}</main></div>${THEME_TOGGLE}`,
    // The saved choice applies before the page paints, so there's no flash of the other theme.
    head: `<meta name="robots" content="noindex">${APP_ICONS}<script>try{var t=localStorage.getItem('orrery-app-theme');if(t==='bone'||t==='night')document.documentElement.dataset.theme=t}catch(e){}</script>`
  });
}

/** One person running several booking pages: only for the emails in MULTI_PAGE_EMAILS (wrangler.toml). */
export const multiPage = (env, email) => !!email && String(env.MULTI_PAGE_EMAILS || '').toLowerCase().split(',').map((x) => x.trim()).includes(String(email).toLowerCase());
const sessionCookie = async (env, staffId) => `${COOKIE}=${await sign(env.SIGNING_KEY, { staff: staffId }, 30 * 86400)}; Path=/; HttpOnly; Secure; SameSite=Lax; Max-Age=${30 * 86400}`;
/** The pages this person runs, for the header: the current one marked, the others a button that switches to them. */
function pagesNav(rows, current, owner) {
  const items = rows.length > 1 ? rows.map((r) => {
    const label = `<span>${esc(r.name)}</span><span class="small muted">/b/${esc(r.slug)}${r.demo ? ' · demo' : ''}</span>`;
    return r.id === current ? `<span class="app-page" aria-current="page">${label}</span>`
      : `<form method="post" action="/app/switch/${esc(r.id)}"><button class="app-page" type="submit">${label}</button></form>`;
  }).join('') : '';
  return items || owner ? `<div class="app-pages" aria-label="Your booking pages">${items}${owner ? '<a href="/app/pages/new">New page</a>' : ''}</div>` : '';
}

async function session(req, env) {
  const c = (req.headers.get('cookie') || '').split(/;\s*/).find((x) => x.startsWith(`${COOKIE}=`));
  const p = c && await verify(env.SIGNING_KEY, c.slice(COOKIE.length + 1));
  if (!p) return null;
  const me = await env.DB.prepare('SELECT * FROM staff WHERE id = ? AND active = 1').bind(p.staff).first();
  if (!me) return null;
  return { me, biz: await loadBusiness(env.DB, 'id', me.business_id) };
}

// Where to land after signing in: only a path inside the app, never another site.
const nextPath = (v) => { const n = String(v || ''); return /^\/app(\/[\w\-/]*)?(\?[\w\-=&%.]*)?$/.test(n) && !n.startsWith('/app/auth') && !n.startsWith('/app/log') ? n : ''; };

function loginPage(msg = '', next = '') {
  return shell({
    title: 'Orrery: sign in', theme: 'night', head: '<meta name="robots" content="noindex">' + APP_ICONS,
    body: `<main class="wrap" style="max-width:520px;padding-block:72px;display:grid;gap:20px"><h1 class="display" style="font-size:48px">Orrery</h1>
${msg ? `<p class="notice" role="status">${esc(msg)}</p>` : ''}
<form method="post" action="/app/login" class="panel"><h2>Sign in or start</h2>${nextPath(next) ? `<input type="hidden" name="next" value="${esc(nextPath(next))}">` : ''}
<p class="small muted" style="margin:0">There's no password: we email you a link that signs you in.</p>
<label class="field" for="email">Your email<input id="email" name="email" type="email" required autocomplete="email"></label>
<label class="field" for="business">Business name <span class="small muted" style="font-weight:400">(only to start a new business)</span><input id="business" name="business" type="text" maxlength="80"></label>
<label class="consent"><input type="checkbox" class="check" name="dpa"><span>New business: I accept the <a href="${TERMS_URL}">Terms of Service</a> and the <a href="${DPA_URL}">Data Processing Agreement</a> on its behalf, and I've read the <a href="${PRIVACY_URL}">privacy policy</a>.</span></label>
<button class="btn btn-primary" type="submit">Email me a sign-in link</button></form></main>`
  });
}

function newPagePage(biz, flash) {
  return page('New page', '', `<h1 class="display" style="font-size:40px">New booking page</h1>
<form method="post" action="/app/pages/new" class="panel" style="max-width:640px">
<p class="small muted" style="margin:0">A separate booking page with its own services, hours, team and bookings. You own it and can switch to it from the menu.</p>
<label class="field">Name<input name="name" required maxlength="80"></label>
<label class="field">Web address <span class="prefix-input"><span class="prefix">/b/</span><input name="slug" maxlength="40" placeholder="from the name"></span></label>
<fieldset style="display:grid;gap:8px;margin:0;padding:0;border:0"><legend class="small" style="font-weight:600;margin-bottom:8px">Kind</legend><label class="consent"><input type="radio" name="kind" value="live" checked><span>Live: takes real bookings and payments</span></label><label class="consent"><input type="radio" name="kind" value="demo"><span>Demo: shows real times and prices, but saves, charges and emails nothing</span></label></fieldset>
<label class="consent"><input type="checkbox" class="check" name="copy"><span>Copy connections from ${esc(biz.name)}: Stripe, email, Twilio, time zone, currency, country and brand colours</span></label>
<label class="consent"><input type="checkbox" class="check" name="dpa"><span>I accept the <a href="${TERMS_URL}">Terms of Service</a> and the <a href="${DPA_URL}">Data Processing Agreement</a> for this page.</span></label>
<button class="btn btn-primary" type="submit">Create the page</button></form>`, flash, biz);
}

// Web addresses the live demos on arok.ai/orrery use; never given to a business.
const RESERVED = new Set(['studio-sol', 'northside', 'marigold', 'pinecone', 'tamarack', 'ridgeline', 'field-yoga', 'saltbox', 'juniper', 'willow', 'kestrel', 'app', 'admin', 'orrery']);
const slugify = (s) => s.toLowerCase().normalize('NFKD').replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '').slice(0, 40) || 'business';

export async function handleApp(req, env, url, base) {
  const p = url.pathname, method = req.method;
  if (method === 'POST' && req.headers.get('origin') !== new URL(base).origin) return html('Cross-site request refused.', 403);
  let form = {};
  if (method === 'POST') try { form = (req.headers.get('content-type') || '').includes('application/json') ? await req.json() || {} : Object.fromEntries(await req.formData()); } catch { form = {}; } // a bodiless button post is fine; the page editor sends JSON

  if (p === '/app/login' && method === 'GET') return html(loginPage('', url.searchParams.get('next')));
  if (p === '/app/login' && method === 'POST') {
    if (await limited(env.MAIL_LIMIT, req, 'login')) return html(loginPage('Too many requests from here. Wait a minute and try again.'), 429);
    const email = String(form.email || '').trim().toLowerCase(), next = nextPath(form.next);
    if (!validEmail(email)) return html(loginPage('Enter a valid email address.', next), 400);
    const staffRow = await env.DB.prepare(`SELECT id FROM staff WHERE email = ? AND active = 1 ORDER BY ${multiPage(env, email) ? 'COALESCE(login_at, 0) DESC, ' : ''}role DESC LIMIT 1`).bind(email).first();
    const name = String(form.business || '').trim().slice(0, 80);
    if (!staffRow && name && !form.dpa) return html(loginPage('To start a new business, accept the Terms of Service and the Data Processing Agreement.', next), 400);
    // Links are single-use and last 20 minutes. A new business is only created once its owner's email is proven.
    if (staffRow) {
      const t = await sign(env.SIGNING_KEY, { login: staffRow.id, iat: Date.now(), ...(next ? { next } : {}) }, 20 * 60);
      await send(env, { to: email, subject: 'Your Orrery sign-in link', text: `Sign in to Orrery (link works once, for 20 minutes):\n${base}/app/auth?t=${encodeURIComponent(t)}\n\nIf you didn't ask for this, ignore it.` });
    } else if (name) {
      const t = await sign(env.SIGNING_KEY, { start: { email, name }, iat: Date.now(), ...(next ? { next } : {}) }, 20 * 60);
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
      if (RESERVED.has(slug) || await env.DB.prepare('SELECT 1 FROM businesses WHERE slug = ?').bind(slug).first()) slug = `${slug}-${id('x').slice(-4)}`;
      const bizId = id('biz'), d = TRADES.custom, now = nowTs();
      staffId = id('st');
      await env.DB.batch([
        env.DB.prepare('INSERT INTO businesses (id, slug, name, pct, refund_rule, cutoff_hours, dpa_version, dpa_accepted_at, dpa_accepted_by, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)').bind(bizId, slug, t.start.name, d.pct, d.refund_rule, d.cutoff_hours, DPA_VERSION, now, t.start.email, now),
        env.DB.prepare("INSERT INTO staff (id, business_id, name, email, role, login_at) VALUES (?, ?, ?, ?, 'owner', ?)").bind(staffId, bizId, t.start.email.split('@')[0], t.start.email, Date.now()),
        ...[1, 2, 3, 4, 5].map((wd) => env.DB.prepare('INSERT INTO hours (business_id, weekday, opens, closes) VALUES (?, ?, 540, 1020)').bind(bizId, wd))
      ]);
    } else {
      const used = await env.DB.prepare('UPDATE staff SET login_at = ? WHERE id = ? AND active = 1 AND COALESCE(login_at, 0) < ?').bind(Date.now(), t.login, t.iat).run();
      if (!used.meta.changes) return html(loginPage('That link was already used or has been replaced. Ask for a new one.'), 400);
    }
    return redirect(nextPath(t.next) || (t.start ? '/app/start' : '/app'), { 'set-cookie': await sessionCookie(env, staffId) });
  }
  if (p === '/app/logout') return redirect('/app/login', { 'set-cookie': `${COOKIE}=; Path=/; HttpOnly; Secure; SameSite=Lax; Max-Age=0` });

  const s = await session(req, env);
  if (!s) return redirect(method === 'GET' && p !== '/app' ? `/app/login?next=${encodeURIComponent(p + url.search)}` : '/app/login');
  const { me, biz } = s, owner = me.role === 'owner';
  const offMod = offRoute(biz, url.pathname);
  if (offMod) return redirect(`/app/setup?flash=${encodeURIComponent(`${offMod.name} is off for ${biz.name}. ${owner ? 'Turn it on in Modules, below.' : 'The owner can turn it on in Setup.'}`)}#modules`);
  // The setup guide posts to the same handlers with next=/app/start/<step>; the flash goes before any #anchor so it shows.
  const back = (to, flash) => { const [path, hash] = (nextPath(form.next) || to).split('#'); return redirect(`${path}${flash ? `${path.includes('?') ? '&' : '?'}flash=${encodeURIComponent(flash)}` : ''}${hash ? `#${hash}` : ''}`); };
  const flash = url.searchParams.get('flash') || '';
  const many = multiPage(env, me.email);
  if (many) {
    const rows = (await env.DB.prepare('SELECT b.id, b.name, b.slug, b.demo FROM staff s JOIN businesses b ON b.id = s.business_id WHERE s.email = ? AND s.active = 1 ORDER BY b.name').bind(me.email).all()).results;
    biz.pages = pagesNav(rows, biz.id, owner);
  }
  // Switching pages re-issues the session for this person's row in the other business. login_at is left alone, so
  // a sign-in link already on its way keeps working.
  if (p === '/app/page' || p.startsWith('/app/page/')) { const r = await handleEditor(env, req, biz, me, base, p, method, form, url); if (r) return r; }
  let m = /^\/app\/switch\/([\w-]+)$/.exec(p);
  if (m) {
    const to = many && method === 'POST' && await env.DB.prepare("SELECT id FROM staff WHERE business_id = ? AND email = ? AND active = 1 AND kind = 'person'").bind(m[1], me.email).first();
    if (!to) return html('Not found', 404);
    return redirect('/app', { 'set-cookie': await sessionCookie(env, to.id) });
  }
  if (p === '/app/pages/new') {
    if (!many || !owner) return html('Not found', 404);
    if (method !== 'POST') return html(newPagePage(biz, flash), 200);
    const name = String(form.name || '').trim().slice(0, 80), typed = slugify(String(form.slug || '').trim());
    if (!name) return back('/app/pages/new', 'Give the page a name.');
    if (!form.dpa) return back('/app/pages/new', 'Accept the Terms of Service and the Data Processing Agreement for the new page.');
    // The same web address rules as sign-up; an address typed here that's taken is refused rather than changed.
    const taken = async (s) => RESERVED.has(s) || !!await env.DB.prepare('SELECT 1 FROM businesses WHERE slug = ?').bind(s).first();
    let slug = String(form.slug || '').trim() ? typed : slugify(name);
    if (await taken(slug)) {
      if (String(form.slug || '').trim()) return back('/app/pages/new', `${slug} is taken. Choose another web address.`);
      slug = `${slug}-${id('x').slice(-4)}`;
    }
    const COPY = ['stripe_account', 'stripe_ready', 'mail_url', 'mail_secret', 'mail_from', 'twilio_sid', 'twilio_token', 'twilio_from', 'tz', 'theme', 'accent', 'heading', 'currency', 'country'];
    const copied = form.copy ? await env.DB.prepare(`SELECT ${COPY.join(', ')} FROM businesses WHERE id = ?`).bind(biz.id).first() : {};
    const bizId = id('biz'), staffId = id('st'), d = TRADES.custom, now = nowTs();
    const cols = { id: bizId, slug, name, pct: d.pct, refund_rule: d.refund_rule, cutoff_hours: d.cutoff_hours, demo: form.kind === 'demo' ? 1 : 0, dpa_version: DPA_VERSION, dpa_accepted_at: now, dpa_accepted_by: me.email, created_at: now, ...copied };
    await env.DB.batch([ // mirrors sign-up: the business, its owner, weekday hours
      env.DB.prepare(`INSERT INTO businesses (${Object.keys(cols).join(', ')}) VALUES (${Object.keys(cols).map(() => '?').join(', ')})`).bind(...Object.values(cols)),
      env.DB.prepare("INSERT INTO staff (id, business_id, name, email, role, login_at) VALUES (?, ?, ?, ?, 'owner', ?)").bind(staffId, bizId, me.name, me.email, Date.now()),
      ...[1, 2, 3, 4, 5].map((wd) => env.DB.prepare('INSERT INTO hours (business_id, weekday, opens, closes) VALUES (?, ?, 540, 1020)').bind(bizId, wd))
    ]);
    return redirect('/app/start', { 'set-cookie': await sessionCookie(env, staffId) });
  }
  const g = await guide({ env, biz, me, base, p, method, form, flash, back });
  if (g) return g;
  const mine = async (bookingId) => env.DB.prepare('SELECT id FROM bookings WHERE id = ? AND business_id = ?').bind(bookingId, biz.id).first();

  // Booking actions from Today.
  m = /^\/app\/booking\/([\w-]+)\/(claim|release)$/.exec(p);
  if (m && method === 'POST') { // damage holds
    if (!await mine(m[1])) return html('Not found', 404);
    const r = m[2] === 'claim' ? await claimHold(env, m[1], Math.round(parseFloat(form.amount || '0') * 100)) : await releaseDamageHold(env, m[1]);
    if (r.ok) await env.DB.prepare("UPDATE reviews SET resolved_at = ? WHERE booking_id = ? AND kind = 'hold_failed' AND resolved_at IS NULL").bind(nowTs(), m[1]).run();
    return back('/app', r.error || r.message);
  }
  m = /^\/app\/booking\/([\w-]+)\/(cancel|keep|noshow|retry|paid|call)$/.exec(p);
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
    const n = nextPath(url.searchParams.get('next')), state = await sign(env.SIGNING_KEY, { g: me.id, ...(n ? { n } : {}) }, 15 * 60);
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
  // Orders: every staff member can move them along, add result files and cancel (the client is refunded in full).
  if (p.startsWith('/app/sponsors')) { // sponsorships (src/sponsor.js): the owner reviews copy before it runs
    if (!owner) return back('/app', 'Only the owner can review sponsors.');
    if (method === 'POST') return redirect(`/app/sponsors?flash=${encodeURIComponent(await sponsorsAppAction(env, biz, base, p, form))}`);
    return html(page('Sponsors', 'Sponsors', await sponsorsAppPage(env, biz, base), url.searchParams.get('flash') || '', biz)); // acts on the page switched to, with its side panel
  }
  if (p === '/app/orders' && method === 'GET') return html(await ordersPage(env, biz, flash, url.searchParams.get('show') || 'open'));
  m = /^\/app\/order\/([\w-]+)(\/received|\/in_progress|\/ready|\/closed|\/cancel|\/file|\/file\/[\w-]+|\/file\/[\w-]+\/remove)?$/.exec(p);
  if (m) {
    const o = await loadOrder(env, m[1]);
    if (!o || o.business_id !== biz.id) return back('/app/orders', 'That order is gone.');
    const sub = m[2] || '', to = `/app/order/${o.id}`;
    if (method === 'GET' && sub.startsWith('/file/')) return fileResponse(env, o.id, sub.slice(6));
    if (method === 'GET') return html(await orderAdminPage(env, biz, base, o, flash));
    if (sub === '/cancel') { const r = await cancelOrder(env, biz, o.id, 'staff'); return back(to, r.error || `Order ${o.number} cancelled. ${r.said || ''}`.trim()); }
    if (sub === '/file') { const r = await addFile(env, biz, o.id, form.file); return back(to, r.error || `${r.name} added. The client sees it once you mark the results ready.`); }
    if (sub.endsWith('/remove')) { const r = await removeFile(env, biz, o.id, sub.split('/')[2]); return back(to, r.error || 'File removed.'); }
    const r = await advance(env, biz, o.id, sub.slice(1), base);
    return back(form.from === 'board' ? '/app/orders' : to, r.error || `${o.number}: ${flow(JSON.parse(o.service_opts || '{}')).text[r.status].toLowerCase()}.${r.status === 'closed' ? '' : ' The client has been told.'}`);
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
${blocker ? `<p class="error" style="margin:0">${esc(blocker)}</p>` : `<form method="post" action="/app/client/${esc(c.id)}/delete" style="display:grid;gap:10px"><label class="consent"><input type="checkbox" class="check" name="sure" required>Delete ${esc(c.name)}'s name, email, phone and saved card. This can't be undone.</label><button class="btn btn-quiet" type="submit">Delete their details</button></form>`}</section>`, flash, biz));
  }
  if (p === '/app/close' && method === 'POST') {
    if (String(form.confirm || '').trim() !== biz.slug) return back('/app/setup', `Type ${biz.slug} to confirm closing.`);
    const r = await closeBusiness(env, biz, `staff:${me.id}`);
    if (r.error) return back('/app/setup', r.error);
    return redirect('/app/login', { 'set-cookie': `${COOKIE}=; Path=/; HttpOnly; Secure; SameSite=Lax; Max-Age=0` });
  }
  if (p === '/app/setup' && method === 'GET') {
    biz.closures = (await env.DB.prepare('SELECT * FROM closures WHERE business_id = ? AND to_ts > ? ORDER BY from_ts LIMIT 50').bind(biz.id, nowTs()).all()).results;
    biz.codes = (await env.DB.prepare('SELECT * FROM codes WHERE business_id = ? ORDER BY active DESC, created_at DESC LIMIT 100').bind(biz.id).all()).results;
    // The invoice template picker lists the templates on the business's Stripe account; if Stripe can't be asked, it says so.
    let templates = null;
    if (biz.stripe_ready && isOn(biz, 'invoices')) try { templates = await stripe.invoiceTemplates(env, biz.stripe_account); } catch (e) { console.log(`[stripe] invoice templates: ${e.message}`); }
    return html(setupPage(biz, base, me, flash, url.searchParams.get('site'), await loadPlans(env, biz, true), templates));
  }
  if (p === '/app/setup/business' && method === 'POST') {
    const slug = slugify(String(form.slug || biz.slug));
    if (slug !== biz.slug && (RESERVED.has(slug) || await env.DB.prepare('SELECT 1 FROM businesses WHERE slug = ?').bind(slug).first())) return back('/app/setup', 'That web address is taken.');
    const trade = TRADES[form.trade] ? form.trade : 'custom', preset = trade !== biz.trade ? TRADES[trade] : null;
    const meet = preset?.video ? 'video' : ['in_person', 'video', 'bridge', 'own'].includes(form.meet) ? form.meet : 'in_person';
    await env.DB.prepare(`UPDATE businesses SET name = ?, slug = ?, about = ?, tz = ?, trade = ?, theme = ?, accent = ?, pct = ?, refund_rule = ?, cutoff_hours = ?, noshow_full = ?, video = ?, call_mode = ?, lead_minutes = ?, window_days = ?, step_minutes = ? WHERE id = ?`).bind(
      String(form.name || biz.name).slice(0, 80), slug, 'about' in form ? String(form.about).slice(0, 600) : biz.about, ZONES.includes(form.tz) ? form.tz : biz.tz, trade,
      'theme' in form ? (form.theme === 'night' ? 'night' : 'bone') : biz.theme, /^#[0-9a-f]{6}$/i.test(form.accent) ? form.accent : biz.accent, // about, theme and accent live in the page editor now
      preset ? preset.pct : int(form.pct, 0, 100, biz.pct), preset ? preset.refund_rule : (['keep', 'refund', 'credit'].includes(form.refund_rule) ? form.refund_rule : biz.refund_rule),
      preset ? preset.cutoff_hours : int(form.cutoff_hours, 0, 720, biz.cutoff_hours), form.noshow_full ? 1 : 0, meet === 'video' ? 1 : 0, ['bridge', 'own'].includes(meet) ? meet : 'off',
      int(form.lead_minutes, 0, 20160, biz.lead_minutes), int(form.window_days, 1, 365, biz.window_days), preset && PRESETS[trade].step ? PRESETS[trade].step : [5, 10, 15, 20, 30, 60].includes(+form.step_minutes) ? +form.step_minutes : biz.step_minutes, biz.id).run();
    const warn = meet === 'bridge' && !biz.twilio_sid ? ' Connect Twilio under Connections so Orrery can place the calls.' : meet === 'video' && !me.google_token ? ' Meet links need Google Calendar connected.' : '';
    return back('/app/setup', (preset ? `Saved. ${TRADES[trade].label} defaults applied to the money rules.${PRESETS[trade].services.length ? ' Add its example services from Services when you like.' : ''}` : 'Saved.') + warn);
  }
  if (p === '/app/setup/service' && method === 'POST') {
    const order = !form.id && isOn(biz, 'orders') && parseInt(form.minutes, 10) === 0; // 0 minutes: ordered, no calendar
    const minutes = order ? 60 : int(form.minutes, 5, 720, 60), price = Math.round(parseFloat(form.price || '0') * 100);
    const vals = [String(form.name || '').slice(0, 80), minutes, Number.isFinite(price) && price >= 0 ? price : 0, int(form.buffer_before, 0, 240, 0), int(form.buffer_after, 0, 240, 0)];
    if (!vals[0]) return back('/app/setup', 'A service needs a name.');
    if (form.id) await env.DB.prepare('UPDATE services SET name = ?, minutes = ?, price_cents = ?, buffer_before = ?, buffer_after = ? WHERE id = ? AND business_id = ?').bind(...vals, form.id, biz.id).run();
    else await env.DB.prepare('INSERT INTO services (id, business_id, name, minutes, price_cents, buffer_before, buffer_after, sort, opts) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)').bind(id('svc'), biz.id, ...vals, biz.services.length, order ? JSON.stringify({ unit: 'order' }) : null).run();
    return back('/app/setup', 'Service saved.');
  }
  m = /^\/app\/setup\/service\/([\w-]+)\/remove$/.exec(p);
  if (m && method === 'POST') {
    await env.DB.prepare('UPDATE services SET active = 0 WHERE id = ? AND business_id = ?').bind(m[1], biz.id).run();
    return back('/app/setup', 'Service removed. Existing bookings keep it.');
  }
  if (p === '/app/setup/examples' && method === 'POST') {
    // The chosen trade's example services and resources, added alongside anything already there.
    const pr = PRESETS[biz.trade] || PRESETS.custom, ids = {}, stmts = [];
    for (const r of pr.resources || []) { ids[r.name] = id('st'); stmts.push(env.DB.prepare("INSERT INTO staff (id, business_id, name, kind, capacity) VALUES (?, ?, ?, 'resource', ?)").bind(ids[r.name], biz.id, r.name, r.capacity || 1)); }
    const sessions = pr.sessions ? pr.sessions(local(nowTs(), biz.tz).date) : null;
    pr.services.forEach((x, i) => stmts.push(env.DB.prepare('INSERT INTO services (id, business_id, name, minutes, price_cents, buffer_before, buffer_after, sort, opts) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)')
      .bind(id('svc'), biz.id, x.name, x.minutes, x.price, x.buffer_before || 0, x.buffer_after || 0, biz.services.length + i, JSON.stringify({ ...(x.opts || {}), ...(x.res ? { who: x.res.map((n) => ids[n]) } : {}), ...(sessions && x.opts?.unit === 'session' ? { sessions } : {}) }))));
    if (pr.geo && !biz.geo) stmts.push(env.DB.prepare('UPDATE businesses SET geo = ? WHERE id = ?').bind(JSON.stringify(pr.geo), biz.id));
    if (stmts.length) await env.DB.batch(stmts);
    return back('/app/setup#services', stmts.length ? `Added the ${pr.label.toLowerCase()} examples. Change the names, prices and options to match yours.` : 'This trade has no examples to add.');
  }
  m = /^\/app\/setup\/service\/([\w-]+)\/opts$/.exec(p);
  if (m && method === 'POST') {
    const svcRow = biz.services.find((x) => x.id === m[1]);
    if (String(form.sku || '').trim() && !SKU.test(String(form.sku).trim().toUpperCase())) return back('/app/setup#services', 'A SKU is up to 32 letters, digits and hyphens, like GOV-101.');
    if (svcRow && form.unit === 'order' && svcRow.o.unit !== 'order' && !isOn(biz, 'orders')) return back('/app/setup#services', 'Orders and forms is off. Turn it on in Modules to make an ordered service.');
    if (!svcRow) return back('/app/setup#services', 'That service is gone.');
    const plans = await loadPlans(env, biz, true);
    const money = (v) => { const n = Math.round(parseFloat(String(v || '0').replace(/[$,]/g, '')) * 100); return Number.isFinite(n) && n > 0 ? n : 0; };
    let o;
    try {
      const who = biz.staff.filter((x) => form[`who_${x.id}`]).map((x) => x.id);
      o = {
        who: who.length && !(who.length === biz.people.length && who.every((w) => biz.people.some((pp) => pp.id === w))) ? who : null,
        label: String(form.label || '').trim().slice(0, 30), unit: form.unit, place: form.place,
        flexMax: form.flex ? int(form.flexMax, svcRow.minutes, 1440, svcRow.minutes) : 0, flexStep: int(form.flexStep, 5, 240, 30), extraCents: money(form.extra),
        starts: parseStarts(form.starts || ''), window: int(form.window, 0, 720, 0), partyMax: int(form.partyMax, 1, 500, 1), perPerson: !!form.perPerson,
        peak: parsePeak(form.peak || ''), mileCents: money(form.mile), freeMiles: int(form.freeMiles, 0, 500, 0), driveMinutes: int(form.driveMinutes, 0, 600, 30),
        fields: parseFields(form.fields || '', Object.fromEntries(plans.map((pl) => [pl.name, pl.id]))), nightsMin: int(form.nightsMin, 1, 60, 1), nightsMax: int(form.nightsMax, 1, 365, 28),
        checkin: parseTime(form.checkin || '4 pm') ?? 960, checkout: parseTime(form.checkout || '11 am') ?? 660, holdCents: money(form.hold),
        tiers: parseTiers(form.tiers || ''), also: biz.resources.filter((x) => form[`also_${x.id}`]).map((x) => x.id),
        category: String(form.category || '').slice(0, 40), meet: form.meet, leader: biz.people.some((x) => x.id === form.leader) ? form.leader : null,
        pack: form.pack_count && Number(form.pack_count) > 1 ? { count: int(form.pack_count, 2, 200, 10), cents: money(form.pack_price), days: int(form.pack_days, 1, 1095, 120) } : null, waitlist: !!form.waitlist,
        membersOnly: !!form.membersOnly, plans: plans.filter((pl) => form[`plan_${pl.id}`]).map((pl) => pl.id), hidden: !!form.hidden, preview: !!form.preview, form: !!form.form, digital: !!form.digital, invoice: !!form.invoice, sku: String(form.sku || '').trim().toUpperCase(), orderNote: String(form.orderNote || '').trim().slice(0, 2000), shareResults: !!form.shareResults, memberCents: String(form.member_price || '').trim() === '' ? null : Math.max(0, Math.round(parseFloat(String(form.member_price).replace(/[$,]/g, '')) * 100) || 0),
        fees: parseFees(form.fees || ''), waiver: String(form.waiver || '').trim().slice(0, 8000), repeatMax: int(form.repeatMax, 0, 26, 0), sessions: parseSessions(form.sessions || ''), guardian: !!form.guardian
      };
    } catch (e) { return back(`/app/setup#svc-${m[1]}`, e.message); }
    const n = serviceOpts(o);
    if (n.unit === 'session' && !n.sessions.length) return back(`/app/setup#svc-${m[1]}`, 'Sessions need at least one date line.');
    if (n.hidden && !n.membersOnly && !n.plans.length) return back(`/app/setup#svc-${m[1]}`, 'Hidden is for members-only services: tick Members only or choose memberships, or nobody could find it.');
    await env.DB.prepare('UPDATE services SET opts = ? WHERE id = ? AND business_id = ?').bind(JSON.stringify(n), m[1], biz.id).run();
    return back(`/app/setup#svc-${m[1]}`, `${svcRow.name}: options saved.`);
  }
  // Memberships: plans in Setup; members on their own page.
  const planForm = () => {
    const name = String(form.name || '').trim().slice(0, 60);
    if (!name) throw new Error('Give the plan a name.');
    const cents = Math.max(0, Math.round(parseFloat(String(form.price || '0').replace(/[$,]/g, '')) * 100) || 0);
    const interval = ['month', 'year', 'none'].includes(form.interval) ? form.interval : 'month';
    if (interval !== 'none' && cents < 100) throw new Error('A plan clients pay for needs a price of at least $1. Choose "Added by you" for free or comped plans.');
    const cats = {};
    for (const line of String(form.cats || '').split('\n').map((l) => l.trim()).filter(Boolean)) {
      const c = /^(.+?)\s+(\d{1,3})\s*%$/.exec(line);
      if (!c || !(biz.cats || []).some((x) => x.name === c[1])) throw new Error(`Discounts by tab: write a tab name and a percent, like "Testing 20%" (got "${line}")`);
      cats[c[1]] = +c[2];
    }
    const perks = planPerks({ pct: form.pct, visits: form.unlimited ? -1 : form.visits, visitServices: biz.services.filter((x) => form[`visit_${x.id}`]).map((x) => x.id), aheadDays: form.ahead, invoice: !!form.invoice, invoiceJoin: !!form.invoice_join, cats, prices: !form.no_prices });
    if (perks.visits && !perks.visitServices.length) throw new Error('Pick which services the included visits are for.');
    return { name, cents, interval, perks, blurb: String(form.blurb || '').trim().slice(0, 200), active: form.has_active ? (form.active ? 1 : 0) : 1 };
  };
  if (p === '/app/setup/plans' && method === 'POST') {
    let f; try { f = planForm(); } catch (e) { return back('/app/setup#memberships', e.message); }
    await env.DB.prepare('INSERT INTO plans (id, business_id, name, blurb, price_cents, interval, perks, active, sort, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, 1, ?, ?)')
      .bind(id('pl'), biz.id, f.name, f.blurb, f.cents, f.interval, JSON.stringify(f.perks), nowTs(), nowTs()).run();
    return back('/app/setup#memberships', `${f.name} added.${f.interval !== 'none' && !biz.stripe_ready ? ' Connect Stripe so clients can join online.' : ''}`);
  }
  m = /^\/app\/setup\/plan\/([\w-]+)(\/remove)?$/.exec(p);
  if (m && method === 'POST') {
    const plan = await env.DB.prepare('SELECT * FROM plans WHERE id = ? AND business_id = ?').bind(m[1], biz.id).first();
    if (!plan) return back('/app/setup#memberships', 'That plan is gone.');
    if (m[2]) {
      const used = await env.DB.prepare('SELECT COUNT(*) AS n FROM members WHERE plan_id = ?').bind(plan.id).first();
      if (used.n) { await env.DB.prepare('UPDATE plans SET active = 0 WHERE id = ?').bind(plan.id).run(); return back('/app/setup#memberships', `${plan.name} has members, so it's kept for them and no longer offered.`); }
      await env.DB.prepare('DELETE FROM plans WHERE id = ?').bind(plan.id).run();
      return back('/app/setup#memberships', `${plan.name} removed.`);
    }
    let f; try { f = planForm(); } catch (e) { return back('/app/setup#memberships', e.message); }
    // Price and billing of a plan people already pay for stay as they are in Stripe; changing them here applies to new members.
    await env.DB.prepare('UPDATE plans SET name = ?, blurb = ?, price_cents = ?, interval = ?, perks = ?, active = ? WHERE id = ?').bind(f.name, f.blurb, f.cents, f.interval, JSON.stringify(f.perks), f.active, plan.id).run();
    return back('/app/setup#memberships', `${f.name} saved.`);
  }
  if (p === '/app/members' && method === 'GET') return html(await membersPage(env, biz, base, flash, url.searchParams.get('show') || 'current'));
  if (p === '/app/members/add' && method === 'POST') {
    const email = String(form.email || '').trim().toLowerCase(), name = String(form.name || '').trim().slice(0, 80);
    if (!name || !validEmail(email)) return back('/app/members', 'Add their name and a valid email.');
    const r = await addMember(env, biz, { planId: form.plan, name, email, ends: form.ends }, base);
    return back('/app/members', r.error || `${name} is a member. Their code is on its way to ${email}.`);
  }
  m = /^\/app\/member\/([\w-]+)\/(end|endnow|resend)$/.exec(p);
  if (m && method === 'POST') {
    if (m[2] === 'resend') { await welcome(env, biz, m[1], base); return back('/app/members', 'Welcome email with their code sent again.'); }
    const r = await endMember(env, biz, m[1], { now: m[2] === 'endnow' });
    return back('/app/members', r.error || (r.endsAt > nowTs() ? `It won't renew. It ends ${fmtDay(r.endsAt, biz.tz)}.` : 'Membership ended.'));
  }
  // The order feed key: created or replaced (shown once, on this response only, never in a URL), or removed. Owners only.
  if (p === '/app/setup/order-feed' && method === 'POST') {
    if (!owner) return back('/app/setup#connections', 'Only the owner can manage the order feed key.');
    if (form.do === 'remove') {
      await env.DB.prepare('UPDATE businesses SET order_feed_hash = NULL WHERE id = ?').bind(biz.id).run();
      return back('/app/setup#connections', 'Order feed key removed. Anything using it now gets 401.');
    }
    const key = newFeedKey(), replaced = !!biz.order_feed_hash;
    await env.DB.prepare('UPDATE businesses SET order_feed_hash = ? WHERE id = ?').bind(await feedKeyHash(key), biz.id).run();
    const res = html(page('Order feed key', 'Setup', `<section class="panel"><h2>Your order feed key</h2>
<p style="margin:0;max-width:70ch">Copy it now and put it in the system that reads your orders. Orrery keeps only a fingerprint of it, so it can't show it again.${replaced ? ' The old key stopped working just now.' : ''}</p>
<p><code style="font-size:15px;word-break:break-all;user-select:all">${esc(key)}</code></p>
<p class="small muted" style="margin:0;max-width:70ch">Read orders with <code>GET ${esc(base)}/v1/${esc(biz.slug)}/orders?since=</code> and the header <code>Authorization: Bearer ${esc(key.slice(0, 8))}...</code>. Only orders for services with a SKU appear.</p>
<div class="actions"><a class="btn btn-primary" href="/app/setup#connections">Done</a></div></section>`, '', biz));
    res.headers.set('cache-control', 'no-store');
    return res;
  }
  // The catalog key: like the order feed key, but it lets another system put its products (services with a SKU) on the page.
  if (p === '/app/setup/catalog-key' && method === 'POST') {
    if (!owner) return back('/app/setup#connections', 'Only the owner can manage the catalog key.');
    if (form.do === 'remove') {
      await env.DB.prepare('UPDATE businesses SET catalog_hash = NULL WHERE id = ?').bind(biz.id).run();
      return back('/app/setup#connections', 'Catalog key removed. Anything using it now gets 401.');
    }
    const key = newCatalogKey(), replaced = !!biz.catalog_hash;
    await env.DB.prepare('UPDATE businesses SET catalog_hash = ? WHERE id = ?').bind(await feedKeyHash(key), biz.id).run();
    const res = html(page('Catalog key', 'Setup', `<section class="panel"><h2>Your catalog key</h2>
<p style="margin:0;max-width:70ch">Copy it now and put it in the system that sells through this page. Orrery keeps only a fingerprint of it, so it can't show it again.${replaced ? ' The old key stopped working just now.' : ''}</p>
<p><code style="font-size:15px;word-break:break-all;user-select:all">${esc(key)}</code></p>
<p class="small muted" style="margin:0;max-width:70ch">Put a product with <code>PUT ${esc(base)}/v1/${esc(biz.slug)}/services/&lt;SKU&gt;</code> and the header <code>Authorization: Bearer ${esc(key.slice(0, 8))}...</code>. It becomes a digital ordered service with that SKU.</p>
<div class="actions"><a class="btn btn-primary" href="/app/setup#connections">Done</a></div></section>`, '', biz));
    res.headers.set('cache-control', 'no-store');
    return res;
  }
  if (p === '/app/setup/modules' && method === 'POST') {
    if (!owner) return back('/app/setup', 'Only the owner can change modules.');
    const want = Object.fromEntries(MODULES.map((m) => [m.k, !!form[m.k]])), today = local(nowTs(), biz.tz).date;
    for (const m of MODULES) if (isOn(biz, m.k) && !want[m.k]) { const why = await blocker(env, biz, m.k, today); if (why) return back('/app/setup#modules', `${m.name} stays on: ${why}`); }
    await env.DB.batch(setStatements(env.DB, biz, want));
    const on = MODULES.filter((m) => want[m.k]).map((m) => m.name);
    return back('/app/setup#modules', `Modules saved. On: ${on.length ? on.join(', ') : 'none'}.`);
  }
  // Discount codes: add one, or turn one off and on again. A code's percent and limits are fixed once made, so orders already
  // placed with it stay as they were; to change one, turn it off and add another.
  if (p === '/app/setup/codes' && method === 'POST') {
    if (form.do === 'add') {
      const code = String(form.code || '').trim().toUpperCase(), pct = parseInt(form.pct, 10);
      const uses = String(form.uses || '').trim() === '' ? null : parseInt(form.uses, 10), ends = String(form.ends || '').trim();
      if (!CODE.test(code)) return back('/app/setup#codes', 'A code is 3 to 32 letters, digits or hyphens, like FRIEND-100.');
      if (!(pct >= 1 && pct <= 100)) return back('/app/setup#codes', 'Percent off is a whole number from 1 to 100.');
      if (uses !== null && !(uses >= 1 && uses <= 100000)) return back('/app/setup#codes', 'Uses is a whole number of 1 or more, or blank for no limit.');
      if (ends && !/^\d{4}-\d{2}-\d{2}$/.test(ends)) return back('/app/setup#codes', 'Pick a last day, or leave it blank.');
      const endsAt = ends ? zonedTs(addDays(ends, 1), 0, biz.tz) - 1 : null; // usable through the end of that day, the business's time
      if (endsAt && endsAt < nowTs()) return back('/app/setup#codes', 'That last day has passed.');
      if (await env.DB.prepare('SELECT 1 FROM codes WHERE business_id = ? AND code = ?').bind(biz.id, code).first()) return back('/app/setup#codes', `You already have ${code}. Turn it on again, or pick another code.`);
      await env.DB.prepare('INSERT INTO codes (id, business_id, code, pct, max_uses, ends_at, created_at) VALUES (?, ?, ?, ?, ?, ?, ?)').bind(id('cd'), biz.id, code, pct, uses, endsAt, nowTs()).run();
      return back('/app/setup#codes', `${code} added: ${pct}% off orders${uses ? `, ${uses} use${uses === 1 ? '' : 's'}` : ''}${endsAt ? `, through ${fmtDay(endsAt, biz.tz)}` : ''}.`);
    }
    if (form.do === 'off' || form.do === 'on') {
      const r = await env.DB.prepare('UPDATE codes SET active = ? WHERE id = ? AND business_id = ?').bind(form.do === 'on' ? 1 : 0, String(form.id || ''), biz.id).run();
      return back('/app/setup#codes', r.meta.changes ? (form.do === 'on' ? 'Code turned on.' : 'Code turned off. Orders already placed with it keep their price.') : 'That code is gone.');
    }
    return back('/app/setup#codes', 'Nothing changed.');
  }
  if (p === '/app/setup/invoices' && method === 'POST') {
    if (!isOn(biz, 'invoices')) return back('/app/setup#modules', 'Turn on Invoices in Modules first.');
    const days = Math.min(90, Math.max(1, parseInt(form.days, 10) || 30)), was = stripe.invoiceLook(biz);
    // Custom fields, one per line as "Name: value"; Stripe takes four, names to 40 characters and values to 140.
    const lines = String(form.fields || '').split('\n').map((l) => l.trim()).filter(Boolean);
    if (lines.length > 4) return back('/app/setup#invoices', 'Invoices take up to four custom fields.');
    const fields = [];
    for (const l of lines) {
      const i = l.indexOf(':'), name = l.slice(0, i).trim(), value = l.slice(i + 1).trim();
      if (i < 1 || !value || name.length > 40 || value.length > 140) return back('/app/setup#invoices', `"${l.slice(0, 60)}": write a custom field as "Name: value", the name up to 40 characters and the value up to 140.`);
      fields.push({ name, value });
    }
    const template = String(form.template || '');
    if (template && template !== was.template) {
      let ok = false;
      try { ok = (await stripe.invoiceTemplates(env, biz.stripe_account)).some((t) => t.id === template); } catch { /* can't check: refuse below */ }
      if (!ok) return back('/app/setup#invoices', 'That template isn\'t an active one on your Stripe account. Pick another, or Stripe\'s default.');
    }
    const look = { ...(template ? { template } : {}), memo: String(form.memo || '').trim().slice(0, 1000), footer: String(form.footer || '').trim().slice(0, 1000), fields };
    await env.DB.prepare('UPDATE businesses SET invoice_days = ?, invoice_look = ? WHERE id = ?').bind(days, JSON.stringify(look), biz.id).run();
    return back('/app/setup#invoices', `Invoices saved: due in ${days} days${template ? ', with your Stripe template' : ''}.`);
  }
  if (p === '/app/setup/tax' && method === 'POST') {
    await env.DB.prepare('UPDATE businesses SET stripe_tax = ? WHERE id = ?').bind(form.on ? 1 : 0, biz.id).run();
    return back('/app/setup#connections', form.on ? 'Stripe Tax is on for orders.' : 'Stripe Tax is off.');
  }
  if (p === '/app/setup/categories' && method === 'POST') {
    // Tabs on the booking page, one per line: "Massage | Hands-on bodywork in our studio"; "Verification > ISO 22196" is a tab under a tab.
    const cats = [];
    for (const l of String(form.categories || '').split('\n').map((x) => x.trim()).filter(Boolean).slice(0, 40)) {
      const [head, ...blurb] = l.split('|'), [a, b] = head.split('>').map((x) => x.trim().slice(0, 40));
      const c = { name: b || a, blurb: blurb.join('|').trim().slice(0, 200), ...(b && a ? { parent: a } : {}) };
      if (!c.name || cats.some((x) => x.name === c.name)) continue;
      if (c.parent && !cats.some((x) => x.name === c.parent)) cats.push({ name: c.parent, blurb: '' }); // ponytail: an unlisted parent becomes a plain tab
      cats.push(c);
    }
    await env.DB.prepare('UPDATE businesses SET categories = ? WHERE id = ?').bind(cats.length ? JSON.stringify(cats) : null, biz.id).run();
    return back('/app/setup#services', cats.length ? `Tabs saved: ${cats.map((c) => c.name).join(', ')}. Put each service in one under its options.` : 'Tabs removed. All services show together.');
  }
  m = /^\/app\/setup\/brand(?:\/(logo|cover))?$/.exec(p);
  if (m && method === 'POST') {
    if (!m[1]) {
      await env.DB.prepare('UPDATE businesses SET heading = ? WHERE id = ?').bind(['display', 'sans', 'serif'].includes(form.heading) ? form.heading : 'display', biz.id).run();
      return back('/app/setup#brand', 'Saved.');
    }
    // Images are resized in the browser first; here they're only checked and stored.
    const data = String(form.image || ''), max = m[1] === 'logo' ? 300000 : 900000;
    if (form.remove) {
      await env.DB.batch([env.DB.prepare('DELETE FROM assets WHERE business_id = ? AND kind = ?').bind(biz.id, m[1]), env.DB.prepare(`UPDATE businesses SET ${m[1]}_v = 0 WHERE id = ?`).bind(biz.id)]);
      return back('/app/setup#brand', m[1] === 'logo' ? 'Logo removed.' : 'Cover photo removed.');
    }
    if (!/^data:image\/(webp|png|jpeg);base64,[A-Za-z0-9+/=]+$/.test(data) || data.length > max) return back('/app/setup#brand', 'That image could not be used. Try a PNG, JPEG or WebP file.');
    await env.DB.batch([
      env.DB.prepare('INSERT INTO assets (business_id, kind, data) VALUES (?, ?, ?) ON CONFLICT (business_id, kind) DO UPDATE SET data = excluded.data').bind(biz.id, m[1], data),
      env.DB.prepare(`UPDATE businesses SET ${m[1]}_v = ${m[1]}_v + 1 WHERE id = ?`).bind(biz.id)
    ]);
    return back('/app/setup#brand', m[1] === 'logo' ? 'Logo saved. It shows on your booking pages now.' : 'Cover photo saved.');
  }
  if (p === '/app/setup/resource' && method === 'POST') {
    const name = String(form.name || '').trim().slice(0, 80);
    if (!name) return back('/app/setup#resources', 'Give it a name, like Court 1 or Studio A.');
    const loc = biz.locations.some((l) => l.id === form.location) ? form.location : null;
    if (form.id) await env.DB.prepare("UPDATE staff SET name = ?, capacity = ?, location_id = ? WHERE id = ? AND business_id = ? AND kind = 'resource'").bind(name, int(form.capacity, 1, 500, 1), loc, form.id, biz.id).run();
    else await env.DB.prepare("INSERT INTO staff (id, business_id, name, kind, capacity, location_id) VALUES (?, ?, ?, 'resource', ?, ?)").bind(id('st'), biz.id, name, int(form.capacity, 1, 500, 1), loc).run();
    return back('/app/setup#resources', form.id ? `${name} saved.` : `${name} added. Choose which services book it under each service's options.`);
  }
  m = /^\/app\/setup\/staff\/([\w-]+)\/location$/.exec(p);
  if (m && method === 'POST') {
    const loc = biz.locations.some((l) => l.id === form.location) ? form.location : null;
    await env.DB.prepare('UPDATE staff SET location_id = ? WHERE id = ? AND business_id = ?').bind(loc, m[1], biz.id).run();
    return back('/app/setup#team', 'Location saved.');
  }
  if (p === '/app/setup/location' && method === 'POST') {
    const name = String(form.name || '').trim().slice(0, 80);
    if (!name) return back('/app/setup#locations', 'Give the location a name.');
    let hrs;
    try { hrs = parseHours(form.hours || ''); } catch (e) { return back('/app/setup#locations', e.message); }
    const vals = [name, String(form.address || '').trim().slice(0, 300), hrs ? JSON.stringify(hrs) : null, ZONES.includes(form.tz) && form.tz !== biz.tz ? form.tz : null];
    if (form.id) await env.DB.prepare('UPDATE locations SET name = ?, address = ?, hours = ?, tz = ? WHERE id = ? AND business_id = ?').bind(...vals, form.id, biz.id).run();
    else await env.DB.prepare('INSERT INTO locations (id, business_id, name, address, hours, tz, sort) VALUES (?, ?, ?, ?, ?, ?, ?)').bind(id('loc'), biz.id, ...vals, biz.locations.length).run();
    return back('/app/setup#locations', `${name} saved.${biz.locations.length || form.id ? '' : ' Add a second location to show a location choice on your booking page.'}`);
  }
  m = /^\/app\/setup\/location\/([\w-]+)\/remove$/.exec(p);
  if (m && method === 'POST') {
    await env.DB.batch([
      env.DB.prepare('UPDATE staff SET location_id = NULL WHERE location_id = ? AND business_id = ?').bind(m[1], biz.id),
      env.DB.prepare('DELETE FROM locations WHERE id = ? AND business_id = ?').bind(m[1], biz.id)
    ]);
    return back('/app/setup#locations', 'Location removed. Its people and resources now work at every location.');
  }
  if (p === '/app/setup/geo' && method === 'POST') {
    let zones;
    try { zones = parseZones(form.zones || ''); } catch (e) { return back('/app/setup#travel', e.message); }
    const geo = { base: String(form.base || '').trim().slice(0, 300), radius: int(form.radius, 0, 1000, 0), zones };
    await env.DB.prepare('UPDATE businesses SET geo = ? WHERE id = ?').bind(JSON.stringify(geo), biz.id).run();
    const key = String(form.maps_key || '').trim();
    if (form.remove_key) await env.DB.prepare('UPDATE businesses SET maps_key = NULL WHERE id = ?').bind(biz.id).run();
    else if (key) {
      if (!/^AIza[\w-]{30,}$/.test(key)) return back('/app/setup#travel', 'That doesn\'t look like a Google Maps Platform API key (they start with AIza).');
      await env.DB.prepare('UPDATE businesses SET maps_key = ? WHERE id = ?').bind(await seal(env.SIGNING_KEY, key), biz.id).run();
    }
    return back('/app/setup#travel', 'Travel and delivery saved.');
  }
  if (p === '/app/close-time' && method === 'POST') {
    const date = String(form.date || ''), what = form.what === 'all' ? null : biz.staff.some((x) => x.id === form.what) ? form.what : undefined;
    if (!/^\d{4}-\d{2}-\d{2}$/.test(date) || what === undefined) return back('/app/setup#closures', 'Pick what to close and a date.');
    const from = toMin(form.from), to = toMin(form.to);
    const a = zonedTs(date, from ?? 0, biz.tz), b = to != null && to > (from ?? 0) ? zonedTs(date, to, biz.tz) : zonedTs(addDays(date, 1), 0, biz.tz);
    const mode = ['refund', 'credit'].includes(form.bookings) ? form.bookings : 'leave';
    const r = await closeTime(env, biz, { staffId: what, from: a, to: b, reason: String(form.reason || '').trim().slice(0, 120), bookings: mode });
    return back('/app/setup#closures', `Closed.${mode === 'leave' ? ' Bookings already in that time are unchanged.' : ` ${r.cancelled} of ${r.of} booking${r.of === 1 ? '' : 's'} in that time ${mode === 'credit' ? 'turned into credit' : 'cancelled and refunded'}, and each client emailed.`}`);
  }
  m = /^\/app\/close-time\/([\w-]+)\/remove$/.exec(p);
  if (m && method === 'POST') {
    await env.DB.prepare('DELETE FROM closures WHERE id = ? AND business_id = ?').bind(m[1], biz.id).run();
    return back('/app/setup#closures', 'Reopened.');
  }
  if (p === '/app/setup/hours' && method === 'POST') {
    await saveHours(env, biz, form);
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
    return back('/app/setup', 'Removed. Past bookings stay.');
  }
  if (p === '/app/setup/button' && method === 'POST') {
    const b = buttonSettings({ label: form.label, color: form.own_color ? form.color : '', shape: form.shape, size: form.size, side: form.side, icon: !!form.icon });
    await env.DB.prepare('UPDATE businesses SET button = ? WHERE id = ?').bind(JSON.stringify(b), biz.id).run();
    return back('/app/setup#book-button', 'Book button saved. Sites using it show the change on their next page load.');
  }
  if (p === '/app/mail' && method === 'POST') {
    const site = String(form.site || '').trim().replace(/\/+$/, ''), secret = String(form.secret || '').trim();
    if (!site || !secret) return back('/app/setup#email', 'Enter your WordPress site address and the shared secret from the Orrery page in your WordPress menu.');
    let h;
    try { h = await mailHello(/^https?:\/\//.test(site) ? site : `https://${site}`, secret, { name: biz.name, booking: `${base}/b/${biz.slug}`, app: `${base}/app` }); } catch (e) { return back('/app/setup#email', `Couldn't connect: ${e.message}.`); }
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
    const n = nextPath(url.searchParams.get('next')), q = n ? `?next=${encodeURIComponent(n)}` : '';
    const link = await stripe.accountLink(env, acct, `${base}/app/stripe${q}`, `${base}/app/stripe/return${q}`);
    return redirect(link.url);
  }
  if (p === '/app/stripe/return') {
    const ready = biz.stripe_account ? await stripe.accountReady(env, biz.stripe_account) : false;
    await env.DB.prepare('UPDATE businesses SET stripe_ready = ? WHERE id = ?').bind(ready ? 1 : 0, biz.id).run();
    return back(nextPath(url.searchParams.get('next')) || '/app/setup', ready ? 'Stripe is connected. Card payments are on.' : 'Stripe still needs a few details before cards can be taken. Use Connect Stripe again to finish.');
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
  const to = nextPath(st.n) || '/app';
  return redirect(`${to}${to.includes('?') ? '&' : '?'}flash=` + encodeURIComponent(s.avail === 'calendar'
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
    env.DB.prepare(`SELECT b.*, s.name AS service_name, c.name AS client_name, c.email AS client_email, c.phone AS client_phone, t.name AS staff_name, t.kind AS staff_kind, z.currency, ${MODE_SQL},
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
    : r.kind === 'mail_failed' && me.role === 'owner' ? '<a class="btn btn-quiet btn-sm" href="/app/setup#email">Check email settings</a>'
    : r.kind === 'sponsor' && me.role === 'owner' ? '<a class="btn btn-quiet btn-sm" href="/app/sponsors">Review the copy</a>' : '';
  const rv = reviews.results.map((r) => `<article><div style="display:grid;gap:4px;min-width:0;flex:1 1 320px"><span>${esc(r.message)}</span></div><div class="actions">${reviewActions(r)}<form method="post" action="/app/review/${esc(r.id)}/resolve" class="inline"><button class="btn btn-quiet btn-sm" type="submit">Mark handled</button></form></div></article>`).join('');
  let day = '';
  const list = bookings.results.map((b) => {
    const d = fmtDay(b.start_ts, biz.tz), head = d !== day ? `<h3 class="kicker" style="padding:16px 20px 4px;background:var(--ground)">${esc(d)}</h3>` : '';
    day = d;
    const callNow = b.status === 'confirmed' && b.call_mode === 'bridge' && b.start_ts - now < 1800 && b.end_ts > now ? act(b.id, 'call', 'Ring me now', 'btn-primary') : '';
    const actions = b.status === 'confirmed' ? callNow + (b.start_ts < now ? act(b.id, 'noshow', 'No-show') : '') + act(b.id, 'cancel', 'Cancel and refund') : '';
    const hold = b.hold_status === 'held' ? `<span class="chip chip-brass">${esc(money(b.hold_cents, b.currency))} hold on card</span><form method="post" action="/app/booking/${esc(b.id)}/claim" class="inline actions"><input name="amount" inputmode="decimal" placeholder="Amount" aria-label="Amount to take from the hold" style="width:96px;min-height:36px"><button class="btn btn-quiet btn-sm" type="submit">Take from hold</button></form>${act(b.id, 'release', 'Release hold')}`
      : b.hold_status === 'failed' ? '<span class="chip chip-warn">Hold failed</span>' : b.hold_cents && !b.hold_status && b.status === 'confirmed' ? `<span class="chip">${esc(money(b.hold_cents, b.currency))} hold the day before</span>` : '';
    const more = extras(b), long = b.end_ts - b.start_ts >= 86400;
    return `${head}<div><span class="num" style="min-width:84px">${esc(fmtTime(b.start_ts, biz.tz))}</span><span style="flex:1 1 220px;min-width:0">${esc(b.client_name)}<span class="small muted" style="display:block">${esc(b.service_name)}${b.staff_kind === 'resource' ? ', ' : ' with '}${esc(b.staff_name)}${long ? `, to ${esc(fmtDay(b.end_ts, biz.tz))}` : ''}${b.meet_url ? ` · <a href="${esc(b.meet_url)}">Meet</a>` : ''}${b.call_mode !== 'off' && b.client_phone ? ` · <a href="tel:${esc(b.client_phone)}">${esc(pretty(b.client_phone))}</a>` : ''}</span>${more.length ? `<span class="small muted" style="display:block">${esc(more.join(' · '))}</span>` : ''}</span>${statusChip(b)}<span class="actions">${hold}${actions}</span></div>`;
  }).join('');
  const connected = `<div class="actions">${biz.stripe_ready ? '<span class="chip chip-good">Stripe connected</span>' : '<a class="chip chip-warn" href="/app/setup">Stripe not connected</a>'}${me.google_token ? syncChip(me) : '<a class="chip chip-warn" href="/app/google">Connect your Google Calendar</a>'}</div>${me.google_token ? `<form method="post" action="/app/setup/staff/${esc(me.id)}/avail" class="ctl"><label for="av-${esc(me.id)}">When clients can book you</label><span class="ctl-row">${availSelect(me)}<button class="btn btn-quiet btn-sm" type="submit">Save</button></span><span class="small muted">${me.avail === 'calendar' ? `Add timed events to the "${esc(biz.name)}: open for bookings" calendar in Google; clients can book inside them. Busy time on your main calendar still blocks.` : `Clients can book you in ${esc(biz.name)}'s hours. Anything busy in your Google Calendar blocks that time.`}</span></form>` : ''}`;
  return page('Today', 'Today', `${dpaBanner(biz, me)}${checklist(biz, me.role === 'owner')}<header style="display:grid;gap:10px"><h1 class="display" style="font-size:40px">${esc(biz.name)}</h1>${connected}<p class="small muted" style="margin:0">Booking page: <a href="/b/${esc(biz.slug)}">/b/${esc(biz.slug)}</a></p></header>
${rv ? `<section style="display:grid;gap:12px"><h2 style="margin:0;font-size:16px">Needs review <span class="chip chip-warn">${reviews.results.length}</span></h2><div class="rows">${rv}</div></section>` : ''}
<section style="display:grid;gap:12px"><h2 style="margin:0;font-size:16px">Next two weeks</h2>${list ? `<div class="rows" style="padding:0">${list}</div>` : '<p class="muted">No bookings yet. Share your booking page or add the embed from Setup.</p>'}</section>
${f.view ? `<section class="funnel" aria-label="Booking page, last 30 days"><h2 style="margin:0;font-size:16px">Booking page, last 30 days</h2><ol>${[['view', 'Opened it'], ['time', 'Picked a time'], ['details', 'Started their details'], ['booked', 'Booked']].map(([k, label]) => `<li><span class="n">${f[k] || 0}</span><span class="small muted">${label}</span><span class="bar"><i style="width:${Math.max(2, Math.round((f[k] || 0) / f.view * 100))}%"></i></span></li>`).join('')}</ol><p class="small muted" style="margin:0">${Math.round((f.booked || 0) / f.view * 100)}% of visits became a booking. Counted without cookies or any visitor details.</p></section>` : ''}`, flash, biz);
}

/** What still stands between the business and a live booking page. */
/** Setup, Memberships: each plan as an editable form, and one to add. */
function membershipsPanel(biz, plans) {
  const sel = (v, cur, label) => `<option value="${v}"${v === cur ? ' selected' : ''}>${label}</option>`;
  const fields = (p) => {
    const k = p ? p.k : planPerks({}), iv = p ? p.interval : 'month';
    return `<div class="form-grid"><label class="field">Name<input name="name" required maxlength="60" value="${esc(p?.name || '')}" placeholder="Unlimited yoga"></label>
<label class="field">Price ($)<input name="price" inputmode="decimal" value="${p ? dollars(p.price_cents) : ''}" placeholder="129"></label>
<label class="field">Billed<select name="interval">${sel('month', iv, 'Monthly, through Stripe')}${sel('year', iv, 'Yearly, through Stripe')}${sel('none', iv, 'Added by you (no billing)')}</select></label>
<label class="field">Percent off for members<input type="number" name="pct" min="0" max="100" value="${k.pct || ''}" placeholder="0"></label>
<label class="field">Included visits a month<input type="number" name="visits" min="0" max="999" value="${k.visits > 0 ? k.visits : ''}" placeholder="None"></label>
<label class="field">Book further ahead (days)<input type="number" name="ahead" min="0" max="365" value="${k.aheadDays || ''}" placeholder="0"></label></div>
<label class="consent"><input type="checkbox" class="check" name="unlimited"${k.visits === -1 ? ' checked' : ''}>Unlimited included visits</label>
<label class="consent"><input type="checkbox" class="check" name="no_prices"${p && !k.prices ? ' checked' : ''}>Services' member prices don't apply to this plan</label>
<label class="consent"><input type="checkbox" class="check" name="invoice"${k.invoice ? ' checked' : ''}>Members may pay orders by invoice (for services marked invoiceable)</label>
<label class="consent"><input type="checkbox" class="check" name="invoice_join"${k.invoiceJoin ? ' checked' : ''}>This membership's fee can be paid by invoice</label>
${biz.invoice_days ? '' : `<p class="small muted" style="margin:0">Invoices are off. Turn them on in <a href="/app/setup#connections">Setup</a> for these two to apply.</p>`}
${biz.services.length ? `<p class="small muted" style="margin:0">Included visits are for:</p><div class="checks">${biz.services.map((x) => `<label class="consent"><input type="checkbox" class="check" name="visit_${esc(x.id)}"${k.visitServices.includes(x.id) ? ' checked' : ''}>${esc(x.name)}</label>`).join('')}</div>` : ''}
${(biz.cats || []).length ? `<label class="field wide">Discounts by tab, one per line (taken off the member price; in place of the percent above for that tab)<textarea name="cats" data-rows="discounts" rows="3" placeholder="${esc(biz.cats[0].name)} 20%">${esc(Object.entries(k.cats).map(([c, n]) => `${c} ${n}%`).join('\n'))}</textarea></label>` : ''}
<label class="field wide">One line on the booking form<input name="blurb" maxlength="200" value="${esc(p?.blurb || '')}" placeholder="Every class, every week, and 10% off massage."></label>`;
  };
  const list = plans.map((p) => `<details class="svc-opts plan"${plans.length === 1 ? ' open' : ''}><summary><span>${esc(p.name)}</span> <span class="small muted">${p.interval === 'none' ? 'added by you' : `$${dollars(p.price_cents)} ${intervalText(p)}`}${p.active ? '' : ' · not offered'} · ${esc(perksText(p, biz.services, biz.currency).join(' · ') || 'no perks yet')}</span></summary>
<form method="post" action="/app/setup/plan/${esc(p.id)}" class="opts">${fields(p)}<input type="hidden" name="has_active" value="1"><label class="consent"><input type="checkbox" class="check" name="active"${p.active ? ' checked' : ''}>Offered on the booking form</label>
<div class="actions"><button class="btn btn-primary btn-sm" type="submit">Save plan</button><button class="btn btn-quiet btn-sm" type="submit" formaction="/app/setup/plan/${esc(p.id)}/remove">Remove</button></div></form></details>`).join('');
  return `<section class="panel" id="memberships"><h2>Memberships</h2>
<p class="small muted" style="margin:0;max-width:70ch">Plans clients join on your booking form, paid monthly or yearly through your Stripe account, or members you add yourself. Members get a code by email to use when they book: it unlocks their prices, included visits, members-only services and the days further ahead. Member prices for a single service are set in its options. Your members are under <a href="/app/members">Members</a>.</p>
${list}
<details class="svc-opts plan"${plans.length ? '' : ' open'}><summary><span>Add a plan</span></summary><form method="post" action="/app/setup/plans" class="opts">${fields(null)}<button class="btn btn-primary btn-sm" type="submit">Add plan</button></form></details></section>`;
}

/** Orders: a column per step, newest first, with the next step one press away. */
async function ordersPage(env, biz, flash, show) {
  const done = show === 'done';
  const rows = (await env.DB.prepare(`SELECT o.id, o.number, o.status, o.qty, o.created_at, o.updated_at, o.price_cents, o.invoice_id, o.invoice_due, o.invoice_paid, s.name AS service, s.opts AS service_opts, c.name AS client, (SELECT COUNT(*) FROM order_files f WHERE f.order_id = o.id) AS files
      FROM orders o JOIN services s ON s.id = o.service_id JOIN customers c ON c.id = o.customer_id WHERE o.business_id = ? AND o.status ${done ? "IN ('closed', 'cancelled')" : "IN ('ordered', 'received', 'in_progress', 'ready')"} ORDER BY o.updated_at DESC LIMIT 300`).bind(biz.id).all()).results;
  const short = { received: 'Mark received', ready: 'Results ready' }, nextOf = (o) => { const f = flow(JSON.parse(o.service_opts || '{}')), n = f.next[o.status]; return n && [n[0], isForm(JSON.parse(o.service_opts || '{}')) ? n[1].split(':')[0] : short[n[0]] || n[1]]; };
  const card = (o, n = nextOf(o), form = isForm(JSON.parse(o.service_opts || '{}'))) => `<li class="order-card"><a href="/app/order/${esc(o.id)}"><strong>${esc(o.number)}</strong> ${esc(o.service)}${o.qty > 1 ? ` × ${o.qty}` : ''}</a><span class="small muted">${esc(o.client)} · ${esc(fmtWhen(o.updated_at, biz.tz))}${o.files ? ` · ${o.files} file${o.files === 1 ? '' : 's'}` : ''}${o.invoice_id && !o.invoice_paid ? (o.invoice_due < Date.now() / 1000 ? ' · <strong class="error">invoice past due</strong>' : ' · invoice open') : ''}</span>
${n && (o.status !== 'in_progress' || o.files || form) ? `<form method="post" action="/app/order/${esc(o.id)}/${n[0]}" class="inline"><input type="hidden" name="from" value="board"><button class="btn btn-quiet btn-sm" type="submit">${n[1]}</button></form>` : o.status === 'in_progress' ? `<a class="btn btn-quiet btn-sm" href="/app/order/${esc(o.id)}">Add results</a>` : ''}</li>`;
  const cols = done ? `<section class="panel"><ul class="order-list">${rows.map((o) => card(o)).join('') || '<li class="muted">Nothing closed yet.</li>'}</ul></section>`
    : `<div class="order-board">${['ordered', 'received', 'in_progress', 'ready'].map((k) => `<section class="panel"><h2>${STEP_TEXT[k]} <span class="small muted">${rows.filter((o) => o.status === k).length}</span></h2><ul class="order-list">${rows.filter((o) => o.status === k).map((o) => card(o)).join('') || '<li class="small muted">None</li>'}</ul></section>`).join('')}</div>`;
  const hasOrders = biz.services.some((x) => x.o.unit === 'order');
  return page('Orders', 'Orders', `<h1 class="display" style="font-size:40px">Orders</h1>
<nav class="jump" aria-label="Which orders"><a href="/app/orders"${done ? '' : ' aria-current="page"'}>Open</a><a href="/app/orders?show=done"${done ? ' aria-current="page"' : ''}>Closed and cancelled</a></nav>
${hasOrders ? '' : '<section class="panel"><h2>Nothing to order yet</h2><p class="small muted" style="margin:0">Orders are services bought with no calendar, such as a lab test, a print or a cake. In Setup, open a service\'s options and set "Booked by" to "Ordered (no calendar)".</p></section>'}
${cols}<p class="small muted">Scanning a sample's label opens its order here, signed in, ready to mark received.</p>`, flash, biz);
}

/** One order for staff: its details, its step, result files, and the next step (also where a sample's QR code lands). */
async function orderAdminPage(env, biz, base, o, flash) {
  const files = await orderFiles(env, o.id), a = (() => { try { return JSON.parse(o.answers || '{}'); } catch { return {}; } })();
  const opts = (() => { try { return JSON.parse(o.service_opts || '{}'); } catch { return {}; } })(), f = flow(opts), form = isForm(opts);
  const at = f.steps.indexOf(o.status), next = f.next[o.status];
  const body = `<p class="small muted" style="margin:0"><a href="/app/orders">Orders</a></p><h1 style="margin:0;font-size:34px;font-weight:600;letter-spacing:.04em;font-variant-numeric:tabular-nums">${esc(o.number)}</h1>
<section class="panel"><h2>${esc(o.service_name)}${o.qty > 1 ? ` × ${o.qty}` : ''}</h2>
<p style="margin:0">${esc(o.client_name)} · <a href="mailto:${esc(o.client_email)}">${esc(o.client_email)}</a> · ${form ? 'submitted' : 'ordered'} ${esc(fmtWhen(o.created_at, o.tz))}${o.invoice_id ? ` · invoice ${esc(money(o.price_cents, o.currency))}, ${o.invoice_paid ? 'paid' : o.invoice_due < Date.now() / 1000 ? '<strong class="error">past due</strong>' : `due ${esc(fmtWhen(o.invoice_due, o.tz))}`}` : o.price_cents + o.tax_cents ? ` · paid ${esc(money(o.price_cents + o.tax_cents, o.currency))}` : form ? '' : ' · nothing to pay'}</p>
${(a.fields || []).length ? `<dl class="facts">${a.fields.map((f) => `<div><dt>${esc(f.label)}</dt><dd>${esc(f.value)}</dd></div>`).join('')}</dl>` : ''}
${o.status === 'cancelled' ? '<p class="error" style="margin:0">Cancelled</p>' : `<ol class="order-steps">${f.steps.map((k, i) => `<li class="${i < at ? 'done' : i === at ? 'now' : ''}">${f.text[k]}</li>`).join('')}</ol>`}
<div class="actions">${next ? `<form method="post" action="/app/order/${esc(o.id)}/${next[0]}" class="inline"><button class="btn btn-primary" type="submit">${next[1]}</button></form>` : ''}${['ordered', 'received', 'in_progress'].includes(o.status) ? `<form method="post" action="/app/order/${esc(o.id)}/cancel" class="inline" onsubmit="return confirm('Cancel and refund the client in full?')"><button class="btn btn-quiet" type="submit">${o.price_cents ? 'Cancel and refund' : 'Cancel'}</button></form>` : ''}${form || isDigital(opts) ? '' : `<a class="btn btn-quiet" href="${base}/o/${esc(o.token)}/labels" target="_blank" rel="noopener">Labels</a>`}</div></section>
<section class="panel"><h2>${form ? 'Documents for them (optional)' : 'Result files'}</h2>${files.length ? `<ul class="order-list">${files.map((f) => `<li class="order-card"><a href="/app/order/${esc(o.id)}/file/${esc(f.id)}">${esc(f.name)}</a><span class="small muted">${Math.max(1, Math.round(f.size / 1024))} KB · ${esc(fmtWhen(f.created_at, biz.tz))}</span><form method="post" action="/app/order/${esc(o.id)}/file/${esc(f.id)}/remove" class="inline"><button class="btn btn-quiet btn-sm" type="submit">Remove</button></form></li>`).join('')}</ul>` : '<p class="small muted" style="margin:0">None yet.</p>'}
${(form ? ['ordered', 'in_progress', 'ready'] : ['received', 'in_progress', 'ready']).includes(o.status) ? `<form method="post" action="/app/order/${esc(o.id)}/file" enctype="multipart/form-data" class="actions"><input type="file" name="file" required accept="${Object.keys(FILE_TYPES).join(',')}"><button class="btn btn-quiet btn-sm" type="submit">Add file</button></form><p class="small muted" style="margin:0">PDF, PNG, JPEG, CSV, text or Excel, up to 25 MB. The client can download them once you mark the results ready.</p>` : ''}</section>`;
  return page(`Order ${o.number}`, 'Orders', body, flash, biz);
}

/** Members: who has which plan, its state, visits used this month; add one by hand, end one, resend a code. */
async function membersPage(env, biz, base, flash, show) {
  const plans = await loadPlans(env, biz, true), now = nowTs();
  const where = show === 'all' ? '' : show === 'ended' ? " AND (m.status = 'cancelled' OR m.ends_at <= ?1)" : " AND m.status IN ('active', 'past_due') AND (m.ends_at IS NULL OR m.ends_at > ?1)";
  const rows = (await env.DB.prepare(`SELECT m.*, p.name AS plan_name, p.perks, c.name, c.email FROM members m JOIN plans p ON p.id = m.plan_id JOIN customers c ON c.id = m.customer_id
      WHERE m.business_id = ?2 AND m.status != 'pending'${where} ORDER BY c.name LIMIT 500`).bind(now, biz.id).all()).results;
  for (const r of rows) { r.k = planPerks(r.perks); r.left = r.k.visits && r.status !== 'cancelled' ? await visitsLeft(env, r, now, biz.tz) : null; }
  const state = (r) => r.status === 'cancelled' || (r.ends_at && r.ends_at <= now) ? '<span class="chip">Ended</span>' : r.status === 'past_due' ? '<span class="chip chip-warn">Payment failed</span>' : '<span class="chip chip-good">Active</span>';
  const tabs = [['current', 'Current'], ['ended', 'Ended'], ['all', 'All']].map(([v, t]) => `<a href="/app/members?show=${v}"${v === show ? ' aria-current="page"' : ''}>${t}</a>`).join('');
  const body = `<h1 class="display" style="font-size:40px">Members</h1>
${plans.length ? '' : '<section class="panel"><h2>No plans yet</h2><p class="small muted" style="margin:0">Add a plan in <a href="/app/setup#memberships">Setup, Memberships</a> first.</p></section>'}
<nav class="jump" aria-label="Which members">${tabs}</nav>
<section class="panel">${rows.length ? `<ul class="member-list">${rows.map((r) => `<li><div><strong>${esc(r.name)}</strong> <span class="small muted">${esc(r.email)}</span><div class="small muted">${esc(r.plan_name)}${r.source === 'manual' ? ', added by you' : ''} · ${esc(endsText(r, biz.tz) || 'No end date')}${r.left != null ? ` · ${r.left === Infinity ? 'unlimited visits' : `${r.left} of ${r.k.visits} visits left this month`}` : ''}</div></div>
<div class="actions">${state(r)}<a class="btn btn-quiet btn-sm" href="${base}/b/${esc(biz.slug)}/member?t=${esc(r.token)}" target="_blank" rel="noopener">History</a>${r.status !== 'cancelled' && !(r.ends_at && r.ends_at <= now) ? `<form method="post" action="/app/member/${esc(r.id)}/resend" class="inline"><button class="btn btn-quiet btn-sm" type="submit">Resend code</button></form>
${r.source === 'stripe' && !r.ends_at ? `<form method="post" action="/app/member/${esc(r.id)}/end" class="inline" onsubmit="return confirm('Stop renewing? They keep it until the end of what they paid for.')"><button class="btn btn-quiet btn-sm" type="submit">Stop renewing</button></form>` : ''}
<form method="post" action="/app/member/${esc(r.id)}/endnow" class="inline" onsubmit="return confirm('End this membership now?${r.source === 'stripe' ? ' Billing stops; refunds for the rest of the period are up to you in Stripe.' : ''}')"><button class="btn btn-quiet btn-sm" type="submit">End now</button></form>` : ''}</div></li>`).join('')}</ul>` : `<p class="muted" style="margin:0">${show === 'current' ? 'No current members yet.' : 'Nobody here.'}</p>`}</section>
${plans.length ? `<form method="post" action="/app/members/add" class="panel"><h2>Add a member</h2><p class="small muted" style="margin:0">For someone who already pays you another way, a comp, or your team. No billing; they get their code by email.</p>
<div class="form-grid"><label class="field">Name<input name="name" required maxlength="80"></label><label class="field">Email<input name="email" type="email" required></label>
<label class="field">Plan<select name="plan">${plans.map((p) => `<option value="${esc(p.id)}">${esc(p.name)}</option>`).join('')}</select></label><label class="field">Ends (optional)<input type="date" name="ends"></label></div>
<button class="btn btn-primary" type="submit">Add member</button></form>` : ''}`;
  return page('Members', 'Members', body, flash, biz);
}

function checklist(biz, owner = false) {
  const m = missing(biz).filter((x) => biz.dpa_accepted_at || !/Data Processing Agreement/.test(x)), go = guideBanner(biz, owner);
  const off = unbookable(biz);
  if (!m.length) return off.length ? `<section class="panel" style="border-color:var(--warn)"><h2>Not on your booking page</h2><p class="small muted" style="margin:0">${esc(off.join(', '))}: nobody active can take ${off.length === 1 ? 'it' : 'them'}. Choose who or what ${off.length === 1 ? 'it books' : 'they book'} in the <a href="/app/page#tab=menu">page editor</a>.</p></section>` : '';
  return `<section class="panel" style="border-color:var(--warn)"><h2>Before your booking page goes live</h2><ul style="margin:0;padding-left:20px;display:grid;gap:4px">${m.map((x) => `<li>${esc(x)}</li>`).join('')}</ul>${go ? `<div class="actions" style="align-items:center">${go}</div>` : '<p class="small muted" style="margin:0">Everything is in <a href="/app/setup">Setup</a>.</p>'}</section>`;
}

function dpaBanner(biz, me) {
  if (biz.dpa_accepted_at) return '';
  return `<section class="panel" style="border-color:var(--warn)"><h2>Accept the Data Processing Agreement</h2><p class="small muted" style="margin:0">Orrery handles your clients' details on your behalf. Your booking page stays offline until the owner accepts the <a href="${TERMS_URL}">Terms of Service</a> and the <a href="${DPA_URL}">Data Processing Agreement</a> (version ${DPA_VERSION}).</p>
${me.role === 'owner' ? `<form method="post" action="/app/dpa"><button class="btn btn-primary" type="submit">Accept for ${esc(biz.name)}</button></form>` : ''}</section>`;
}


const dollars = (c) => c ? (c / 100).toFixed(c % 100 ? 2 : 0) : '';
const hmIn = (m) => `${String(Math.floor(m / 60)).padStart(2, '0')}:${String(m % 60).padStart(2, '0')}`;
const clock = (m) => { const h = Math.floor(m / 60); return `${h % 12 || 12}:${String(m % 60).padStart(2, '0')} ${h < 12 ? 'am' : 'pm'}`; };

/** One service's options, in plain words and plain lines, folded under the service. */
function serviceOptions(s, biz, plans = []) {
  const o = s.o, who = eligible(biz, s), sel = (v, cur, label) => `<option value="${v}"${v === cur ? ' selected' : ''}>${label}</option>`;
  const said = [
    `Books ${who.length ? who.map((x) => biz.staff.find((y) => y.id === x)?.name).join(', ') : 'nobody yet'}`,
    o.unit === 'night' ? `nights, from ${o.nightsMin}` : o.unit === 'session' ? `${o.sessions.length} session${o.sessions.length === 1 ? '' : 's'}` : o.flexMax ? `${s.minutes} to ${o.flexMax} min` : '',
    o.starts ? 'set start times' : '', o.partyMax > 1 ? `up to ${o.partyMax}${o.perPerson ? ', priced each' : ''}` : '',
    o.place === 'client' ? "at the client's address" : o.place === 'route' ? 'pickup to dropoff' : '', o.fields.length ? `${o.fields.length} question${o.fields.length === 1 ? '' : 's'}` : '',
    o.category ? `tab: ${o.category}` : '', o.meet ? { in_person: 'in person', video: 'Google Meet', bridge: 'phone, Orrery rings', own: 'phone, you call' }[o.meet] : '',
    o.also ? `also books ${o.also.map((x) => biz.staff.find((y) => y.id === x)?.name).filter(Boolean).join(' or ')}` : '', o.leader ? `led by ${biz.staff.find((y) => y.id === o.leader)?.name || 'someone removed'}` : '',
    o.tiers.length ? 'prices by length' : '', o.pack ? `${o.pack.count}-class pack` : '', o.waitlist ? 'waitlist' : '', o.membersOnly ? 'members only' : '', o.memberCents != null ? `members $${dollars(o.memberCents) || 0}` : '',
    o.peak.length ? 'peak prices' : '', o.holdCents ? `$${dollars(o.holdCents)} hold` : '', o.waiver ? 'waiver' : '', o.repeatMax > 1 ? 'weekly repeats' : ''
  ].filter(Boolean).join(' · ');
  const box = (name, on, label) => `<label class="consent"><input type="checkbox" class="check" name="${name}"${on ? ' checked' : ''}>${label}</label>`;
  const ta = (name, value, label, help, rows = 3) => `<label class="field wide">${label}<textarea name="${name}" rows="${rows}" spellcheck="false">${esc(value)}</textarea><span class="small muted" style="font-weight:400">${help}</span></label>`;
  return `<details class="svc-opts" id="svc-${esc(s.id)}"><summary><span>Options</span> <span class="small muted">${esc(said)}</span></summary>
<form method="post" action="/app/setup/service/${esc(s.id)}/opts" class="opts">
<fieldset><legend>Who or what it books</legend><div class="checks">${biz.staff.map((x) => box(`who_${x.id}`, who.includes(x.id), `${esc(x.name)}${x.kind === 'resource' ? ` <span class="small muted">${x.capacity > 1 ? `${x.capacity} at once` : 'resource'}</span>` : ''}`)).join('')}</div>
<label class="field">Called on the booking page<input name="label" value="${esc(o.label)}" placeholder="With, Court, Room, Cabin"></label>
${biz.resources.length ? `<p class="small muted" style="margin:0">Also needs one of these at the same time (a court with the coach, a treatment room with the therapist):</p><div class="checks">${biz.resources.map((x) => box(`also_${x.id}`, (o.also || []).includes(x.id), esc(x.name))).join('')}</div>` : ''}
<label class="field">Led by (for classes at set times: they're busy then for everything else)<select name="leader"><option value="">Nobody in particular</option>${biz.people.map((x) => `<option value="${esc(x.id)}"${x.id === o.leader ? ' selected' : ''}>${esc(x.name)}</option>`).join('')}</select></label></fieldset>
<fieldset><legend>Booking page</legend><div class="form-grid"><label class="field">Tab<select name="category"><option value="">${biz.cats.length ? 'More' : 'No tabs yet (add them above)'}</option>${biz.cats.map((c) => `<option${c.name === o.category ? ' selected' : ''}>${esc(c.name)}</option>`).join('')}</select></label>
<label class="field">Happens<select name="meet"><option value="">As the business setting</option>${sel('in_person', o.meet, 'In person')}${sel('video', o.meet, 'On Google Meet')}${sel('bridge', o.meet, 'By phone: Orrery rings you, then the client')}${sel('own', o.meet, 'By phone: you call the client')}</select></label></div></fieldset>
<fieldset><legend>Time</legend><div class="form-grid">
<label class="field">Booked by<select name="unit">${sel('slot', o.unit, 'Start time')}${sel('night', o.unit, 'Nights (check-in to check-out)')}${sel('session', o.unit, 'Sessions on set dates')}${isOn(biz, 'orders') || o.unit === 'order' ? sel('order', o.unit, 'Ordered (no calendar)') : ''}</select></label>
<label class="field">Arrival window (minutes, 0 for a set time)<input type="number" name="window" min="0" max="720" value="${o.window}"></label>
<label class="field">Weekly repeats, up to (0 for none)<input type="number" name="repeatMax" min="0" max="26" value="${o.repeatMax}"></label></div>
${box('flex', o.flexMax > 0, 'Clients choose how long')}
<div class="form-grid" data-show="flex"><label class="field">Up to (minutes)<input type="number" name="flexMax" min="${s.minutes}" max="1440" value="${o.flexMax || s.minutes * 3}"></label><label class="field">In steps of (minutes)<input type="number" name="flexStep" min="5" max="240" value="${o.flexStep}"></label><label class="field">Each step adds ($)<input name="extra" inputmode="decimal" value="${dollars(o.extraCents)}"></label></div>
${ta('tiers', formatTiers(o.tiers), 'Prices by length (instead of steps)', 'One per line, and clients choose one: <code>2 hr $45</code> · <code>4 hr $70</code> · <code>8 hr $110</code>', 3)}
${ta('starts', formatStarts(o.starts), 'Set start times (leave empty to use your hours)', 'One line per day group: <code>Mon, Wed 6 pm, 7:30 pm</code>', 2)}
${ta('peak', formatPeak(o.peak), 'Peak prices', 'Replaces the price for starts in that time: <code>Mon-Fri 5 pm to 10 pm $40</code>', 2)}</fieldset>
<fieldset><legend>Party</legend><div class="form-grid"><label class="field">Up to (people or items)<input type="number" name="partyMax" min="1" max="500" value="${o.partyMax}"></label></div>${box('perPerson', o.perPerson, 'Price is for each one')}</fieldset>
<fieldset><legend>Class packs and waitlist</legend><div class="form-grid"><label class="field">Pack of (classes, empty for none)<input type="number" name="pack_count" min="2" max="200" value="${o.pack?.count || ''}"></label><label class="field">Pack price ($)<input name="pack_price" inputmode="decimal" value="${dollars(o.pack?.cents || 0)}"></label><label class="field">Use within (days)<input type="number" name="pack_days" min="1" max="1095" value="${o.pack?.days || 120}"></label></div>
${box('waitlist', o.waitlist, 'Full set times offer a waitlist; an opening is held for the first in line for two hours')}</fieldset>
<fieldset><legend>Members</legend><div class="form-grid"><label class="field">Member price ($, empty to use the plan's percent off)<input name="member_price" inputmode="decimal" value="${o.memberCents == null ? '' : dollars(o.memberCents) || '0'}"></label></div>${box('membersOnly', o.membersOnly, 'Members only: others see it, but only members can book it')}
${plans.length > 1 ? `<p class="small muted" style="margin:0">Only these memberships can book it (none ticked: any membership)</p><div class="checks">${plans.map((pl) => box(`plan_${pl.id}`, o.plans.includes(pl.id), pl.name)).join('')}</div>` : ''}
${box('hidden', o.hidden, "Hidden: only members who can book it see it, under its tab, once they add their code")}</fieldset>
<fieldset><legend>Where</legend><div class="form-grid"><label class="field">Happens<select name="place">${sel('here', o.place, 'At your place')}${sel('client', o.place, "At the client's address")}${sel('route', o.place, 'Pickup to dropoff (delivery, moving)')}</select></label>
<label class="field" data-show="away">Per mile ($)<input name="mile" inputmode="decimal" value="${dollars(o.mileCents)}"></label><label class="field" data-show="client">Free miles (travel only)<input type="number" name="freeMiles" min="0" value="${o.freeMiles}"></label><label class="field" data-show="route">Drive estimate without a Maps key (minutes)<input type="number" name="driveMinutes" min="0" value="${o.driveMinutes}"></label></div></fieldset>
<fieldset><legend>Questions on the booking form</legend>${ta('fields', formatFields(o.fields, Object.fromEntries(plans.map((pl) => [pl.name, pl.id]))), 'One per line', 'Examples: <code>Weight | number | lb | max 300 | quote over 150 | $0.25 per lb over 50</code> · <code>What it is | choice | Parcels, Furniture +$60 +30 min, Piano (quote), Hazardous (no)</code> · <code>Tests | multi | ISO 22196 +$278 member $195, JIS Z2801 +$278 member $195</code> · <code>Priority | choice | Normal, Rush +30% | for Corporate</code> · <code>Stairs | check | +$25 +15 min</code> · <code>Gate code | text | optional | note On the keypad</code> · <code>Samples | long</code> · a line <code>## Section name</code> puts a heading above the next questions', 4)}
${box('preview', o.preview, 'Show the filled form before it\'s sent (Preview, then Edit or Submit)')}</fieldset>
<fieldset data-unit="night"><legend>Nights</legend><div class="form-grid"><label class="field">Fewest nights<input type="number" name="nightsMin" min="1" value="${o.nightsMin}"></label><label class="field">Most nights<input type="number" name="nightsMax" min="1" value="${o.nightsMax}"></label><label class="field">Check-in<input type="time" name="checkin" value="${hmIn(o.checkin)}"></label><label class="field">Check-out<input type="time" name="checkout" value="${hmIn(o.checkout)}"></label></div>
<p class="small muted" style="margin:0">Buffer after (above) is the cleaning time between stays.</p></fieldset>
<fieldset data-unit="order"><legend>Orders</legend>${ta('orderNote', o.orderNote, 'What to do after ordering', 'Emailed with the order and shown on its page: where to send or drop off samples, how to pack them, turnaround.', 3)}${box('shareResults', o.shareResults, 'Clients may make a public link to their results')}${box('form', o.form, 'A form, not a sample: submitted, in review, reviewed (no labels, no shipping, files optional)')}${box('digital', o.digital, 'Digital: a course or a download, delivered by email or another system (no labels, nothing to send)')}${box('invoice', o.invoice, 'Can be paid by invoice (members whose plan allows it, when invoices are on)')}<label class="field" style="max-width:16rem">SKU<input name="sku" value="${esc(o.sku || '')}" maxlength="32" pattern="[A-Za-z0-9\-]{1,32}" placeholder="GOV-101"></label><span class="small muted">Optional. Orders for a service with a SKU appear in the order feed (Setup, Connections), so another system, such as a course platform, learns when they're paid or cancelled. Letters, digits and hyphens, up to 32.</span><p class="small muted" style="margin:0">Orders are paid in full when placed, or by invoice for plans that allow it. Use questions above for sample type, turnaround (Rush +$40) and the like; "People or items" sets how many samples can go on one order.</p></fieldset>
<fieldset data-unit="session"><legend>Sessions</legend>${ta('sessions', formatSessions(o.sessions), 'Dates', 'One per line: <code>2027-06-14, 5 days, 9 am to 3 pm, Week 1</code>', 3)}${box('guardian', o.guardian, 'Booked by a parent or guardian for children (asks them to confirm)')}</fieldset>
<fieldset><legend>Fees</legend>${ta('fees', formatFees(o.fees), 'Added to every booking', 'One per line: <code>Cleaning fee $90</code> · <code>Booking fee $5</code>', 2)}</fieldset>
<fieldset><legend>Rules</legend><div class="form-grid"><label class="field">Damage hold on the card ($, 0 for none; for each one when priced per person or item)<input name="hold" inputmode="decimal" value="${dollars(o.holdCents)}"></label></div>
${ta('waiver', o.waiver, 'Waiver clients sign by typing their name (leave empty for none)', 'Shown in full before booking; the signed text is kept with the booking.', 4)}</fieldset>
<button class="btn btn-primary btn-sm" type="submit">Save options</button></form></details>`;
}
// Only the parts of a service's options that apply to it: nights for stays, sessions for programs, miles when it travels.
// Logos and cover photos are resized in the browser before upload, keeping a logo's transparency.
const imgJs = `<script>document.querySelectorAll('form[data-img] input[type=file]').forEach(function(i){i.addEventListener('change',function(){var f=i.files[0];if(!f)return;var form=i.closest('form'),W=+form.dataset.w,H=+form.dataset.h,img=new Image();img.onload=function(){var r=Math.min(1,W/img.width,H/img.height),c=document.createElement('canvas');c.width=Math.round(img.width*r);c.height=Math.round(img.height*r);c.getContext('2d').drawImage(img,0,0,c.width,c.height);var d=c.toDataURL(form.dataset.type,0.85);if(d.indexOf('data:'+form.dataset.type)!==0)d=c.toDataURL('image/png');form.image.value=d;form.submit();};img.src=URL.createObjectURL(f);});});</script>`;
const optsJs = `<script>document.querySelectorAll('form.opts').forEach(function(f){if(!f.unit)return;function sync(){var u=f.unit.value,pl=f.place.value;
f.querySelectorAll('[data-unit]').forEach(function(e){e.hidden=e.dataset.unit!==u;});
f.querySelectorAll('[data-show]').forEach(function(e){var k=e.dataset.show;e.hidden=k==='flex'?!f.flex.checked:k==='away'?pl==='here':k==='client'?pl!=='client':k==='route'?pl!=='route':false;});}
f.addEventListener('change',sync);sync();});</script>`;
/** Connect email: the WordPress plugin, or a mailbox login. next: where to come back to (the setup guide). */
export function emailForms(biz, site = '', next = '', intro = true) {
  const nx = next ? `<input type="hidden" name="next" value="${esc(next)}">` : '';
  return biz.mail_url ? `<div class="actions"><span class="chip chip-good">${biz.mail_url.startsWith('smtp://') ? `From your mailbox: ${esc(biz.mail_from || '')} through ${esc(new URL(biz.mail_url).hostname)}` : `From your site: ${esc(new URL(biz.mail_url).host)}${biz.mail_from ? `, ${esc(biz.mail_from)}` : ''}`}</span><form method="post" action="/app/mail/remove" class="inline" onsubmit="return confirm('Disconnect? Your booking page goes offline and no booking emails are sent until you connect email again.')">${nx}<button class="btn btn-quiet btn-sm" type="submit">Disconnect</button></form></div>`
  : `${intro ? '<p class="small muted" style="margin:0">Booking emails go to your clients and team from your own address, so your booking page goes live once email is connected. Choose one.</p>' : ''}
<h4 style="margin:0;font-size:14px">On WordPress</h4><p class="small muted" style="margin:0">Install the <a href="https://arok.ai/orrery/orrery-wordpress.zip">Orrery plugin</a>. It sends through your site's existing mail and adds your booking page and Book button. Enter your site and the secret shown on the Orrery page in your WordPress menu; its Connect button fills in the site for you.</p>
<form method="post" action="/app/mail" class="form-grid">${nx}<label class="field">WordPress site<input name="site" type="text" inputmode="url" required placeholder="https://yoursite.com" value="${esc(site)}"></label><label class="field">Shared secret<input name="secret" type="password" required autocomplete="off"></label><button class="btn btn-quiet" type="submit">Connect</button></form>
<h4 style="margin:0;font-size:14px">Any other website</h4><p class="small muted" style="margin:0">Use your mailbox login from your email host (the outgoing or SMTP settings). Orrery sends a test to you first and saves nothing unless it arrives. The password is stored encrypted.</p>
<form method="post" action="/app/mail/smtp" class="form-grid">${nx}<label class="field">Mail server<input name="host" required placeholder="mail.yoursite.com" autocomplete="off"></label><label class="field">Port<select name="port"><option value="465">465 (SSL)</option><option value="587">587 (STARTTLS)</option><option value="2525">2525 (STARTTLS)</option></select></label><label class="field">Username<input name="user" required autocomplete="off" placeholder="you@yoursite.com"></label><label class="field">Password<input name="pass" type="password" required autocomplete="new-password"></label><label class="field">Send as<input name="from" type="email" placeholder="Same as username"></label><button class="btn btn-quiet" type="submit">Test and connect</button></form>`;
}

const AREAS = [['page', 'Page'], ['services', 'Services'], ['schedule', 'Schedule'], ['money', 'Business and money'], ['connections', 'Connections'], ['more', 'Modules and privacy']];
// Setup in six areas: one shows at a time (the one a link or a saved form points into), and the search box finds any
// setting here or in the page editor. Without JavaScript every area shows, one after another.
const EDITOR_FIND = [['Accent colour, light or dark, headings, corners', 'look'], ['Logo and cover photo', 'look'], ['Match your website\'s colours', 'look'], ['About, under your name', 'look'], ['Words on the booking form', 'text'], ['Tabs and the order of services', 'menu'], ['Service names, prices, lengths and options', 'menu'], ['Questions on the booking form', 'menu'], ['Book button', 'button'], ['Your own CSS', 'advanced'], ['Copy a page, earlier versions', 'advanced']];
const AREAS_JS = `<script>(function(){var root=document.querySelector('.areas');if(!root)return;root.classList.add('areas-js');
var tabs=document.querySelectorAll('.area-tabs a');function show(id){var el=id&&document.getElementById(id),a=el&&el.closest('[data-area]')||root.querySelector('[data-area]');
root.querySelectorAll('[data-area]').forEach(function(x){x.hidden=x!==a;});tabs.forEach(function(t){t.setAttribute('aria-current',String(t.dataset.tab===a.dataset.area));});
if(el&&el!==a)requestAnimationFrame(function(){scrollTo(0,el.getBoundingClientRect().top+scrollY-72);});}
show(location.hash.slice(1));addEventListener('hashchange',function(){show(location.hash.slice(1));});
var ed=${JSON.stringify(EDITOR_FIND)},q=document.getElementById('setup-find'),out=document.getElementById('setup-found'),items=[];
root.querySelectorAll('[data-area] h2, [data-area] h3, [data-area] label, [data-area] legend, [data-area] .ctl-label').forEach(function(n){var t=(n.firstChild&&n.firstChild.nodeType===3?n.firstChild.textContent:n.textContent).trim(),p=n.closest('[id]');if(t&&p&&t.length<90)items.push([t,'#'+p.id,n.closest('[data-area]').querySelector('.area-h').textContent]);});
ed.forEach(function(e){items.push([e[0],'/app/page#tab='+e[1],'Page editor']);});
q.addEventListener('input',function(){var v=q.value.trim().toLowerCase(),seen={},hits=v.length<2?[]:items.filter(function(i){var k=i[0]+i[1];if(seen[k]||i[0].toLowerCase().indexOf(v)<0)return false;return seen[k]=true;}).slice(0,8);
out.innerHTML=hits.map(function(h){return '<li><a href="'+h[1]+'">'+h[0].replace(/[&<>]/g,function(c){return{'&':'&amp;','<':'&lt;','>':'&gt;'}[c];})+'<span class="small muted"> '+h[2]+'</span></a></li>';}).join('')||(v.length>1?'<li class="small muted">Nothing called that. Try another word.</li>':'');out.hidden=!out.innerHTML;});
out.addEventListener('click',function(e){if(e.target.closest('a')){out.hidden=true;q.value='';}});})();</script>`;
/** Discount codes for orders: the list with uses and state, and a form to add one. */
function codesPanel(biz) {
  const now = nowTs(), list = biz.codes || [];
  const state = (c) => !c.active ? 'Off' : c.ends_at && c.ends_at < now ? 'Expired' : c.max_uses != null && c.uses >= c.max_uses ? 'Used up' : 'On';
  const rows = list.map((c) => `<li class="order-card"><span><strong style="font-variant-numeric:tabular-nums;letter-spacing:.04em">${esc(c.code)}</strong> ${c.pct}% off</span>
<span class="small muted">${c.uses}${c.max_uses != null ? ` of ${c.max_uses}` : ''} used${c.ends_at ? ` · through ${esc(fmtDay(c.ends_at, biz.tz))}` : ''} · ${state(c)}</span>
<form method="post" action="/app/setup/codes" class="inline"><input type="hidden" name="id" value="${esc(c.id)}"><button class="btn btn-quiet btn-sm" name="do" value="${c.active ? 'off' : 'on'}">${c.active ? 'Turn off' : 'Turn on'}</button></form></li>`).join('');
  return `<section class="panel" id="codes"><h2>Discount codes</h2>
<p class="small muted" style="margin:0">For orders. Clients type the code at checkout and see the price drop before they pay; at 100% off there is nothing to pay and the order is placed at once. A use counts when an order is placed.</p>
${rows ? `<ul class="order-list">${rows}</ul>` : ''}
<form method="post" action="/app/setup/codes" class="form-grid" style="align-items:end"><input type="hidden" name="do" value="add">
<label class="field">Code<input name="code" required maxlength="32" placeholder="FRIEND-100" autocomplete="off" style="text-transform:uppercase"></label>
<label class="field">Percent off<input type="number" name="pct" min="1" max="100" value="100" required></label>
<label class="field">Uses (blank: no limit)<input type="number" name="uses" min="1" placeholder="10"></label>
<label class="field">Last day (optional)<input type="date" name="ends"></label>
<button class="btn btn-primary" type="submit">Add code</button></form></section>`;
}

function setupPage(biz, base, me, flash, site = '', plans = [], templates = null) {
  const look = stripe.invoiceLook(biz);
  const tplOptions = [{ id: '', name: "Stripe's default" }, ...(templates || []), ...(look.template && !(templates || []).some((t) => t.id === look.template) ? [{ id: look.template, name: `${look.template} (saved)` }] : [])];
  const invoicesForm = biz.stripe_ready && isOn(biz, 'invoices') ? `<form method="post" action="/app/setup/invoices" class="ctl" id="invoices"><h3 style="margin:0">Invoices</h3>
<span class="ctl-row"><label class="field" style="max-width:12rem">Due in (days)<input type="number" name="days" min="1" max="90" value="${biz.invoice_days}"></label>
<label class="field" style="min-width:14rem">Template<select name="template">${tplOptions.map((t) => `<option value="${esc(t.id)}"${t.id === (look.template || '') ? ' selected' : ''}>${esc(t.name)}</option>`).join('')}</select></label></span>
<span class="small muted">${templates ? `Templates come from your Stripe Dashboard (Settings, Invoices, Template); make one there and it shows up here. Your logo and colors come from Stripe's Branding settings.` : "Couldn't load your Stripe templates just now; the saved choice stays. Your Stripe key needs Invoice rendering templates read."}</span>
<label class="field">Memo (on every invoice)<textarea name="memo" rows="2" maxlength="1000" placeholder="Thank you for your business.">${esc(look.memo || '')}</textarea></label>
<label class="field">Footer<textarea name="footer" rows="2" maxlength="1000" placeholder="Kestrel Analytical, 100 Main St, Midland MI">${esc(look.footer || '')}</textarea></label>
<label class="field">Custom fields (up to four, one per line as "Name: value")<textarea name="fields" data-rows="fields" rows="3" placeholder="Tax ID: 12-3456789
Payment terms: Net 30">${esc((look.fields || []).map((f) => `${f.name}: ${f.value}`).join('\n'))}</textarea></label>
<span class="ctl-row"><button class="btn btn-quiet btn-sm" type="submit">Save invoices</button></span>
<span class="small muted">Only where you allow it: tick "Can be paid by invoice" on a service, and on each membership choose whether its members may pay orders by invoice and whether its fee can be invoiced. Stripe makes the invoice on your account; Orrery emails the link. Your Stripe key needs Invoices, Products, Subscriptions and Invoice rendering templates write. Memberships keep the look they joined with.</span></form>` : '';
  // Arriving from the WordPress plugin's Connect link: the site is filled in and the page opens at Email.
  site = /^https:\/\/[a-z0-9.-]+(:\d+)?(\/[\w\-./]*)?$/i.test(String(site || '')) ? String(site) : '';
  const meetNow = biz.video ? 'video' : biz.call_mode !== 'off' ? biz.call_mode : 'in_person';
  const opt = (v, cur, label) => `<option value="${esc(v)}"${v === cur ? ' selected' : ''}>${esc(label)}</option>`;
  // Services are arranged and edited in the page editor; here, the list at a glance and a quick way to add one.
  const svc = biz.services.map((s) => `<div><span>${esc(s.name)}${s.o.off ? ' <span class="chip">Off</span>' : ''}</span><span class="small muted">${s.o.unit === 'night' ? 'a night' : s.o.unit === 'order' ? 'ordered' : s.o.unit === 'session' ? 'sessions' : `${s.minutes} min`}, ${esc(money(s.price_cents, biz.currency))}${s.o.category ? ` · ${esc(s.o.category)}` : ''} · <a href="/app/page#svc=${esc(s.id)}">Edit</a></span></div>`).join('');
  const hours = hoursGrid(biz);
  const locSel = (s) => biz.locations.length ? `<form method="post" action="/app/setup/staff/${esc(s.id)}/location" class="ctl"><label for="lo-${esc(s.id)}">Location</label><span class="ctl-row"><select id="lo-${esc(s.id)}" name="location"><option value="">Every location</option>${biz.locations.map((l) => `<option value="${esc(l.id)}"${l.id === s.location_id ? ' selected' : ''}>${esc(l.name)}</option>`).join('')}</select><button class="btn btn-quiet btn-sm" type="submit">Save</button></span></form>` : '';
  const resources = biz.resources.map((r) => `<div class="member"><form method="post" action="/app/setup/resource" class="member-ctl"><input type="hidden" name="id" value="${esc(r.id)}">
<span class="ctl"><label for="rn-${esc(r.id)}">Name</label><input id="rn-${esc(r.id)}" name="name" value="${esc(r.name)}" required maxlength="80"></span>
<span class="ctl"><label for="rc-${esc(r.id)}">How many can be booked at once</label><input id="rc-${esc(r.id)}" name="capacity" type="number" min="1" max="500" value="${r.capacity}" style="width:120px"></span>
${biz.locations.length ? `<span class="ctl"><label for="rl-${esc(r.id)}">Location</label><select id="rl-${esc(r.id)}" name="location"><option value="">Every location</option>${biz.locations.map((l) => `<option value="${esc(l.id)}"${l.id === r.location_id ? ' selected' : ''}>${esc(l.name)}</option>`).join('')}</select></span>` : ''}
<span class="ctl-row"><button class="btn btn-quiet btn-sm" type="submit">Save</button><button class="btn btn-quiet btn-sm" type="submit" formaction="/app/setup/staff/${esc(r.id)}/remove">Remove</button></span></form>
<p class="small muted" style="margin:0">Booked by: ${esc(biz.services.filter((x) => eligible(biz, x).includes(r.id)).map((x) => x.name).join(', ') || 'no service yet; tick it under a service\'s options')}</p></div>`).join('');
  const locations = biz.locations.map((l) => `<form method="post" action="/app/setup/location" class="member member-ctl"><input type="hidden" name="id" value="${esc(l.id)}">
<span class="ctl"><label>Name<input name="name" value="${esc(l.name)}" required maxlength="80"></label></span><span class="ctl" style="flex:1 1 260px"><label>Address<input name="address" value="${esc(l.address)}" maxlength="300"></label></span>
<span class="ctl"><label>Time zone<select name="tz">${ZONES.map((z) => `<option${z === (l.tz || biz.tz) ? ' selected' : ''}>${z}</option>`).join('')}</select></label></span>
<span class="ctl" style="flex:1 1 260px"><label>Hours (empty: your business hours)<textarea name="hours" data-rows="hours" rows="2" spellcheck="false" placeholder="Mon-Fri 9 am to 5 pm">${esc(formatHours(l.hours))}</textarea></label></span>
<span class="ctl-row"><button class="btn btn-quiet btn-sm" type="submit">Save</button><button class="btn btn-quiet btn-sm" type="submit" formaction="/app/setup/location/${esc(l.id)}/remove">Remove</button></span></form>`).join('');
  const geo = biz.geoOpts || {};
  const closures = (biz.closures || []).map((c) => `<div><span>${esc(c.staff_id ? biz.staff.find((x) => x.id === c.staff_id)?.name || 'Removed' : 'Everything')}: ${esc(fmtWhen(c.from_ts, biz.tz))} to ${esc(c.to_ts - c.from_ts >= 86400 - 3600 && fmtTime(c.to_ts, biz.tz) === '12:00 am' ? 'end of day' : fmtTime(c.to_ts, biz.tz))}${c.reason ? ` <span class="small muted">${esc(c.reason)}</span>` : ''}</span><form method="post" action="/app/close-time/${esc(c.id)}/remove" class="inline"><button class="btn btn-quiet btn-sm" type="submit">Reopen</button></form></div>`).join('');
  const team = biz.people.map((s) => `<div class="member">
<div class="member-head"><span class="member-name">${s.photo_v ? `<img class="avatar" src="/p/${esc(s.id)}?v=${s.photo_v}" alt="">` : ''}${esc(s.name)} <span class="small muted">${esc(s.email)}${s.role === 'owner' ? ', owner' : ''}</span></span><span class="actions">${s.google_token ? syncChip(s, s.id === me.id) : s.id === me.id ? '<a class="chip chip-warn" href="/app/google">Connect your Google Calendar</a>' : '<span class="chip">Google not connected yet</span>'}${s.id !== me.id ? `<form method="post" action="/app/setup/staff/${esc(s.id)}/remove" class="inline"><button class="btn btn-quiet btn-sm" type="submit">Remove</button></form>` : ''}</span></div>
<div class="member-ctl">${locSel(s)}<form method="post" action="/app/setup/staff/${esc(s.id)}/avail" class="ctl"><label for="av-${esc(s.id)}">Can be booked</label><span class="ctl-row">${availSelect(s, biz)}<button class="btn btn-quiet btn-sm" type="submit">Save</button></span></form>
<form method="post" action="/app/setup/staff/${esc(s.id)}/phone" class="ctl"><label for="ph-${esc(s.id)}">Mobile, for calls and texts</label><span class="ctl-row"><input id="ph-${esc(s.id)}" name="phone" type="tel" value="${esc(s.phone || '')}" placeholder="+1 801 555 0100"><button class="btn btn-quiet btn-sm" type="submit">Save</button></span></form>
<form method="post" action="/app/setup/staff/${esc(s.id)}/photo" class="ctl" data-photo><span class="ctl-label">Photo on the booking page</span><span class="ctl-row"><input type="hidden" name="photo"><label class="btn btn-quiet btn-sm">${s.photo_v ? 'Change photo' : 'Add photo'}<input type="file" accept="image/*" hidden></label>${s.photo_v ? '<button class="btn btn-quiet btn-sm" type="submit">Remove photo</button>' : ''}</span></form></div></div>`).join('');
  const snippet = `<a href="${base}/b/${biz.slug}" data-orrery>Book with ${biz.name}</a>\n<script src="${base}/embed.js" defer></script>`;
  const button = `<a href="${base}/b/${biz.slug}" data-orrery="button">Book</a>\n<script src="${base}/embed.js" defer></script>`;
  const bs = buttonSettings(biz.button), sel = (v, cur, label) => `<option value="${v}"${v === cur ? ' selected' : ''}>${label}</option>`;
  // Photos are squared and shrunk in the browser to a 256px WebP before upload, so nothing large reaches the server.
  const photoJs = `<script>document.querySelectorAll('[data-photo] input[type=file]').forEach(function(i){i.addEventListener('change',function(){var f=i.files[0];if(!f)return;var img=new Image();img.onload=function(){var c=document.createElement('canvas'),s=Math.min(img.width,img.height);c.width=c.height=256;c.getContext('2d').drawImage(img,(img.width-s)/2,(img.height-s)/2,s,s,0,0,256,256);var form=i.closest('form');form.photo.value=c.toDataURL('image/webp',0.82);form.submit();};img.src=URL.createObjectURL(f);});});</script>`;
  return page('Setup', 'Setup', `${dpaBanner(biz, me)}${checklist(biz, me.role === 'owner')}<div class="actions" style="justify-content:space-between"><h1 class="display" style="font-size:40px">Setup</h1>${me.role === 'owner' ? '<a class="btn btn-quiet btn-sm" href="/app/start">Open the setup guide</a>' : ''}</div>
<div class="setup-bar"><nav class="area-tabs" aria-label="Setup areas">${AREAS.map(([k, t]) => `<a href="#area-${k}" data-tab="${k}">${t}</a>`).join('')}</nav>
<div class="setup-find"><input type="search" id="setup-find" placeholder="Find a setting" aria-label="Find a setting" autocomplete="off"><ul id="setup-found" hidden></ul></div></div>
<div class="areas">
<div class="area" data-area="page" id="area-page"><h2 class="area-h">Page</h2>
<section class="panel" id="page"><div class="actions" style="justify-content:space-between;align-items:center"><h2>Your booking page</h2><a class="btn btn-primary btn-sm" href="/app/page">Open the page editor</a></div>
<p class="small muted" style="margin:0;max-width:70ch">Your look, logo, words, menu, services and Book button, edited beside a live preview. Changes wait in a draft until you publish them.</p>
<p class="small" style="margin:0"><a href="/b/${esc(biz.slug)}">${esc(base)}/b/${esc(biz.slug)}</a></p></section>
<section class="panel" id="embed"><h2>Put booking on your site</h2><p class="small muted" style="margin:0">On WordPress? Install the <a href="https://arok.ai/orrery/orrery-wordpress.zip">Orrery plugin</a> instead: it adds the booking form and Book buttons with a shortcode, and sends your booking emails from your site. Anywhere else, paste this where the booking form should appear. It takes on your site's font and colours, and without JavaScript it stays a link to your booking page.</p><pre class="code">${esc(snippet)}</pre>
</section>
</div>
<div class="area" data-area="services" id="area-services"><h2 class="area-h">Services</h2>
<section class="panel" id="services"><div class="actions" style="justify-content:space-between;align-items:center"><h2>Services</h2><a class="btn btn-quiet btn-sm" href="/app/page#tab=menu">Arrange tabs and services</a></div><p class="small muted" style="margin:0;max-width:70ch">Names, prices, tabs, questions and every option are in the <a href="/app/page#tab=menu">page editor</a>, beside a live preview of your booking page.</p>${svc ? `<div class="rows">${svc}</div>` : '<p class="muted" style="margin:0">No services yet. Add your first below, or start from examples.</p>'}
${(PRESETS[biz.trade] || PRESETS.custom).services.length ? `<form method="post" action="/app/setup/examples" class="inline"><button class="btn btn-quiet btn-sm" type="submit">Add the ${esc((PRESETS[biz.trade] || PRESETS.custom).label.toLowerCase())} examples</button></form><span class="small muted">Example services${(PRESETS[biz.trade] || {}).resources ? ' and resources' : ''} you can edit. Change the trade above to see another industry's.</span>` : ''}
<form method="post" action="/app/setup/service" class="form-grid"><label class="field">New service<input name="name" required placeholder="Cut and colour"></label><label class="field">Minutes${isOn(biz, 'orders') ? ' (0: ordered, no calendar)' : ''}<input type="number" name="minutes" value="60" min="${isOn(biz, 'orders') ? 0 : 5}" max="720"></label><label class="field">Price<input type="number" name="price" value="0.00" step="0.01" min="0"></label><label class="field">Buffer after<input type="number" name="buffer_after" value="0" min="0"></label><button class="btn btn-primary" type="submit">Add service</button></form></section>
${isOn(biz, 'memberships') ? membershipsPanel(biz, plans) : ''}
<section class="panel" id="resources"><h2>Courts, rooms and equipment</h2><p class="small muted" style="margin:0;max-width:70ch">Things clients book, rather than people: a court, a field, a studio, a van, a cabin, or a fleet. Set how many can be booked at once (six kayaks: 6; one court: 1). Then tick them under a service's options.</p>
${resources ? `<div class="rows">${resources}</div>` : ''}
<form method="post" action="/app/setup/resource" class="form-grid"><label class="field">New resource<input name="name" required placeholder="Court 1" maxlength="80"></label><label class="field">How many at once<input name="capacity" type="number" min="1" max="500" value="1"></label><button class="btn btn-quiet" type="submit">Add</button></form></section>
</div>
<div class="area" data-area="schedule" id="area-schedule"><h2 class="area-h">Schedule</h2>
<form method="post" action="/app/setup/hours" class="panel" id="hours"><h2>Hours</h2>${hours}<button class="btn btn-primary" type="submit">Save hours</button></form>
<section class="panel" id="closures"><h2>Close time</h2><p class="small muted" style="margin:0;max-width:70ch">Rain-out, repairs, a holiday: close a court, a person or everything. Bookings already in that time can stay, be refunded, or become credit; each client is emailed with your reason.</p>
${closures ? `<div class="rows">${closures}</div>` : ''}
<form method="post" action="/app/close-time" class="form-grid"><label class="field">What<select name="what"><option value="all">Everything</option>${biz.staff.map((x) => `<option value="${esc(x.id)}">${esc(x.name)}</option>`).join('')}</select></label><label class="field">Date<input type="date" name="date" required></label><label class="field">From (empty: all day)<input type="time" name="from"></label><label class="field">To<input type="time" name="to"></label>
<label class="field">Bookings in that time<select name="bookings"><option value="leave">Leave them</option><option value="credit">Cancel, give credit</option><option value="refund">Cancel and refund</option></select></label><label class="field">Reason, told to clients<input name="reason" maxlength="120" placeholder="Rain-out"></label><button class="btn btn-quiet" type="submit">Close</button></form></section>
<section class="panel" id="team"><h2>Team</h2><p class="small muted" style="margin:0;max-width:70ch">Google Calendar sync runs both ways. Bookings appear in each person's calendar with the client's details; moving one there moves it for the client. For when each person can be booked, choose: <strong>Business hours</strong>, with anything busy in Google (a dentist visit, a school run) blocking that time, or <strong>Open time from Google</strong>, where Orrery gives them a calendar called "${esc(biz.name)}: open for bookings" and only the timed events on it can be booked (all-day events don't count). Busy time on their main calendar blocks either way.</p><div class="rows">${team}</div><form method="post" action="/app/setup/staff" class="form-grid"><label class="field">Name<input name="name" required></label><label class="field">Email<input type="email" name="email" required></label><button class="btn btn-quiet" type="submit">Add to team</button></form></section>
<section class="panel" id="locations"><h2>Locations</h2><p class="small muted" style="margin:0;max-width:70ch">For a business in more than one place. Each location can have its own hours; people and resources belong to one location or work at all of them. With two or more, clients pick a location first.</p>
${locations ? `<div class="rows">${locations}</div>` : ''}
<form method="post" action="/app/setup/location" class="form-grid"><label class="field">New location<input name="name" required placeholder="Downtown" maxlength="80"></label><label class="field">Address<input name="address" maxlength="300"></label><button class="btn btn-quiet" type="submit">Add</button></form></section>
<form method="post" action="/app/setup/geo" class="panel" id="travel"><h2>Travel and delivery</h2><p class="small muted" style="margin:0;max-width:70ch">For services at the client's address or from pickup to dropoff. With your own Google Maps Platform key (Routes API turned on), Orrery works out driving distance and time and charges per mile as each service says. Without one, it uses your ZIP zones. Addresses go to Google only when your key is connected.</p>
<div class="form-grid"><label class="field">Where trips start (your base address)<input name="base" value="${esc(geo.base || '')}" maxlength="300"></label><label class="field">Farthest you go (miles, 0 for no limit)<input name="radius" type="number" min="0" max="1000" value="${geo.radius || 0}"></label></div>
<div class="form-grid"><label class="field">Google Maps Platform API key${biz.maps_key ? ' <span class="chip chip-good">Connected</span>' : ''}<input name="maps_key" type="password" autocomplete="off" placeholder="${biz.maps_key ? 'Leave empty to keep the connected key' : 'AIza...'}"></label>${biz.maps_key ? '<label class="consent" style="align-self:end"><input type="checkbox" class="check" name="remove_key">Disconnect the key</label>' : ''}</div>
<label class="field">ZIP zones<textarea name="zones" data-rows="zones" rows="3" spellcheck="false" placeholder="84101 84102 84103: $0&#10;84105 84106: $15 Travel, nearby">${esc(formatZones(geo.zones))}</textarea><span class="small muted" style="font-weight:400">One zone per line: ZIP codes, a colon, the fee, then an optional label. Addresses outside every zone are asked to request a quote.</span></label>
<button class="btn btn-primary" type="submit">Save</button></form>
</div>
<div class="area" data-area="money" id="area-money"><h2 class="area-h">Business and money</h2>
<form method="post" action="/app/setup/business" class="panel" id="rules"><h2>Business and money rules</h2>
<div class="form-grid" style="align-items:start"><label class="field">Business name<input name="name" value="${esc(biz.name)}" required></label><label class="field">Web address<span class="prefix-input"><span class="prefix" aria-hidden="true">${esc(new URL(base).host)}/b/</span><input name="slug" value="${esc(biz.slug)}" pattern="[a-z0-9\\-]{3,40}" aria-describedby="slug-note"></span><span id="slug-note" class="small muted" style="font-weight:400">Changing it breaks links already on your site.</span></label>
<label class="field">Trade<select name="trade">${Object.entries(TRADES).map(([k, t]) => opt(k, biz.trade, t.label)).join('')}</select></label><label class="field">Time zone<select name="tz">${ZONES.map((z) => opt(z, biz.tz, z.replace('_', ' '))).join('')}</select></label></div>
<div class="form-grid"><label class="field">Due when they book (%)<input type="number" name="pct" value="${biz.pct}" min="0" max="100"></label>
<label class="field">If they cancel in time, that payment is<select name="refund_rule">${opt('keep', biz.refund_rule, 'Non-refundable')}${opt('refund', biz.refund_rule, 'Refunded')}${opt('credit', biz.refund_rule, 'Credit for another visit')}</select></label>
<label class="field">In time means at least (hours)<input type="number" name="cutoff_hours" value="${biz.cutoff_hours}" min="0" max="720"></label></div>
<label class="consent"><input type="checkbox" class="check" name="noshow_full"${biz.noshow_full ? ' checked' : ''}>Charge the balance when someone doesn't show up</label>
<label class="field">Sessions happen<select name="meet">${opt('in_person', meetNow, 'In person')}${opt('video', meetNow, 'On Google Meet (link in every booking)')}${opt('bridge', meetNow, 'By phone: Orrery rings you, then connects the client')}${opt('own', meetNow, 'By phone: you call from your own phone system')}</select></label>
<p class="small muted" style="margin:0">Phone and video sessions are for consulting, coaching and similar work. Orrery isn't built for HIPAA-covered therapy or other health care.</p>
<div class="form-grid"><label class="field">Earliest booking (minutes ahead)<input type="number" name="lead_minutes" value="${biz.lead_minutes}" min="0"></label><label class="field">Book up to (days ahead)<input type="number" name="window_days" value="${biz.window_days}" min="1" max="365"></label>
<label class="field">Start times every<select name="step_minutes">${[5, 10, 15, 20, 30, 60].map((n) => opt(String(n), String(biz.step_minutes), `${n} minutes`)).join('')}</select></label></div>
<p class="small muted" style="margin:0">Clients read: ${esc(ruleText(biz))} Changing the trade applies its money defaults.</p>
<button class="btn btn-primary" type="submit">Save</button></form>
${codesPanel(biz)}
</div>
<div class="area" data-area="connections" id="area-connections"><h2 class="area-h">Connections</h2>
<section class="panel" id="connections"><h2>Connections</h2><div class="actions">${biz.stripe_ready ? '<span class="chip chip-good">Stripe connected</span>' : '<a class="btn btn-primary" href="/app/stripe">Connect Stripe</a>'}${me.google_token ? syncChip(me) : '<a class="btn btn-quiet" href="/app/google">Connect your Google Calendar</a>'}</div>
${invoicesForm}
${me.role === 'owner' ? `<form method="post" action="/app/setup/order-feed" class="ctl" id="order-feed"><h3 style="margin:0">Order feed</h3><span class="small muted" style="max-width:70ch">Lets another system, such as a course platform, read orders for services with a SKU: when each is paid, moves along or is cancelled. Server to server, with a key: <code>GET ${esc(base)}/v1/${esc(biz.slug)}/orders</code>.</span>
<span class="ctl-row">${biz.order_feed_hash ? '<span class="chip chip-good">Key set</span><button class="btn btn-quiet btn-sm" type="submit" name="do" value="create" onclick="return confirm(\'Replace the key? The old one stops working right away.\')">Replace key</button><button class="btn btn-quiet btn-sm" type="submit" name="do" value="remove" onclick="return confirm(\'Remove the key? Anything using it gets 401.\')">Remove key</button>' : '<button class="btn btn-quiet btn-sm" type="submit" name="do" value="create">Create a key</button>'}</span></form>
<form method="post" action="/app/setup/catalog-key" class="ctl" id="catalog-key"><h3 style="margin:0">Catalog</h3><span class="small muted" style="max-width:70ch">Lets another system, such as a course platform, put the products it sells on this page by SKU: each becomes a digital ordered service, with its name, price, sale and note kept in step. It never touches services without a SKU. Server to server, with a key: <code>PUT ${esc(base)}/v1/${esc(biz.slug)}/services/&lt;SKU&gt;</code>.</span>
<span class="ctl-row">${biz.catalog_hash ? '<span class="chip chip-good">Key set</span><button class="btn btn-quiet btn-sm" type="submit" name="do" value="create" onclick="return confirm(\'Replace the key? The old one stops working right away.\')">Replace key</button><button class="btn btn-quiet btn-sm" type="submit" name="do" value="remove" onclick="return confirm(\'Remove the key? Anything using it gets 401.\')">Remove key</button>' : '<button class="btn btn-quiet btn-sm" type="submit" name="do" value="create">Create a key</button>'}</span></form>` : ''}
${biz.stripe_ready && biz.services.some((x) => x.o.unit === 'order') ? `<form method="post" action="/app/setup/tax" class="ctl"><label class="consent"><input type="checkbox" class="check" name="on"${biz.stripe_tax ? ' checked' : ''}>Charge sales tax on orders with Stripe Tax</label><span class="ctl-row"><button class="btn btn-quiet btn-sm" type="submit">Save</button></span><span class="small muted">Set up Stripe Tax in your Stripe dashboard first (your address and where you're registered). Checkout then asks for the client's address and shows the tax before they pay.</span></form>` : ''}
<p class="small muted" style="margin:0">Card payments go to your own Stripe account. AROK.AI keeps 1% of what is collected; Stripe's fees are separate.</p>
${biz.twilio_sid ? `<div class="actions"><span class="chip chip-good">Twilio connected: ${esc(pretty(biz.twilio_from))}</span><form method="post" action="/app/twilio/remove" class="inline"><button class="btn btn-quiet btn-sm" type="submit">Disconnect Twilio</button></form></div>`
  : `<form method="post" action="/app/twilio" class="form-grid"><label class="field">Twilio Account SID<input name="sid" required pattern="AC[0-9a-fA-F]{32}" autocomplete="off"></label><label class="field">Auth Token<input name="token" type="password" required autocomplete="off"></label><label class="field">Twilio number<input name="from" type="tel" required placeholder="+1 801 555 0100"></label><button class="btn btn-quiet" type="submit">Connect Twilio</button></form>`}
<p class="small muted" style="margin:0">Twilio sends text reminders and places phone sessions from your own account and number; you pay Twilio directly. Use a number just for Orrery: clients who call it back are connected during their session. US texting needs your brand registered with Twilio (A2P 10DLC) first.</p>
<div id="email" style="display:grid;gap:12px;border-top:1px solid var(--line);padding-top:16px"><h3 style="margin:0;font-size:15px">Email</h3>
${emailForms(biz, site)}</div></section>
</div>
<div class="area" data-area="more" id="area-more"><h2 class="area-h">Modules and privacy</h2>
${me.role === 'owner' ? `<section class="panel" id="modules"><h2>Modules</h2><p class="small muted" style="margin:0;max-width:70ch">Parts of Orrery this page uses. Off hides one everywhere: here, the side panel and your public pages. Something in use, such as running memberships, has to finish first.</p>
<form method="post" action="/app/setup/modules" style="display:grid;gap:10px">${MODULES.map((m) => `<label class="consent"><input type="checkbox" class="check" name="${m.k}"${isOn(biz, m.k) ? ' checked' : ''}><span><strong>${esc(m.name)}</strong><br><span class="small muted">${esc(m.blurb)}</span></span></label>`).join('')}
<div class="actions"><button class="btn btn-primary btn-sm" type="submit">Save modules</button>${isOn(biz, 'sponsorships') ? '<a class="btn btn-quiet btn-sm" href="/app/sponsors">Sponsors</a>' : ''}</div></form></section>` : ''}
<section class="panel" id="privacy"><h2>Data and privacy</h2>
<p class="small muted" style="margin:0">Client details are deleted automatically 3 years after their last appointment, or 30 days after a booking that was never completed. ${biz.dpa_accepted_at ? `Data Processing Agreement version ${esc(biz.dpa_version)} accepted by ${esc(biz.dpa_accepted_by)}.` : ''} <a href="${DPA_URL}">Agreement</a> · <a href="${PRIVACY_URL}">Privacy policy</a></p>
<div class="actions"><a class="btn btn-quiet" href="/app/export">Download all data (JSON)</a></div>
<form method="post" action="/app/client" class="form-grid"><label class="field">A client asked for their data<input type="email" name="email" required placeholder="their email"></label><button class="btn btn-quiet" type="submit">Find client</button></form>
<form method="post" action="/app/close" class="form-grid" style="border-top:1px solid var(--line);padding-top:16px"><label class="field">Close ${esc(biz.name)}: type <strong>${esc(biz.slug)}</strong> to delete everything Orrery holds for it<input name="confirm" autocomplete="off"></label><button class="btn btn-quiet" type="submit">Close and delete</button></form>
<p class="small muted" style="margin:0">Closing disconnects calendars and deletes all bookings, clients and settings from Orrery. Download your data first. Your Stripe account and its payment records stay yours. Database backups expire within 30 days.</p></section>
</div>
</div>
${photoJs}${optsJs}${imgJs}${AREAS_JS}<link rel="stylesheet" href="/static/editor.css?v=${COMMIT}"><script src="/static/editor.js?v=${COMMIT}" defer></script>${site ? '<script>history.replaceState(null,"","#email");dispatchEvent(new HashChangeEvent("hashchange"));document.getElementById("email").scrollIntoView()</script>' : ''}`, flash, biz);
}
