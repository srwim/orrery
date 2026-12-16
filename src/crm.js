// Clients: everyone who booked, ordered, joined, bought a pack, waited for a place or asked for a quote, with what
// they did and what staff did with them. Leads are people who reached the business but haven't paid for anything;
// the pipeline is everyone with a stage, starting from a quote request. Staff email one client from their page.
// Marketing email is opt in twice: the owner turns it on (with the postal address the law asks for), and each
// client ticks an unticked box on the booking form. It goes out in batches from the business's own address, with an
// unsubscribe link, or is synced to the business's own Mailchimp audience or HubSpot account.
import { esc, html, id, nowTs, money, sign, verify, seal, unseal } from './util.js';
import { send } from './mail.js';
import { fmtWhen, fmtDay } from './time.js';
import { shell } from './pages.js';
import { marketing as settings, marketingOn } from './modules.js';
import { deleteBlocker } from './privacy.js';
import { checkSync, push } from './sync.js';
import { page } from './app.js';

const parse = (s, d) => { try { return s ? JSON.parse(s) : d; } catch { return d; } };
const str = (v, max) => String(v ?? '').trim().slice(0, max);
const DAY = 86400;
export const CAP = 500; // ponytail: marketing emails per business per day from its own address; past that, use Mailchimp or HubSpot
const BATCH = 40;       // per business per cron tick (every 5 minutes)
const QUIET_DAYS = 60;
export const STAGES = [['new', 'New'], ['contacted', 'Contacted'], ['quoted', 'Quoted'], ['won', 'Won'], ['lost', 'Lost']];
const STAGE = Object.fromEntries(STAGES);

// ---- Settings (marketingOn and askText live in modules.js, which the booking page loads) ------------------------
const saveSettings = (env, biz, patch) => env.DB.prepare('UPDATE businesses SET marketing = ? WHERE id = ?').bind(JSON.stringify({ ...settings(biz), ...patch }), biz.id).run();

// ---- Who is a client ----------------------------------------------------------------------------------------------
// Paid for something, or had it given: a booking that went ahead, an order, a membership, a class pack.
const IS_CLIENT = `(EXISTS (SELECT 1 FROM bookings b WHERE b.customer_id = c.id AND b.status IN ('confirmed', 'completed', 'no_show'))
  OR EXISTS (SELECT 1 FROM orders o WHERE o.customer_id = c.id AND o.status NOT IN ('held', 'cancelled'))
  OR EXISTS (SELECT 1 FROM members m WHERE m.customer_id = c.id AND m.status != 'pending')
  OR EXISTS (SELECT 1 FROM packs k WHERE k.customer_id = c.id AND k.status != 'held'))`;
const LAST_AT = `MAX(COALESCE((SELECT MAX(b.start_ts) FROM bookings b WHERE b.customer_id = c.id AND b.status IN ('confirmed', 'completed', 'no_show') AND b.start_ts <= ?2), 0),
  COALESCE((SELECT MAX(o.created_at) FROM orders o WHERE o.customer_id = c.id AND o.status NOT IN ('held', 'cancelled')), 0))`;
const NEXT_AT = "(SELECT MIN(b.start_ts) FROM bookings b WHERE b.customer_id = c.id AND b.status = 'confirmed' AND b.start_ts > ?2)";
// ponytail: membership renewals are paid in Stripe and not counted here; bookings, packs' bookings and orders are.
const SPENT = `(COALESCE((SELECT SUM(CASE WHEN p.kind = 'refund' THEN -p.amount_cents ELSE p.amount_cents END) FROM payments p JOIN bookings b ON b.id = p.booking_id
    WHERE b.customer_id = c.id AND ((p.kind IN ('now', 'balance', 'hold') AND p.status = 'paid') OR (p.kind = 'refund' AND p.status = 'refunded'))), 0)
  + COALESCE((SELECT SUM(o.price_cents + o.tax_cents) FROM orders o WHERE o.customer_id = c.id AND o.status NOT IN ('held', 'cancelled') AND (o.invoice_id IS NULL OR o.invoice_paid IS NOT NULL)), 0)
  + COALESCE((SELECT SUM(k.price_cents) FROM packs k WHERE k.customer_id = c.id AND k.status != 'held'), 0))`;
export const FILTERS = [['all', 'Everyone'], ['clients', 'Clients'], ['leads', 'Leads'], ['quiet', `Quiet ${QUIET_DAYS} days`], ['subscribed', 'Subscribed']];
const where = (show) => ({
  clients: ` AND ${IS_CLIENT}`,
  leads: ` AND NOT ${IS_CLIENT}`,
  quiet: ` AND ${IS_CLIENT} AND ${LAST_AT} < ?2 - ${QUIET_DAYS * DAY} AND ${NEXT_AT} IS NULL`,
  subscribed: ' AND c.marketing = 1'
}[show] || '');

/** People in the list: ?1 business, ?2 now, ?3 search (or null), then args for extra as ?4 on. */
async function people(env, biz, { show = 'all', q = '', limit = 200, extra = '', args = [] } = {}) {
  const base = `FROM customers c WHERE c.business_id = ?1 AND c.deleted_at IS NULL AND (?3 IS NULL OR c.name LIKE ?3 OR c.email LIKE ?3)${where(show)}${extra}`;
  const b = [biz.id, nowTs(), q ? `%${q.replace(/[%_]/g, '')}%` : null, ...args];
  // ponytail: per-client subqueries; fine to tens of thousands of clients, then precompute the totals
  const [rows, count] = await env.DB.batch([
    env.DB.prepare(`SELECT c.id, c.name, c.email, c.source, c.stage, c.marketing, c.created_at, c.seen_at, c.credit_cents, ${IS_CLIENT} AS client, ${LAST_AT} AS last_at, ${NEXT_AT} AS next_at, ${SPENT} AS spent,
        (SELECT COUNT(*) FROM bookings b WHERE b.customer_id = c.id AND b.status IN ('confirmed', 'completed', 'no_show') AND b.start_ts <= ?2) AS visits,
        (SELECT p.name FROM members m JOIN plans p ON p.id = m.plan_id WHERE m.customer_id = c.id AND m.status IN ('active', 'past_due') AND (m.ends_at IS NULL OR m.ends_at > ?2) LIMIT 1) AS plan
      ${base} ORDER BY MAX(${LAST_AT}, COALESCE(c.seen_at, 0), COALESCE(${NEXT_AT}, 0)) DESC, c.name LIMIT ${limit}`).bind(...b),
    env.DB.prepare(`SELECT COUNT(*) AS n ${base}`).bind(...b)
  ]);
  return { rows: rows.results, total: count.results[0].n };
}

const leadText = (c) => ({ quote: 'Asked for a quote', waitlist: 'On a waitlist' }[c.source] || (c.source ? 'Didn\'t finish checking out' : 'Lead'));
const chips = (c) => [
  c.client ? (c.plan ? `<span class="chip chip-good">${esc(c.plan)}</span>` : '') : `<span class="chip chip-warn">${esc(leadText(c))}</span>`,
  c.stage ? `<span class="chip chip-brass">${esc(STAGE[c.stage] || c.stage)}</span>` : '',
  c.marketing ? '<span class="chip">Subscribed</span>' : ''
].join('');

// ---- Contacts from the booking page -----------------------------------------------------------------------------
/**
 * Someone reached the business through the booking page. Makes their client record if there isn't one (waitlists and
 * quote requests have none), notes the time, records a quote request on their timeline and puts them in the pipeline,
 * and records marketing consent if they ticked the box and the business has marketing email on.
 */
export async function noteContact(env, biz, { name, email }, { source, news = false, quote = null } = {}) {
  const now = nowTs(), db = env.DB;
  let c = await db.prepare('SELECT id, marketing FROM customers WHERE business_id = ? AND email = ?').bind(biz.id, email).first();
  if (!c) {
    c = { id: id('cus'), marketing: 0 };
    await db.prepare('INSERT INTO customers (id, business_id, name, email, created_at, seen_at, source) VALUES (?, ?, ?, ?, ?, ?, ?)').bind(c.id, biz.id, name, email, now, now, source).run();
  } else await db.prepare('UPDATE customers SET seen_at = ?, source = COALESCE(source, ?) WHERE id = ?').bind(now, source, c.id).run();
  const stmts = [];
  if (quote) {
    stmts.push(db.prepare('INSERT INTO crm_events (id, business_id, customer_id, kind, body, at) VALUES (?, ?, ?, ?, ?, ?)').bind(id('ev'), biz.id, c.id, 'quote', JSON.stringify(quote), now));
    stmts.push(db.prepare("UPDATE customers SET stage = CASE WHEN stage IS NULL OR stage IN ('won', 'lost') THEN 'new' ELSE stage END WHERE id = ?").bind(c.id));
  }
  if (news && !c.marketing && marketingOn(biz)) stmts.push(...consent(db, biz.id, c.id, 1, { via: source }));
  if (stmts.length) await db.batch(stmts);
  return c.id;
}

/** Statements that subscribe (1) or unsubscribe (0) a client, with the change on their timeline. */
function consent(db, businessId, customerId, on, body, staffId = null) {
  const now = nowTs();
  return [
    db.prepare('UPDATE customers SET marketing = ?, marketing_at = ?, seen_at = ?, synced_at = NULL WHERE id = ?').bind(on, now, now, customerId), // NULL: Mailchimp or HubSpot hasn't heard yet
    db.prepare('INSERT INTO crm_events (id, business_id, customer_id, kind, body, staff_id, at) VALUES (?, ?, ?, ?, ?, ?, ?)').bind(id('ev'), businessId, customerId, on ? 'subscribed' : 'unsubscribed', JSON.stringify(body), staffId, now)
  ];
}

const unsubUrl = async (env, base, customerId) => `${base}/u/${await sign(env.SIGNING_KEY, { u: customerId }, 10 * 365 * DAY)}`;

// ---- Staff pages ------------------------------------------------------------------------------------------------
const nav = (now, marketing) => `<nav class="jump" aria-label="Clients">${[['/app/clients', 'List', 'list'], ['/app/clients/pipeline', 'Pipeline', 'pipeline'], ['/app/clients/email', 'Marketing email', 'email']]
  .map(([h, t, k]) => `<a href="${h}"${k === now ? ' aria-current="page"' : ''}>${t}${k === 'email' && !marketing ? ' (off)' : ''}</a>`).join('')}</nav>`;

async function listPage(env, biz, flash, show, q) {
  const { rows, total } = await people(env, biz, { show, q });
  const tz = biz.tz, cur = biz.currency;
  const line = (c) => [c.client ? `${c.visits} visit${c.visits === 1 ? '' : 's'}` : '', c.next_at ? `next ${fmtDay(c.next_at, tz)}` : c.last_at ? `last ${fmtDay(c.last_at, tz)}` : c.seen_at ? `seen ${fmtDay(c.seen_at, tz)}` : '',
    c.spent ? `${money(c.spent, cur)} spent` : '', c.credit_cents ? `${money(c.credit_cents, cur)} credit` : ''].filter(Boolean).join(' · ');
  const list = rows.map((c) => `<div><span style="display:grid;gap:2px;min-width:0"><a href="/app/client/${esc(c.id)}"><strong>${esc(c.name)}</strong></a><span class="small muted" style="overflow-wrap:anywhere">${esc(c.email)}</span></span>
<span class="actions" style="gap:8px">${chips(c)}<span class="small muted">${esc(line(c))}</span></span></div>`).join('');
  const tabs = FILTERS.map(([k, t]) => `<a href="/app/clients?show=${k}${q ? `&q=${encodeURIComponent(q)}` : ''}"${k === show ? ' aria-current="page"' : ''}>${t}</a>`).join('');
  return page('Clients', 'Clients', `<h1 class="display" style="font-size:40px">Clients</h1>${nav('list', marketingOn(biz))}
<form method="get" action="/app/clients" class="actions" role="search" style="align-items:end"><input type="hidden" name="show" value="${esc(show)}"><label class="field" style="flex:1;min-width:220px"><span class="sr-only">Search by name or email</span><input type="search" name="q" value="${esc(q)}" placeholder="Search by name or email"></label><button class="btn btn-quiet btn-sm" type="submit">Search</button></form>
<nav class="jump" aria-label="Which clients">${tabs}</nav>
${rows.length ? `<div class="rows">${list}</div>${total > rows.length ? `<p class="small muted">Showing the ${rows.length} most recent of ${total}. Search to find someone else.</p>` : ''}`
    : `<section class="panel"><h2>${q ? 'No one matches that' : show === 'all' ? 'No clients yet' : 'No one here yet'}</h2><p class="small muted" style="margin:0;max-width:70ch">${show === 'leads' ? 'Leads are people who asked for a quote, joined a waitlist or started checking out without paying. They stay 30 days after their last contact, or while they\'re subscribed.' : show === 'subscribed' ? 'People who ticked the box for news and offers on your booking page. Turn the box on under Marketing email.' : 'Everyone who books, orders, joins, waits for a place or asks for a quote appears here.'}</p></section>`}`, flash, biz);
}

async function pipelinePage(env, biz, flash) {
  const now = nowTs();
  const rows = (await env.DB.prepare(`SELECT c.id, c.name, c.email, c.stage, c.source, c.seen_at, c.marketing, ${IS_CLIENT} AS client,
      (SELECT e.body FROM crm_events e WHERE e.customer_id = c.id AND e.kind = 'quote' ORDER BY e.at DESC LIMIT 1) AS quote
    FROM customers c WHERE c.business_id = ?1 AND c.deleted_at IS NULL AND c.stage IS NOT NULL AND (c.stage NOT IN ('won', 'lost') OR c.seen_at > ?2 - ${30 * DAY})
    ORDER BY c.seen_at DESC LIMIT 300`).bind(biz.id, now).all()).results;
  const next = { new: 'contacted', contacted: 'quoted', quoted: 'won' };
  const card = (c) => `<li class="order-card"><a href="/app/client/${esc(c.id)}"><strong>${esc(c.name)}</strong></a><span class="small muted">${esc([parse(c.quote, {}).service, fmtWhen(c.seen_at, biz.tz)].filter(Boolean).join(' · '))}</span>${c.client ? '<span><span class="chip chip-good">Has booked</span></span>' : ''}
${next[c.stage] ? `<form method="post" action="/app/client/${esc(c.id)}/stage" class="inline"><input type="hidden" name="stage" value="${next[c.stage]}"><input type="hidden" name="next" value="/app/clients/pipeline"><button class="btn btn-quiet btn-sm" type="submit">Move to ${STAGE[next[c.stage]]}</button></form>` : ''}</li>`;
  return page('Pipeline', 'Clients', `<h1 class="display" style="font-size:40px">Clients</h1>${nav('pipeline', marketingOn(biz))}
<p class="small muted" style="margin:0;max-width:70ch">Quote requests start here as New. Add anyone else from their page. Won and Lost show for 30 days after the last change. Emailing someone in New moves them to Contacted.</p>
<div class="order-board">${STAGES.map(([k, t]) => `<section class="panel"><h2>${t} <span class="small muted">${rows.filter((c) => c.stage === k).length}</span></h2><ul class="order-list">${rows.filter((c) => c.stage === k).map(card).join('') || '<li class="small muted">None</li>'}</ul></section>`).join('')}</div>`, flash, biz);
}

/** A client's page: who they are, their numbers, everything they and staff did, email, stage, and their data. */
async function profilePage(env, biz, base, me, c, flash) {
  const db = env.DB, now = nowTs(), tz = biz.tz, cur = biz.currency;
  const one = (await people(env, biz, { extra: ' AND c.id = ?4', args: [c.id], limit: 1 })).rows[0] || { ...c, client: 0 };
  const [bk, ords, mems, pks, waits, evs] = await db.batch([
    db.prepare("SELECT b.id, b.start_ts, b.status, b.price_cents, b.qty, b.answers, s.name AS service FROM bookings b JOIN services s ON s.id = b.service_id WHERE b.customer_id = ? AND b.status != 'held' ORDER BY b.start_ts DESC LIMIT 200").bind(c.id),
    db.prepare("SELECT o.id, o.number, o.status, o.created_at, o.price_cents + o.tax_cents AS cents, o.answers, s.name AS service FROM orders o JOIN services s ON s.id = o.service_id WHERE o.customer_id = ? AND o.status != 'held' ORDER BY o.created_at DESC LIMIT 200").bind(c.id),
    db.prepare("SELECT p.name AS plan, m.status, m.source, m.created_at, m.ends_at FROM members m JOIN plans p ON p.id = m.plan_id WHERE m.customer_id = ? AND m.status != 'pending'").bind(c.id),
    db.prepare("SELECT k.total, k.used, k.price_cents, k.created_at, s.name AS service FROM packs k JOIN services s ON s.id = k.service_id WHERE k.customer_id = ? AND k.status != 'held'").bind(c.id),
    db.prepare('SELECT w.start_ts, w.status, w.created_at, s.name AS service FROM waitlist w JOIN services s ON s.id = w.service_id WHERE w.business_id = ? AND w.email = ?').bind(biz.id, c.email),
    db.prepare('SELECT e.kind, e.body, e.at, t.name AS staff FROM crm_events e LEFT JOIN staff t ON t.id = e.staff_id WHERE e.customer_id = ? ORDER BY e.at DESC LIMIT 200').bind(c.id)
  ]);
  const facts = (a) => { const f = parse(a, {}).fields || []; return f.length ? `<details><summary class="small">Their answers</summary><dl class="facts">${f.map((x) => `<div><dt>${esc(x.label)}</dt><dd>${esc(x.value)}</dd></div>`).join('')}</dl></details>` : ''; };
  const status = { confirmed: 'booked', completed: 'done', cancelled: 'cancelled', no_show: 'no-show' };
  const items = [
    ...bk.results.map((b) => ({ at: b.start_ts, title: `${b.service}${b.qty > 1 ? ` × ${b.qty}` : ''}`, meta: [fmtWhen(b.start_ts, tz), b.start_ts > now && b.status === 'confirmed' ? 'coming up' : status[b.status] || b.status, b.price_cents ? money(b.price_cents, cur) : ''], more: facts(b.answers) })),
    ...ords.results.map((o) => ({ at: o.created_at, title: `Order ${o.number}: ${o.service}`, href: `/app/order/${o.id}`, meta: [fmtWhen(o.created_at, tz), o.status.replace('_', ' '), o.cents ? money(o.cents, cur) : ''], more: facts(o.answers) })),
    ...mems.results.map((m) => ({ at: m.created_at, title: `Joined ${m.plan}`, meta: [fmtWhen(m.created_at, tz), m.source === 'manual' ? 'added by you' : 'through Stripe', m.status === 'cancelled' || (m.ends_at && m.ends_at <= now) ? 'ended' : m.ends_at ? `ends ${fmtDay(m.ends_at, tz)}` : m.status.replace('_', ' ')] })),
    ...pks.results.map((k) => ({ at: k.created_at, title: `Class pack: ${k.service}`, meta: [fmtWhen(k.created_at, tz), `${k.used} of ${k.total} used`, money(k.price_cents, cur)] })),
    ...waits.results.map((w) => ({ at: w.created_at, title: `Waitlist: ${w.service}`, meta: [`for ${fmtWhen(w.start_ts, tz)}`, w.status] })),
    ...evs.results.map((e) => {
      const b = parse(e.body, {}), by = e.staff ? `by ${e.staff}` : '';
      if (e.kind === 'quote') return { at: e.at, title: `Asked for a quote: ${b.service || ''}`, meta: [fmtWhen(e.at, tz)], more: (b.facts || []).length ? `<p class="small" style="margin:0;white-space:pre-wrap">${esc(b.facts.join('\n'))}</p>` : '' };
      if (e.kind === 'email') return { at: e.at, title: `Email: ${b.subject || ''}`, meta: [fmtWhen(e.at, tz), by, b.failed ? 'not sent' : ''], more: `<details><summary class="small">The message</summary><p class="small" style="margin:0;white-space:pre-wrap">${esc(b.text || '')}</p></details>` };
      if (e.kind === 'blast') return { at: e.at, title: `Marketing email: ${b.subject || ''}`, meta: [fmtWhen(e.at, tz)] };
      if (e.kind === 'stage') return { at: e.at, title: b.stage ? `Pipeline: ${STAGE[b.stage] || b.stage}` : 'Taken out of the pipeline', meta: [fmtWhen(e.at, tz), by] };
      return { at: e.at, title: e.kind === 'subscribed' ? 'Subscribed to news and offers' : 'Unsubscribed from news and offers', meta: [fmtWhen(e.at, tz), b.via === 'link' ? 'from the email link' : b.via === 'staff' ? by : b.via ? `when ${b.via === 'quote' ? 'asking for a quote' : `using the booking page (${b.via})`}` : ''] };
    })
  ].sort((a, b) => b.at - a.at);
  const timeline = items.map((i) => `<li class="order-card">${i.href ? `<a href="${esc(i.href)}"><strong>${esc(i.title)}</strong></a>` : `<strong>${esc(i.title)}</strong>`}<span class="small muted">${esc(i.meta.filter(Boolean).join(' · '))}</span>${i.more || ''}</li>`).join('');
  const numbers = [one.client ? `${one.visits || 0} visit${one.visits === 1 ? '' : 's'}` : '', one.next_at ? `next ${fmtWhen(one.next_at, tz)}` : one.last_at ? `last ${fmtDay(one.last_at, tz)}` : '',
    one.spent ? `${money(one.spent, cur)} spent` : '', c.credit_cents ? `${money(c.credit_cents, cur)} credit` : '', c.created_at ? `first seen ${fmtDay(c.created_at, tz)}` : ''].filter(Boolean).join(' · ');
  const blocker = await deleteBlocker(env, c.id);
  const stageForm = `<form method="post" action="/app/client/${esc(c.id)}/stage" class="actions" style="align-items:end"><label class="field">Pipeline<select name="stage"><option value="">Not in the pipeline</option>${STAGES.map(([k, t]) => `<option value="${k}"${k === c.stage ? ' selected' : ''}>${t}</option>`).join('')}</select></label><button class="btn btn-quiet btn-sm" type="submit">Save</button></form>`;
  return page(c.name, 'Clients', `<p class="small muted" style="margin:0"><a href="/app/clients">Clients</a></p>
<header style="display:grid;gap:8px"><h1 class="display" style="font-size:40px;margin:0">${esc(c.name)}</h1>
<p style="margin:0"><a href="mailto:${esc(c.email)}">${esc(c.email)}</a>${c.phone ? ` · <a href="tel:${esc(c.phone)}">${esc(c.phone)}</a>` : ''}</p>
<p class="actions" style="gap:8px;margin:0">${chips({ ...one, stage: c.stage, marketing: c.marketing })}<span class="small muted">${esc(numbers)}</span></p></header>
<section class="panel"><h2>Pipeline and email preferences</h2>${stageForm}
<p class="small muted" style="margin:0">${c.marketing ? `Subscribed to news and offers since ${esc(fmtDay(c.marketing_at, tz))}.` : c.marketing_at ? `Unsubscribed ${esc(fmtDay(c.marketing_at, tz))}. Only they can subscribe again, from your booking page.` : 'Not subscribed to news and offers. Only they can subscribe, from your booking page.'}</p>
${c.marketing ? `<form method="post" action="/app/client/${esc(c.id)}/unsubscribe" class="inline"><button class="btn btn-quiet btn-sm" type="submit">Unsubscribe them</button></form>` : ''}</section>
<section class="panel"><h2>History</h2>${timeline ? `<ul class="order-list">${timeline}</ul>` : '<p class="small muted" style="margin:0">Nothing yet.</p>'}</section>
<details class="panel" id="email"${flash && /^Add a subject/.test(flash) ? ' open' : ''}><summary><h2 style="display:inline">Email ${esc(c.name.split(' ')[0])}</h2></summary><p class="small muted" style="margin:0">Sent from ${esc(biz.mail_from || 'your business address')}; replies come to you (${esc(me.email)}). It's kept on their page.</p>
<form method="post" action="/app/client/${esc(c.id)}/email" class="form-grid"><label class="field wide">Subject<input name="subject" required maxlength="200"></label><label class="field wide">Message<textarea name="text" required rows="6" maxlength="10000"></textarea></label><div class="actions wide"><button class="btn btn-primary btn-sm" type="submit">Send</button></div></form></details>
<section class="panel"><h2>Their data</h2><p class="small muted" style="margin:0">Use these when a client asks you for their data or asks to be forgotten. Clients can also do this themselves at /d/${esc(biz.slug)}.</p>
<div class="actions"><a class="btn btn-quiet" href="/app/client/${esc(c.id)}/export">Download their data</a></div>
<form method="post" action="/app/client/${esc(c.id)}/fix" class="form-grid"><label class="field">Name<input name="name" value="${esc(c.name)}" required></label><label class="field">Email<input name="email" type="email" value="${esc(c.email)}" required></label><div class="actions"><button class="btn btn-quiet" type="submit">Correct their details</button></div></form>
${blocker ? `<p class="error" style="margin:0">${esc(blocker)}</p>` : `<form method="post" action="/app/client/${esc(c.id)}/delete" style="display:grid;gap:10px"><label class="consent"><input type="checkbox" class="check" name="sure" required>Delete ${esc(c.name)}'s name, email, phone and saved card. This can't be undone.</label><button class="btn btn-quiet" type="submit">Delete their details</button></form>`}</section>`, flash, biz);
}

async function emailPage(env, biz, me, flash) {
  const s = settings(biz), on = marketingOn(biz), owner = me.role === 'owner', now = nowTs();
  const counts = Object.fromEntries(await Promise.all(['all', 'clients', 'leads', 'quiet'].map(async (k) => [k, (await people(env, biz, { show: k, extra: ' AND c.marketing = 1', limit: 0 })).total])));
  const blasts = (await env.DB.prepare('SELECT b.*, t.name AS staff FROM blasts b LEFT JOIN staff t ON t.id = b.staff_id WHERE b.business_id = ? ORDER BY b.created_at DESC LIMIT 20').bind(biz.id).all()).results;
  const today = (await env.DB.prepare('SELECT COUNT(*) AS n FROM blast_to t JOIN blasts b ON b.id = t.blast_id WHERE b.business_id = ? AND t.sent_at > ?').bind(biz.id, now - DAY).first()).n;
  const aud = [['all', 'Everyone subscribed'], ['clients', 'Subscribed clients'], ['leads', 'Subscribed leads'], ['quiet', `Subscribed clients quiet ${QUIET_DAYS} days`]];
  const compose = on ? `<section class="panel" id="compose"><h2>Send an email</h2><p class="small muted" style="margin:0;max-width:70ch">It goes from ${esc(biz.mail_from || 'your business address')} in batches, at most ${CAP} a day (${today} sent in the last 24 hours). Each one ends with your postal address and an unsubscribe link. Only people who ticked the box get it.</p>
<form method="post" action="/app/clients/email" class="form-grid"><label class="field wide">To<select name="audience">${aud.map(([k, t]) => `<option value="${k}">${t} (${counts[k]})</option>`).join('')}</select></label>
<label class="field wide">Subject<input name="subject" required maxlength="200"></label><label class="field wide">Message<textarea name="text" required rows="10" maxlength="20000"></textarea></label>
<div class="actions wide"><button class="btn btn-quiet btn-sm" type="submit" name="test" value="1">Send a test to ${esc(me.email)}</button>${owner ? '<button class="btn btn-primary btn-sm" type="submit">Send to everyone chosen</button>' : '<span class="small muted">The owner sends to the list.</span>'}</div></form></section>` : '';
  const history = blasts.length ? `<section class="panel"><h2>Sent</h2><ul class="order-list">${blasts.map((b) => `<li class="order-card"><strong>${esc(b.subject)}</strong><span class="small muted">${esc([fmtWhen(b.created_at, biz.tz), b.audience, b.staff ? `by ${b.staff}` : '', `${b.sent} of ${b.total} sent`, b.failed ? `${b.failed} failed` : '', b.status === 'sending' ? 'still sending' : b.status === 'stopped' ? 'stopped' : ''].filter(Boolean).join(' · '))}</span>${b.status === 'sending' && owner ? `<form method="post" action="/app/clients/email/${esc(b.id)}/stop" class="inline"><button class="btn btn-quiet btn-sm" type="submit">Stop sending</button></form>` : ''}</li>`).join('')}</ul></section>` : '';
  const settingsForm = owner ? `<section class="panel" id="marketing"><h2>Marketing email</h2><p class="small muted" style="margin:0;max-width:70ch">Off by default. On, your booking page asks clients, with an unticked box, if they want news and offers. Marketing email must show a postal address where you get mail (a PO box is fine) and let people unsubscribe; Orrery adds both to every one.</p>
<form method="post" action="/app/clients/settings" class="form-grid"><label class="consent wide"><input type="checkbox" class="check" name="on"${s.on ? ' checked' : ''}>Ask clients on my booking page, and let me email the ones who say yes</label>
<label class="field wide">Postal address<input name="address" maxlength="200" value="${esc(s.address)}" placeholder="12 Main St, Denver, CO 80202"></label>
<label class="field wide">The box's wording<input name="ask" maxlength="200" value="${esc(s.ask)}" placeholder="${esc(`Email me news and offers from ${biz.name}. I can unsubscribe any time.`)}"></label>
<div class="actions wide"><button class="btn btn-primary btn-sm" type="submit">Save</button></div></form></section>
<section class="panel" id="sync"><h2>Mailchimp or HubSpot</h2><p class="small muted" style="margin:0;max-width:70ch">Send your subscribers to your own Mailchimp audience or HubSpot account and write your campaigns there. Every few minutes Orrery adds new subscribers and passes on unsubscribes, both ways round: an unsubscribe in Orrery unsubscribes them there too.</p>
${s.sync ? `<p style="margin:0">${s.sync === 'mailchimp' ? `Connected to Mailchimp${s.listName ? `, audience ${esc(s.listName)}` : ''}.` : 'Connected to HubSpot.'}${s.error ? ` <span class="error">${esc(s.error)}</span>` : ''}</p><form method="post" action="/app/clients/sync/remove" class="inline"><button class="btn btn-quiet btn-sm" type="submit">Disconnect</button></form>`
    : `<form method="post" action="/app/clients/sync" class="form-grid"><label class="field">Service<select name="kind"><option value="mailchimp">Mailchimp</option><option value="hubspot">HubSpot</option></select></label>
<label class="field wide">Mailchimp API key, or HubSpot private app token<input name="key" required autocomplete="off" maxlength="300"></label><label class="field wide">Mailchimp audience ID (not needed for HubSpot)<input name="list" maxlength="40" placeholder="a1b2c3d4e5"></label>
<p class="small muted wide" style="margin:0">Mailchimp: Profile, Extras, API keys, Create a key; the audience ID is under Audience, Settings, Audience name and defaults. HubSpot: Settings, Integrations, Private apps, with the scopes crm.objects.contacts.write and communication_preferences.write. The key is kept encrypted and never shown again.</p>
<div class="actions wide"><button class="btn btn-quiet btn-sm" type="submit">Connect</button></div></form>`}</section>` : '';
  return page('Marketing email', 'Clients', `<h1 class="display" style="font-size:40px">Clients</h1>${nav('email', on)}${compose}${history}${settingsForm}${!owner && !on ? '<section class="panel"><p class="small muted" style="margin:0">Marketing email is off. The owner can turn it on here.</p></section>' : ''}`, flash, biz);
}

// ---- Routes -----------------------------------------------------------------------------------------------------
/** Staff routes under /app/clients and /app/client/:id. Returns a Response, or null for app.js to carry on. */
export async function handleClients(env, req, biz, me, base, p, method, form, url, back) {
  const owner = me.role === 'owner', flash = url.searchParams.get('flash') || '';
  if (p === '/app/clients' && method === 'GET') {
    const show = FILTERS.some(([k]) => k === url.searchParams.get('show')) ? url.searchParams.get('show') : 'all';
    return html(await listPage(env, biz, flash, show, str(url.searchParams.get('q'), 100)));
  }
  if (p === '/app/clients/pipeline' && method === 'GET') return html(await pipelinePage(env, biz, flash));
  if (p === '/app/clients/email' && method === 'GET') return html(await emailPage(env, biz, me, flash));
  if (p === '/app/clients/settings' && method === 'POST' && owner) {
    const on = !!form.on, address = str(form.address, 200);
    if (on && !address) return back('/app/clients/email#marketing', 'Add your postal address: marketing email has to show one.');
    await saveSettings(env, biz, { on, address, ask: str(form.ask, 200) });
    return back('/app/clients/email#marketing', on ? 'Marketing email is on. Your booking page now asks, with an unticked box.' : 'Marketing email is off. The box is gone from your booking page; subscribers stay subscribed.');
  }
  if (p === '/app/clients/sync' && method === 'POST' && owner) {
    const kind = form.kind === 'hubspot' ? 'hubspot' : 'mailchimp', key = str(form.key, 300), list = str(form.list, 40);
    if (!key || (kind === 'mailchimp' && !list)) return back('/app/clients/email#sync', kind === 'mailchimp' ? 'Add the API key and the audience ID.' : 'Add the private app token.');
    const r = await checkSync(env, { sync: kind, list }, key);
    if (r.error) return back('/app/clients/email#sync', r.error);
    await env.DB.batch([
      env.DB.prepare('UPDATE businesses SET marketing = ?, marketing_key = ? WHERE id = ?').bind(JSON.stringify({ ...settings(biz), sync: kind, list, listName: r.name || '', error: '' }), await seal(env.SIGNING_KEY, key), biz.id),
      env.DB.prepare('UPDATE customers SET synced_at = NULL WHERE business_id = ?').bind(biz.id) // everyone with a choice on record goes across once
    ]);
    return back('/app/clients/email#sync', `Connected to ${kind === 'mailchimp' ? `Mailchimp${r.name ? `, audience ${r.name}` : ''}` : 'HubSpot'}. Subscribers go across within 5 minutes.`);
  }
  if (p === '/app/clients/sync/remove' && method === 'POST' && owner) {
    await env.DB.prepare('UPDATE businesses SET marketing = ?, marketing_key = NULL WHERE id = ?').bind(JSON.stringify({ ...settings(biz), sync: '', list: '', listName: '', error: '' }), biz.id).run();
    return back('/app/clients/email#sync', 'Disconnected. Contacts already there stay there.');
  }
  if (p === '/app/clients/email' && method === 'POST') {
    if (!marketingOn(biz)) return back('/app/clients/email', 'Turn marketing email on first.');
    const subject = str(form.subject, 200), text = str(form.text, 20000), show = ['all', 'clients', 'leads', 'quiet'].includes(form.audience) ? form.audience : 'all';
    if (!subject || !text) return back('/app/clients/email#compose', 'Add a subject and a message.');
    if (form.test) {
      const r = await send(env, { via: biz, to: me.email, subject: `[Test] ${subject}`, text: await footer(env, biz, base, text, null) });
      return back('/app/clients/email#compose', r.notSent ? 'Not sent: check your email under Setup, Connections, Email.' : `Test sent to ${me.email}. Its unsubscribe link is a sample.`);
    }
    if (!owner) return back('/app/clients/email', 'The owner sends to the list.');
    const { rows } = await people(env, biz, { show, extra: ' AND c.marketing = 1', limit: 100000 });
    if (!rows.length) return back('/app/clients/email#compose', 'No one subscribed is in that group yet.');
    const blastId = id('bl'), label = { all: 'everyone subscribed', clients: 'subscribed clients', leads: 'subscribed leads', quiet: `subscribed clients quiet ${QUIET_DAYS} days` }[show];
    const stmts = [env.DB.prepare('INSERT INTO blasts (id, business_id, subject, body, audience, total, staff_id, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?)').bind(blastId, biz.id, subject, text, label, rows.length, me.id, nowTs())];
    for (const r of rows) stmts.push(env.DB.prepare('INSERT INTO blast_to (blast_id, customer_id) VALUES (?, ?)').bind(blastId, r.id));
    for (let i = 0; i < stmts.length; i += 500) await env.DB.batch(stmts.slice(i, i + 500));
    return back('/app/clients/email', `Sending to ${rows.length} ${rows.length === 1 ? 'person' : 'people'}, ${BATCH} every 5 minutes, at most ${CAP} a day.`);
  }
  let m = /^\/app\/clients\/email\/([\w-]+)\/stop$/.exec(p);
  if (m && method === 'POST' && owner) {
    await env.DB.batch([
      env.DB.prepare("UPDATE blasts SET status = 'stopped', done_at = ? WHERE id = ? AND business_id = ? AND status = 'sending'").bind(nowTs(), m[1], biz.id),
      env.DB.prepare("UPDATE blast_to SET status = 'skipped' WHERE blast_id = ? AND status = 'pending'").bind(m[1])
    ]);
    return back('/app/clients/email', 'Stopped. No more of that email goes out.');
  }
  m = /^\/app\/client\/([\w-]+)(\/email|\/stage|\/unsubscribe)?$/.exec(p);
  if (!m || (!m[2] && method !== 'GET') || (m[2] && method !== 'POST')) return null;
  const c = await env.DB.prepare('SELECT * FROM customers WHERE id = ? AND business_id = ? AND deleted_at IS NULL').bind(m[1], biz.id).first();
  if (!c) return back('/app/clients', 'That client\'s details are deleted.');
  const to = `/app/client/${c.id}`, now = nowTs();
  if (!m[2]) return html(await profilePage(env, biz, base, me, c, flash));
  if (m[2] === '/email') {
    const subject = str(form.subject, 200), text = str(form.text, 10000);
    if (!subject || !text) return back(`${to}#email`, 'Add a subject and a message.');
    const r = await send(env, { via: biz, to: c.email, replyTo: me.email, subject, text });
    const stmts = [env.DB.prepare('INSERT INTO crm_events (id, business_id, customer_id, kind, body, staff_id, at) VALUES (?, ?, ?, ?, ?, ?, ?)').bind(id('ev'), biz.id, c.id, 'email', JSON.stringify({ subject, text, ...(r.notSent ? { failed: true } : {}) }), me.id, now)];
    if (!r.notSent) stmts.push(env.DB.prepare("UPDATE customers SET seen_at = ?, stage = CASE WHEN stage = 'new' THEN 'contacted' ELSE stage END WHERE id = ?").bind(now, c.id));
    await env.DB.batch(stmts);
    return back(to, r.notSent ? 'Not sent: your business email isn\'t working. Check Setup, Connections, Email. The message is kept on their page.' : `Sent to ${c.email}.`);
  }
  if (m[2] === '/stage') {
    const stage = STAGE[form.stage] ? form.stage : null;
    if (stage === c.stage) return back(to, '');
    await env.DB.batch([
      env.DB.prepare('UPDATE customers SET stage = ?, seen_at = ? WHERE id = ?').bind(stage, now, c.id),
      env.DB.prepare('INSERT INTO crm_events (id, business_id, customer_id, kind, body, staff_id, at) VALUES (?, ?, ?, ?, ?, ?, ?)').bind(id('ev'), biz.id, c.id, 'stage', JSON.stringify({ stage }), me.id, now)
    ]);
    return back(to, stage ? `${c.name}: ${STAGE[stage]}.` : `${c.name} is out of the pipeline.`);
  }
  if (m[2] === '/unsubscribe') {
    if (c.marketing) await env.DB.batch(consent(env.DB, biz.id, c.id, 0, { via: 'staff' }, me.id));
    return back(to, `${c.name} is unsubscribed.`);
  }
  return null;
}

// ---- Unsubscribe ------------------------------------------------------------------------------------------------
/** /u/<token>: the link in every marketing email. GET asks; POST (the button, or a mail app's one-click) unsubscribes. */
export async function unsubscribe(env, req, token) {
  const t = await verify(env.SIGNING_KEY, token);
  const c = t && await env.DB.prepare('SELECT c.id, c.email, c.marketing, c.business_id, b.name AS biz FROM customers c JOIN businesses b ON b.id = c.business_id WHERE c.id = ? AND c.deleted_at IS NULL').bind(t.u).first();
  const out = (h, s = 200) => html(shell({ title: 'Unsubscribe', body: `<main style="max-width:560px;margin:0 auto;padding:48px 24px;display:grid;gap:16px">${h}</main>`, head: '<meta name="robots" content="noindex">' }), s);
  if (!c) return out('<h1 style="margin:0">This link no longer works</h1><p class="muted" style="margin:0">Your details may already be deleted. Reply to the email to ask the business to stop.</p>', 404);
  if (req.method === 'POST') {
    if (c.marketing) await env.DB.batch(consent(env.DB, c.business_id, c.id, 0, { via: 'link' }));
    return out(`<h1 style="margin:0">You're unsubscribed</h1><p class="muted" style="margin:0">${esc(c.biz)} won't send news and offers to ${esc(c.email)}. Emails about your bookings and orders still come.</p>`);
  }
  return out(c.marketing ? `<h1 style="margin:0">Unsubscribe from ${esc(c.biz)}?</h1><p class="muted" style="margin:0">Stop news and offers to ${esc(c.email)}. Emails about your bookings and orders still come.</p><form method="post"><button class="btn btn-primary" type="submit">Unsubscribe</button></form>`
    : `<h1 style="margin:0">You're unsubscribed</h1><p class="muted" style="margin:0">${esc(c.biz)} doesn't send news and offers to ${esc(c.email)}.</p>`);
}

async function footer(env, biz, base, text, customerId) {
  const link = customerId ? await unsubUrl(env, base, customerId) : `${base}/u/sample`;
  return `${text}\n\n${biz.name}, ${settings(biz).address}\nYou're getting this because you asked ${biz.name} for news and offers. Unsubscribe: ${link}`;
}

// ---- Cron: sending and syncing ----------------------------------------------------------------------------------
/** Every 5 minutes: the next batch of each marketing email, then consent changes to Mailchimp or HubSpot. */
export async function crmTick(env, base) {
  const now = nowTs(), db = env.DB;
  const sending = (await db.prepare("SELECT * FROM blasts WHERE status = 'sending' ORDER BY created_at LIMIT 10").all()).results;
  const done = new Set();
  for (const b of sending) {
    if (done.has(b.business_id)) continue; // one batch per business per tick
    done.add(b.business_id);
    const biz = await db.prepare('SELECT * FROM businesses WHERE id = ?').bind(b.business_id).first();
    const sent = (await db.prepare('SELECT COUNT(*) AS n FROM blast_to t JOIN blasts x ON x.id = t.blast_id WHERE x.business_id = ? AND t.sent_at > ?').bind(b.business_id, now - DAY).first()).n;
    const room = Math.min(BATCH, CAP - sent);
    if (!biz || room <= 0) continue;
    const to = (await db.prepare("SELECT c.id, c.email, c.marketing, c.deleted_at FROM blast_to t JOIN customers c ON c.id = t.customer_id WHERE t.blast_id = ? AND t.status = 'pending' LIMIT ?").bind(b.id, room).all()).results;
    let ok = 0, failed = 0;
    for (const c of to) {
      if (!c.marketing || c.deleted_at || !marketingOn(biz)) { await db.prepare("UPDATE blast_to SET status = 'skipped' WHERE blast_id = ? AND customer_id = ?").bind(b.id, c.id).run(); continue; }
      const link = await unsubUrl(env, base, c.id);
      const r = await send(env, { via: biz, to: c.email, subject: b.subject, text: await footer(env, biz, base, b.body, c.id), listUnsubscribe: link });
      if (r.notSent) break; // the business's email is broken: Needs review says so, and the rest wait for the next tick
      await db.batch([
        db.prepare('UPDATE blast_to SET status = ?, sent_at = ? WHERE blast_id = ? AND customer_id = ?').bind(r.ok === false ? 'failed' : 'sent', now, b.id, c.id),
        ...(r.ok === false ? [] : [db.prepare('INSERT INTO crm_events (id, business_id, customer_id, kind, body, at) VALUES (?, ?, ?, ?, ?, ?)').bind(id('ev'), b.business_id, c.id, 'blast', JSON.stringify({ subject: b.subject, blast: b.id }), now)])
      ]);
      r.ok === false ? failed++ : ok++;
    }
    const left = (await db.prepare("SELECT COUNT(*) AS n FROM blast_to WHERE blast_id = ? AND status = 'pending'").bind(b.id).first()).n;
    await db.prepare(`UPDATE blasts SET sent = sent + ?, failed = failed + ?${left ? '' : ", status = 'done', done_at = ?"} WHERE id = ?`).bind(ok, failed, ...(left ? [] : [now]), b.id).run();
  }
  const syncing = (await db.prepare("SELECT * FROM businesses WHERE marketing_key IS NOT NULL AND json_extract(marketing, '$.sync') IN ('mailchimp', 'hubspot')").all()).results;
  for (const biz of syncing) {
    try {
      const rows = (await db.prepare('SELECT id, name, email, marketing, marketing_at FROM customers WHERE business_id = ? AND deleted_at IS NULL AND marketing_at IS NOT NULL AND synced_at IS NULL LIMIT 100').bind(biz.id).all()).results;
      if (!rows.length) continue;
      const r = await push(env, settings(biz), await unseal(env.SIGNING_KEY, biz.marketing_key), rows);
      if (r.error && !r.partial) { await saveSettings(env, biz, { error: r.error }); continue; }
      await db.batch([...rows.map((x) => db.prepare('UPDATE customers SET synced_at = ? WHERE id = ? AND marketing = ?').bind(now, x.id, x.marketing)),
        db.prepare('UPDATE businesses SET marketing = ? WHERE id = ?').bind(JSON.stringify({ ...settings(biz), error: r.error || '' }), biz.id)]);
    } catch (e) { console.log(`[crm] sync ${biz.id}: ${e.message}`); }
  }
}


