// The setup guide: one question per screen, from a new sign-up to a live booking page.
// Each step saves to the same tables Setup edits; Setup stays the place for everything else.
// Progress is businesses.setup_step: the step last opened, or 'done' once the owner finishes.
import { MODULES, isOn, setStatements, defaultsFor } from './modules.js';
import { esc, id, nowTs, money, validEmail, html, redirect } from './util.js';
import { PRESETS, TRADES } from './presets.js';
import { missing, isReady, openCalendar, loadBusiness } from './bookings.js';
import { local } from './time.js';
import { send } from './mail.js';
import { page, hoursGrid, saveHours, emailForms, availSelect, syncChip, ZONES } from './app.js';

const int = (v, lo, hi, d) => { const n = parseInt(v, 10); return Number.isFinite(n) ? Math.min(hi, Math.max(lo, n)) : d; };
const cents = (v, d) => { const n = Math.round(parseFloat(v) * 100); return Number.isFinite(n) && n >= 0 ? n : d; };
const dollars = (c) => (c / 100).toFixed(2);
const DEFAULT_TZ = 'America/Denver';

/** Services that book people and take the business's own "where it happens" setting. */
const peopleServices = (biz) => biz.services.filter((s) => !s.o.who && s.o.unit !== 'order' && !s.o.meet && !['client', 'route'].includes(s.o.place));

const STEPS = [
  { k: 'about', t: 'Your business' },
  { k: 'offer', t: 'What you offer' },
  { k: 'where', t: 'Where it happens', when: (biz) => !biz.services.length || peopleServices(biz).length > 0 },
  { k: 'hours', t: 'Hours' },
  { k: 'team', t: 'Who gets booked' },
  { k: 'money', t: 'Payments' },
  { k: 'email', t: 'Emails' },
  { k: 'extras', t: 'Extras' },
  { k: 'live', t: 'Go live' }
];
export const stepsFor = (biz) => STEPS.filter((s) => !s.when || s.when(biz));

/** "Continue setup" for Today and Setup, until the booking page is live. */
export function guideBanner(biz, owner) {
  if (!owner || isReady(biz)) return '';
  const st = stepsFor(biz), at = st.findIndex((s) => s.k === biz.setup_step);
  const done = biz.setup_step === 'done'; // been through the guide (or set up before it existed): straight to what's left
  const label = done ? 'See what is left, each with a way to fix it' : at >= 0 ? `Step ${at + 1} of ${st.length}: ${st[at].t}` : `${st.length} short steps`;
  return `<a class="btn btn-primary" href="/app/start">${done ? 'Finish setup' : at >= 0 ? 'Continue setup' : 'Start the setup guide'}</a><span class="small muted">${esc(label)}</span>`;
}

/** What an example service does beyond a name, a length and a price, in a few words. */
function traits(x) {
  const o = x.opts || {};
  return [x.res && `books ${x.res.join(', ')}`, o.place === 'client' && "at the client's address", o.place === 'route' && 'pickup and drop-off', o.unit === 'night' && 'by the night',
    o.unit === 'session' && 'set dates', o.starts && 'set start times', o.flexMax && 'clients choose the length', o.partyMax > 1 && `up to ${o.partyMax} per booking`,
    o.fields?.length && `${o.fields.length} question${o.fields.length === 1 ? '' : 's'} on the form`, o.waiver && 'a waiver', o.holdCents && 'a damage hold', o.repeatMax && 'weekly repeats'].filter(Boolean).join(', ');
}

const examplesLeft = (biz) => {
  const have = new Set(biz.services.map((s) => s.name.toLowerCase()));
  return (PRESETS[biz.trade] || PRESETS.custom).services.map((x, i) => ({ x, i })).filter(({ x }) => !have.has(x.name.toLowerCase()));
};

function stepBody(k, biz, me, base) {
  const radio = (name, v, cur, title, note = '') => `<label class="choice"><input type="radio" name="${name}" value="${esc(v)}"${v === cur ? ' checked' : ''}><span><strong>${esc(title)}</strong>${note ? `<span class="small muted">${note}</span>` : ''}</span></label>`;
  if (k === 'about') {
    const zone = biz.setup_step ? biz.tz : '';
    return `<p class="lede">The basics. Picking your kind of business fills in typical services, payment rules and booking settings; you can change all of it.</p>
<div class="form-grid"><label class="field">Business name<input name="name" value="${esc(biz.name)}" required maxlength="80"></label><label class="field">Your name, as clients see it<input name="me" value="${esc(me.name)}" required maxlength="80"></label></div>
<fieldset class="choices"><legend>What kind of business is it?</legend>${Object.entries(TRADES).map(([v, t]) => radio('trade', v, biz.trade, t.label)).join('')}</fieldset>
<label class="field" style="max-width:360px">Time zone<select name="tz" data-zone="${zone ? '' : 'guess'}">${ZONES.map((z) => `<option value="${z}"${z === (biz.tz || DEFAULT_TZ) ? ' selected' : ''}>${z.replace('_', ' ')}</option>`).join('')}</select></label>
<script>(function(){var s=document.querySelector('[data-zone=guess]');if(!s)return;try{var z=Intl.DateTimeFormat().resolvedOptions().timeZone;for(var i=0;i<s.options.length;i++)if(s.options[i].value===z)s.selectedIndex=i}catch(e){}})()</script>`;
  }
  if (k === 'offer') {
    const left = examplesLeft(biz), fresh = !biz.services.length;
    const ex = left.map(({ x, i }) => {
      const night = x.opts?.unit === 'night', t = traits(x);
      return `<div class="svc-row"><label class="svc-pick"><input type="checkbox" class="check" name="ex${i}"${fresh ? ' checked' : ''} aria-label="Add ${esc(x.name)}"></label>
<label class="field svc-name">Name<input name="exname${i}" value="${esc(x.name)}" maxlength="80"></label>
${night ? `<input type="hidden" name="exmin${i}" value="${x.minutes}"><span class="field svc-min">Length<span class="small muted" style="font-weight:400;padding-top:12px">By the night</span></span>` : `<label class="field svc-min">Minutes<input type="number" name="exmin${i}" value="${x.minutes}" min="5" max="1440"></label>`}
<label class="field svc-price">${night ? 'Price a night' : 'Price'}<input type="number" name="exprice${i}" value="${dollars(x.price)}" step="0.01" min="0"></label>
${t ? `<p class="small muted svc-note">Already set up: ${esc(t)}.</p>` : ''}</div>`;
    }).join('');
    const ord = isOn(biz, 'orders'); // 0 minutes: ordered, no calendar (a course, a product)
    const own = [0, 1].map((n) => `<div class="svc-row"><span class="svc-pick" aria-hidden="true">+</span><label class="field svc-name">Name<input name="new${n}" maxlength="80" placeholder="${n ? 'Another one' : 'Your own service'}"></label><label class="field svc-min">Minutes<input type="number" name="newmin${n}" value="60" min="${ord ? 0 : 5}" max="1440"></label><label class="field svc-price">Price<input type="number" name="newprice${n}" step="0.01" min="0" placeholder="0.00"></label></div>`).join('');
    return `<p class="lede">${fresh ? 'Tick what you offer and adjust the names, lengths and prices. Add your own below.' : 'Add more if you like. Change these, and each one\'s finer options, any time in Setup, Services.'}</p>
${biz.services.length ? `<div class="rows">${biz.services.map((s) => `<div><span>${esc(s.name)}</span><span class="small muted">${s.o.unit === 'night' ? 'a night' : s.o.unit === 'order' ? 'ordered' : `${s.minutes} min`}, ${esc(money(s.price_cents, biz.currency))}</span></div>`).join('')}</div>` : ''}
${left.length ? `<h3 class="wiz-h3">${fresh ? `Typical for ${esc(TRADES[biz.trade]?.label.toLowerCase() || 'your business')}` : 'More examples'}</h3>${ex}` : ''}
<h3 class="wiz-h3">${left.length || biz.services.length ? 'Your own' : 'Add a service'}</h3>${ord ? '<p class="small muted">Selling something with no appointment, like a course or a product? Set Minutes to 0 and it\'s ordered: no calendar, tracked on the Orders board.</p>' : ''}${own}`;
  }
  if (k === 'where') {
    const cur = biz.video ? 'video' : biz.call_mode !== 'off' ? biz.call_mode : 'in_person';
    return `<p class="lede">How your appointments happen. Services set up for the client's address, or for a room or piece of equipment, keep their own setting.</p>
<fieldset class="choices one"><legend>Appointments happen</legend>
${radio('meet', 'in_person', cur, 'In person, at your place', 'Clients come to you.')}
${radio('meet', 'video', cur, 'On Google Meet', 'Each booking gets a Meet link. Needs Google Calendar, connected on the next step.')}
${radio('meet', 'own', cur, 'By phone: you call them', 'The form asks for their number; you call at the start time.')}
${biz.twilio_sid ? radio('meet', 'bridge', cur, 'By phone, through Orrery', 'Orrery rings you, then connects the client from your Twilio number.') : ''}</fieldset>`;
  }
  if (k === 'hours') {
    const g = me.google_token
      ? `<div class="actions">${syncChip(me)}</div><label class="field" style="max-width:360px" for="av-${esc(me.id)}">When clients can book you${availSelect(me)}</label><p class="small muted" style="margin:0">Business hours: these hours, minus anything busy in your Google Calendar. Open time from Google: Orrery adds a calendar called "${esc(biz.name)}: open for bookings", and only the times you put on it can be booked.</p>`
      : `<p class="small muted" style="margin:0">Recommended: connect Google Calendar. Anything busy in it (a dentist visit, a school run) blocks bookings, and each booking lands in your calendar.</p><div class="actions"><a class="btn btn-quiet" href="/app/google?next=${encodeURIComponent('/app/start/hours')}">Connect Google Calendar</a></div>`;
    return `<p class="lede">When clients can book. Untick the days you're closed.</p>${hoursGrid(biz)}<section class="wiz-sub"><h3 class="wiz-h3">Google Calendar</h3>${g}</section>`;
  }
  if (k === 'team') {
    const people = `<div class="rows">${biz.people.map((s) => `<div><span>${esc(s.name)}</span><span class="small muted">${esc(s.email)}${s.role === 'owner' ? ', owner' : ''}</span></div>`).join('')}</div>`;
    const add = [0, 1, 2].map((n) => `<div class="form-grid"><label class="field">Name<input name="pname${n}" maxlength="80"></label><label class="field">Email<input type="email" name="pemail${n}" maxlength="120"></label></div>`).join('');
    const res = biz.resources.map((r) => `<div class="form-grid"><label class="field">Name<input name="rname_${esc(r.id)}" value="${esc(r.name)}" maxlength="80"></label><label class="field">How many can be booked at once<input type="number" name="rcap_${esc(r.id)}" value="${r.capacity}" min="1" max="500"></label></div>`).join('');
    return `<p class="lede">The people clients book${biz.resources.length ? ', and the rooms or equipment' : ''}. Just you? Choose Next.</p>${people}
<h3 class="wiz-h3">Add people</h3><p class="small muted" style="margin:0">Each gets an email to sign in, connect their own calendar and see their bookings.</p>${add}
${res ? `<h3 class="wiz-h3">Rooms and equipment</h3><p class="small muted" style="margin:0">Rename them to match yours. Add more, or link them to other services, in Setup.</p>${res}` : ''}`;
  }
  if (k === 'money') {
    const pay = biz.pct === 100 ? 'full' : biz.pct === 0 ? 'visit' : 'deposit';
    const wins = [2, 12, 24, 48, 72, 168, 336, 720]; if (!wins.includes(biz.cutoff_hours)) wins.push(biz.cutoff_hours);
    const label = (h) => h >= 48 && h % 24 === 0 ? `${h / 24} days` : `${h} hours`;
    const stripe = biz.stripe_ready ? '<span class="chip chip-good">Stripe connected</span>'
      : `<a class="btn btn-quiet" href="/app/stripe?next=${encodeURIComponent('/app/start/money')}">Connect Stripe</a>`;
    return `<p class="lede">What clients pay when they book, and what happens if they cancel.</p>
<fieldset class="choices one"><legend>When booking</legend>
${radio('pay', 'full', pay, 'They pay in full', 'Charged when they book.')}
<label class="choice"><input type="radio" name="pay" value="deposit"${pay === 'deposit' ? ' checked' : ''}><span><strong>They pay a deposit</strong><span class="small muted">The rest is charged to the same card when the appointment ends.</span><span class="inline-field"><input type="number" name="pct" value="${pay === 'deposit' ? biz.pct : 50}" min="1" max="99" aria-label="Deposit percent"> % of the price</span></span></label>
${radio('pay', 'visit', pay, 'Nothing up front', 'They pay you at the appointment.')}</fieldset>
<fieldset class="choices one"><legend>If they cancel at least <select name="cutoff" aria-label="How far ahead">${wins.sort((a, b) => a - b).map((h) => `<option value="${h}"${h === biz.cutoff_hours ? ' selected' : ''}>${label(h)}</option>`).join('')}</select> ahead</legend>
${radio('rule', 'refund', biz.refund_rule, 'Refund it to their card')}
${radio('rule', 'credit', biz.refund_rule, 'Keep it as credit for their next visit')}
${radio('rule', 'keep', biz.refund_rule, 'Keep it: the deposit is non-refundable')}</fieldset>
<p class="small muted" style="margin:0">Cancelling later than that keeps what they paid. Clients see these rules before they book.</p>
<section class="wiz-sub"><h3 class="wiz-h3">Card payments</h3><p class="small muted" style="margin:0">Payments go straight to your own Stripe account. Needed for anything paid when booking; it takes about five minutes.</p><div class="actions">${stripe}</div></section>`;
  }
  if (k === 'email') {
    return `<p class="lede">Confirmations, reminders and cancellations go to your clients from your own address. Connect one of these; it's the last thing your booking page needs.</p>${emailForms(biz, '', '/app/start/email', false)}`;
  }
  if (k === 'extras') {
    const card = (href, t, d) => `<a class="extra" href="${href}"><strong>${esc(t)}</strong><span class="small muted">${esc(d)}</span></a>`;
    const away = biz.services.some((s) => ['client', 'route'].includes(s.o.place));
    const on = MODULES.filter((m) => m.k !== 'clients' && isOn(biz, m.k)).map((m) => m.name);
    return `<p class="lede">Optional. Each opens in Setup or the page editor; come back here when you're done.</p><div class="extras">
${card('/app/setup#modules', 'Modules', `On for ${TRADES[biz.trade]?.label.toLowerCase() || 'your business'}: ${on.length ? on.join(', ') : 'none'}. Turn parts of Orrery on or off.`)}
${isOn(biz, 'memberships') ? card('/app/setup#memberships', 'Memberships', 'Monthly plans with member prices, included visits and members-only services.') : ''}
${isOn(biz, 'sponsorships') ? card('/app/sponsors', 'Sponsorships', 'Your sponsor page, its pitch, and the feed your newsletter reads.') : ''}
${away ? card('/app/setup#travel', 'Travel and delivery', 'Where you go, and the travel fee by ZIP code or distance.') : ''}
${card('/app/page#tab=menu', 'Booking form and options', 'Questions on the form, waivers, class packs, waitlists, peak prices and weekly repeats, under each service.')}
${card('/app/page#tab=look', 'Your brand', 'Logo, cover photo, colours and heading style, with a live preview of your booking page.')}
${card('/app/setup#locations', 'More than one location', 'Each with its own hours, rooms and people.')}
${card('/app/page#tab=button', 'Book button', 'A floating Book button on every page of your site.')}</div>`;
  }
  // live
  const left = missing(biz), url = `${base}/b/${biz.slug}`;
  const fix = (x) => /Data Processing/.test(x) ? `<form method="post" action="/app/dpa" class="inline"><input type="hidden" name="next" value="/app/start/live"><button class="btn btn-quiet btn-sm" type="submit">Accept</button></form>`
    : `<a class="btn btn-quiet btn-sm" href="${/service\./.test(x) ? '/app/start/offer' : /hours/.test(x) ? '/app/start/hours' : /who or what/.test(x) ? '/app/page#tab=menu' : /Stripe/.test(x) ? '/app/start/money' : '/app/start/email'}">Fix</a>`;
  if (left.length) return `<p class="lede">Almost there. Your booking page goes live when these are done:</p><div class="rows">${left.map((x) => `<div><span>${esc(x)}</span>${fix(x)}</div>`).join('')}</div>`;
  const snippet = `<a href="${url}" data-orrery>Book with ${biz.name}</a>\n<script src="${base}/embed.js" defer></script>`;
  return `<p class="lede">Your booking page is live.</p>
<div class="actions"><a class="btn btn-primary" href="/b/${esc(biz.slug)}" target="_blank" rel="noopener">Open your booking page</a></div><p class="small muted" style="margin:0">Share it anywhere: <a href="${esc(url)}">${esc(url)}</a>. Try it yourself with a booking; cancel it from Today afterwards.</p>
<section class="wiz-sub"><h3 class="wiz-h3">Put it on your website</h3><p class="small muted" style="margin:0">On WordPress, add <code>[orrery]</code> to any page with the <a href="https://arok.ai/orrery/orrery-wordpress.zip">Orrery plugin</a>. Anywhere else, paste this where the booking form should appear:</p><pre class="code">${esc(snippet)}</pre></section>`;
}

/** /app/start and its steps. Owners only; returns null for anything else. */
export async function guide({ env, biz, me, base, p, method, form, flash, back }) {
  if (p !== '/app/start' && !p.startsWith('/app/start/')) return null;
  if (me.role !== 'owner') return back('/app', 'Only the owner can run the setup guide.');
  const st = stepsFor(biz), keys = st.map((s) => s.k);
  if (p === '/app/start') return redirect(`/app/start/${keys.includes(biz.setup_step) ? biz.setup_step : biz.setup_step === 'done' && !isReady(biz) ? 'live' : keys[0]}${flash ? `?flash=${encodeURIComponent(flash)}` : ''}`);
  const k = p.slice('/app/start/'.length), at = keys.indexOf(k);
  if (at < 0) return redirect('/app/start');
  const nextKey = keys[at + 1], nextUrl = nextKey ? `/app/start/${nextKey}` : '/app';

  if (method === 'POST') {
    if (form.skip) return redirect(nextUrl);
    const err = await save(k, env, biz, me, base, form);
    if (err) return back(p, err);
    if (k === 'live') {
      // With something still missing the guide isn't finished: Today keeps "Continue setup", which comes back to this list.
      if (!isReady(biz)) return back('/app', 'Your booking page goes live when the last items are done. Continue setup brings you back to the list.');
      await env.DB.prepare("UPDATE businesses SET setup_step = 'done' WHERE id = ?").bind(biz.id).run();
      return back('/app', 'Setup guide finished. Everything stays editable in Setup.');
    }
    // Saving can add or remove a step (services that book only rooms skip "Where it happens"), so the next one is worked out again.
    const after = stepsFor(await loadBusiness(env.DB, 'id', biz.id)).map((s) => s.k), go = after[after.indexOf(k) + 1];
    if (go && biz.setup_step !== 'done') await env.DB.prepare('UPDATE businesses SET setup_step = ? WHERE id = ?').bind(go, biz.id).run();
    return redirect(go ? `/app/start/${go}` : '/app');
  }

  if (biz.setup_step !== 'done' && biz.setup_step !== k) await env.DB.prepare('UPDATE businesses SET setup_step = ? WHERE id = ?').bind(k, biz.id).run();
  const linkOnly = k === 'email' || k === 'extras' || k === 'live'; // their own forms inside; no wrapping form
  const nav = `<div class="wiz-nav">${at ? `<a class="btn btn-quiet" href="/app/start/${keys[at - 1]}">Back</a>` : '<span></span>'}<span class="actions">${k === 'live' || k === 'extras' || (k === 'email' && biz.mail_url) ? '' : `<a class="btn btn-quiet" href="${nextUrl}">Skip for now</a>`}${k === 'extras' || (k === 'email' && biz.mail_url) ? `<a class="btn btn-primary" href="${nextUrl}">Next</a>` : linkOnly && k !== 'live' ? '' : `<button class="btn btn-primary" type="submit">${k === 'live' ? (isReady(biz) ? 'Finish' : 'Finish later') : 'Save and continue'}</button>`}</span></div>`;
  const progress = `<ol class="wiz-steps" aria-label="Setup steps">${st.map((s, i) => `<li${i === at ? ' aria-current="step"' : i < at ? ' class="wiz-done"' : ''}><a href="/app/start/${s.k}">${esc(s.t)}</a></li>`).join('')}</ol>`;
  const body = stepBody(k, biz, me, base);
  const inner = k === 'live' ? `${body}<form method="post">${nav}</form>` : linkOnly ? `${body}${nav}` : `<form method="post" class="wiz-form">${body}${nav}</form>`;
  return html(page('Setup guide', 'Setup', `<div class="wiz"><p class="small muted wiz-count">Step ${at + 1} of ${st.length}</p><h1 class="wiz-title">${esc(st[at].t)}</h1>${progress}${inner}</div>`, flash, biz));
}


/** Save one step. Returns a message to show on the same step when something needs fixing. */
async function save(k, env, biz, me, base, form) {
  const DB = env.DB;
  if (k === 'about') {
    const name = String(form.name || '').trim().slice(0, 80), mine = String(form.me || '').trim().slice(0, 80);
    if (!name || !mine) return 'Add the business name and your name.';
    const trade = TRADES[form.trade] ? form.trade : biz.trade || 'custom', tz = ZONES.includes(form.tz) ? form.tz : biz.tz;
    const pr = trade !== biz.trade ? PRESETS[trade] : null;
    await DB.batch([
      pr ? DB.prepare('UPDATE businesses SET name = ?, tz = ?, trade = ?, pct = ?, refund_rule = ?, cutoff_hours = ?, step_minutes = ?, video = CASE WHEN ? THEN 1 ELSE video END, call_mode = CASE WHEN ? THEN \'off\' ELSE call_mode END WHERE id = ?')
        .bind(name, tz, trade, pr.pct, pr.refund_rule, pr.cutoff_hours, pr.step || biz.step_minutes, pr.video ? 1 : 0, pr.video ? 1 : 0, biz.id)
        : DB.prepare('UPDATE businesses SET name = ?, tz = ? WHERE id = ?').bind(name, tz, biz.id),
      DB.prepare('UPDATE staff SET name = ? WHERE id = ?').bind(mine, me.id),
      // A new kind of business switches modules to suit it (a lab: orders and invoices; a newsletter: sponsorships).
      ...(pr ? setStatements(DB, biz, defaultsFor(trade)) : [])
    ]);
    return '';
  }
  if (k === 'offer') {
    const pr = PRESETS[biz.trade] || PRESETS.custom, chosen = examplesLeft(biz).filter(({ i }) => form[`ex${i}`]);
    const stmts = [], ids = Object.fromEntries(biz.resources.map((r) => [r.name, r.id]));
    for (const n of new Set(chosen.flatMap(({ x }) => x.res || []))) {
      if (ids[n]) continue;
      ids[n] = id('st');
      stmts.push(DB.prepare("INSERT INTO staff (id, business_id, name, kind, capacity) VALUES (?, ?, ?, 'resource', ?)").bind(ids[n], biz.id, n, pr.resources?.find((r) => r.name === n)?.capacity || 1));
    }
    const sessions = pr.sessions ? pr.sessions(local(nowTs(), biz.tz).date) : null;
    let sort = biz.services.length;
    for (const { x, i } of chosen) {
      const opts = { ...(x.opts || {}), ...(x.res ? { who: x.res.map((n) => ids[n]) } : {}), ...(sessions && x.opts?.unit === 'session' ? { sessions } : {}) };
      stmts.push(DB.prepare('INSERT INTO services (id, business_id, name, minutes, price_cents, buffer_before, buffer_after, sort, opts) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)')
        .bind(id('svc'), biz.id, String(form[`exname${i}`] || x.name).trim().slice(0, 80) || x.name, int(form[`exmin${i}`], 5, 1440, x.minutes), cents(form[`exprice${i}`], x.price), x.buffer_before || 0, x.buffer_after || 0, sort++, JSON.stringify(opts)));
    }
    if (pr.geo && !biz.geo && chosen.some(({ x }) => ['client', 'route'].includes(x.opts?.place))) stmts.push(DB.prepare('UPDATE businesses SET geo = ? WHERE id = ?').bind(JSON.stringify(pr.geo), biz.id));
    for (const n of [0, 1]) {
      const name = String(form[`new${n}`] || '').trim().slice(0, 80);
      const order = isOn(biz, 'orders') && parseInt(form[`newmin${n}`], 10) === 0;
      if (name) stmts.push(DB.prepare('INSERT INTO services (id, business_id, name, minutes, price_cents, sort, opts) VALUES (?, ?, ?, ?, ?, ?, ?)').bind(id('svc'), biz.id, name, order ? 60 : int(form[`newmin${n}`], 5, 1440, 60), cents(form[`newprice${n}`], 0), sort++, order ? JSON.stringify({ unit: 'order' }) : null));
    }
    if (!stmts.length && !biz.services.length) return 'Tick or add at least one service, or choose Skip for now.';
    if (stmts.length) await DB.batch(stmts);
    return '';
  }
  if (k === 'where') {
    const meet = ['in_person', 'video', 'own'].includes(form.meet) || (form.meet === 'bridge' && biz.twilio_sid) ? form.meet : 'in_person';
    await DB.prepare('UPDATE businesses SET video = ?, call_mode = ? WHERE id = ?').bind(meet === 'video' ? 1 : 0, ['own', 'bridge'].includes(meet) ? meet : 'off', biz.id).run();
    return '';
  }
  if (k === 'hours') {
    await saveHours(env, biz, form);
    if (form.avail && me.google_token) {
      const mode = form.avail === 'calendar' ? 'calendar' : 'hours';
      if (mode === 'calendar' && me.avail !== 'calendar') try { await openCalendar(env, me, biz.name, biz.tz); } catch (e) { return `Hours saved, but Google couldn't add the open-time calendar (${e.message}). Reconnecting Google Calendar usually fixes this.`; }
      await DB.prepare('UPDATE staff SET avail = ? WHERE id = ?').bind(mode, me.id).run();
    }
    return '';
  }
  if (k === 'team') {
    const problems = [];
    for (const n of [0, 1, 2]) {
      const name = String(form[`pname${n}`] || '').trim().slice(0, 80), email = String(form[`pemail${n}`] || '').trim().toLowerCase();
      if (!name && !email) continue;
      if (!name || !validEmail(email)) { problems.push(`${name || email}: add both a name and a valid email`); continue; }
      try { await DB.prepare('INSERT INTO staff (id, business_id, name, email) VALUES (?, ?, ?, ?)').bind(id('st'), biz.id, name, email).run(); }
      catch { problems.push(`${email} is already on the team`); continue; }
      await send(env, { to: email, subject: `${biz.name} added you to Orrery`, text: `Sign in with this email at ${base}/app/login to see your bookings and connect your Google Calendar.` });
    }
    const res = biz.resources.filter((r) => form[`rname_${r.id}`] !== undefined)
      .map((r) => DB.prepare("UPDATE staff SET name = ?, capacity = ? WHERE id = ? AND business_id = ? AND kind = 'resource'").bind(String(form[`rname_${r.id}`]).trim().slice(0, 80) || r.name, int(form[`rcap_${r.id}`], 1, 500, r.capacity), r.id, biz.id));
    if (res.length) await DB.batch(res);
    return problems.length ? `Saved the rest. ${problems.join('; ')}.` : '';
  }
  if (k === 'money') {
    const pct = form.pay === 'full' ? 100 : form.pay === 'visit' ? 0 : int(form.pct, 1, 99, 50);
    const rule = ['refund', 'credit', 'keep'].includes(form.rule) ? form.rule : biz.refund_rule;
    await DB.prepare('UPDATE businesses SET pct = ?, refund_rule = ?, cutoff_hours = ? WHERE id = ?').bind(pct, rule, int(form.cutoff, 0, 720, biz.cutoff_hours), biz.id).run();
    return '';
  }
  return ''; // email and extras save through their own forms; live just finishes
}
