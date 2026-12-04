// The page editor (/app/page): the booking page's look, text, menu and services, edited beside a live preview.
// Unpublished changes are a patch over what's live (businesses.draft), so a stale draft never overwrites edits made
// elsewhere; Publish applies it in one batch and keeps a copy of the page in page_versions. The browser side is a
// Solid app (editor/, built into src/editor.client.js).
import { esc, html, id, nowTs } from './util.js';
import { serviceOpts, SKU } from './opts.js';
import { isOn } from './modules.js';
import { buttonSettings, bookingPage, widgetConfig, memberExtras, shell } from './pages.js';
import { missing, applySales } from './bookings.js';
import { loadPlans } from './members.js';
import { COMMIT } from './version.js';
import { APP_ICONS } from './icon.js';

const parse = (s, d) => { try { return s ? JSON.parse(s) : d; } catch { return d; } };
const str = (v, max) => String(v ?? '').trim().slice(0, max);

/** Booking form text a business can rewrite: key, what it is, and the widget's own wording (src/widget.client.js). */
export const TEXT_KEYS = [
  ['pick', 'Menu heading', 'What do you need?'],
  ['which', 'Sub-menu heading', 'Which one?'],
  ['service', 'Service heading', 'Service'],
  ['location', 'Location heading', 'Location'],
  ['plan', 'Payment heading', 'What you pay, and when'],
  ['member', 'Membership heading', 'Become a member'],
  ['book', 'Book button', 'Book'],
  ['done', 'After booking', "You're booked."],
  ['sent', 'After a request', 'Request sent.']
];
const TEXT = new Set(TEXT_KEYS.map((t) => t[0]));
export const RADII = { soft: '10px', round: '18px', square: '2px' };
/** Starting points for a look; each sets the accent, light or dark, headings and corners. */
export const PRESETS = [
  { k: 'brass', name: 'Brass', accent: '#7d5a1a', theme: 'bone', heading: 'display', radius: 'soft' },
  { k: 'forest', name: 'Forest', accent: '#2d6838', theme: 'bone', heading: 'serif', radius: 'soft' },
  { k: 'harbor', name: 'Harbor', accent: '#1f5f8b', theme: 'bone', heading: 'sans', radius: 'round' },
  { k: 'clay', name: 'Clay', accent: '#b4532a', theme: 'bone', heading: 'serif', radius: 'round' },
  { k: 'ink', name: 'Ink', accent: '#2b2a33', theme: 'bone', heading: 'sans', radius: 'square' },
  { k: 'night', name: 'Night', accent: '#c9a35b', theme: 'night', heading: 'display', radius: 'soft' },
  { k: 'neon', name: 'Signal', accent: '#7fd18b', theme: 'night', heading: 'sans', radius: 'square' },
  { k: 'plum', name: 'Plum', accent: '#d58bd0', theme: 'night', heading: 'serif', radius: 'round' }
];

/** The page as the editor sees it. */
export function pageOf(biz) {
  const look = parse(biz.look, {});
  return {
    look: { name: biz.name, about: biz.about || '', theme: biz.theme, accent: biz.accent, heading: biz.heading || 'display', radius: RADII[look.radius] ? look.radius : 'soft', preset: look.preset || '' },
    text: parse(biz.page_text, {}), css: biz.custom_css || '', button: buttonSettings(biz.button), cats: biz.cats,
    services: biz.services.map((s) => ({ id: s.id, name: s.name, minutes: s.minutes, price_cents: s.price_cents, buffer_before: s.buffer_before || 0, buffer_after: s.buffer_after || 0, sort: s.sort, opts: serviceOpts(s.opts) }))
  };
}

/** Live page plus patch. Services: { [id]: partial } where an id starting new_ is a new service and removed drops one. */
export function applyPatch(live, patch) {
  if (!patch) return live;
  const out = { ...live, look: { ...live.look, ...(patch.look || {}) }, text: { ...live.text, ...(patch.text || {}) }, button: { ...live.button, ...(patch.button || {}) } };
  if (patch.css != null) out.css = patch.css;
  if (patch.cats) out.cats = patch.cats;
  const svc = patch.svc || {}, byId = new Map(live.services.map((s) => [s.id, s]));
  out.services = live.services.filter((s) => !svc[s.id]?.removed).map((s) => svc[s.id] ? { ...s, ...svc[s.id], opts: { ...s.opts, ...(svc[s.id].opts || {}) } } : s);
  for (const [k, v] of Object.entries(svc)) if (!byId.has(k) && !v.removed && v.name != null) out.services.push({ buffer_before: 0, buffer_after: 0, ...v, id: k, opts: v.opts || {} });
  out.services.sort((a, b) => (a.sort ?? 0) - (b.sort ?? 0) || String(a.name).localeCompare(String(b.name)));
  for (const k of Object.keys(out.text)) if (!out.text[k]) delete out.text[k];
  return out;
}

/** The business's own CSS, kept to styling: no imports, no outside addresses, nothing that runs. */
export function cleanCss(s) {
  const t = String(s || '').slice(0, 20000);
  return t.replace(/<\/?\s*style/gi, '').replace(/@import[^;]*;?/gi, '').replace(/url\(\s*(?!["']?data:image\/)[^)]*\)/gi, 'none')
    .replace(/expression\s*\(/gi, '(').replace(/javascript:/gi, '').replace(/-moz-binding|behavior\s*:/gi, '').replace(/</g, '');
}

/** The page checked and cleaned for publishing; throws { message, where } on the first thing that can't go live. */
export function clean(biz, page, plans) {
  const fail = (message, where) => { const e = new Error(message); e.where = where; throw e; };
  const l = page.look || {};
  const look = {
    name: str(l.name, 80) || fail('Your business needs a name.', 'look:name'), about: str(l.about, 600), theme: l.theme === 'night' ? 'night' : 'bone',
    accent: /^#[0-9a-f]{6}$/i.test(l.accent) ? l.accent.toLowerCase() : biz.accent, heading: ['display', 'serif', 'sans'].includes(l.heading) ? l.heading : 'display',
    radius: RADII[l.radius] ? l.radius : 'soft', preset: PRESETS.some((p) => p.k === l.preset) ? l.preset : ''
  };
  const text = Object.fromEntries(Object.entries(page.text || {}).filter(([k, v]) => TEXT.has(k) && str(v, 120)).map(([k, v]) => [k, str(v, 120)]));
  const cats = [];
  for (const c of (page.cats || []).slice(0, 40)) {
    const x = { name: str(c?.name, 40), blurb: str(c?.blurb, 200), ...(str(c?.parent, 40) ? { parent: str(c.parent, 40) } : {}) };
    if (!x.name || cats.some((y) => y.name === x.name)) continue;
    if (x.parent && (x.parent === x.name || !cats.some((y) => y.name === x.parent))) delete x.parent; // a parent listed above it, never itself
    cats.push(x);
  }
  const staff = new Set(biz.staff.map((s) => s.id)), people = new Set(biz.people.map((s) => s.id)), planIds = new Set(plans.map((p) => p.id));
  const live = new Map(biz.services.map((s) => [s.id, s]));
  const services = (page.services || []).slice(0, 200).map((s, i) => {
    const where = `svc:${s.id}`, o = s.opts || {};
    const name = str(s.name, 80) || fail('Every service needs a name.', where);
    if (o.sku && !SKU.test(String(o.sku).trim().toUpperCase())) fail(`${name}: a SKU is up to 32 letters, digits and hyphens, like GOV-101.`, where);
    const n = serviceOpts({ ...o, sku: o.sku ? String(o.sku).trim().toUpperCase() : undefined });
    if (n.who) n.who = n.who.filter((x) => staff.has(x)); if (!n.who?.length) n.who = null;
    if (n.also) n.also = n.also.filter((x) => staff.has(x)); if (!n.also?.length) n.also = null;
    if (n.leader && !people.has(n.leader)) n.leader = null;
    n.plans = n.plans.filter((x) => planIds.has(x));
    for (const f of n.fields) f.plans = f.plans.filter((x) => planIds.has(x));
    if (n.category && !cats.some((c) => c.name === n.category)) n.category = '';
    if (n.unit === 'order' && live.get(s.id)?.o.unit !== 'order' && !isOn(biz, 'orders')) fail(`${name}: Orders and forms is off. Turn it on in Setup, Modules to make an ordered service.`, where);
    if (n.unit === 'session' && !n.sessions.length) fail(`${name}: sessions need at least one date.`, where);
    if (n.hidden && !n.membersOnly && !n.plans.length) fail(`${name}: hidden is for members-only services. Tick Members only or choose memberships, or nobody could find it.`, where);
    const minutes = Math.round(Number(s.minutes)), cents = Math.round(Number(s.price_cents));
    return {
      id: s.id, name, sort: i, opts: n, price_cents: Number.isFinite(cents) && cents >= 0 ? Math.min(cents, 1e8) : 0,
      minutes: n.unit === 'order' ? (minutes >= 5 ? Math.min(minutes, 1440) : 60) : Number.isFinite(minutes) && minutes >= 5 ? Math.min(minutes, 1440) : fail(`${name}: a length of at least 5 minutes.`, where),
      buffer_before: Math.max(0, Math.min(240, Math.round(Number(s.buffer_before)) || 0)), buffer_after: Math.max(0, Math.min(240, Math.round(Number(s.buffer_after)) || 0))
    };
  });
  return { look, text, css: cleanCss(page.css), button: buttonSettings(page.button), cats, services };
}

/** A business object as the booking page would see it with the page applied (for the preview). */
function withPage(biz, page) {
  return {
    ...biz, name: page.look.name || biz.name, about: page.look.about, theme: page.look.theme, accent: /^#[0-9a-f]{6}$/i.test(page.look.accent) ? page.look.accent : biz.accent, heading: page.look.heading,
    look: JSON.stringify({ radius: page.look.radius }), page_text: JSON.stringify(page.text), custom_css: cleanCss(page.css), button: JSON.stringify(page.button), cats: page.cats,
    services: page.services.filter((s) => s.name).map((s) => ({ ...s, active: 1, o: serviceOpts(s.opts) }))
  };
}

async function state(env, biz, me, base) {
  const plans = await loadPlans(env, biz, true);
  const versions = (await env.DB.prepare('SELECT id, created_at, by_name FROM page_versions WHERE business_id = ? ORDER BY created_at DESC LIMIT 30').bind(biz.id).all()).results;
  return {
    rev: biz.draft_rev || 0, live: pageOf(biz), draft: parse(biz.draft, null), versions,
    meta: {
      slug: biz.slug, base, me: me.name, staff: biz.staff.map((s) => ({ id: s.id, name: s.name, kind: s.kind, capacity: s.capacity })),
      plans: plans.map((p) => ({ id: p.id, name: p.name })), modules: { orders: isOn(biz, 'orders'), memberships: isOn(biz, 'memberships'), invoices: isOn(biz, 'invoices') },
      missing: missing(biz), text: TEXT_KEYS, presets: PRESETS, logo: biz.logo_v ? `/a/${biz.slug}/logo?v=${biz.logo_v}` : '', cover: biz.cover_v ? `/a/${biz.slug}/cover?v=${biz.cover_v}` : ''
    }
  };
}

const ok = (d, status = 200) => new Response(JSON.stringify(d), { status, headers: { 'content-type': 'application/json', 'cache-control': 'no-store' } });

/** Reads colours and type from a public website, as starting suggestions. */
export async function matchSite(url) {
  let u;
  try { u = new URL(/^https?:\/\//i.test(url) ? url : `https://${url}`); } catch { return { error: 'That doesn\'t look like a web address.' }; }
  if (u.protocol !== 'https:' || !/\./.test(u.hostname) || /^(localhost|\d+\.\d+\.\d+\.\d+|\[)/.test(u.hostname)) return { error: 'Use the site\'s public https address, like https://example.com.' };
  const get = async (x, max) => {
    const r = await fetch(x, { headers: { accept: 'text/html,text/css', 'user-agent': 'Orrery look matcher (+https://arok.ai/orrery/)' }, redirect: 'follow', signal: AbortSignal.timeout(6000) });
    if (!r.ok) throw new Error(`${r.status}`);
    return (await r.text()).slice(0, max);
  };
  let page;
  try { page = await get(u.href, 400000); } catch { return { error: `Couldn't open ${u.host}. Check the address, or set your colours by hand.` }; }
  const sheets = [...page.matchAll(/<link[^>]+rel=["']?stylesheet["']?[^>]*>/gi)].map((m) => /href=["']([^"']+)["']/i.exec(m[0])?.[1]).filter(Boolean).slice(0, 3);
  let cssText = [...page.matchAll(/<style[^>]*>([\s\S]*?)<\/style>/gi)].map((m) => m[1]).join('\n');
  for (const h of sheets) { try { const x = new URL(h, u); if (x.protocol === 'https:') cssText += '\n' + await get(x.href, 300000); } catch { /* one sheet failing is fine */ } }
  const hex = (h) => { h = h.replace('#', ''); if (h.length === 3) h = h.replace(/(.)/g, '$1$1'); return [0, 2, 4].map((i) => parseInt(h.slice(i, i + 2), 16)); };
  const lum = (c) => c.map((v) => { v /= 255; return v <= 0.03928 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4; }).reduce((a, v, i) => a + v * [0.2126, 0.7152, 0.0722][i], 0);
  const sat = (c) => { const mx = Math.max(...c), mn = Math.min(...c); return mx ? (mx - mn) / mx : 0; };
  const counts = {};
  const themeColor = /<meta[^>]+name=["']theme-color["'][^>]*content=["'](#[0-9a-f]{3,6})["']/i.exec(page)?.[1];
  for (const m of cssText.matchAll(/#([0-9a-f]{6}|[0-9a-f]{3})\b/gi)) { const c = hex(m[0]), l = lum(c); if (sat(c) > 0.3 && l > 0.02 && l < 0.8) { const k = '#' + c.map((v) => v.toString(16).padStart(2, '0')).join(''); counts[k] = (counts[k] || 0) + 1; } }
  const top = Object.entries(counts).sort((a, b) => b[1] - a[1]).map((x) => x[0]);
  const accent = themeColor && sat(hex(themeColor)) > 0.3 ? '#' + hex(themeColor).map((v) => v.toString(16).padStart(2, '0')).join('') : top[0] || null;
  const bodyBg = /(?:^|[}\s,])(?:body|html)\s*\{[^}]*background(?:-color)?\s*:\s*(#[0-9a-f]{3,6})/i.exec(cssText)?.[1];
  const theme = bodyBg ? (lum(hex(bodyBg)) < 0.2 ? 'night' : 'bone') : 'bone';
  const font = /(?:^|[}\s,])h1[^{]*\{[^}]*font-family\s*:\s*([^;}]+)/i.exec(cssText)?.[1] || /(?:^|[}\s,])body\s*\{[^}]*font-family\s*:\s*([^;}]+)/i.exec(cssText)?.[1] || '';
  const serif = /serif/i.test(font) && !/sans-serif/i.test(font) || /georgia|times|garamond|playfair|baskerville|bodoni|didot|merriweather|lora/i.test(font);
  return { accent, theme, heading: serif ? 'display' : 'sans', colors: top.slice(0, 6), font: font.trim().slice(0, 80), site: u.host };
}

export async function handleEditor(env, req, biz, me, base, p, method, form, url) {
  if (p === '/app/page' && method === 'GET') {
    return html(shell({
      title: `Orrery: ${biz.name}, page editor`, theme: 'night',
      head: `<meta name="robots" content="noindex">${APP_ICONS}<link rel="stylesheet" href="/static/editor.css?v=${COMMIT}"><script>try{var t=localStorage.getItem('orrery-app-theme');if(t==='bone'||t==='night')document.documentElement.dataset.theme=t}catch(e){}</script>`,
      body: `<div id="editor" data-state="${esc(JSON.stringify(await state(env, biz, me, base)))}"><p class="muted" style="padding:24px">Loading the editor…</p></div><noscript><p style="padding:24px">The page editor needs JavaScript. <a href="/app/setup">Back to Setup</a></p></noscript><script src="/static/editor.js?v=${COMMIT}" defer></script>`
    }));
  }
  if (p === '/app/page/state' && method === 'GET') return ok(await state(env, biz, me, base));
  if (p === '/app/page/draft' && method === 'POST') {
    const draft = form.draft == null ? null : JSON.stringify(form.draft);
    if (draft && draft.length > 200000) return ok({ error: 'That draft is too large to save.' }, 413);
    const r = await env.DB.prepare('UPDATE businesses SET draft = ?, draft_rev = draft_rev + 1 WHERE id = ? AND draft_rev = ?').bind(draft, biz.id, Number(form.rev) || 0).run();
    if (!r.meta.changes) { const now = await env.DB.prepare('SELECT draft, draft_rev FROM businesses WHERE id = ?').bind(biz.id).first(); return ok({ error: 'Someone else changed this page. Their version is loaded.', rev: now.draft_rev, draft: parse(now.draft, null) }, 409); }
    return ok({ rev: (Number(form.rev) || 0) + 1 });
  }
  if (p === '/app/page/publish' && method === 'POST') {
    if ((Number(form.rev) || 0) !== (biz.draft_rev || 0)) return ok({ error: 'Someone else changed this page. Reload to see their changes first.' }, 409);
    const plans = await loadPlans(env, biz, true);
    let c;
    try { c = clean(biz, applyPatch(pageOf(biz), parse(biz.draft, null)), plans); } catch (e) { return ok({ error: e.message, where: e.where || '' }, 400); }
    const DB = env.DB, live = new Map(biz.services.map((s) => [s.id, s]));
    const known = new Set((await DB.prepare('SELECT id FROM services WHERE business_id = ?').bind(biz.id).all()).results.map((r) => r.id));
    const kept = new Set(), stmts = [
      DB.prepare('UPDATE businesses SET name = ?, about = ?, theme = ?, accent = ?, heading = ?, look = ?, page_text = ?, custom_css = ?, button = ?, categories = ?, draft = NULL, draft_rev = draft_rev + 1 WHERE id = ?')
        .bind(c.look.name, c.look.about, c.look.theme, c.look.accent, c.look.heading, JSON.stringify({ radius: c.look.radius, preset: c.look.preset }), Object.keys(c.text).length ? JSON.stringify(c.text) : null, c.css || null, JSON.stringify(c.button), c.cats.length ? JSON.stringify(c.cats) : null, biz.id)
    ];
    for (const s of c.services) {
      const vals = [s.name, s.minutes, s.price_cents, s.buffer_before, s.buffer_after, s.sort, JSON.stringify(s.opts)];
      if (known.has(s.id)) { kept.add(s.id); stmts.push(DB.prepare('UPDATE services SET name = ?, minutes = ?, price_cents = ?, buffer_before = ?, buffer_after = ?, sort = ?, opts = ?, active = 1 WHERE id = ? AND business_id = ?').bind(...vals, s.id, biz.id)); }
      else { s.id = id('svc'); stmts.push(DB.prepare('INSERT INTO services (id, business_id, name, minutes, price_cents, buffer_before, buffer_after, sort, opts) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)').bind(s.id, biz.id, ...vals)); }
    }
    for (const sid of live.keys()) if (!kept.has(sid)) stmts.push(DB.prepare('UPDATE services SET active = 0 WHERE id = ? AND business_id = ?').bind(sid, biz.id)); // existing bookings keep it
    stmts.push(DB.prepare('INSERT INTO page_versions (id, business_id, created_at, by_name, data) VALUES (?, ?, ?, ?, ?)').bind(id('pv'), biz.id, nowTs(), me.name || me.email, JSON.stringify(c)));
    await DB.batch(stmts);
    return ok({ published: true, rev: (biz.draft_rev || 0) + 1 });
  }
  let m = /^\/app\/page\/version\/([\w-]+)$/.exec(p);
  if (m && method === 'GET') {
    const v = await env.DB.prepare('SELECT data FROM page_versions WHERE id = ? AND business_id = ?').bind(m[1], biz.id).first();
    return v ? ok({ page: parse(v.data, null) }) : ok({ error: 'not found' }, 404);
  }
  if (p === '/app/page/match' && method === 'POST') return ok(await matchSite(String(form.url || '')));
  if (p === '/app/page/preview' && method === 'GET') {
    const page = applyPatch(pageOf(biz), parse(biz.draft, null)), view = withPage(biz, page), plans = await loadPlans(env, biz, true);
    applySales(view.services, biz.tz); // as the live page will show them, draft sales included
    const as = url.searchParams.get('as'), host = url.searchParams.get('host');
    const cfg = { ...widgetConfig(view, base, plans), preview: true };
    if (as && plans.some((x) => x.id === as)) { const x = memberExtras(view, as, plans, base); cfg.services = [...cfg.services, ...x.services]; cfg.categories = [...cfg.categories, ...x.categories.filter((c) => !cfg.categories.some((y) => y.name === c.name))]; }
    cfg.ready = true; // the preview shows the page even before it can take bookings
    const tag = `<script type="application/json" id="orrery-cfg" data-host>${JSON.stringify(cfg).replace(/</g, '\\u003c')}</script><script src="/static/book.js" defer></script>${PREVIEW_JS}`;
    if (host) { // a stand-in for the business's own site, light or dark, with the form inline and the Book button
      const dark = host === 'dark';
      return html(`<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><meta name="robots" content="noindex"><title>Preview</title><style>body{margin:0;font:17px/1.6 Georgia,serif;background:${dark ? '#121417' : '#f6f3ee'};color:${dark ? '#e9e5dd' : '#24221f'}}main{max-width:980px;margin:0 auto;padding:40px 20px}h1{font-weight:400;font-size:34px;margin:0 0 8px}a{color:${dark ? '#8fc1ff' : '#1f5f8b'}}.fake{height:12px;border-radius:6px;background:currentColor;opacity:.08;margin:10px 0}</style></head>
<body><main><h1>${esc(page.look.name)}</h1><p>This stands in for a page on your own site. The booking form takes on the site's font and colours; the Book button sits in the corner.</p><div class="fake" style="width:70%"></div><div class="fake" style="width:55%"></div><div id="orrery-widget" style="margin-top:28px"></div></main>${tag}</body></html>`, 200, { 'cache-control': 'no-store' });
    }
    return html(bookingPage(view, base, { plans, cfg, after: PREVIEW_JS }), 200, { 'cache-control': 'no-store' });
  }
  return null;
}

// In the preview: a click on anything marked data-oe tells the editor which setting it is; a double click on
// booking form text edits it in place. The form still works for looking around, but nothing it sends goes anywhere.
const PREVIEW_JS = `<script>(function(){var f0=window.fetch;window.fetch=function(u,o){if(o&&o.method&&o.method!=='GET'&&String(u).indexOf('/v1/')>=0)return Promise.resolve(new Response(JSON.stringify({error:'This is the page editor\\'s preview: nothing is booked, sent or charged here.'}),{headers:{'content-type':'application/json'}}));return f0.apply(this,arguments);};function key(e){var p=e.composedPath();for(var i=0;i<p.length;i++){var n=p[i];if(n&&n.getAttribute&&n.getAttribute('data-oe'))return n;}return null;}
document.addEventListener('click',function(e){var n=key(e);if(n)parent.postMessage({orrery:'edit',key:n.getAttribute('data-oe')},location.origin);},true);
document.addEventListener('dblclick',function(e){var n=key(e);if(!n||n.getAttribute('data-oe').indexOf('text:')!==0)return;e.preventDefault();n.contentEditable='plaintext-only';n.focus();
var k=n.getAttribute('data-oe').slice(5);n.oninput=function(){parent.postMessage({orrery:'text',key:k,value:n.textContent},location.origin);};n.onblur=function(){n.contentEditable='false';};n.onkeydown=function(ev){if(ev.key==='Enter'){ev.preventDefault();n.blur();}};},true);
addEventListener('message',function(e){if(e.origin===location.origin&&e.data&&e.data.orrery==='scroll')scrollTo(0,e.data.y);});})();</script>`;
