// Client-facing HTML: the booking page (server-rendered, crawlable), confirmation, manage-booking, embed script.
import { esc, money } from './util.js';
import { fmtWhen, local, addDays } from './time.js';
import { ruleText, planLines, phoneNeed, pretty } from './bookings.js';
import { cancelOutcome } from './core.js';

export const PRIVACY_URL = 'https://arok.ai/orrery/privacy.html';
const FONTS = '<link rel="preload" href="/static/fonts/host-grotesk-400.woff2" as="font" type="font/woff2" crossorigin>';
const SCHEMA_TYPE = { hair: 'HairSalon', wellness: 'HealthAndBeautyBusiness', consulting: 'ProfessionalService', tattoo: 'TattooParlor', lessons: 'EducationalOrganization' };

/** Readable text colour on the business's accent. */
export function onAccent(hex) {
  const n = parseInt(hex.slice(1), 16), c = [(n >> 16) & 255, (n >> 8) & 255, n & 255].map((v) => { v /= 255; return v <= 0.03928 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4; });
  return 0.2126 * c[0] + 0.7152 * c[1] + 0.0722 * c[2] > 0.3 ? '#17161a' : '#fbf8f2';
}

export function shell({ title, description = '', theme = 'bone', accent, body, head = '', embed = false }) {
  const style = accent ? ` style="--accent:${esc(accent)};--on-accent:${onAccent(accent)}"` : '';
  return `<!doctype html><html lang="en" data-theme="${esc(theme)}"${style}><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1">
<title>${esc(title)}</title>${description ? `<meta name="description" content="${esc(description)}">` : ''}${FONTS}<link rel="stylesheet" href="/static/orrery.css">${head}</head>
<body${embed ? ' class="embed"' : ''}>${body}${embed ? '<script>new ResizeObserver(function(){parent.postMessage({orreryHeight:document.documentElement.scrollHeight},"*")}).observe(document.body)</script>' : ''}</body></html>`;
}

function jsonLd(biz, base) {
  const data = {
    '@context': 'https://schema.org', '@type': SCHEMA_TYPE[biz.trade] || 'LocalBusiness', name: biz.name, url: `${base}/b/${biz.slug}`,
    description: biz.about || undefined,
    makesOffer: biz.services.map((s) => ({ '@type': 'Offer', price: (s.price_cents / 100).toFixed(2), priceCurrency: biz.currency.toUpperCase(), itemOffered: { '@type': 'Service', name: s.name, description: `${s.minutes} minutes` } }))
  };
  return `<script type="application/ld+json">${JSON.stringify(data).replace(/</g, '\\u003c')}</script>`;
}

const DAYS = ['Sunday', 'Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday'];
const hm = (m) => `${(Math.floor(m / 60) % 12) || 12}:${String(m % 60).padStart(2, '0')} ${m < 720 ? 'am' : 'pm'}`;

export function bookingPage(biz, base, { embed = false, notice = '' } = {}) {
  const today = local(Math.floor(Date.now() / 1000), biz.tz).date;
  const services = biz.services.map((s, i) => `<button type="button" class="pick" data-id="${esc(s.id)}" aria-pressed="${i === 0}"><span class="pick-main">${esc(s.name)}</span><span class="pick-note">${money(s.price_cents, biz.currency)}, ${s.minutes} min</span></button>`).join('');
  const facts = biz.services.map((s) => `<div><dt>${esc(s.name)}</dt><dd class="num">${money(s.price_cents, biz.currency)}, ${s.minutes} min</dd></div>`).join('');
  // Group consecutive days with the same hours: "Tuesday to Saturday, 9:00 am to 6:00 pm".
  const runs = [];
  for (const d of [1, 2, 3, 4, 5, 6, 0]) {
    const h = biz.hours[d], last = runs.at(-1);
    if (h && last && last.h[0] === h[0] && last.h[1] === h[1] && last.to === (d + 6) % 7) last.to = d;
    else if (h) runs.push({ from: d, to: d, h });
  }
  const hours = runs.map((r) => `${DAYS[r.from]}${r.to !== r.from ? ` to ${DAYS[r.to]}` : ''}, ${hm(r.h[0])} to ${hm(r.h[1])}`).join('; ');
  const staffOpts = biz.staff.length > 1 ? `<label class="field" for="staff">With<select id="staff"><option value="">Anyone</option>${biz.staff.map((s) => `<option value="${esc(s.id)}">${esc(s.name)}</option>`).join('')}</select></label>` : '';
  const ready = biz.dpa_accepted_at && biz.services.length && Object.keys(biz.hours).length && (biz.pct === 0 || biz.stripe_ready);
  const body = `
${embed ? '' : `<header class="wrap biz-head"><h1 class="display">${esc(biz.name)}</h1>${biz.about ? `<p class="lede">${esc(biz.about)}</p>` : ''}</header>`}
<main class="wrap book">
  <div class="book-info">
    <dl class="facts">${facts}${hours ? `<div><dt>Hours</dt><dd>${esc(hours)}</dd></div>` : ''}</dl>
    <section style="display:grid;gap:10px"><h2 style="margin:0;font-size:20px;font-weight:500">How paying works</h2><p class="muted" style="margin:0;max-width:60ch">${esc(ruleText(biz))}</p></section>
  </div>
  <aside class="sheet" aria-label="Book">
    ${notice ? `<p class="notice">${esc(notice)}</p>` : ''}
    ${ready ? `<div class="step"><h2>Service</h2><div class="choice-grid" id="services" role="group" aria-label="Service">${services}</div></div>
    <div class="step"><label class="field" for="date">Day<input type="date" id="date" min="${today}" max="${addDays(today, biz.window_days)}" value="${today}"></label>${staffOpts}</div>
    <div class="step"><h2>Time</h2><p class="small muted" style="margin:0">Times in ${esc(biz.tz.replace('_', ' '))}.</p><div class="choice-grid" id="slots" role="group" aria-label="Time"></div></div>
    ${biz.call_mode === 'bridge' ? `<p class="small muted" style="margin:0">Sessions are by phone. At the start time, we call you from ${esc(pretty(biz.twilio_from))}.</p>` : biz.call_mode === 'own' ? `<p class="small muted" style="margin:0">Sessions are by phone. ${esc(biz.name)} calls you at the start time.</p>` : ''}
    <p id="summary" aria-live="polite" style="margin:0;font-size:15px"></p>
    <form id="details" style="display:grid;gap:12px">
      <label class="field" for="name">Your name<input id="name" autocomplete="name" required maxlength="80"></label>
      <label class="field" for="email">Email for your receipt<input id="email" type="email" autocomplete="email" required maxlength="200"></label>
      ${phoneFields(biz)}
      <p class="small muted" style="margin:0">Orrery handles your details for ${esc(biz.name)}. <a href="${PRIVACY_URL}">Privacy</a> · <a href="/d/${esc(biz.slug)}">Your data</a></p>
      <p id="error" class="error" hidden></p>
      <button type="submit" class="btn btn-primary btn-block" id="go" disabled>${biz.pct > 0 ? 'Continue to payment' : 'Book'}</button>
    </form>` : `<p class="notice">${esc(biz.name)} is still setting up online booking.</p>`}
  </aside>
</main>
${embed ? '' : `<footer class="site-foot"><span>${esc(biz.name)}</span><span><a href="/d/${esc(biz.slug)}">Your data</a> · <a href="${PRIVACY_URL}">Privacy</a> · Bookings by Orrery</span></footer>`}
<script type="application/json" id="cfg">${JSON.stringify({ slug: biz.slug, pct: biz.pct, rule: ruleText(biz), embed }).replace(/</g, '\\u003c')}</script>
<script src="/static/book.js" defer></script>`;
  return shell({ title: `Book with ${biz.name}`, description: `${biz.about || `Book online with ${biz.name}.`} ${ruleText(biz)}`, theme: biz.theme, accent: biz.accent, body, head: jsonLd(biz, base), embed });
}

export const BOOK_JS = `(function () {
  var cfg = JSON.parse(document.getElementById('cfg').textContent), $ = function (s) { return document.querySelector(s); };
  var state = { service: null, start: null };
  var svcBox = $('#services'); if (!svcBox) return;
  var first = svcBox.querySelector('[aria-pressed="true"]'); state.service = first && first.dataset.id;
  function pick(box, b) { box.querySelectorAll('.pick').forEach(function (x) { x.setAttribute('aria-pressed', String(x === b)); }); }
  function load() {
    state.start = null; update();
    var url = '/v1/' + cfg.slug + '/slots?service=' + encodeURIComponent(state.service) + '&date=' + $('#date').value + ($('#staff') && $('#staff').value ? '&staff=' + $('#staff').value : '');
    $('#slots').innerHTML = '<p class="small muted">Loading times\\u2026</p>';
    fetch(url).then(function (r) { return r.json(); }).then(function (d) {
      state.plan = d.plan;
      $('#slots').innerHTML = d.slots.length ? d.slots.map(function (s) {
        return '<button type="button" class="pick" data-start="' + s.start + '" data-staff="' + s.staff + '" data-when="' + s.when + '" aria-pressed="false"><span class="pick-main">' + s.label + '</span><span class="pick-note">' + s.note + '</span></button>';
      }).join('') : '<p class="small muted" style="grid-column:1/-1">No open times this day.' + (d.next ? ' <button type="button" class="btn btn-quiet btn-sm" data-next-day="' + d.next + '">Next opening: ' + d.nextLabel + '</button>' : ' Try another day.') + '</p>';
    });
  }
  function update() {
    var go = $('#go'); go.disabled = !state.start;
    $('#summary').textContent = state.start ? state.plan.sentence.replace('{when}', state.label) : '';
    go.textContent = (state.plan ? state.plan.nowCents > 0 : cfg.pct > 0) ? 'Continue to payment' : 'Book';
  }
  svcBox.addEventListener('click', function (e) { var b = e.target.closest('.pick'); if (!b) return; pick(svcBox, b); state.service = b.dataset.id; load(); });
  $('#date').addEventListener('change', load);
  if ($('#staff')) $('#staff').addEventListener('change', load);
  $('#slots').addEventListener('click', function (e) {
    var n = e.target.closest('[data-next-day]'); if (n) { $('#date').value = n.dataset.nextDay; load(); return; }
    var b = e.target.closest('.pick'); if (!b) return; pick($('#slots'), b);
    state.start = Number(b.dataset.start); state.staff = b.dataset.staff; state.label = b.dataset.when; update();
  });
  $('#details').addEventListener('submit', function (e) {
    e.preventDefault(); var go = $('#go'), err = $('#error'); go.disabled = true; err.hidden = true;
    fetch('/v1/' + cfg.slug + '/hold', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ service: state.service, start: state.start, staff: $('#staff') && $('#staff').value ? state.staff : '', name: $('#name').value, email: $('#email').value, phone: $('#phone') ? $('#phone').value : '', sms: !!($('#sms') && $('#sms').checked) }) })
      .then(function (r) { return r.json(); }).then(function (d) {
        if (d.redirect) { if (cfg.embed) { try { window.top.location.href = d.redirect; } catch (x) { window.open(d.redirect); } } else location.href = d.redirect; return; }
        err.textContent = d.error || 'Something went wrong. Nothing was charged.'; err.hidden = false; go.disabled = false; if (d.taken) load();
      }).catch(function () { err.textContent = 'Network error. Nothing was charged; try again.'; err.hidden = false; go.disabled = false; });
  });
  load();
})();`;

export const EMBED_JS = `(function () {
  var me = document.currentScript, origin = new URL(me.src).origin;
  document.querySelectorAll('a[data-orrery]').forEach(function (a) {
    var f = document.createElement('iframe'), u = new URL(a.href);
    if (u.origin !== origin) return;
    u.searchParams.set('embed', '1'); f.src = u.toString(); f.title = a.textContent || 'Book online';
    f.style.cssText = 'display:block;width:100%;border:0;min-height:640px'; f.loading = 'lazy';
    window.addEventListener('message', function (e) { if (e.source === f.contentWindow && e.data && e.data.orreryHeight) f.style.height = e.data.orreryHeight + 'px'; });
    a.replaceWith(f);
  });
})();`;

function planTable(b) {
  return `<section class="plan" aria-label="Payment plan"><ol>${planLines(b).map((l) => `<li><span class="when">${esc(l.when)}</span><span class="what"><span class="label">${esc(l.label)}</span></span><span class="amt">${esc(l.amount)}</span></li>`).join('') || '<li><span class="when">Online</span><span class="what"><span class="label">Nothing to pay online</span></span><span class="amt"></span></li>'}</ol></section>`;
}

export function donePage(biz, b, state, base) {
  let body;
  if (state === 'confirmed' || state === 'completed') {
    body = `<div class="done"><h2>You're booked</h2><p style="margin:0">${esc(b.service_name)} with ${esc(b.staff_name)}, ${esc(fmtWhen(b.start_ts, biz.tz))}. A confirmation is on its way to ${esc(b.client_email)}.</p>
      ${b.meet_url ? `<p style="margin:0">Join online: <a href="${esc(b.meet_url)}">${esc(b.meet_url)}</a></p>` : ''}${planTable(b)}<p style="margin:0"><a href="${base}/m/${esc(b.manage_token)}">Change or cancel this booking</a></p></div>`;
  } else if (state === 'held') {
    body = `<p class="notice">Confirming your payment. This page refreshes on its own.</p>`;
  } else {
    body = `<p class="notice">This booking was not completed and nothing was charged. <a href="${base}/b/${esc(biz.slug)}">Pick a time again</a>.</p>`;
  }
  return shell({ title: `${biz.name}: booking`, theme: biz.theme, accent: biz.accent, head: state === 'held' ? '<meta http-equiv="refresh" content="4">' : '', body: `<main class="wrap" style="max-width:640px;padding-block:48px;display:grid;gap:20px"><h1 class="display" style="font-size:40px">${esc(biz.name)}</h1>${body}</main>` });
}

/** Phone number and text consent, only when the business uses them. */
function phoneFields(biz) {
  const need = phoneNeed(biz);
  if (need === 'none') return '';
  const label = need === 'required' ? 'Phone for the call' : 'Mobile for text reminders (optional)';
  const sms = biz.twilio_sid ? `<label class="consent"><input type="checkbox" class="check" id="sms">Text me a reminder the day before and 15 minutes before. Reply STOP to end texts.</label>` : '';
  return `<label class="field" for="phone">${label}<input id="phone" type="tel" autocomplete="tel" maxlength="20"${need === 'required' ? ' required' : ''}></label>${sms}`;
}

export function managePage(biz, b, base, message = '') {
  const rules = JSON.parse(b.rules), now = Math.floor(Date.now() / 1000);
  const out = cancelOutcome({ rules, start: b.start_ts, now, nowPaid: b.now_cents, creditUsed: b.credit_used });
  const effect = out.refund ? `${money(out.refund, biz.currency)} goes back to your card.` : out.credit ? `${money(out.credit, biz.currency)} is kept as credit for your next visit.` : b.now_cents ? (out.late ? 'It is inside the cancellation window, so the deposit is kept.' : 'The deposit is non-refundable.') : 'Nothing was paid, so nothing is charged.';
  const active = b.status === 'confirmed';
  const body = `<main class="wrap" style="max-width:640px;padding-block:48px;display:grid;gap:20px">
  <h1 class="display" style="font-size:40px">${esc(biz.name)}</h1>
  ${message ? `<p class="notice">${esc(message)}</p>` : ''}
  <section style="display:grid;gap:6px"><h2 style="margin:0;font-size:22px;font-weight:500">${esc(b.service_name)} with ${esc(b.staff_name)}</h2><p class="muted" style="margin:0">${esc(fmtWhen(b.start_ts, biz.tz))}. ${active ? 'Confirmed.' : `This booking is ${esc(b.status.replace('_', ' '))}.`}</p>${b.meet_url && active ? `<p style="margin:0"><a href="${esc(b.meet_url)}">Join online</a></p>` : ''}</section>
  ${planTable(b)}
  ${active ? `<form method="post" action="${base}/m/${esc(b.manage_token)}/cancel" style="display:grid;gap:10px"><p class="small muted" style="margin:0">If you cancel now: ${esc(effect)}</p><button class="btn btn-quiet" type="submit">Cancel this booking</button></form>
  <p class="small muted" style="margin:0">To change the time, cancel and book again, or reply to your confirmation email.</p>` : `<a class="btn btn-primary" href="${base}/b/${esc(biz.slug)}">Book again</a>`}
  ${active ? `<p class="small" style="margin:0"><a href="${base}/m/${esc(b.manage_token)}/invite.ics">Add to your calendar</a></p>` : ''}
  <p class="small muted" style="margin:0"><a href="${base}/d/${esc(biz.slug)}">Download or delete your data</a> · <a href="${PRIVACY_URL}">Privacy</a></p>
</main>`;
  return shell({ title: `${biz.name}: your booking`, theme: biz.theme, accent: biz.accent, body, head: '<meta name="robots" content="noindex">' });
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
  return shell({ title: `${biz.name}: your data`, theme: biz.theme, accent: biz.accent, body, head: '<meta name="robots" content="noindex">' });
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
  return shell({ title: `${biz.name}: your data`, theme: biz.theme, accent: biz.accent, body, head: '<meta name="robots" content="noindex">' });
}
