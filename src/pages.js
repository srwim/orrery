// Client-facing HTML: the booking page (server-rendered, crawlable), confirmation, manage-booking, embed script.
import { isOn, marketingOn, askText } from './modules.js';
import { esc, money } from './util.js';
import { fmtWhen, fmtDay, fmtTime, local } from './time.js';
import widgetSrc from './widget.client.js';
import widgetCss from './widget.css';
import { ruleText, phoneNeed, pretty, isReady, eligible, bookable, ahead, meetOf } from './bookings.js';
const sessionText = (biz, mode) => ({ video: 'You get a Google Meet link by email.', bridge: `At the start time we call you from ${pretty(biz.twilio_from)}.`, own: `${biz.name} calls you at the start time.`, in_person: '' }[mode] || '');
import { cancelOutcome } from './core.js';
import { priceText, priceVaries } from './opts.js';
import { perksText, intervalText, endsText, joinByInvoice } from './members.js';
import { STEP_TEXT, labelsHtml, flow, isForm, isDigital } from './orders.js';
// What the booking page offers: services someone active can take.
// What the public sees: hidden services appear only for members whose plan can book them (see memberExtras).
const offered = (biz) => biz.services.filter((s) => bookable(biz, s) && !s.o.hidden && !s.o.off);

export const PRIVACY_URL = 'https://arok.ai/orrery/privacy.html';
const FONTS = '<link rel="preload" href="/static/fonts/host-grotesk-400.woff2" as="font" type="font/woff2" crossorigin>';
const SCHEMA_TYPE = { hair: 'HairSalon', wellness: 'HealthAndBeautyBusiness', consulting: 'ProfessionalService', tattoo: 'TattooParlor', lessons: 'EducationalOrganization' };

/** Readable text colour on the business's accent. */
export function onAccent(hex) {
  const n = parseInt(hex.slice(1), 16), c = [(n >> 16) & 255, (n >> 8) & 255, n & 255].map((v) => { v /= 255; return v <= 0.03928 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4; });
  return 0.2126 * c[0] + 0.7152 * c[1] + 0.0722 * c[2] > 0.3 ? '#17161a' : '#fbf8f2';
}

export function shell({ title, description = '', theme = 'bone', accent, body, head = '', embed = false, heading = 'display' }) {
  const style = accent ? ` style="--accent:${esc(accent)};--on-accent:${onAccent(accent)}"` : '';
  return `<!doctype html><html lang="en" data-theme="${esc(theme)}" data-heading="${esc(heading)}"${style}><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1">
<title>${esc(title)}</title>${description ? `<meta name="description" content="${esc(description)}">` : ''}${FONTS}<link rel="stylesheet" href="/static/orrery.css">${head}</head>
<body${embed ? ' class="embed"' : ''}>${body}${embed ? '<script>new ResizeObserver(function(){parent.postMessage({orreryHeight:document.documentElement.scrollHeight},"*")}).observe(document.body)</script>' : ''}</body></html>`;
}

function jsonLd(biz, base) {
  const data = {
    '@context': 'https://schema.org', '@type': SCHEMA_TYPE[biz.trade] || 'LocalBusiness', name: biz.name, url: `${base}/b/${biz.slug}`,
    description: biz.about || undefined,
    makesOffer: offered(biz).map((s) => ({ '@type': 'Offer', price: (s.price_cents / 100).toFixed(2), priceCurrency: biz.currency.toUpperCase(), itemOffered: { '@type': 'Service', name: s.name, description: `${s.minutes} minutes` } }))
  };
  return `<script type="application/ld+json">${JSON.stringify(data).replace(/</g, '\\u003c')}</script>`;
}

const DAYS = ['Sunday', 'Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday'];
const hm = (m) => `${(Math.floor(m / 60) % 12) || 12}:${String(m % 60).padStart(2, '0')} ${m < 720 ? 'am' : 'pm'}`;

/** The floating Book button, from Setup. Unknown or missing values fall back to these defaults. */
export const BUTTON = { label: 'Book', color: '', shape: 'pill', size: 'regular', side: 'right', icon: true };
export function buttonSettings(raw) {
  let b = {};
  try { b = typeof raw === 'string' ? JSON.parse(raw) : raw || {}; } catch { b = {}; }
  const label = String(b.label || '').trim().slice(0, 40);
  return {
    label: label || BUTTON.label,
    color: /^#[0-9a-f]{6}$/i.test(b.color || '') ? b.color : '',
    shape: ['pill', 'rounded', 'square'].includes(b.shape) ? b.shape : BUTTON.shape,
    size: ['regular', 'large'].includes(b.size) ? b.size : BUTTON.size,
    side: ['right', 'left'].includes(b.side) ? b.side : BUTTON.side,
    icon: b.icon === undefined ? BUTTON.icon : !!b.icon
  };
}

/** Everything the widget needs, in one object: inline on Orrery's page, or from /v1/:slug/config elsewhere. */
/** One service as the booking form needs it. */
function widgetService(biz, s, plans) {
  const o = s.o;
  return { id: s.id, name: s.name, minutes: s.minutes, price: s.price_cents, who: eligible(biz, s), label: o.label, unit: o.unit,
    flexMax: o.flexMax, flexStep: o.flexStep, extra: o.extraCents, window: o.window, partyMax: o.partyMax, perPerson: o.perPerson,
    place: o.place, fields: o.fields.map(({ id, label, type, required, mustTick, unit, max, section, note, plans: only, perUnitCents, memberPerUnitCents, options }) => ({ id, label, type, required: required || mustTick, unit, max, section, note, plans: only, perUnit: perUnitCents, memberPerUnit: memberPerUnitCents,
      options: options.map((x) => ({ label: x.label, group: x.group || undefined, cents: x.cents, memberCents: x.memberCents, pct: x.pct, refuse: x.refuse, quote: x.quote })) })),
    nightsMin: o.nightsMin, nightsMax: o.nightsMax, checkin: o.checkin, checkout: o.checkout, hold: o.holdCents, waiver: o.waiver, repeatMax: o.repeatMax, guardian: o.guardian, peak: o.peak.length > 0, varies: priceVaries(o), tiers: o.tiers, pack: o.pack, waitlist: o.waitlist, also: !!o.also,
    category: o.category, phone: o.unit === 'order' ? 'none' : phoneNeed(biz, s), sessionText: o.unit === 'order' ? '' : sessionText(biz, meetOf(biz, s)), membersOnly: o.membersOnly || o.plans.length > 0, memberPrice: o.memberCents,
    only: plans.filter((p) => o.plans.includes(p.id)).map((p) => p.name), preview: o.preview, form: o.form, digital: o.digital, invoice: o.invoice, was: s.regular_cents, saleUntil: s.regular_cents ? o.sale.until : undefined, orderNote: o.unit === 'order' ? o.orderNote : '' };
}
const staffOut = (s, base) => ({ id: s.id, name: s.name, kind: s.kind, capacity: s.capacity, location: s.location_id, photo: s.photo_v ? `${base}/p/${s.id}?v=${s.photo_v}` : null });
/** Resources only hidden services use ("Webinar seats"): they'd give the service away, so they come with it. */
function hiddenOnly(biz) {
  const out = new Set(biz.services.filter((s) => s.o.hidden).flatMap((s) => eligible(biz, s)).filter((id) => biz.staff.some((x) => x.id === id && x.kind === 'resource')));
  for (const s of offered(biz)) for (const id of eligible(biz, s)) out.delete(id);
  return out;
}
// A tab shows when one of its services does, or one of its sub-tabs; a sub-tab carries its parent so the widget can nest it.
const visibleCats = (biz, list) => { const all = biz.cats || [], has = (c) => list.some((s) => s.o.category === c.name) || all.some((k) => k.parent === c.name && has(k)); return all.filter(has); };
/** What a member's code reveals: the hidden services their plan can book, and the tabs they sit under. */
export function memberExtras(biz, planId, plans = [], base = '') {
  const list = biz.services.filter((s) => bookable(biz, s) && !s.o.off && s.o.hidden && (s.o.membersOnly || s.o.plans.length) && (!s.o.plans.length || s.o.plans.includes(planId)));
  const extra = hiddenOnly(biz), ids = new Set(list.flatMap((s) => eligible(biz, s)));
  return { services: list.map((s) => widgetService(biz, s, plans)), categories: visibleCats(biz, list), staff: biz.staff.filter((s) => extra.has(s.id) && ids.has(s.id)).map((s) => staffOut(s, base)) };
}

export function widgetConfig(biz, base, plans = []) {
  const session = biz.video ? 'video' : biz.call_mode && biz.call_mode !== 'off' ? biz.call_mode : 'in_person';
  return {
    base, slug: biz.slug, name: biz.name, tz: biz.tz, currency: biz.currency, accent: biz.accent, theme: biz.theme,
    today: local(Math.floor(Date.now() / 1000), biz.tz).date, windowDays: biz.window_days,
    pct: biz.pct, refund: biz.refund_rule, cutoff: biz.cutoff_hours, ahead: ahead(biz.cutoff_hours), noshow: !!biz.noshow_full, rule: ruleText(biz),
    orderRule: `Orders are paid in full. ${{ refund: 'Cancel online before we receive your sample for a full refund.', credit: 'Cancel online before we receive your sample and it\'s kept as credit.', keep: 'Payment for an order is non-refundable.' }[biz.refund_rule]}`,
    services: offered(biz).map((s) => widgetService(biz, s, plans)),
    staff: biz.staff.filter((s) => !hiddenOnly(biz).has(s.id)).map((s) => staffOut(s, base)),
    locations: biz.locations.map((l) => ({ id: l.id, name: l.name, address: l.address, tz: l.tz || biz.tz })),
    categories: visibleCats(biz, offered(biz)), logo: logoUrl(biz, base) || null, codes: !!biz.has_codes,
    // Memberships people can join here (hand-added plans aren't sold), with what each gives in plain words.
    plans: (isOn(biz, 'memberships') ? plans : []).filter((p) => p.interval !== 'none').map((p) => ({ id: p.id, name: p.name, blurb: p.blurb || '', price: p.price_cents, interval: p.interval, perks: perksText(p, offered(biz), biz.currency), ...(joinByInvoice(biz, p) ? { invoiceDays: biz.invoice_days } : {}) })),
    members: plans.length > 0 && isOn(biz, 'memberships'),
    phone: phoneNeed(biz), sms: !!biz.twilio_sid, session,
    news: marketingOn(biz) ? askText(biz) : '', // the unticked box for marketing email (src/crm.js)
    sessionText: sessionText(biz, session),
    demo: !!biz.demo,
    button: buttonSettings(biz.button),
    ...pageLook(biz),
    ready: isReady(biz),
    privacy: PRIVACY_URL, data: `${base}/d/${biz.slug}`
  };
}

/** What the page editor set beyond colour: rewritten text, the business's own CSS and its corners (src/editor.js). */
function pageLook(biz) {
  const text = (() => { try { return JSON.parse(biz.page_text || '{}') || {}; } catch { return {}; } })();
  const look = (() => { try { return JSON.parse(biz.look || '{}') || {}; } catch { return {}; } })();
  return { ...(Object.keys(text).length ? { text } : {}), ...(biz.custom_css ? { css: biz.custom_css } : {}), ...(look.radius && look.radius !== 'soft' ? { radius: { round: '18px', square: '2px' }[look.radius] } : {}) };
}

export const WIDGET_JS = widgetSrc.replace('__CSS__', () => JSON.stringify(widgetCss));

export function bookingPage(biz, base, { embed = false, notice = '', offer = null, plans = [], cfg: given = null, after = '' } = {}) {
  const facts = offered(biz).map((s) => `<div><dt>${esc(s.name)}</dt><dd class="num">${esc(priceText(s, s.o, (c) => money(c, biz.currency)))}</dd></div>`).join('');
  // Group consecutive days with the same hours: "Tuesday to Saturday, 9:00 am to 6:00 pm".
  const runs = [];
  for (const d of [1, 2, 3, 4, 5, 6, 0]) {
    const h = biz.hours[d], last = runs.at(-1);
    if (h && last && last.h[0] === h[0] && last.h[1] === h[1] && last.to === (d + 6) % 7) last.to = d;
    else if (h) runs.push({ from: d, to: d, h });
  }
  const hours = runs.map((r) => `${DAYS[r.from]}${r.to !== r.from ? ` to ${DAYS[r.to]}` : ''}, ${hm(r.h[0])} to ${hm(r.h[1])}`).join('; ');
  const cfg = given || { ...widgetConfig(biz, base, plans), offer }, ed = (k) => given?.preview ? ` data-oe="${k}"` : ''; // the editor's preview marks what can be clicked to edit
  // A light skeleton in the page itself shows before the widget script runs.
  const skel = `<div class="widget-skel" aria-hidden="true"><span style="width:30%"></span><span style="height:132px"></span><span style="height:76px"></span><span style="height:96px"></span></div>`;
  const body = `
${embed ? '' : `<header class="biz-head${coverUrl(biz, base) ? ' has-cover' : ''}">${coverUrl(biz, base) ? `<img class="biz-cover" src="${esc(coverUrl(biz, base))}" alt=""${ed('look:cover')}>` : ''}<div class="wrap biz-head-in">${logoUrl(biz, base) ? `<img class="biz-logo" src="${esc(logoUrl(biz, base))}" alt=""${ed('look:logo')}>` : ''}<h1 class="display"${ed('look:name')}>${esc(biz.name)}</h1>${biz.about || given?.preview ? `<p class="lede"${ed('look:about')}>${esc(biz.about)}</p>` : ''}</div></header>`}
<main class="wrap book-page">
  ${notice ? `<p class="notice">${esc(notice)}</p>` : ''}
  <div id="orrery-widget" class="widget-host">${cfg.ready ? skel : `<p class="notice">${esc(biz.name)} is still setting up online booking.</p>`}</div>
  <noscript><p class="notice">Booking here needs JavaScript. You can also contact ${esc(biz.name)} directly.</p></noscript>
  <section class="book-about" aria-label="About ${esc(biz.name)}">
    <dl class="facts">${facts}${hours && biz.staff.some((s) => s.avail !== 'calendar') ? `<div><dt>Hours</dt><dd>${esc(hours)}</dd></div>` : ''}</dl>
    <section style="display:grid;gap:10px"><h2 style="margin:0;font-size:20px;font-weight:500">How paying works</h2><p class="muted" style="margin:0;max-width:60ch">${esc([offered(biz).some((x) => x.o.unit !== 'order') ? ruleText(biz) : '', offered(biz).some((x) => x.o.unit === 'order') ? cfg.orderRule : ''].filter(Boolean).join(' '))}</p></section>
  </section>
</main>
${embed ? '' : footer(biz)}
${cfg.ready ? `<script type="application/json" id="orrery-cfg">${JSON.stringify(cfg).replace(/</g, '\\u003c')}</script><script src="/static/book.js" defer></script>${after}` : ''}`;
  return shell({ title: `Book with ${biz.name}`, description: `${biz.about || `Book online with ${biz.name}.`} ${ruleText(biz)}`, theme: biz.theme, accent: biz.accent, heading: biz.heading, body, head: jsonLd(biz, base), embed });
}

/** The plan as a timeline, matching the widget: what was paid, the last moment to cancel, what comes later. */
function timeline(b, tz) {
  const r = JSON.parse(b.rules), cur = b.currency, items = [];
  if (b.now_cents > 0 || b.credit_used > 0) items.push(['now', 'Paid at booking', r.pct === 100 ? 'Paid in full' : { keep: 'Deposit, non-refundable', refund: 'Refundable deposit', credit: 'Deposit' }[r.refund_rule], money(b.now_cents, cur) + (b.credit_used ? ` + ${money(b.credit_used, cur)} credit` : '')]);
  else items.push(['now', 'Today', 'Nothing paid online', money(0, cur)]);
  if (b.now_cents > 0 && r.refund_rule !== 'keep') items.push(b.start_ts - r.cutoff_hours * 3600 <= b.created_at
    ? ['cut', `Within ${r.cutoff_hours} hours`, 'Booked inside the cancellation window, so the payment is kept if you cancel', '']
    : ['cut', fmtWhen(b.start_ts - r.cutoff_hours * 3600, tz) + (b.start_ts - r.cutoff_hours * 3600 <= Math.floor(Date.now() / 1000) ? ' (passed)' : ''), r.refund_rule === 'refund' ? 'Last moment to cancel for a full refund' : 'Last moment to cancel and keep it as credit', '']);
  if (b.balance_cents > 0) items.push(['later', fmtWhen(b.end_ts, tz), b.now_cents > 0 ? 'Balance, charged to the same card' : 'Pay at your appointment', money(b.balance_cents, cur)]);
  return `<ol class="tl">${items.map(([k, when, what, amt]) => `<li class="${k}"><span class="node"></span><span><span class="when">${esc(when)}</span><span class="what">${esc(what)}</span></span><span class="amt">${esc(amt)}</span></li>`).join('')}</ol>`;
}

const gstamp = (ts) => new Date(ts * 1000).toISOString().replace(/[-:]/g, '').replace(/\.\d{3}/, '');
// The business's brand on every page a client sees; Orrery is one credit line in the footer.
export const logoUrl = (biz, base) => biz.logo_v ? `${base}/a/${biz.slug}/logo?v=${biz.logo_v}` : '';
const coverUrl = (biz, base) => biz.cover_v ? `${base}/a/${biz.slug}/cover?v=${biz.cover_v}` : '';
const credit = '<a class="credit" href="https://arok.ai/orrery/">Bookings by Orrery</a>';
const footer = (biz) => `<footer class="site-foot"><span>${esc(biz.name)}</span><span><a href="/d/${esc(biz.slug)}">Your data</a> · <a href="${PRIVACY_URL}">Privacy</a> · ${credit}</span></footer>`;
/** An order's page for the client: status steps, what to do next, labels to print (not for forms or digital orders), result files, cancel and share. */
export function orderPage(biz, base, o, files, notice = '') {
  // Result files reach the client only once staff mark the results ready.
  if (!['ready', 'closed'].includes(o.status)) files = [];
  const opts = (() => { try { return JSON.parse(o.service_opts || '{}'); } catch { return {}; } })();
  const f = flow(opts), form = isForm(opts), digital = isDigital(opts), at = f.steps.indexOf(o.status), cur = o.currency, paid = o.price_cents + o.tax_cents;
  const steps = o.status === 'cancelled' ? '' : `<ol class="order-steps">${f.steps.map((k, i) => `<li class="${i < at ? 'done' : i === at ? 'now' : ''}">${esc(f.text[k])}</li>`).join('')}</ol>`;
  const a = (() => { try { return JSON.parse(o.answers || '{}'); } catch { return {}; } })();
  const shareUrl = o.share_token ? `${base}/r/${o.share_token}` : '';
  const body = `<main class="wrap order-page">
${notice ? `<p class="notice">${esc(notice)}</p>` : ''}
<header style="display:grid;gap:8px"><p class="small muted" style="margin:0">${form ? 'Reference' : 'Order'} ${esc(o.number)} · ${esc(fmtWhen(o.created_at, o.tz))}</p><h1 class="display">${esc(o.service_name)}${o.qty > 1 ? ` <span class="qty">× ${o.qty}</span>` : ''}</h1><p class="${o.status === 'cancelled' ? 'error' : 'muted'}" style="margin:0">${esc(f.text[o.status])}</p></header>
${steps}
${o.status === 'held' ? '<p class="muted">Your payment is still going through. This page updates in a moment.</p>' : ''}
${files.length ? `<section><h2>${form ? 'Documents' : 'Results'}</h2><ul class="history">${files.map((f) => `<li><span><strong>${esc(f.name)}</strong><span class="muted">${esc(fmtWhen(f.created_at, o.tz))}</span></span><a class="btn btn-quiet btn-sm" href="/o/${esc(o.token)}/file/${esc(f.id)}">Download</a></li>`).join('')}</ul>
${opts.shareResults ? `<form method="post" action="/o/${esc(o.token)}/share" class="share-row">${shareUrl ? `<p class="small" style="margin:0">Anyone with this link can see and download these results: <a href="${esc(shareUrl)}">${esc(shareUrl)}</a></p><input type="hidden" name="on" value=""><button class="btn btn-quiet btn-sm" type="submit">Turn off the public link</button>` : '<p class="small muted" style="margin:0">Need to show these to someone else? Make a link anyone can open; you can turn it off any time.</p><input type="hidden" name="on" value="1"><button class="btn btn-quiet btn-sm" type="submit">Make a public link</button>'}</form>` : ''}</section>` : ''}
${form && (a.fields || []).length ? `<section><h2>Your answers</h2><dl class="facts">${a.fields.map((x) => `<div><dt>${esc(x.label)}</dt><dd style="white-space:pre-line">${esc(x.value)}</dd></div>`).join('')}</dl></section>` : ''}
${['ordered', 'received', 'in_progress'].includes(o.status) && opts.orderNote ? `<section><h2>${form ? 'What happens next' : 'What to do next'}</h2><p style="white-space:pre-line;margin:0">${esc(opts.orderNote)}</p></section>` : ''}
${o.status === 'ordered' ? `<div class="actions">${form || digital ? '' : `<a class="btn btn-primary" href="/o/${esc(o.token)}/labels" target="_blank" rel="noopener">Print labels</a>`}<form method="post" action="/o/${esc(o.token)}/cancel" class="inline" onsubmit="return confirm('${form ? 'Withdraw this?' : 'Cancel this order?'}')"><button class="btn btn-quiet" type="submit">${form ? 'Withdraw' : 'Cancel order'}</button></form></div>` : ''}
${o.invoice_id ? `<section><h2>Invoice</h2><p style="margin:0">${esc(money(o.price_cents, cur))} · ${o.invoice_paid ? `paid ${esc(fmtWhen(o.invoice_paid, o.tz))}` : o.status === 'cancelled' ? 'cancelled' : `due ${esc(fmtWhen(o.invoice_due, o.tz))}`}</p>${!o.invoice_paid && o.status !== 'cancelled' && o.invoice_url ? `<p style="margin:10px 0 0"><a class="btn btn-primary" href="${esc(o.invoice_url)}" rel="noopener">Pay the invoice</a></p>` : ''}</section>`
  : paid ? `<section><h2>Paid</h2><p style="margin:0">${esc(money(paid, cur))}${o.tax_cents ? ` <span class="muted">including ${esc(money(o.tax_cents, cur))} tax</span>` : ''}</p></section>` : ''}
</main>`;
  return brandShell(biz, base, { title: `${biz.name}: order ${o.number}`, head: `<meta name="robots" content="noindex">${o.status === 'held' ? '<meta http-equiv="refresh" content="4">' : ''}`, body });
}

/** The public results page a client chose to share: the order, the business and the files, nothing about the client. */
export function resultsPage(biz, base, o, files) {
  const body = `<main class="wrap order-page"><header style="display:grid;gap:8px"><p class="small muted" style="margin:0">Results shared from ${esc(biz.name)}</p><h1 class="display">${esc(o.service_name)}</h1><p class="muted" style="margin:0">Order ${esc(o.number)} · ordered ${esc(fmtDay(o.created_at, o.tz))}</p></header>
<ul class="history">${files.map((f) => `<li><span><strong>${esc(f.name)}</strong><span class="muted">Added ${esc(fmtDay(f.created_at, o.tz))}</span></span><a class="btn btn-quiet btn-sm" href="/r/${esc(o.share_token)}/file/${esc(f.id)}">Download</a></li>`).join('')}</ul>
<p class="small muted" style="margin:0">These files came from ${esc(biz.name)} and are shared by the person who ordered them.</p></main>`;
  return brandShell(biz, base, { title: `${biz.name}: shared results`, head: '<meta name="robots" content="noindex">', body });
}

/** Labels to print and stick on each sample. */
export function labelsPage(biz, base, o) {
  return shell({ title: `Labels for order ${o.number}`, theme: 'bone', head: '<meta name="robots" content="noindex"><style>html,body{background:#fff}.labels{display:grid;grid-template-columns:repeat(auto-fill,minmax(3.4in,1fr));gap:.2in;padding:.3in}.label{display:flex;gap:12px;align-items:center;border:1px dashed #999;border-radius:8px;padding:10px;break-inside:avoid;color:#000}.label .qr{width:1.1in;flex:none}.label div:last-child{display:grid;gap:2px;font-size:13px}.label strong{font-size:18px;letter-spacing:.06em}.no-print{padding:.3in .3in 0;display:flex;gap:12px;align-items:center}@media print{.no-print{display:none}}</style>',
    body: `<div class="no-print"><button class="btn btn-primary" onclick="print()">Print</button><span class="small muted">One label per sample. Staff scan the code when your sample arrives.</span></div><div class="labels">${labelsHtml(o, base)}</div>` });
}

/** A member's page: their plan, visits left this month, their code, and every booking with the business. */
export function memberPage(biz, base, v, notice = '') {
  const { m } = v, cur = biz.currency, tz = biz.tz;
  const state = !v.current ? `Ended${m.ends_at ? ` ${fmtDay(m.ends_at, tz)}` : ''}` : m.status === 'past_due' ? 'The last payment didn\'t go through. Update your card to keep your membership.' : endsText(m, tz) || 'Active';
  const row = (b) => `<li><span><strong>${esc(b.service)}</strong><span class="muted">${esc(fmtWhen(b.start_ts, tz))}, ${esc(b.with_name)}</span></span><span class="muted">${b.status === 'cancelled' ? 'Cancelled' : b.status === 'no_show' ? 'Missed' : b.member_visits ? 'Included' : esc(money(b.price_cents, cur))}${b.status === 'confirmed' && b.end_ts > Date.now() / 1000 ? ` · <a href="/m/${esc(b.manage_token)}">Change or cancel</a>` : ''}</span></li>`;
  const body = `<main class="wrap member-page">
${notice ? `<p class="notice">${esc(notice)}</p>` : ''}
<header style="display:grid;gap:8px"><p class="small muted" style="margin:0">${esc(m.name)}, your membership</p><h1 class="display">${esc(m.plan_name)}</h1><p class="${m.status === 'past_due' ? 'error' : 'muted'}" style="margin:0">${esc(state)}</p></header>
<section class="member-grid">
  ${v.current && m.k.visits ? `<div class="member-stat"><span class="big">${m.k.visits === -1 ? 'Unlimited' : v.left}</span><span class="muted">${m.k.visits === -1 ? 'included visits' : `of ${m.k.visits} included visits left this month`}</span></div>` : ''}
  ${v.current ? `<div class="member-stat"><span class="code">${esc(m.code)}</span><span class="muted">Your member code. On the booking form, choose "Member? Add your code" and use it with ${esc(m.email)}.</span></div>` : ''}
</section>
${v.perks.length ? `<ul class="member-perks">${v.perks.map((x) => `<li>${esc(x)}</li>`).join('')}</ul>` : ''}
<div class="actions">${v.current ? `<a class="btn btn-primary" href="/b/${esc(biz.slug)}">Book</a>` : ''}${m.source === 'stripe' && m.stripe_customer ? `<a class="btn btn-quiet" href="/b/${esc(biz.slug)}/member/billing?t=${esc(m.token)}">${m.status === 'past_due' ? 'Update your card' : 'Card, invoices or cancel'}</a>` : ''}</div>
${v.upcoming.length ? `<section><h2>Coming up</h2><ul class="history">${v.upcoming.map(row).join('')}</ul></section>` : ''}
${v.orders.length ? `<section><h2>Orders</h2><ul class="history">${v.orders.map((o) => `<li><span><strong>${esc(o.service)}${o.qty > 1 ? ` × ${o.qty}` : ''}</strong><span class="muted">Order ${esc(o.number)}, ${esc(fmtWhen(o.created_at, tz))}</span></span><span class="muted">${esc(STEP_TEXT[o.status])} · <a href="/o/${esc(o.token)}">${o.status === 'ready' || o.status === 'closed' ? 'Results' : 'Details'}</a></span></li>`).join('')}</ul></section>` : ''}
<section><h2>History</h2>${v.past.length ? `<ul class="history">${v.past.map(row).join('')}</ul>` : '<p class="muted">Nothing yet. Your bookings with us show here.</p>'}</section>
</main>`;
  return brandShell(biz, base, { title: `${biz.name}: your membership`, head: '<meta name="robots" content="noindex">', body });
}

/** Leaving a waitlist from its email link: a button, so mail scanners that open links can't take anyone off. */
export function leavePage(biz, base, w, left) {
  const body = left ? `<h1 class="display" style="font-size:40px">You've left the waitlist.</h1><p><a href="/b/${esc(biz.slug)}">Book another time</a></p>`
    : w ? `<h1 class="display" style="font-size:40px">Leave the waitlist?</h1><p>${esc(w.service_name)}, ${esc(fmtWhen(w.start_ts, w.tz))}. If a place opens, it goes to the next person instead.</p><form method="post"><input type="hidden" name="w" value="${esc(w.token)}"><button class="btn btn-primary" type="submit">Leave the waitlist</button></form>`
    : `<h1 class="display" style="font-size:40px">You're not on this waitlist.</h1><p>You may have left already, or the class has passed. <a href="/b/${esc(biz.slug)}">See what's open</a></p>`;
  return brandShell(biz, base, { title: `${biz.name}: waitlist`, head: '<meta name="robots" content="noindex">', body: `<main class="wrap" style="max-width:640px;padding-block:56px;display:grid;gap:16px">${body}</main>` });
}

function brandShell(biz, base, { title, body, head = '' }) {
  const logo = logoUrl(biz, base);
  const bar = `<header class="wrap brand-bar"><a href="/b/${esc(biz.slug)}" class="brand-link">${logo ? `<img class="brand-logo" src="${esc(logo)}" alt="${esc(biz.name)}">` : `<span class="brand-text">${esc(biz.name)}</span>`}</a></header>`;
  return shell({ title, theme: biz.theme, accent: biz.accent, heading: biz.heading, body: bar + body + footer(biz), head });
}

const ORBIT = `<svg class="orbit-mark" viewBox="0 0 96 96" aria-hidden="true"><g transform="rotate(-24 48 48)"><ellipse cx="48" cy="48" rx="44" ry="17" fill="none" stroke="var(--line-strong)" stroke-width="1.2"/></g><circle cx="48" cy="48" r="14" fill="var(--accent)"/><g transform="rotate(-24 48 48)"><circle class="planet" r="4.5" fill="var(--text)"><animateMotion dur="1.6s" fill="freeze" calcMode="spline" keyPoints="0;0.5" keyTimes="0;1" keySplines=".16 1 .3 1" path="M92,48 A44,17 0 1,1 4,48 A44,17 0 1,1 92,48"/></circle></g></svg>`;

/** How the session happens, for the client's confirmation and manage pages. */
function howLine(b) {
  return b.meet_url ? `<p class="how">Join on Google Meet: <a href="${esc(b.meet_url)}">${esc(b.meet_url.replace(/^https:\/\//, ''))}</a></p>`
    : b.call_mode === 'bridge' && b.client_phone ? `<p class="how">${esc(b.staff_name)} calls you at ${esc(pretty(b.client_phone))} from ${esc(pretty(b.twilio_from))} at the start time.</p>`
    : b.call_mode === 'own' && b.client_phone ? `<p class="how">${esc(b.staff_name)} calls you at ${esc(pretty(b.client_phone))} at the start time.</p>` : '';
}

export function donePage(biz, b, state, base) {
  let body;
  if (state === 'confirmed' || state === 'completed') {
    const how = howLine(b);
    const g = new URL('https://calendar.google.com/calendar/render');
    g.search = new URLSearchParams({ action: 'TEMPLATE', text: `${b.service_name} with ${biz.name}`, dates: `${gstamp(b.start_ts)}/${gstamp(b.end_ts)}`, details: `Change or cancel: ${base}/m/${b.manage_token}` }).toString();
    body = `<div class="done-hero">${ORBIT}<p class="kicker">${esc(biz.name)}</p><h1 class="display">You're booked.</h1>
      <p class="done-when"><span class="display">${esc(fmtDay(b.start_ts, biz.tz))}</span> <span>${esc(fmtTime(b.start_ts, biz.tz))}</span></p>
      <p class="muted" style="margin:0">${esc(b.service_name)} with ${esc(b.staff_name)}. A confirmation is on its way to ${esc(b.client_email)}.</p>${how}
      <div class="actions"><a class="btn btn-primary" href="${base}/m/${esc(b.manage_token)}/invite.ics">Add to your calendar</a><a class="btn btn-quiet" href="${esc(g.toString())}" target="_blank" rel="noopener">Google Calendar</a><a class="btn btn-quiet" href="${base}/m/${esc(b.manage_token)}">Change or cancel</a></div></div>
      <section class="done-plan"><h2>What you pay, and when</h2>${timeline(b, biz.tz)}</section>`;
  } else if (state === 'held') {
    body = `<div class="done-hero">${ORBIT}<h1 class="display">Confirming your payment.</h1><p class="muted" style="margin:0">This page refreshes on its own in a moment.</p></div>`;
  } else {
    body = `<p class="notice">This booking was not completed and nothing was charged. <a href="${base}/b/${esc(biz.slug)}">Pick a time again</a>.</p>`;
  }
  return brandShell(biz, base, { title: `${biz.name}: booking`, head: `<meta name="robots" content="noindex">${state === 'held' ? '<meta http-equiv="refresh" content="4">' : ''}`, body: `<main class="wrap done-page">${body}</main>` });
}

export function managePage(biz, b, base, message = '') {
  const rules = JSON.parse(b.rules), now = Math.floor(Date.now() / 1000);
  const out = cancelOutcome({ rules, start: b.start_ts, now, nowPaid: b.now_cents, creditUsed: b.credit_used });
  const effect = out.refund ? `${money(out.refund, biz.currency)} goes back to your card.` : out.credit ? `${money(out.credit, biz.currency)} is kept as credit for your next visit.` : b.now_cents ? (out.late ? 'It is inside the cancellation window, so the deposit is kept.' : 'The deposit is non-refundable.') : 'Nothing was paid, so nothing is charged.';
  const active = b.status === 'confirmed';
  const state = { cancelled: 'This booking is cancelled.', completed: 'This visit is complete.', no_show: 'This booking was marked as missed.', held: 'This booking was never completed.' }[b.status] || '';
  const body = `<main class="wrap done-page">
  <div class="done-hero"><p class="kicker">${esc(biz.name)}</p><h1 class="display">Your booking</h1>
    <p class="done-when"><span class="display">${esc(fmtDay(b.start_ts, biz.tz))}</span> <span>${esc(fmtTime(b.start_ts, biz.tz))}</span></p>
    <p class="muted" style="margin:0">${esc(b.service_name)} with ${esc(b.staff_name)}.${state ? ` ${esc(state)}` : ''}</p>
    ${active ? howLine(b) : ''}
    ${message ? `<p class="notice" role="status">${esc(message)}</p>` : ''}
    <div class="actions">${active ? `<a class="btn btn-primary" href="${base}/m/${esc(b.manage_token)}/invite.ics">Add to your calendar</a>` : `<a class="btn btn-primary" href="${base}/b/${esc(biz.slug)}">Book again</a>`}</div></div>
  <section class="done-plan"><h2>What you pay, and when</h2>${timeline(b, biz.tz)}</section>
  ${active ? `<form method="post" action="${base}/m/${esc(b.manage_token)}/cancel" class="done-cancel"><h2>Need to cancel?</h2><p class="muted" style="margin:0">If you cancel now: ${esc(effect)} To change the time, cancel and book again, or reply to your confirmation email.</p><button class="btn btn-quiet" type="submit">Cancel this booking</button></form>` : ''}
  <p class="small muted" style="margin:0"><a href="${base}/d/${esc(biz.slug)}">Download or delete your data</a> · <a href="${PRIVACY_URL}">Privacy</a></p>
</main>`;
  return brandShell(biz, base, { title: `${biz.name}: your booking`, body, head: '<meta name="robots" content="noindex">' });
}

/** Clients ask for their data by email; the link proves they own the address. */
export function dataRequestPage(biz, message = '') {
  const body = `<main class="wrap" style="max-width:640px;padding-block:48px;display:grid;gap:20px">
  <h1 class="display" style="font-size:40px">Your data with ${esc(biz.name)}</h1>
  <p class="lede">Download what Orrery holds about you for ${esc(biz.name)}, or delete it. We'll email a private link to the address you booked with.</p>
  ${message ? `<p class="notice" role="status">${esc(message)}</p>` : `<form method="post" action="/d/${esc(biz.slug)}" style="display:grid;gap:12px">
    <label class="field" for="email">Email you booked with<input id="email" name="email" type="email" required autocomplete="email"></label>
    <button class="btn btn-primary" type="submit">Email me a link</button></form>`}
  <p class="small muted" style="margin:0">How Orrery handles your details: <a href="${PRIVACY_URL}">privacy policy</a>.</p>
</main>`;
  return brandShell(biz, '', { title: `${biz.name}: your data`, body, head: '<meta name="robots" content="noindex">' });
}

export function dataManagePage(biz, client, token, { blocker = '', message = '' } = {}) {
  const body = `<main class="wrap" style="max-width:640px;padding-block:48px;display:grid;gap:20px">
  <h1 class="display" style="font-size:40px">Your data with ${esc(biz.name)}</h1>
  ${message ? `<p class="notice" role="status">${esc(message)}</p>` : ''}
  ${client ? `<section class="panel"><h2>Download</h2><p class="small muted" style="margin:0">Your name, email, bookings and payments with ${esc(biz.name)}, as a JSON file.</p>
    <a class="btn btn-quiet" href="/d/${esc(biz.slug)}/export?t=${encodeURIComponent(token)}">Download my data</a></section>
  <section class="panel"><h2>Delete</h2><p class="small muted" style="margin:0">Removes your name, email, phone and saved card. Booking and payment amounts stay with ${esc(biz.name)} without your details, for their accounts. This can't be undone.</p>
    ${blocker ? `<p class="error" style="margin:0">${esc(blocker)}</p>` : `<form method="post" action="/d/${esc(biz.slug)}/delete" style="display:grid;gap:10px"><input type="hidden" name="t" value="${esc(token)}">
    <label class="consent"><input type="checkbox" class="check" name="sure" required>I understand this can't be undone</label><button class="btn btn-quiet" type="submit">Delete my data</button></form>`}</section>` : ''}
</main>`;
  return brandShell(biz, '', { title: `${biz.name}: your data`, body, head: '<meta name="robots" content="noindex">' });
}
