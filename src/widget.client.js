// Orrery booking widget. Served as /embed.js (and /static/book.js on Orrery's own pages).
// One script, three ways in: Orrery's hosted page, inline on a business's site, or a floating "Book" button
// that opens a side panel. Everything renders in a shadow root so the host page's styles can't break it, while
// its font and colours are picked up from the page around it. No cookies, no storage, no third-party requests.
(function () {
  'use strict';
  var CSS = __CSS__;
  var script = document.currentScript;
  var ORIGIN = script ? new URL(script.src, location.href).origin : location.origin;
  var reduce = window.matchMedia && matchMedia('(prefers-reduced-motion: reduce)').matches;
  var ICON = {
    prev: '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="m15 18-6-6 6-6"/></svg>',
    next: '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="m9 18 6-6-6-6"/></svg>',
    close: '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M18 6 6 18M6 6l12 12"/></svg>',
    mark: '<svg class="mark" viewBox="0 0 64 64" aria-hidden="true"><ellipse cx="32" cy="32" rx="28" ry="11" fill="none" stroke="currentColor" stroke-width="3" transform="rotate(-24 32 32)"/><circle cx="32" cy="32" r="11" fill="currentColor"/></svg>'
  };
  var esc = function (s) { return String(s == null ? '' : s).replace(/[&<>"']/g, function (c) { return { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]; }); };

  // Time and money, in the business's zone or the visitor's.
  var fmtCache = {};
  function parts(ts, tz) {
    var f = fmtCache[tz] || (fmtCache[tz] = new Intl.DateTimeFormat('en-US', { timeZone: tz, hourCycle: 'h23', year: 'numeric', month: 'numeric', day: 'numeric', hour: 'numeric', minute: 'numeric', weekday: 'short' }));
    var o = {};
    f.formatToParts(new Date(ts * 1000)).forEach(function (p) { o[p.type] = p.value; });
    var pad = function (n) { return String(n).padStart(2, '0'); };
    return { date: o.year + '-' + pad(o.month) + '-' + pad(o.day), min: (+o.hour % 24) * 60 + +o.minute, wd: o.weekday, d: +o.day, m: +o.month };
  }
  var MON = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
  var MONTH = ['January', 'February', 'March', 'April', 'May', 'June', 'July', 'August', 'September', 'October', 'November', 'December'];
  function clock(min) { var h = Math.floor(min / 60); return (h % 12 || 12) + ':' + String(min % 60).padStart(2, '0') + ' ' + (h < 12 ? 'am' : 'pm'); }
  function time(ts, tz) { return clock(parts(ts, tz).min); }
  function dayLabel(ts, tz) { var p = parts(ts, tz); return p.wd + ' ' + p.d + ' ' + MON[p.m - 1]; }
  function addDays(date, n) { var a = date.split('-').map(Number); return new Date(Date.UTC(a[0], a[1] - 1, a[2] + n)).toISOString().slice(0, 10); }
  function dateParts(date) { var d = new Date(date + 'T12:00:00Z'); return { wd: ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'][d.getUTCDay()], long: ['Sunday', 'Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday'][d.getUTCDay()], d: d.getUTCDate(), m: d.getUTCMonth(), y: d.getUTCFullYear() }; }
  function city(tz) { return tz.split('/').pop().replace(/_/g, ' '); }
  function length(min) { var h = Math.floor(min / 60), m = min % 60; return (h ? h + ' hr' : '') + (h && m ? ' ' : '') + (m ? m + ' min' : ''); }

  // Colour: read the host page, keep the accent legible on it.
  var pixel = null;
  function rgb(c) {
    if (!c) return null;
    if (/^#([0-9a-f]{3}|[0-9a-f]{6})$/i.test(c)) { var n = parseInt(c.slice(1).replace(/^(.)(.)(.)$/, '$1$1$2$2$3$3'), 16); return [n >> 16 & 255, n >> 8 & 255, n & 255, 1]; }
    var m = /^rgba?\(\s*([\d.]+)[,\s]+([\d.]+)[,\s]+([\d.]+)(?:[,\s/]+([\d.]+))?\s*\)$/.exec(c);
    if (m) return [+m[1], +m[2], +m[3], m[4] == null ? 1 : +m[4]];
    // Anything else a theme may use (oklch, color(), lab, hsl, names): let the browser convert it to sRGB.
    try {
      pixel = pixel || document.createElement('canvas').getContext('2d', { willReadFrequently: true });
      pixel.fillStyle = '#010203'; pixel.fillStyle = c; // an unknown colour leaves the fill as it was
      if (pixel.fillStyle === '#010203') return null;
      pixel.clearRect(0, 0, 1, 1); pixel.fillRect(0, 0, 1, 1);
      var d = pixel.getImageData(0, 0, 1, 1).data;
      return [d[0], d[1], d[2], d[3] / 255];
    } catch (e) { return null; }
  }
  function lum(c) { return c.slice(0, 3).map(function (v) { v /= 255; return v <= 0.03928 ? v / 12.92 : Math.pow((v + 0.055) / 1.055, 2.4); }).reduce(function (a, v, i) { return a + v * [0.2126, 0.7152, 0.0722][i]; }, 0); }
  function contrast(a, b) { var x = lum(a), y = lum(b); return (Math.max(x, y) + 0.05) / (Math.min(x, y) + 0.05); }
  // Read the page around the widget, then keep everything legible whatever the theme set on the container itself:
  // themes often give a builder module a link colour or a heading weight that suits nothing inside a booking form.
  function seen(el) { return el.getClientRects().length > 0 && (el.textContent || '').trim().length > 1; }
  // The closest content to the widget; for text, the longest paragraph there, so a coloured eyebrow or caption isn't taken for body copy.
  function near(ref, sel, longest) {
    for (var scope = ref.parentElement, i = 0; scope && i < 8; scope = scope.parentElement, i++) {
      var els = scope.querySelectorAll(sel), best = null, bl = 0;
      for (var j = 0; j < els.length && j < 60; j++) {
        var el = els[j], n = (el.textContent || '').trim().length;
        if (ref.contains(el) || el.closest('[data-orrery], header, nav, footer') || !seen(el)) continue;
        if (!longest) return el;
        if (n > bl) { bl = n; best = el; }
      }
      if (best) return best;
    }
    return null;
  }
  function ground(ref) {
    for (var n = ref; n && n.nodeType === 1; n = n.parentElement) {
      var st = getComputedStyle(n), b = rgb(st.backgroundColor);
      if (st.backgroundImage && st.backgroundImage !== 'none') return { c: null, sure: false }; // a photo or gradient (its fallback colour may not be what shows)
      if (b && b[3] > 0.5) return { c: b, sure: true };
    }
    return { c: [255, 255, 255, 1], sure: true };
  }
  function pick(list, bg, min) {
    var best = null, bc = 0;
    for (var i = 0; i < list.length; i++) { var c = list[i]; if (!c || c[3] < 0.5) continue; var k = contrast(c, bg); if (k >= min) return c; if (k > bc) { bc = k; best = c; } }
    return null;
  }
  // `accent` is the embed's own data-accent, if it had one. Reads only the page, never the widget itself, so it can run again.
  function adapt(host, cfg, accent, boxless) {
    host.removeAttribute('data-surface');
    var at = host.parentElement || document.body;
    var body = near(host, 'p, li', true) || document.body, link = near(host, 'a[href]:not([class*="button"]):not([class*="btn"])');
    var colorOf = function (el) { return el ? rgb(getComputedStyle(el).color) : null; };
    var g = ground(at), fgs = [colorOf(body), colorOf(at), colorOf(document.body)];
    var bg = g.c;
    if (!g.sure) { // no solid colour behind the widget: give it its own surface, light or dark to suit the page's text
      var t = fgs[0] || fgs[1] || [28, 27, 31, 1];
      bg = lum(t) > 0.4 ? [20, 21, 24, 1] : [251, 249, 245, 1];
      if (!boxless) host.setAttribute('data-surface', ''); // the floating button needs no box; its panel has its own ground
    }
    var dark = lum(bg) < 0.2;
    var fg = pick(fgs, bg, 4.5) || (dark ? [243, 240, 234, 1] : [28, 27, 31, 1]);
    var ac = pick([rgb(accent || cfg.accent), colorOf(link)], bg, 3) || (dark ? [201, 163, 91, 1] : [125, 90, 26, 1]);
    var css = function (c) { return 'rgb(' + c.slice(0, 3).map(Math.round).join(' ') + ')'; };
    host.style.setProperty('--o-ground', css(bg));
    host.style.setProperty('--o-text', css(fg));
    host.style.setProperty('--o-accent', css(ac));
    host.style.setProperty('--o-on-accent', lum(ac) > 0.32 ? '#17161a' : '#fbf8f2');
    host.style.setProperty('--o-font', getComputedStyle(body).fontFamily);
  }
  // Sites with a light and dark switch (a class or attribute on <html> or <body>, or the visitor's system setting): read the page again.
  function follow(host, cfg, accent, boxless) {
    adapt(host, cfg, accent, boxless);
    var t1, t2, again = function () {
      var run = function () { if (host.isConnected) adapt(host, cfg, accent, boxless); };
      clearTimeout(t1); clearTimeout(t2); t1 = setTimeout(run, 60); t2 = setTimeout(run, 700); // again once any colour transition has finished
    };
    if (window.MutationObserver) { var mo = new MutationObserver(again), o = { attributes: true }; mo.observe(document.documentElement, o); mo.observe(document.body, o); }
    var mq = window.matchMedia && matchMedia('(prefers-color-scheme: dark)');
    if (mq && mq.addEventListener) mq.addEventListener('change', again);
  }

  // The business's own CSS (page editor, Advanced) comes after Orrery's, inside the shadow root: it can restyle the
  // form but never the site around it. Its corners are a variable too.
  function shadow(host, cfg) {
    var root = host.shadowRoot || host.attachShadow({ mode: 'open' });
    root.innerHTML = '<style>' + CSS + '</style>' + (cfg && cfg.css ? '<style>' + cfg.css.replace(/</g, '') + '</style>' : '');
    if (cfg && cfg.radius) host.style.setProperty('--o-radius', cfg.radius);
    return root;
  }

  function Booker(box, cfg) {
    var api = function (p) { return cfg.base + '/v1/' + cfg.slug + p; };
    var money = function (c) { return new Intl.NumberFormat('en-US', { style: 'currency', currency: cfg.currency.toUpperCase() }).format(c / 100); };
    var myTz = (Intl.DateTimeFormat().resolvedOptions().timeZone) || cfg.tz;
    var locs = cfg.locations || [];
    var byId = {}; cfg.staff.forEach(function (p) { byId[p.id] = p; });
    // Text the business rewrote in the page editor; in the editor's preview, each piece is marked so a click finds its setting.
    var T = function (k, d) { return cfg.text && cfg.text[k] || d; };
    var tx = function (k, d) { return cfg.preview ? '<span data-oe="text:' + k + '">' + esc(T(k, d)) + '</span>' : esc(T(k, d)); };
    var oe = function (k) { return cfg.preview ? ' data-oe="' + esc(k) + '"' : ''; };
    var S = { loc: locs.length > 1 ? locs[0].id : '', svc: null, staff: '', from: cfg.today, day: null, start: null, end: null, who: null, cache: {}, sent: {}, prev: {}, zone: myTz !== cfg.tz && cfg.session !== 'in_person' ? 'me' : 'biz',
      len: 0, qty: 1, answers: {}, addr: {}, q: null, repeat: 1, nfrom: cfg.today, ndays: {}, checkin: null, checkout: null, session: null, sessions: null };
    // Members can book further ahead.
    var lastDay = function () { return addDays(cfg.today, cfg.windowDays + (S.member ? S.member.aheadDays : 0)); };
    var MKEY = 'orrery-member:' + cfg.slug;
    var store = function (v) { try { if (v) localStorage.setItem(MKEY, v); else localStorage.removeItem(MKEY); } catch (e) { /* private browsing: just not remembered */ } };
    var stored = function () { try { return localStorage.getItem(MKEY) || ''; } catch (e) { return ''; } };
    var $ = function (s) { return box.querySelector(s); };
    var beacon = function (step) { if (S.sent[step] || cfg.demo) return; S.sent[step] = 1; try { navigator.sendBeacon(api('/e'), step); } catch (e) { /* counting is best-effort */ } };
    // The location's own time zone when it has one, else the business's.
    var TZ = function () { var l = locs.filter(function (x) { return x.id === S.loc; })[0] || (locs.length === 1 ? locs[0] : null); return (l && l.tz) || cfg.tz; };
    var tz = function () { return S.zone === 'me' ? myTz : TZ(); };
    var svc = function () { return cfg.services.filter(function (s) { return s.id === S.svc; })[0]; };
    var name = function (id) { return byId[id] ? byId[id].name : ''; };
    var here = function (id) { var p = byId[id]; return p && (!S.loc || !p.location || p.location === S.loc); };
    // Tabs: the business's own categories, in its order; services without one go under "More".
    var cats = (cfg.categories || []).map(function (c) { return c.name; });
    var pub = { services: cfg.services, categories: cfg.categories || [] };   // what everyone sees; a member's code adds hidden ones
    function reveal2(x) {
      var have = {}; pub.services.forEach(function (s) { have[s.id] = 1; });
      cfg.services = pub.services.concat((x && x.services || []).filter(function (s) { return !have[s.id]; }));
      var names = pub.categories.map(function (c) { return c.name; });
      cfg.categories = pub.categories.concat((x && x.categories || []).filter(function (c) { return names.indexOf(c.name) < 0; }));
      cats = cfg.categories.map(function (c) { return c.name; });
      (x && x.staff || []).forEach(function (p) { if (!byId[p.id]) { byId[p.id] = p; cfg.staff.push(p); } });
      if (!cfg.services.some(function (s) { return s.id === S.svc; })) { S.svc = pub.services[0].id; S.cat = catOf(pub.services[0]); }
    }
    // A question only some members see.
    var shown = function (f) { return !f.plans || !f.plans.length || !!(S.member && f.plans.indexOf(S.member.planId) >= 0); };
    // A price for members, and for everyone else: "$315 · Members $220", or the member's own price.
    var mine = function () { return !!(S.member && S.member.prices !== false); };   // this member's plan gets member prices
    var both = function (list, member) { return member == null ? money(list) : mine() ? money(member) : S.member ? money(list) : money(list) + ' · Members ' + money(member); };
    // Tabs under tabs: a service in "ISO 22196" (under Verification) sits in the Verification tab, then its own sub-tab.
    var parentOf = function (c) { var k = (cfg.categories || []).filter(function (x) { return x.name === c; })[0]; return k && k.parent || ''; };
    var catOf = function (s) { var c = cats.indexOf(s.category) >= 0 ? s.category : 'More'; return parentOf(c) || c; };
    var offered = function () { return cfg.services.filter(function (s) { return s.unit === 'order' || s.who.some(here); }); };
    var tabs = function () { var t = []; offered().forEach(function (s) { var c = catOf(s); if (t.indexOf(c) < 0) t.push(c); }); return cats.length ? cats.filter(function (c) { return t.indexOf(c) >= 0; }).concat(t.indexOf('More') >= 0 ? ['More'] : []) : []; };
    var inTab = function () { return offered().filter(function (s) { return tabs().length < 2 || catOf(s) === S.cat; }); };
    var subs = function () { var t = []; inTab().forEach(function (s) { if (parentOf(s.category) && t.indexOf(s.category) < 0) t.push(s.category); }); return cats.filter(function (c) { return t.indexOf(c) >= 0; }); };
    // ponytail: a tab with sub-tabs shows only its sub-tabs' services; put the rest in a sub-tab of their own
    var services = function () { var cur = svc(), sb = subs(), on = cur && sb.indexOf(cur.category) >= 0 ? cur.category : sb[0]; return inTab().filter(function (s) { return !sb.length || s.category === on; }); };
    var pool = function () { var s = svc(); return s ? s.who.filter(here) : []; };
    var people = function () { return pool().every(function (id) { return byId[id].kind !== 'resource'; }); };
    var needsQuote = function (s) { return !!S.member || (s.tiers && s.tiers.length) || s.pack || s.flexMax || s.partyMax > 1 || s.fields.length || s.place !== 'here' || s.unit === 'night' || s.peak; };
    var unitText = function (s) { return s.unit === 'night' ? ' a night' : s.perPerson ? (s.unit === 'order' ? ' each' : ' a person') : ''; };
    S.cat = tabs()[0] || '';
    // Guided: with two or more tabs the visitor first chooses from a short list (S.pick), then, in a tab with sub-tabs,
    // which one (S.subPick). A deep link (data-tab, an offer) skips straight to it.
    S.pick = tabs().length > 1; S.subPick = true; S.step = 0;
    // data-tab="Yoga" on the embed starts on that tab (the business's yoga page, say); an unknown name is ignored.
    if (cfg.tab) tabs().forEach(function (c) { if (c.toLowerCase() === String(cfg.tab).trim().toLowerCase()) { S.cat = c; S.pick = false; } });
    if (cfg.offer) { var of = cfg.services.filter(function (x) { return x.id === cfg.offer.service; })[0]; if (of) { S.cat = catOf(of); S.svc = of.id; S.pick = false; S.subPick = false; } }
    S.svc = S.svc || (services()[0] || cfg.services[0] || {}).id;

    if (!cfg.ready || !S.svc) { box.innerHTML = '<p class="o-empty">' + esc(cfg.name) + ' is still setting up online booking.</p>'; return; }

    box.innerHTML =
      '<div class="o-grid"><div class="o-main">' +
        (locs.length > 1 ? '<section><h3 class="o-h" id="o-h-loc">' + tx('location', 'Location') + '</h3><div class="o-locs o-chips" role="group" aria-labelledby="o-h-loc"></div></section>' : '') +
        '<section class="o-member" hidden></section>' +
        '<section class="o-tabs-s" hidden></section>' +
        '<section class="o-svc-s"><h3 class="o-h" id="o-h-svc">' + tx('service', 'Service') + '</h3><div class="o-svcs" role="group" aria-labelledby="o-h-svc"></div></section>' +
        '<section class="o-details" aria-label="Your booking" hidden></section>' +
        '<section class="o-who"><h3 class="o-h" id="o-h-who"></h3><div class="o-people" role="group" aria-labelledby="o-h-who"></div></section>' +
        '<div class="o-when"></div>' +
      '</div><div class="o-side">' +
        '<section class="o-plan" aria-labelledby="o-plan-t"><h3 class="title" id="o-plan-t">' + tx('plan', 'What you pay, and when') + '</h3><ul class="o-lines" hidden></ul><ol class="o-tl"></ol>' +
          '<div class="o-due"><span>Due today</span><span class="big" data-due></span></div><div class="o-pay" role="radiogroup" aria-label="How to pay" hidden></div><p class="o-note" data-note hidden></p></section>' +
        '<p class="o-summary" aria-live="polite"></p>' +
        '<div class="o-reveal"><div><form class="o-form">' +
          '<label class="o-field">Your name<input name="name" autocomplete="name" required maxlength="80"></label>' +
          '<label class="o-field">Email for your receipt<input name="email" type="email" autocomplete="email" required maxlength="200"></label>' +
          '<div class="o-contact"></div>' +
          '<div class="o-sign"></div>' +
          '<p class="o-alert" role="alert" hidden></p>' +
          '<button type="submit" class="o-go"' + oe('text:book') + ' disabled>' + esc(T('book', 'Book')) + '</button>' +
          '<button type="button" class="o-quiet o-ask" data-ask hidden>Ask for a quote</button>' +
          '<p class="o-fine"><span class="o-rule"></span>' + (cfg.demo ? ' Showcase page: nothing is saved or charged.' : '') + ' <a href="' + esc(cfg.privacy) + '" target="_blank" rel="noopener">Privacy</a> · <a href="' + esc(cfg.data) + '" target="_blank" rel="noopener">Your data</a></p>' +
        '</form></div></div>' +
      '</div></div>';

    // Where, what, and with whom
    function renderLocs() {
      var b = $('.o-locs'); if (!b) return;
      b.innerHTML = locs.map(function (l) { return '<button type="button" class="o-person" data-loc="' + esc(l.id) + '" aria-pressed="' + (S.loc === l.id) + '">' + esc(l.name) + (l.address ? '<small>' + esc(l.address) + '</small>' : '') + '</button>'; }).join('');
    }
    // The menu: "What do you need?" (one row per tab), then a trail back, then "Which one?" for a tab with sub-tabs.
    var blurbOf = function (c) { var k = (cfg.categories || []).filter(function (x) { return x.name === c; })[0]; return k && k.blurb || ''; };
    var row = function (attr, name, blurb, tag) { return '<button type="button" class="o-cat" ' + attr + '><span><span class="name">' + esc(name) + (tag ? ' <span class="o-tag">' + esc(tag) + '</span>' : '') + '</span>' + (blurb ? '<span class="meta">' + esc(blurb) + '</span>' : '') + '</span><span class="o-chev" aria-hidden="true">' + ICON.next + '</span></button>'; };
    function renderTabs() {
      var t = tabs(), sb = subs(), sec = $('.o-tabs-s'), cur = svc().category, choosing = S.pick || (sb.length > 0 && S.subPick), h = '';
      sec.hidden = t.length < 2 && !sb.length;
      box.classList.toggle('o-picking', !sec.hidden && choosing);
      if (S.pick && t.length > 1) {
        h = '<h3 class="o-title">' + tx('pick', 'What do you need?') + '</h3><div class="o-cats">' + t.map(function (c) {
          var inIt = offered().filter(function (s) { return catOf(s) === c; }), members = inIt.length && inIt.every(function (s) { return s.membersOnly; });
          return row('data-cat="' + esc(c) + '"' + oe('cat:' + c), c, blurbOf(c), members ? 'Members' : '');
        }).join('') + '</div>';
      } else {
        var trail = t.length > 1 ? '<button type="button" class="o-back" data-menu>' + ICON.prev + 'All services</button><span aria-hidden="true">/</span>' : '';
        var here = sb.length && !S.subPick ? '<button type="button" class="o-crumb" data-subpick>' + esc(S.cat) + '</button><span aria-hidden="true">/</span><span>' + esc(cur) + '</span><button type="button" class="o-change" data-subpick>Change</button>' : '<span>' + esc(S.cat) + '</span>';
        h = (trail || sb.length ? '<nav class="o-trail" aria-label="Where you are">' + trail + here + '</nav>' : '');
        if (sb.length && S.subPick) h += '<h3 class="o-title">' + tx('which', 'Which one?') + '</h3>' + (blurbOf(S.cat) ? '<p class="o-tab-blurb">' + esc(blurbOf(S.cat)) + '</p>' : '') + '<div class="o-cats o-cats-sub">' + sb.map(function (c) { return row('data-sub="' + esc(c) + '"' + oe('cat:' + c), c, blurbOf(c)); }).join('') + '</div>';
        else { var b = blurbOf(sb.indexOf(cur) >= 0 ? cur : S.cat); if (b) h += '<p class="o-tab-blurb">' + esc(b) + '</p>'; }
      }
      sec.innerHTML = h;
    }
    // One service in a tab or sub-tab: the tab already chose it, so the list goes and the form takes its name.
    var alone = function () { return services().length === 1 && (tabs().length > 1 || subs().length > 0); };
    function renderServices() {
      $('.o-svc-s').hidden = alone();
      $('.o-svcs').innerHTML = services().map(function (s) {
        var meta = s.form ? 'Submit online' : s.unit === 'order' ? 'Order online' : s.unit === 'night' ? (s.nightsMin > 1 ? s.nightsMin + ' nights or more' : 'Per night') : s.unit === 'session' ? 'Sessions' : s.flexMax ? length(s.minutes) + ' to ' + length(s.flexMax) : length(s.minutes);
        var low = s.price, opts = [];
        s.fields.forEach(function (f) { if (f.type === 'multi') opts = opts.concat(f.options.filter(function (o) { return o.cents; })); });
        if (!low && opts.length) low = Math.min.apply(null, opts.map(function (o) { return mine() && o.memberCents != null ? o.memberCents : o.cents; }));
        var tag = s.only && s.only.length ? s.only.join(', ') : 'Members';
        return '<button type="button" class="o-svc" data-svc="' + esc(s.id) + '"' + oe('svc:' + s.id) + ' aria-pressed="' + (s.id === S.svc) + '"><span class="dot"></span><span><span class="name">' + esc(s.name) + '</span><span class="meta">' + meta + (s.membersOnly ? ' · <span class="o-tag">' + esc(tag) + '</span>' : '') + '</span></span><span class="price">' + (s.varies ? 'from ' : '') + (s.was && !(mine() && s.memberPrice != null) ? '<s class="o-was"><span class="o-sr">Regular price </span>' + money(s.was) + '</s> ' : '') + money(mine() && s.memberPrice != null ? s.memberPrice : low) + '<small>' + unitText(s) + '</small>' + (s.was ? '<small class="o-sale">Sale through ' + new Date(s.saleUntil + 'T12:00:00Z').toLocaleDateString('en-US', { month: 'short', day: 'numeric', timeZone: 'UTC' }) + '</small>' : '') + (!S.member && s.memberPrice != null ? '<small class="o-mprice">Members ' + money(s.memberPrice) + '</small>' : '') + '</span></button>';
      }).join('');
    }
    function face(p) { return '<span class="o-face" aria-hidden="true">' + (p.photo ? '<img src="' + esc(p.photo) + '" alt="" loading="lazy">' : esc(p.name.split(/\s+/).map(function (w) { return w[0]; }).join('').slice(0, 2).toUpperCase())) + '</span>'; }
    function renderPeople() {
      var ids = pool(), s = svc(), sec = $('.o-who');
      sec.hidden = ids.length < 2;
      if (S.staff && ids.indexOf(S.staff) < 0) S.staff = '';
      var label = s.label || (people() ? 'With' : 'Which one');
      $('#o-h-who').textContent = label;
      $('.o-people').innerHTML = '<button type="button" class="o-person anyone" data-who="" aria-pressed="' + (S.staff === '') + '"><span class="o-face" aria-hidden="true">+</span>' + (s.label ? 'Any ' + esc(s.label.toLowerCase()) : 'Anyone') + '</button>' +
        ids.map(function (id) { var p = byId[id]; return '<button type="button" class="o-person" data-who="' + esc(p.id) + '" aria-pressed="' + (S.staff === p.id) + '">' + (p.kind === 'resource' && !p.photo ? '' : face(p)) + esc(p.name) + (p.capacity > 1 ? '<small>' + p.capacity + ' ' + (s.perPerson ? 'places' : 'available') + '</small>' : '') + '</button>'; }).join('');
    }

    // The details that shape the price and the time: length, party, questions, addresses, repeats.
    // A form with two or more sections goes a section at a time (S.step); the contact details and the button come last.
    function groupsOf(s) {
      var g = [];
      s.fields.forEach(function (f) { if (!shown(f)) return; if (f.section || !g.length) g.push({ title: f.section || 'Details', fields: [] }); g[g.length - 1].fields.push(f); });
      return g;
    }
    var steps = function () { var g = groupsOf(svc()); return g.length > 1 ? g : null; };
    function renderDetails() {
      var s = svc(), h = '', sec = $('.o-details'), gs = steps(), at = 0;
      if (s.tiers && s.tiers.length) {
        h += '<label class="o-field">How long<select name="len">' + s.tiers.map(function (t) { return '<option value="' + t.minutes + '"' + (t.minutes === S.len ? ' selected' : '') + '>' + length(t.minutes) + ', ' + money(t.cents) + (s.perPerson ? ' each' : '') + '</option>'; }).join('') + '</select></label>';
      } else if (s.flexMax) {
        var opts = '';
        for (var m = s.minutes; m <= s.flexMax; m += s.flexStep) opts += '<option value="' + m + '"' + (m === S.len ? ' selected' : '') + '>' + length(m) + (s.extra ? ', ' + money(s.price + Math.round((m - s.minutes) / s.flexStep) * s.extra) : '') + '</option>';
        h += '<label class="o-field">How long<select name="len">' + opts + '</select></label>';
      }
      if (s.partyMax > 1) h += '<label class="o-field">' + (s.perPerson && s.unit !== 'order' ? 'People' : 'How many') + '<input name="qty" type="number" inputmode="numeric" min="1" max="' + s.partyMax + '" value="' + S.qty + '"></label>';
      if (s.place === 'client') h += '<label class="o-field o-wide">Address<input name="address" autocomplete="street-address" maxlength="300" value="' + esc(S.addr.address || '') + '" placeholder="Street, city, ZIP"></label>';
      if (s.place === 'route') h += '<label class="o-field o-wide">Pickup address<input name="pickup" maxlength="300" value="' + esc(S.addr.pickup || '') + '" placeholder="Street, city, ZIP"></label><label class="o-field o-wide">Dropoff address<input name="dropoff" maxlength="300" value="' + esc(S.addr.dropoff || '') + '" placeholder="Street, city, ZIP"></label>';
      var head = h; h = '';
      var parts = [];
      s.fields.forEach(function (f) {
        if (!shown(f)) return;
        if (gs && f.section && h) { parts.push(h); h = ''; }
        var v = S.answers[f.id], n = 'f_' + f.id, note = f.note ? '<small>' + esc(f.note) + '</small>' : '', opt = f.required ? '' : ' <small>optional</small>', wide = f.label.length > 32 ? ' o-wide' : '';
        // A short unpriced choice (Yes / No, Pass / Fail) reads as a checklist row; longer lists stay a menu.
        var yn = f.type === 'choice' && f.options.length <= 3 && f.options.every(function (o) { return !o.cents && !o.pct && !o.refuse && !o.quote && o.label.length <= 12; });
        if (f.section && !gs) h += '<h4 class="o-sec o-wide">' + esc(f.section) + '</h4>';
        if (yn) h += '<div class="o-yn o-wide" role="radiogroup" aria-labelledby="o-q-' + esc(f.id) + '"><span id="o-q-' + esc(f.id) + '">' + esc(f.label) + opt + note + '</span><span class="o-seg">' + f.options.map(function (o) { return '<label><input type="radio" name="' + n + '" value="' + esc(o.label) + '"' + (v === o.label ? ' checked' : '') + '><span>' + esc(o.label) + '</span></label>'; }).join('') + '</span></div>';
        else if (f.type === 'number') h += '<label class="o-field' + wide + '">' + esc(f.label) + (f.unit ? ' (' + esc(f.unit) + ')' : '') + '<input name="' + n + '" type="number" inputmode="decimal" min="0"' + (f.max != null ? ' max="' + f.max + '"' : '') + ' value="' + (v == null ? '' : esc(v)) + '">' + (f.perUnit ? '<small>' + both(f.perUnit, f.memberPerUnit) + ' each</small>' : '') + note + '</label>';
        else if (f.type === 'choice') h += '<label class="o-field' + wide + '">' + esc(f.label) + '<select name="' + n + '"><option value="">Choose</option>' + f.options.map(function (o) { return '<option' + (v === o.label ? ' selected' : '') + '>' + esc(o.label) + '</option>'; }).join('') + '</select>' +
          (f.options.some(function (o) { return o.cents || o.pct || o.refuse || o.quote; }) ? '<small>' + f.options.filter(function (o) { return o.cents || o.pct || o.refuse || o.quote; }).map(function (o) { return esc(o.label) + ': ' + (o.refuse ? 'not accepted' : o.quote ? 'by quote' : o.pct ? '+' + o.pct + '%' : '+' + both(o.cents, o.memberCents)); }).join(' · ') + '</small>' : '') + note + '</label>';
        else if (f.type === 'multi') {
          // A long price list folds into its groups: "AATCC  8 tests, 1 picked". Groups with a ticked item start open.
          var item = function (o) { return '<label class="o-consent"><input type="checkbox" name="' + n + '" value="' + esc(o.label) + '"' + ((v || []).indexOf(o.label) >= 0 ? ' checked' : '') + '><span>' + esc(o.label) + '</span>' + (o.cents ? '<span class="o-mp">' + both(o.cents, o.memberCents) + '</span>' : '') + '</label>'; };
          var groups = []; f.options.forEach(function (o) { var last = groups[groups.length - 1]; if (!last || last.name !== (o.group || '')) groups.push(last = { name: o.group || '', items: [] }); last.items.push(o); });
          h += '<fieldset class="o-multi o-wide"><legend' + (gs && f.section === f.label ? ' class="o-sr"' : '') + '>' + esc(f.label) + opt + '</legend>' + (groups.length > 1 && groups.every(function (x) { return x.name; }) ? groups.map(function (x) {
            var picked = x.items.filter(function (o) { return (v || []).indexOf(o.label) >= 0; }).length;
            return '<details class="o-gd"' + (picked ? ' open' : '') + '><summary><span class="o-grp">' + esc(x.name) + '</span><span class="o-gc" data-gc>' + countText(x.items.length, picked) + '</span></summary>' + x.items.map(item).join('') + '</details>';
          }).join('') : f.options.map(item).join('')) + note + '</fieldset>';
        }
        else if (f.type === 'check') h += '<label class="o-consent o-wide"><input type="checkbox" name="' + n + '"' + (v ? ' checked' : '') + (f.required ? ' required' : '') + '>' + esc(f.label) + (f.cents ? ' (+' + money(f.cents) + ')' : '') + '</label>';
        else if (f.type === 'long') h += '<label class="o-field o-wide">' + esc(f.label) + opt + '<textarea name="' + n + '" rows="4" maxlength="4000">' + esc(v || '') + '</textarea>' + note + '</label>';
        else h += '<label class="o-field o-wide">' + esc(f.label) + opt + '<input name="' + n + '" maxlength="500" value="' + esc(v || '') + '">' + note + '</label>';
      });
      if (s.repeatMax > 1 && s.unit === 'slot') {
        var r = '<option value="1">Just once</option>';
        for (var k = 2; k <= s.repeatMax; k++) r += '<option value="' + k + '"' + (S.repeat === k ? ' selected' : '') + '>Every week, ' + k + ' times</option>';
        h += '<label class="o-field">How often<select name="repeat">' + r + '</select></label>';
      }
      if (s.pack) h += '<div class="o-field o-wide o-pack"><label for="o-pk">Have a class pack? Its code<input id="o-pk" name="packCode" autocomplete="off" maxlength="40" value="' + esc(S.packCode || '') + '" placeholder="From your pack email"></label>' +
        '<button type="button" class="o-quiet" data-buy>Or buy ' + s.pack.count + ' classes for ' + money(s.pack.cents) + (s.pack.days ? ', use within ' + s.pack.days + ' days' : '') + '</button></div>';
      if (s.unit === 'order' && cfg.codes) h += '<label class="o-field o-wide">Discount code<input name="discount" autocomplete="off" maxlength="32" value="' + esc(S.discount || '') + '" placeholder="Optional"></label>';
      var title = alone() ? '<h3 class="o-title">' + esc(s.name) + '</h3>' : '<h3 class="o-h">' + (s.form ? 'Your form' : s.unit === 'order' ? 'Your order' : 'Your booking') + '</h3>';
      if (gs) {
        parts.push(h);
        parts[0] = head + parts[0];
        S.step = Math.min(S.step, gs.length - 1);
        sec.hidden = false;
        sec.innerHTML = title + '<div class="o-stepbar" aria-hidden="true">' + gs.map(function (g, i) { return '<span class="' + (i <= S.step ? 'on' : '') + '"></span>'; }).join('') + '</div>' +
          parts.map(function (p, i) { return '<div class="o-step" data-step="' + i + '"' + (i === S.step ? '' : ' hidden') + '><p class="o-stepof">Step ' + (i + 1) + ' of ' + gs.length + '</p><h4 class="o-steph" tabindex="-1">' + esc(gs[i].title) + '</h4><div class="o-fields">' + p + '</div></div>'; }).join('') +
          '<p class="o-steperr" role="alert" hidden></p><div class="o-stepnav">' + (S.step > 0 ? '<button type="button" class="o-quiet" data-stepback>Back</button>' : '<span></span>') +
          (S.step < gs.length - 1 ? '<button type="button" class="o-next" data-stepnext>Next: ' + esc(gs[S.step + 1].title) + '</button>' : '') + '</div><p class="o-qerr" role="alert" hidden></p>';
        box.classList.toggle('o-midsteps', S.step < gs.length - 1);
        return;
      }
      box.classList.remove('o-midsteps');
      h = head + h;
      sec.hidden = !h;
      sec.innerHTML = h ? title + '<div class="o-fields">' + h + '</div><p class="o-qerr" role="alert" hidden></p>' : '';
    }
    var countText = function (n, picked) { return n + (n === 1 ? ' item' : ' items') + (picked ? ', ' + picked + ' picked' : ''); };
    // Moving between steps keeps every answer (all steps stay in the page; only one shows). Next checks this step first.
    function goStep(to) {
      var gs = steps(); if (!gs) return;
      readDetails();
      if (to > S.step) {
        var missing = gs[S.step].fields.filter(function (f) { var v = S.answers[f.id]; return f.required && (v == null || v === '' || v === false || (Array.isArray(v) && !v.length)); });
        if (missing.length) { var e = $('.o-steperr'); e.hidden = false; e.textContent = 'Still needed: ' + missing.map(function (f) { return f.label; }).join(', ') + '.'; return; }
      }
      S.step = Math.max(0, Math.min(gs.length - 1, to));
      renderDetails(); readDetails(); showQuoteState();
      var hd = box.querySelector('.o-step:not([hidden]) .o-steph'); if (hd) { hd.focus({ preventScroll: true }); $('.o-details').scrollIntoView({ block: 'start', behavior: reduce ? 'auto' : 'smooth' }); }
    }
    function readDetails() {
      var s = svc(), f = $('.o-details');
      if (!f || f.hidden) return;
      var val = function (n) { var e = f.querySelector('[name="' + n + '"]'); if (e && e.type === 'radio') { var c = f.querySelector('[name="' + n + '"]:checked'); return c ? c.value : ''; } return e ? (e.type === 'checkbox' ? e.checked : e.value) : undefined; };
      if (s.flexMax || (s.tiers && s.tiers.length)) S.len = +val('len');
      if (s.pack) S.packCode = (val('packCode') || '').trim().toUpperCase();
      if (s.unit === 'order' && cfg.codes) S.discount = (val('discount') || '').trim().toUpperCase();
      if (s.partyMax > 1) S.qty = Math.max(1, Math.min(s.partyMax, +val('qty') || 1));
      ['address', 'pickup', 'dropoff'].forEach(function (k) { var v = val(k); if (v !== undefined) S.addr[k] = v; });
      s.fields.forEach(function (x) { S.answers[x.id] = x.type === 'multi' ? [].map.call(f.querySelectorAll('[name="f_' + x.id + '"]:checked'), function (e) { return e.value; }) : val('f_' + x.id); });
      if (val('repeat') !== undefined) S.repeat = +val('repeat');
    }

    // Price: worked out on the server whenever the details change (distance, weight, add-ons, peak times).
    var qTimer = null, qToken = 0;
    function quoteBody() { return { service: S.svc, packCode: S.packCode, discount: svc().unit === 'order' ? S.discount || undefined : undefined, memberCode: S.member ? S.member.code : undefined, len: S.len, qty: S.qty, answers: S.answers, address: S.addr.address, pickup: S.addr.pickup, dropoff: S.addr.dropoff, location: S.loc, nights: S.checkin && S.checkout ? nightsBetween() : undefined, start: S.start || undefined }; }
    function requote(timesToo) {
      var s = svc();
      if (!needsQuote(s)) { S.q = { total: s.price, lines: [], len: s.minutes, ret: 0, qty: 1 }; renderPlan(); return; }
      clearTimeout(qTimer);
      qTimer = setTimeout(function () {
        var my = ++qToken;
        fetch(api('/quote'), { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(quoteBody()) }).then(function (r) { return r.json(); }).then(function (d) {
          if (my !== qToken) return;
          var reshaped = !S.q || S.q.len !== d.len || S.q.ret !== d.ret || S.q.qty !== d.qty;
          S.q = d; showQuoteState(); renderPlan(); summary(); if (S.start || S.checkout || S.session) reveal(true);
          if (reshaped && s.unit === 'slot') { if (timesToo !== false) reset(); load(); }
        }).catch(function () {});
      }, s.place === 'here' ? 260 : 800);
    }
    function showQuoteState() {
      var e = $('.o-qerr'), d = S.q || {}, pk = d.pack, need = S.qty * (svc().unit === 'slot' ? S.repeat : 1);
      var packErr = pk && pk.invalid ? 'That pack code isn\'t valid for this class, or it has expired.' : pk && pk.left < need ? 'That pack has ' + pk.left + ' class' + (pk.left === 1 ? '' : 'es') + ' left, and this needs ' + need + '.' : '';
      var mErr = d.member && d.member.invalid ? 'Your member code isn\'t current. Remove it, or check your welcome email.' : '';
      var dErr = d.discount && d.discount.invalid ? d.discount.invalid : '';
      if (e) { e.hidden = !(d.error || packErr || mErr || dErr); e.textContent = d.error || packErr || mErr || dErr; }
      var ask = $('.o-ask'), needQuote = !!d.quote;
      ask.hidden = !needQuote;
      $('.o-go').hidden = needQuote;
      if (needQuote) reveal(true);
    }
    var usingPack = function () { var p = S.q && S.q.pack; return !!(p && !p.invalid && p.left >= S.qty * (svc().unit === 'slot' ? S.repeat : 1)); };
    var priceNow = function () { var s = svc(); return S.q ? S.q.total : s.price; };

    // When: a week of times, a range of nights, or a list of sessions.
    function renderWhen() {
      var s = svc(), w = $('.o-when');
      if (s.unit === 'night') {
        w.innerHTML = '<section><div class="o-row" style="margin-bottom:10px"><span class="o-month" aria-live="polite"></span><span class="o-nav"><button type="button" class="o-icon" data-nprev aria-label="Earlier">' + ICON.prev + '</button><button type="button" class="o-icon" data-nnext aria-label="Later">' + ICON.next + '</button></span></div>' +
          '<p class="o-hint">Check-in ' + clock(s.checkin) + ', check-out ' + clock(s.checkout) + (s.nightsMin > 1 ? '. At least ' + s.nightsMin + ' nights.' : '.') + '</p><div class="o-cal" role="group" aria-label="Dates"></div></section>';
      } else if (s.unit === 'session') {
        w.innerHTML = '<section><h3 class="o-h">Sessions</h3><div class="o-sessions" aria-live="polite"></div></section>';
      } else if (s.unit === 'order') {
        w.innerHTML = '<p class="o-hint">' + (s.form ? 'Submit it here. You get a reference number, and an email when it\'s reviewed.' : s.digital ? 'No appointment needed. Access arrives by email as soon as payment clears.' : 'No appointment needed. You get an order number, labels to print and an email at each step.') + '</p>';
      } else {
        w.innerHTML = '<section><div class="o-row" style="margin-bottom:10px"><span class="o-month" aria-live="polite"></span><span class="o-nav">' +
          '<button type="button" class="o-icon" data-prev aria-label="Earlier days">' + ICON.prev + '</button><button type="button" class="o-icon" data-next aria-label="Later days">' + ICON.next + '</button></span></div>' +
          '<div class="o-week" role="group" aria-label="Day"></div></section>' +
          '<section><div class="o-row" style="margin-bottom:10px"><h3 class="o-h" style="margin:0">' + (s.window ? 'Arrival window' : 'Time') + '</h3>' +
          (myTz !== TZ() ? '<span class="o-zone" role="group" aria-label="Show times in"><button type="button" data-zone="me">Your time, ' + esc(city(myTz)) + '</button><button type="button" data-zone="biz">' + esc(city(TZ())) + '</button></span>' : '') +
          '</div><div class="o-times" aria-live="polite"></div></section>';
      }
    }

    // Week data: one request per 7 days, cached, with the following week fetched ahead.
    function shapeQuery() { var q = S.q || {}; return '&len=' + (q.len || svc().minutes) + '&ret=' + (q.ret || 0) + '&qty=' + (q.qty || S.qty) + (S.loc ? '&loc=' + encodeURIComponent(S.loc) : '') + (S.member ? '&member=' + encodeURIComponent(S.member.code) : ''); }
    function week(from, fresh) {
      var key = S.svc + '|' + from + shapeQuery();
      if (fresh) delete S.cache[key];
      if (!S.cache[key]) S.cache[key] = fetch(api('/week?service=' + encodeURIComponent(S.svc) + '&from=' + from + shapeQuery())).then(function (r) { if (!r.ok) throw new Error(); return r.json(); }).catch(function (e) { delete S.cache[key]; throw e; });
      return S.cache[key];
    }
    function open(day) { return day.slots.filter(function (x) { return !S.staff || x.staff.indexOf(S.staff) >= 0; }); }

    function renderWeek(data) {
      var w = $('.o-week'); if (!w) return;
      $('[data-prev]').disabled = S.from <= cfg.today;
      $('[data-next]').disabled = addDays(S.from, 7) > lastDay();
      var a = dateParts(S.from), b = dateParts(addDays(S.from, 6));
      $('.o-month').textContent = a.m === b.m ? MONTH[a.m] + ' ' + a.y : MONTH[a.m] + ' to ' + MONTH[b.m] + ' ' + b.y;
      if (!data) { w.innerHTML = Array(7).join('.').split('.').map(function () { return '<div class="sk" style="height:76px"></div>'; }).join(''); return; }
      w.innerHTML = data.days.map(function (d) {
        var n = open(d).length, w = (d.full || []).length, p = dateParts(d.date), fill = d.max ? Math.min(100, Math.round(n / d.max * 100)) : 0;
        var tag = !d.max ? 'Closed' : !n ? (w ? 'Waitlist' : 'Full') : '';
        return '<button type="button" class="o-day" data-day="' + d.date + '" aria-pressed="' + (d.date === S.day) + '"' + (n || w ? '' : ' disabled') +
          ' aria-label="' + p.long + ' ' + p.d + ' ' + MONTH[p.m] + ', ' + (tag || n + (n === 1 ? ' time' : ' times') + ' open') + '">' +
          '<span class="wd">' + p.wd + '</span><span class="dn">' + p.d + '</span>' + (tag ? '<span class="tag">' + tag + '</span>' : '<span class="meter"><i style="--fill:' + Math.max(fill, 8) + '%"></i></span>') + '</button>';
      }).join('');
    }

    function renderTimes(data, msg) {
      var t = $('.o-times'); if (!t) return;
      var z = box.querySelector('.o-zone'), s = svc();
      if (z) z.querySelectorAll('button').forEach(function (b) { b.setAttribute('aria-pressed', String(b.dataset.zone === S.zone)); });
      if (msg) { t.innerHTML = '<p class="o-empty">' + msg + '</p>'; return; }
      if (!data) { t.innerHTML = '<div class="o-slots">' + Array(9).join('.').split('.').map(function () { return '<div class="sk" style="height:44px"></div>'; }).join('') + '</div>'; return; }
      var day = data.days.filter(function (d) { return d.date === S.day; })[0];
      if (!day) {
        t.innerHTML = '<div class="o-empty"><span>No openings these 7 days' + (S.staff ? ' with ' + esc(name(S.staff)) : '') + '.</span>' +
          (addDays(S.from, 7) <= lastDay() ? '<button type="button" class="o-quiet" data-next>See the next 7 days</button>' : '') + '</div>';
        return;
      }
      var groups = [['Morning', []], ['Afternoon', []], ['Evening', []]], zone = tz();
      open(day).concat((day.full || []).map(function (t) { return { start: t, full: true }; })).sort(function (a, b) { return a.start - b.start; })
        .forEach(function (x) { var m = parts(x.start, zone).min; groups[m < 720 ? 0 : m < 1020 ? 1 : 2][1].push(x); });
      var html = groups.filter(function (g) { return g[1].length; }).map(function (g) {
        return '<div class="o-group"><h4 class="o-h">' + g[0] + '</h4><div class="o-slots' + (s.window ? ' wide' : '') + '">' + g[1].map(function (x) {
          var shift = S.zone === 'me' && parts(x.start, zone).date !== day.date ? (parts(x.start, zone).date > day.date ? 'next day' : 'day before') : '';
          if (x.full) return '<button type="button" class="o-slot full" data-wait="' + x.start + '" aria-pressed="' + (x.start === S.wait) + '">' + time(x.start, zone) + '<small>Full: join the waitlist</small></button>';
          return '<button type="button" class="o-slot" data-start="' + x.start + '" aria-pressed="' + (x.start === S.start) + '">' + time(x.start, zone) + (s.window ? ' to ' + time(x.start + s.window * 60, zone) : '') + (shift ? '<small>' + shift + '</small>' : '') + '</button>';
        }).join('') + '</div></div>';
      }).join('');
      if (reduce) { t.innerHTML = html; return; }
      t.classList.add('swap');
      setTimeout(function () { t.innerHTML = html; t.classList.remove('swap'); }, 120);
    }

    // Nights: a six-week calendar; pick check-in, then check-out. A range works when one place is free every night.
    function nightsBetween() { if (!S.checkin || !S.checkout) return 0; return Math.round((Date.parse(S.checkout) - Date.parse(S.checkin)) / 864e5); }
    function freeFor(date) { var d = S.ndays[date]; return d ? d.free.filter(function (id) { return here(id) && (!S.staff || id === S.staff); }) : []; }
    function rangeFree(a, b) { var ids = null; for (var d = a; d < b; d = addDays(d, 1)) { var f = freeFor(d); ids = ids ? ids.filter(function (x) { return f.indexOf(x) >= 0; }) : f; if (!ids.length) return []; } return ids || []; }
    function loadNights() {
      var my = ++token, s = svc(), from = S.nfrom;
      renderCal(true);
      return fetch(api('/nights?service=' + encodeURIComponent(S.svc) + '&from=' + from + '&days=49' + (S.loc ? '&loc=' + encodeURIComponent(S.loc) : '') + (S.member ? '&member=' + encodeURIComponent(S.member.code) : ''))).then(function (r) { if (!r.ok) throw new Error(); return r.json(); }).then(function (d) {
        if (my !== token || s !== svc()) return;
        d.days.forEach(function (x) { S.ndays[x.date] = x; });
        renderCal(false);
      }).catch(function () { var c = $('.o-cal'); if (c) c.innerHTML = '<p class="o-empty">Dates could not load. Check your connection and try again.</p>'; });
    }
    function renderCal(loading) {
      var c = $('.o-cal'); if (!c) return;
      var start = S.nfrom, p0 = dateParts(start), p1 = dateParts(addDays(start, 41));
      $('.o-month').textContent = p0.m === p1.m ? MONTH[p0.m] + ' ' + p0.y : MONTH[p0.m] + ' to ' + MONTH[p1.m] + ' ' + p1.y;
      $('[data-nprev]').disabled = S.nfrom <= cfg.today;
      $('[data-nnext]').disabled = addDays(S.nfrom, 42) > lastDay();
      var lead = new Date(start + 'T12:00:00Z').getUTCDay(), cells = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'].map(function (d) { return '<span class="o-cal-h">' + d + '</span>'; }).join('');
      for (var i = 0; i < lead; i++) cells += '<span></span>';
      for (var k = 0; k < 42; k++) {
        var date = addDays(start, k), p = dateParts(date), known = S.ndays[date], free = known && freeFor(date).length > 0;
        var inRange = S.checkin && S.checkout && date >= S.checkin && date < S.checkout, isOut = date === S.checkout, isIn = date === S.checkin;
        var canOut = S.checkin && !S.checkout && date > S.checkin && rangeFree(S.checkin, date).length;
        var on = loading ? false : free || canOut || isIn || isOut;
        cells += '<button type="button" class="o-night' + (inRange ? ' in' : '') + (isIn ? ' first' : '') + (isOut ? ' out' : '') + '" data-night="' + date + '"' + (on ? '' : ' disabled') + ' aria-pressed="' + (isIn || isOut) + '" aria-label="' + p.long + ' ' + p.d + ' ' + MONTH[p.m] + (free ? ', open' : ', taken') + '">' + p.d + '</button>';
      }
      c.innerHTML = cells;
    }
    function pickNight(date) {
      var s = svc();
      if (!S.checkin || S.checkout || date <= S.checkin) { S.checkin = date; S.checkout = null; S.start = null; reveal(false); $('.o-alert').hidden = true; }
      else {
        var n = Math.round((Date.parse(date) - Date.parse(S.checkin)) / 864e5), ids = rangeFree(S.checkin, date), alert = $('.o-alert');
        if (n < s.nightsMin || n > s.nightsMax) { alert.textContent = n < s.nightsMin ? 'Stays here are at least ' + s.nightsMin + ' nights.' : 'Stays here are up to ' + s.nightsMax + ' nights.'; alert.hidden = false; return; }
        if (!ids.length) { alert.textContent = 'Those dates aren\'t all free. Pick a shorter stay or other dates.'; alert.hidden = false; return; }
        alert.hidden = true;
        S.checkout = date; S.start = S.ndays[S.checkin].in; S.end = (S.ndays[date] && S.ndays[date].out) || S.start + n * 86400;
        S.who = S.staff || (ids.length === 1 ? ids[0] : null);
        requote(false); reveal(true); beacon('time');
      }
      renderCal(false); renderPlan(); summary();
    }

    // Sessions (camps, courses): each with its dates and the places left.
    function loadSessions() {
      var my = ++token, s = svc(), b = $('.o-sessions');
      b.innerHTML = '<div class="sk" style="height:64px"></div><div class="sk" style="height:64px"></div>';
      fetch(api('/sessions?service=' + encodeURIComponent(S.svc))).then(function (r) { return r.json(); }).then(function (d) {
        if (my !== token || s !== svc()) return;
        S.sessions = d.sessions || [];
        b.innerHTML = S.sessions.length ? S.sessions.map(function (x) {
          var a = dayLabel(x.start, TZ()), z = dayLabel(x.end, TZ());
          return '<button type="button" class="o-session" data-session="' + esc(x.id) + '" aria-pressed="' + (S.session === x.id) + '"' + (x.spots >= S.qty ? '' : ' disabled') + '><span class="name">' + esc(x.label || a) + '</span><span class="meta">' + esc(a) + (x.days > 1 ? ' to ' + esc(z) : '') + ', ' + clock(x.from) + ' to ' + clock(x.to) + '</span><span class="tag">' + (x.spots ? x.spots + ' place' + (x.spots === 1 ? '' : 's') + ' left' : 'Full') + '</span></button>';
        }).join('') : '<p class="o-empty">No sessions open for booking right now.</p>';
      }).catch(function () { b.innerHTML = '<p class="o-empty">Sessions could not load. Check your connection and try again.</p>'; });
    }

    // The payment plan: today, the last moment to cancel, any card hold, and what comes later.
    function tween(node, key, to) {
      var from = S.prev[key] == null ? 0 : S.prev[key];
      S.prev[key] = to;
      if (!node) return;
      if (reduce || from === to) { node.textContent = money(to); return; }
      var t0 = performance.now();
      (function step(t) {
        var p = Math.min(1, (t - t0) / 520), e = p === 1 ? 1 : 1 - Math.pow(2, -10 * p);
        node.textContent = money(Math.round(from + (to - from) * e));
        if (p < 1) requestAnimationFrame(step);
      })(t0);
    }
    function renderPlan() {
      var s = svc(), times = s.unit === 'slot' ? S.repeat : 1, packed = usingPack(), total = packed ? 0 : priceNow(), ord = s.unit === 'order';
      var each = ord ? total : Math.round(total * cfg.pct / 100), due = each * times, bal = (total - each) * times, st = S.start, zone = tz();
      var at = function (ts) { return dayLabel(ts, zone) + ', ' + time(ts, zone); };
      var lines = packed ? [{ label: S.qty * times + ' class' + (S.qty * times === 1 ? '' : 'es') + ' from your pack, ' + (S.q.pack.left - S.qty * times) + ' left after', cents: 0 }] : (S.q && S.q.lines) || [], ul = $('.o-lines');
      ul.hidden = lines.length < 2 && times < 2 && !packed && !(S.q && S.q.member && !S.q.member.invalid);
      ul.innerHTML = lines.map(function (l) { return '<li><span>' + esc(l.label) + '</span><span>' + money(l.cents) + '</span></li>'; }).join('') + (times > 1 ? '<li class="sum"><span>Each week, ' + times + ' weeks</span><span>' + money(total * times) + '</span></li>' : '');
      var steps = [];
      // Before anything is picked the price is unknown, not free.
      var none = S.q && S.q.incomplete && !total && s.varies, inv = invoicing() && S.pay === 'invoice';
      if (ord) steps.push(none ? { k: 'now', when: 'Today', what: s.fields.some(function (f) { return f.type === 'multi'; }) ? 'Tick what you need to see the price' : 'Answer the questions to see the price', rule: '', text: '' }
        : inv ? { k: 'now', when: 'Today', what: 'Invoice emailed to you', rule: 'Due within ' + S.member.invoiceDays + ' days.', text: 'Invoice' }
        : due > 0 ? { k: 'now', when: 'Today', what: 'Paid in full', rule: cfg.orderRule, amt: due }
        : { k: 'now', when: 'Today', what: S.member && s.membersOnly ? 'Included with ' + S.member.plan : 'Nothing to pay', rule: '', amt: 0 },
        { k: 'later', when: 'Then', what: s.form ? 'We email you when it\'s reviewed' : s.digital ? 'Your access arrives by email' : 'We email you as it moves along, and when it\'s ready', rule: '', text: '' });
      else if (due > 0) steps.push({ k: 'now', when: 'Today', what: cfg.pct === 100 ? 'Paid in full' : { keep: 'Deposit, non-refundable', refund: 'Refundable deposit', credit: 'Deposit' }[cfg.refund], rule: cfg.pct === 100 ? '' : 'Holds your ' + (s.unit === 'night' ? 'dates.' : s.unit === 'session' ? 'place.' : 'time.'), amt: due });
      else steps.push({ k: 'now', when: 'Today', what: 'Nothing to pay now', rule: s.hold ? 'Your card is saved for the hold.' : 'Your time is held without a card.', amt: 0 });
      var late = st && st - cfg.cutoff * 3600 <= Date.now() / 1000;
      if (!ord && due > 0 && cfg.refund !== 'keep') steps.push(late
        ? { k: 'cut', when: 'Within ' + cfg.ahead, what: 'Too close to cancel for ' + (cfg.refund === 'refund' ? 'a refund' : 'credit'), rule: 'This starts sooner than the cancellation window, so the payment is kept if you cancel.', text: '' }
        : { k: 'cut', when: st ? at(st - cfg.cutoff * 3600) : cfg.ahead + ' before', what: cfg.refund === 'refund' ? 'Last moment to cancel for a full refund' : 'Last moment to cancel and keep it as credit', text: cfg.refund === 'refund' ? money(due) + ' back' : money(due) + ' credit' });
      if (s.hold && !ord) steps.push({ k: 'hold', when: st ? at(st - 86400) : 'The day before', what: 'Card hold for damage, not a charge', rule: 'Released two days after ' + (s.unit === 'night' ? 'you leave' : 'it ends') + ' unless something is damaged.', text: money(s.hold * (s.perPerson ? S.qty : 1)) + ' hold' });
      if (bal > 0 && !ord) steps.push({ k: 'later', when: S.end ? at(S.end) : s.unit === 'night' ? 'At check-out' : 'After your visit', what: due > 0 || s.hold ? 'Balance, charged to the same card' : 'Pay at your appointment', rule: due > 0 ? (s.unit === 'night' ? 'When you check out.' : 'When it ends.') : '', amt: bal });
      var ol = $('.o-tl'), fresh = !ol.children.length;
      ol.innerHTML = steps.map(function (x) {
        var dated = x.k !== 'now';
        return '<li class="' + x.k + (dated && !st ? ' pending' : '') + '"><span class="node"></span><span><span class="when' + (dated && st && S.prevStart !== st ? ' pop' : '') + '">' + esc(x.when) + '</span><span class="what">' + esc(x.what) + '</span>' + (x.rule ? '<span class="rule">' + esc(x.rule) + '</span>' : '') + '</span>' +
          '<span class="amt" data-k="' + x.k + '">' + (x.text ? esc(x.text) : '') + '</span></li>';
      }).join('');
      steps.forEach(function (x) { if (x.amt != null) tween(ol.querySelector('[data-k="' + x.k + '"]'), x.k, x.amt); });
      tween($('[data-due]'), 'due', inv ? 0 : due);
      renderPay(ord && due > 0);
      var note = $('[data-note]');
      note.hidden = !(cfg.noshow && bal > 0 && due > 0 && s.unit === 'slot');
      note.textContent = 'If you miss the appointment, the balance is charged.';
      S.prevStart = st;
      if (!S.wait) $('.o-go').textContent = s.preview ? 'Preview' : ord ? (inv ? 'Order, invoice me' : due > 0 ? 'Order and pay ' + money(due) : s.form ? 'Submit' : 'Place order') : packed ? 'Book with your pack' : S.q && S.q.memberVisits ? 'Book with your membership' : due > 0 ? 'Pay ' + money(due) + ' and book' : s.hold ? 'Save card and book' : T('book', 'Book');
      if (fresh && !reduce) ol.classList.add('pop');
    }

    // Pay by invoice: members whose plan allows it choose card now or an emailed invoice.
    function invoicing() { return !!(S.member && S.member.invoiceDays && svc().unit === 'order' && svc().invoice); }
    function renderPay(owed) {
      var p = $('.o-pay'), on = owed && invoicing(); p.hidden = !on;
      if (!on) { p.innerHTML = ''; return; }
      if (S.pay !== 'invoice') S.pay = 'card';
      p.innerHTML = [['card', 'Pay now by card'], ['invoice', 'Invoice me, due in ' + S.member.invoiceDays + ' days']].map(function (x) { return '<label class="o-consent"><input type="radio" name="pay" value="' + x[0] + '"' + (S.pay === x[0] ? ' checked' : '') + '><span>' + x[1] + '</span></label>'; }).join('');
    }
    function summary() {
      var p = $('.o-summary'), s = svc(), who = pool().length > 1 ? S.staff || S.who : null, on = who ? (byId[who].kind === 'resource' ? ', ' + name(who) : ' with ' + name(who)) : '';
      if (s.unit === 'night') {
        if (!S.checkin) { p.textContent = 'Pick your check-in date.'; return; }
        if (!S.checkout) { p.textContent = 'Check-in ' + dayLabel(S.ndays[S.checkin].in, TZ()) + '. Now pick your check-out date.'; return; }
        var n = nightsBetween(); p.textContent = s.name + on + ', ' + n + ' night' + (n === 1 ? '' : 's') + ': ' + dayLabel(S.start, TZ()) + ' to ' + dayLabel(S.end, TZ()) + '.'; return;
      }
      if (s.unit === 'order') { p.textContent = S.q && S.q.incomplete ? S.q.incomplete : s.name + (S.qty > 1 ? ', ' + S.qty : '') + (s.form ? '.' : '. No appointment needed.'); return; }
      if (s.unit === 'session') {
        var x = (S.sessions || []).filter(function (y) { return y.id === S.session; })[0];
        p.textContent = x ? s.name + ', ' + (x.label ? x.label + ', ' : '') + dayLabel(x.start, TZ()) + (x.days > 1 ? ' to ' + dayLabel(x.end, TZ()) : '') + (S.qty > 1 ? ', ' + S.qty + ' places' : '') + '.' : 'Pick a session.';
        return;
      }
      if (!S.start) { p.textContent = svc().place === 'route' && !(S.addr.pickup && S.addr.dropoff) ? 'Add the pickup and dropoff, then pick a time.' : 'Pick a day and a time.'; return; }
      if (S.q && S.q.incomplete) { p.textContent = S.q.incomplete; return; }
      p.textContent = s.name + on + ', ' + dayLabel(S.start, tz()) + ' at ' + time(S.start, tz()) + (s.window ? ' to ' + time(S.start + s.window * 60, tz()) : '') + (S.repeat > 1 ? ', every week for ' + S.repeat + ' weeks' : '') + (S.zone === 'me' ? ' your time.' : (myTz !== TZ() ? ' ' + city(TZ()) + ' time.' : '.'));
    }

    function renderContact() {
      var s = svc(), need = s.phone || cfg.phone, f = $('.o-contact'), keep = f.querySelector('[name=phone]') ? f.querySelector('[name=phone]').value : '', news = !!(f.querySelector('[name=news]') || {}).checked;
      f.innerHTML = (need !== 'none' ? '<label class="o-field">' + (need === 'required' ? 'Phone for the call' : 'Mobile for text reminders (optional)') + '<input name="phone" type="tel" autocomplete="tel" maxlength="20"' + (need === 'required' ? ' required' : '') + ' value="' + esc(keep) + '"></label>' : '') +
        (need !== 'none' && cfg.sms ? '<label class="o-consent"><input type="checkbox" name="sms">Text me a reminder the day before and 15 minutes before. Reply STOP to end texts.</label>' : '') +
        (cfg.news ? '<label class="o-consent"><input type="checkbox" name="news"' + (news ? ' checked' : '') + '>' + esc(cfg.news) + '</label>' : '');
      $('.o-rule').textContent = s.form ? '' : s.unit === 'order' ? cfg.orderRule : cfg.rule + ' ' + (s.sessionText != null ? s.sessionText : cfg.sessionText || '');
    }
    function renderSign() {
      var s = svc(), h = '';
      if (s.waiver) h += '<details class="o-waiver"><summary>Read the waiver</summary><div>' + esc(s.waiver).replace(/\n/g, '<br>') + '</div></details><label class="o-field">Sign the waiver: type your full name<input name="waiver" required maxlength="120" autocomplete="off"></label>';
      if (s.guardian) h += '<label class="o-consent"><input type="checkbox" name="guardian" required>I\'m the parent or legal guardian of everyone I\'m booking for, and I agree to the terms for them.</label>';
      $('.o-sign').innerHTML = h;
    }

    function reveal(on) { var r = $('.o-reveal'); r.classList.toggle('open', on); r.inert = !on; $('.o-go').disabled = !on || !!(S.q && (S.q.error || S.q.incomplete)); }

    // Members: a code from the welcome email, remembered on this device; or join a plan here.
    function renderMember() {
      var sec = $('.o-member'); if (!sec) return;
      sec.hidden = !cfg.members;
      if (!cfg.members) return;
      var plans = cfg.plans || [], m = S.member, h;
      if (m) h = '<p class="o-mbar"><span><strong>Member</strong>, ' + esc(m.plan) + (m.left === -1 ? '' : m.left > 0 ? ': ' + m.left + ' included visit' + (m.left === 1 ? '' : 's') + ' left this month' : '') + '</span><button type="button" class="o-quiet" data-mout>Not you?</button></p>';
      else if (S.mmode === 'code') h = '<div class="o-mform"><label class="o-field">Member code<input name="mcode" autocomplete="off" autocapitalize="characters" maxlength="20" placeholder="From your welcome email"></label><button type="button" class="o-go o-small" data-muse>Use code</button><button type="button" class="o-quiet" data-mcancel>Cancel</button><p class="o-qerr" data-merr role="alert" hidden></p></div>';
      else if (S.mmode === 'join') h = '<div class="o-join"><div class="o-row"><h3 class="o-h" style="margin:0">' + tx('member', 'Become a member') + '</h3><button type="button" class="o-quiet" data-mcancel>Close</button></div>' +
        '<div class="o-fields"><label class="o-field">Your name<input name="jname" autocomplete="name" maxlength="80"></label><label class="o-field">Email<input name="jemail" type="email" autocomplete="email" maxlength="200"></label></div>' +
        (cfg.news ? '<label class="o-consent"><input type="checkbox" name="jnews">' + esc(cfg.news) + '</label>' : '') +
        plans.map(function (p) { return '<div class="o-plancard"><div class="o-row"><strong>' + esc(p.name) + '</strong><span class="price">' + money(p.price) + ' ' + (p.interval === 'year' ? 'a year' : 'a month') + '</span></div>' + (p.blurb ? '<p>' + esc(p.blurb) + '</p>' : '') + (p.perks.length ? '<ul>' + p.perks.map(function (x) { return '<li>' + esc(x) + '</li>'; }).join('') + '</ul>' : '') + '<span class="o-nav"><button type="button" class="o-go o-small" data-plan="' + esc(p.id) + '">Join ' + esc(p.name) + '</button>' + (p.invoiceDays ? '<button type="button" class="o-quiet" data-plan="' + esc(p.id) + '" data-pay="invoice">Invoice me, due in ' + p.invoiceDays + ' days</button>' : '') + '</span></div>'; }).join('') +
        '<p class="o-fine">Paid through Stripe and renewed until you cancel. Cancel any time from your member page; it lasts to the end of what you paid for.' + (plans.some(function (p) { return p.invoiceDays; }) ? ' Paying by invoice: your code comes once it\'s paid.' : '') + '</p><p class="o-qerr" data-jerr role="alert" hidden></p></div>';
      else h = '<p class="o-mbar"><span>Member?</span><button type="button" class="o-quiet" data-mcode>Add your code</button>' + (plans.length ? '<button type="button" class="o-quiet" data-join>Become a member</button>' : '') + '</p>';
      sec.innerHTML = h;
    }
    function useCode(raw, quiet) {
      var code = String(raw || '').trim().toUpperCase().replace(/[^A-Z0-9]/g, ''), err = box.querySelector('[data-merr]');
      if (!code) return;
      return fetch(api('/member?code=' + encodeURIComponent(code))).then(function (r) { return r.json().then(function (d) { return { ok: r.ok, d: d }; }); }).then(function (x) {
        if (!x.ok) { if (quiet) { store(''); return; } if (err) { err.textContent = x.d.error || 'That code isn\'t a current membership here.'; err.hidden = false; } return; }
        S.member = { code: code, plan: x.d.plan, planId: x.d.planId, prices: x.d.prices, left: x.d.left, aheadDays: x.d.aheadDays || 0, invoiceDays: x.d.invoiceDays || 0 }; store(code); S.mmode = ''; S.cache = {}; reveal2(x.d);
        renderMember(); switchService();
      }).catch(function () { if (err && !quiet) { err.textContent = 'Network problem. Try again.'; err.hidden = false; } });
    }
    function joinPlan(btn) {
      var n = box.querySelector('[name=jname]'), e = box.querySelector('[name=jemail]'), err = box.querySelector('[data-jerr]');
      if (!n.value.trim()) { n.focus(); err.textContent = 'Add your name and email, then choose a membership.'; err.hidden = false; return; }
      if (!e.value || !e.checkValidity()) { e.focus(); err.textContent = 'Add a valid email.'; err.hidden = false; return; }
      btn.disabled = true;
      fetch(api('/join'), { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ plan: btn.dataset.plan, name: n.value, email: e.value, pay: btn.dataset.pay || '', news: !!(box.querySelector('[name=jnews]') || {}).checked }) }).then(function (r) { return r.json(); }).then(function (d) {
        if (d.redirect) { location.assign(d.redirect); return; }
        if (d.invoice) { box.querySelector('.o-member').innerHTML = '<p class="o-mbar" role="status"><span><strong>Invoice sent</strong> to ' + esc(e.value) + '. Your member code comes by email once it\'s paid.</span></p>'; return; }
        btn.disabled = false;
        err.textContent = d.demo ? 'Showcase page: joining opens secure payment with Stripe, then emails your member code. Nothing was charged. Try the member code DEMO2026 instead.' : d.error || 'Something went wrong. Nothing was charged.'; err.hidden = false;
      }).catch(function () { btn.disabled = false; err.textContent = 'Network problem. Try again.'; err.hidden = false; });
    }

    // Flow
    var token = 0;
    function load(fresh) {
      var s = svc();
      if (s.membersOnly && !S.member) {
        $('.o-when').innerHTML = '<p class="o-empty">' + esc(s.name) + ' is for members.<span class="o-nav" style="flex-wrap:wrap"><button type="button" class="o-quiet" data-mcode>Add your member code</button>' + ((cfg.plans || []).length ? '<button type="button" class="o-quiet" data-join>Become a member</button>' : '') + '</span></p>';
        return;
      }
      if (s.unit === 'night') return loadNights();
      if (s.unit === 'session') return loadSessions();
      if (s.unit === 'order') { renderPlan(); summary(); reveal(true); return; }
      var my = ++token;
      renderWeek(null);
      if (s.place === 'route' && !(S.q && S.q.len && !S.q.error && S.addr.pickup && S.addr.dropoff)) { renderTimes(null, 'Add the pickup and dropoff to see times.'); return; }
      renderTimes(null);
      return week(S.from, fresh).then(function (data) {
        if (my !== token) return;
        var days = data.days.filter(function (d) { return open(d).length || (d.full || []).length; });
        if (!days.some(function (d) { return d.date === S.day; })) S.day = days.length ? days[0].date : null;
        renderWeek(data); renderTimes(data);
        // A waitlist offer: open straight onto the place held for them.
        if (S.offer && !S.offered) { S.offered = true; var od = data.days.filter(function (d) { return d.slots.some(function (x) { return x.start === S.offer.start; }); })[0]; if (od) { S.day = od.date; renderWeek(data); renderTimes(data); setTimeout(function () { choose(S.offer.start, null); }, reduce ? 0 : 160); } }
        if (addDays(S.from, 7) <= lastDay()) week(addDays(S.from, 7)).catch(function () {});
        S.data = data;
      }).catch(function () { if (my === token) renderTimes(null, 'Times could not load. Check your connection and try again.'); });
    }
    function choose(start, staffList) {
      // Name a person or a court only when it's certain: chosen, or the only one free. Otherwise the server picks the least booked.
      var s = svc(); S.wait = null;
      S.start = start; S.end = start + ((S.q && S.q.len) || s.minutes) * 60 + s.window * 60; S.who = S.staff || (staffList && staffList.length === 1 ? staffList[0] : null);
      box.querySelectorAll('.o-slot').forEach(function (b) { b.setAttribute('aria-pressed', String(+b.dataset.start === start)); });
      if (s.peak) requote(false);
      renderPlan(); summary(); reveal(!!start); beacon('time');
    }
    function reset() { S.wait = null; S.start = null; S.end = null; S.who = null; S.checkin = S.checkout = null; S.session = null; renderPlan(); summary(); reveal(false); }
    function switchService() {
      var s = svc();
      S.len = s.tiers && s.tiers.length ? (s.tiers.some(function (t) { return t.minutes === s.minutes; }) ? s.minutes : s.tiers[0].minutes) : s.minutes;
      S.qty = S.offer && S.offer.service === s.id ? S.offer.qty : 1; S.answers = {}; S.q = null; S.repeat = 1; S.ndays = {}; S.data = null; S.step = 0;
      renderTabs(); renderServices(); renderDetails(); renderPeople(); renderWhen(); renderContact(); renderSign(); reset(); showQuoteState(); requote(false); load();
    }

    box.addEventListener('click', function (e) {
      var b = e.target.closest('button'); if (!b || b.disabled) return;
      if (b.dataset.loc) { S.loc = b.dataset.loc; renderLocs(); if (!services().some(function (s) { return s.id === S.svc; })) S.svc = services()[0].id; S.cache = {}; switchService(); }
      else if (b.dataset.svc) { S.svc = b.dataset.svc; switchService(); }
      else if (b.dataset.cat) { S.cat = b.dataset.cat; S.pick = false; S.subPick = true; S.svc = inTab()[0].id; switchService(); }
      else if (b.dataset.sub) { S.subPick = false; S.svc = offered().filter(function (s) { return s.category === b.dataset.sub; })[0].id; switchService(); }
      else if (b.hasAttribute('data-menu')) { S.pick = true; renderTabs(); box.scrollIntoView({ block: 'nearest', behavior: reduce ? 'auto' : 'smooth' }); }
      else if (b.hasAttribute('data-subpick')) { S.subPick = true; renderTabs(); }
      else if (b.hasAttribute('data-stepnext')) goStep(S.step + 1);
      else if (b.hasAttribute('data-stepback')) goStep(S.step - 1);
      else if (b.dataset.wait) {
        S.start = null; S.wait = +b.dataset.wait; box.querySelectorAll('.o-slot').forEach(function (n) { n.setAttribute('aria-pressed', String(+n.dataset.wait === S.wait)); });
        reveal(true); $('.o-go').disabled = false; $('.o-go').textContent = 'Join the waitlist';
        $('.o-summary').textContent = svc().name + ', ' + dayLabel(S.wait, tz()) + ' at ' + time(S.wait, tz()) + ' is full. Join the waitlist and we email you if a place opens; it is held for you for two hours.';
      }
      else if (b.hasAttribute('data-buy')) buy(b);
      else if (b.hasAttribute('data-mcode')) { S.mmode = 'code'; renderMember(); var mi = box.querySelector('[name=mcode]'); if (mi) mi.focus(); }
      else if (b.hasAttribute('data-join')) { S.mmode = 'join'; renderMember(); box.querySelector('.o-member').scrollIntoView({ block: 'nearest', behavior: reduce ? 'auto' : 'smooth' }); }
      else if (b.hasAttribute('data-mcancel')) { S.mmode = ''; renderMember(); }
      else if (b.hasAttribute('data-mout')) { S.member = null; store(''); S.mmode = ''; S.cache = {}; reveal2(null); renderMember(); switchService(); }
      else if (b.hasAttribute('data-muse')) useCode(box.querySelector('[name=mcode]').value);
      else if (b.dataset.plan) joinPlan(b);
      else if (b.dataset.who != null) {
        S.staff = b.dataset.who; renderPeople(); reset();
        if (svc().unit === 'night') renderCal(false);
        else if (S.data) { var d = S.data.days.filter(function (x) { return open(x).length; }); if (!d.some(function (x) { return x.date === S.day; })) S.day = d.length ? d[0].date : null; renderWeek(S.data); renderTimes(S.data); }
      }
      else if (b.dataset.day) { S.day = b.dataset.day; reset(); renderWeek(S.data); renderTimes(S.data); }
      else if (b.hasAttribute('data-prev')) { S.from = addDays(S.from, -7) < cfg.today ? cfg.today : addDays(S.from, -7); S.day = null; reset(); load(); }
      else if (b.hasAttribute('data-next')) { S.from = addDays(S.from, 7); S.day = null; reset(); load(); }
      else if (b.hasAttribute('data-nprev')) { S.nfrom = addDays(S.nfrom, -42) < cfg.today ? cfg.today : addDays(S.nfrom, -42); loadNights(); }
      else if (b.hasAttribute('data-nnext')) { S.nfrom = addDays(S.nfrom, 42); loadNights(); }
      else if (b.dataset.night) pickNight(b.dataset.night);
      else if (b.dataset.session) {
        S.session = b.dataset.session; var x = S.sessions.filter(function (y) { return y.id === S.session; })[0];
        S.start = x.start; S.end = x.end; box.querySelectorAll('.o-session').forEach(function (n) { n.setAttribute('aria-pressed', String(n.dataset.session === S.session)); });
        renderPlan(); summary(); reveal(true); beacon('time');
      }
      else if (b.dataset.zone) { S.zone = b.dataset.zone; renderTimes(S.data); renderPlan(); summary(); }
      else if (b.dataset.start) {
        var start = +b.dataset.start, day = S.data && S.data.days.filter(function (d) { return d.date === S.day; })[0];
        var slot = day && day.slots.filter(function (x) { return x.start === start; })[0];
        choose(start, slot && slot.staff);
      } else if (b.dataset.alt) {
        var parts2 = b.dataset.alt.split('|'); S.day = parts2[0]; renderWeek(S.data); renderTimes(S.data);
        var day2 = S.data.days.filter(function (d) { return d.date === S.day; })[0], s2 = day2.slots.filter(function (x) { return x.start === +parts2[1]; })[0];
        setTimeout(function () { choose(+parts2[1], s2 && s2.staff); $('.o-alert').hidden = true; }, reduce ? 0 : 140);
      } else if (b.hasAttribute('data-ask')) ask();
      else if (b.hasAttribute('data-edit')) closePreview();
      else if (b.hasAttribute('data-print')) printDoc();
      else if (b.hasAttribute('data-send')) { closePreview(); S.sure = true; form.requestSubmit(); }
    });
    box.addEventListener('keydown', function (e) { if (e.key === 'Enter' && e.target.name === 'mcode') { e.preventDefault(); useCode(e.target.value); } });
    var onDetails = function () {
      readDetails(); requote(); renderPlan(); summary(); if (svc().unit === 'session' && S.sessions) loadSessions();
      box.querySelectorAll('.o-gd').forEach(function (d) { var all = d.querySelectorAll('input[type=checkbox]'); d.querySelector('[data-gc]').textContent = countText(all.length, [].filter.call(all, function (i) { return i.checked; }).length); });
      var se = $('.o-steperr'); if (se) se.hidden = true;
    };
    $('.o-details').addEventListener('input', onDetails);
    $('.o-details').addEventListener('change', onDetails);
    $('.o-pay').addEventListener('change', function (e) { S.pay = e.target.value; renderPlan(); });

    var form = $('.o-form');
    form.addEventListener('focusin', function () { beacon('details'); });
    function body() {
      var f = form.elements, s = svc();
      return { service: S.svc, start: s.unit === 'slot' ? S.start : null, staff: S.staff, name: f.name.value, email: f.email.value, phone: f.phone ? f.phone.value : '', sms: !!(f.sms && f.sms.checked), news: !!(f.news && f.news.checked),
        len: S.len, qty: S.qty, answers: S.answers, address: S.addr.address, pickup: S.addr.pickup, dropoff: S.addr.dropoff, location: S.loc,
        packCode: usingPack() ? S.packCode : '', memberCode: S.member ? S.member.code : '', discount: s.unit === 'order' ? S.discount || '' : '', pay: invoicing() && S.pay === 'invoice' ? 'invoice' : '', offer: S.offer ? S.offer.token : '',
        checkin: S.checkin, nights: nightsBetween() || undefined, session: S.session, repeat: S.repeat, waiver: f.waiver ? f.waiver.value : '', guardian: !!(f.guardian && f.guardian.checked) };
    }
    function ask() {
      var f = form.elements, alert = $('.o-alert'), b = $('.o-ask');
      if (!f.name.value || !f.email.checkValidity() || !f.email.value) { f.name.value ? f.email.reportValidity() : f.name.reportValidity(); return; }
      b.disabled = true; b.textContent = 'Sending';
      fetch(api('/ask'), { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body()) }).then(function (r) { return r.json(); }).then(function (d) {
        b.disabled = false; b.textContent = 'Ask for a quote';
        if (d.error) { alert.textContent = d.error; alert.hidden = false; return; }
        box.innerHTML = '<div class="o-done">' + ORBIT + '<h3>' + tx('sent', 'Request sent.') + '</h3><p class="o-summary">' + esc(cfg.name) + ' will reply to ' + esc(f.email.value) + ' with a quote.' + (cfg.demo ? ' Showcase page: nothing was sent.' : '') + '</p></div>';
      }).catch(function () { b.disabled = false; b.textContent = 'Ask for a quote'; alert.textContent = 'Network problem. Try again.'; alert.hidden = false; });
    }
    function buy(btn) {
      var f = form.elements, alert = $('.o-alert');
      reveal(true);
      if (!f.name.value || !f.email.value || !f.email.checkValidity()) { alert.textContent = 'Add your name and email below, then choose Buy again.'; alert.hidden = false; (f.name.value ? f.email : f.name).focus(); return; }
      btn.disabled = true;
      fetch(api('/pack'), { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ service: S.svc, name: f.name.value, email: f.email.value, news: !!(f.news && f.news.checked) }) }).then(function (r) { return r.json(); }).then(function (d) {
        if (d.redirect) { location.assign(d.redirect); return; }
        btn.disabled = false;
        if (d.demo) { alert.textContent = 'Showcase page: buying a pack opens secure payment, then emails a pack code. Nothing was charged.'; alert.hidden = false; return; }
        alert.textContent = d.error || 'Something went wrong. Nothing was charged.'; alert.hidden = false;
      }).catch(function () { btn.disabled = false; alert.textContent = 'Network problem. Try again.'; alert.hidden = false; });
    }
    form.addEventListener('submit', function (e) {
      e.preventDefault();
      var go = $('.o-go'), alert = $('.o-alert'), label = go.textContent;
      if (S.wait) { // joining a waitlist needs only a name and an email
        var f = form.elements;
        if (!f.name.reportValidity() || !f.email.reportValidity()) return;
        go.disabled = true;
        fetch(api('/wait'), { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ service: S.svc, start: S.wait, qty: S.qty, location: S.loc, name: f.name.value, email: f.email.value, news: !!(f.news && f.news.checked) }) }).then(function (r) { return r.json(); }).then(function (d) {
          if (d.error) { go.disabled = false; alert.textContent = d.error; alert.hidden = false; return; }
          box.innerHTML = '<div class="o-done">' + ORBIT + '<h3>You\'re on the waitlist.</h3><p class="o-summary">If a place opens for ' + esc(svc().name) + ' on ' + esc(dayLabel(S.wait, tz())) + ' at ' + esc(time(S.wait, tz())) + ', we email ' + esc(f.email.value) + ' and hold it for you for two hours.' + (cfg.demo ? ' Showcase page: nothing was saved.' : '') + '</p></div>';
        }).catch(function () { go.disabled = false; alert.textContent = 'Network problem. Try again.'; alert.hidden = false; });
        return;
      }
      if (!form.reportValidity()) return;
      if (svc().preview && !S.sure) { preview(); return; }   // the filled form first; Submit there sends it
      S.sure = false;
      go.disabled = true; go.textContent = cfg.pct > 0 && !cfg.demo ? 'Opening secure payment' : 'Booking'; alert.hidden = true;
      fetch(api(svc().unit === 'order' ? '/order' : '/hold'), { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body()) })
        .then(function (r) { return r.json(); })
        .then(function (d) {
          if (d.redirect) { location.assign(d.redirect); return; }
          if (d.demo) { done(); return; }
          go.disabled = false; go.textContent = label;
          if (d.quote) { S.q = Object.assign({}, S.q, { quote: true }); showQuoteState(); }
          if (!d.taken || svc().unit !== 'slot') { alert.textContent = d.error || 'Something went wrong. Nothing was charged.'; alert.hidden = false; if (d.taken) { S.ndays = {}; load(true); } return; }
          // Taken while they were deciding: refresh, and offer the nearest open times right here.
          var tried = S.start;
          S.start = null;
          week(S.from, true).then(function (data) {
            S.data = data; renderWeek(data); renderTimes(data); renderPlan(); reveal(false);
            var near = [];
            data.days.forEach(function (d2) { open(d2).forEach(function (x) { near.push({ d: d2.date, s: x.start }); }); });
            near.sort(function (a, b) { return Math.abs(a.s - tried) - Math.abs(b.s - tried); });
            alert.innerHTML = '<span>' + esc(d.error) + '</span>' + (near.length ? '<span class="o-nav" style="flex-wrap:wrap">' + near.slice(0, 3).map(function (x) {
              return '<button type="button" class="o-quiet" data-alt="' + x.d + '|' + x.s + '">' + esc(dayLabel(x.s, tz())) + ', ' + time(x.s, tz()) + '</button>';
            }).join('') + '</span>' : '');
            alert.hidden = false; reveal(true); go.disabled = true;
            box.querySelector('.o-summary').textContent = 'Pick one of the nearest open times.';
          });
        })
        .catch(function () { go.disabled = false; go.textContent = label; alert.textContent = 'Network problem. Nothing was charged; try again.'; alert.hidden = false; });
    });

    // The filled form as it reaches the business, before it's sent: Edit goes back, Submit sends it.
    function doc() {
      var s = svc(), f = form.elements, rows = '', day = new Intl.DateTimeFormat('en-US', { dateStyle: 'long' }).format(new Date());
      var row = function (k, v) { return '<div><dt>' + esc(k) + '</dt><dd>' + (v ? esc(v).replace(/\n/g, '<br>') : '<span class="o-blank">Not answered</span>') + '</dd></div>'; };
      s.fields.forEach(function (x) {
        if (!shown(x)) return;
        var v = S.answers[x.id], t = v == null || v === '' || v === false || (v.join && !v.length) ? '' : x.type === 'check' ? 'Yes' : v.join ? v.join(', ') : v + (x.unit ? ' ' + x.unit : '');
        rows += (x.section ? '</dl><h4>' + esc(x.section) + '</h4><dl>' : '') + row(x.label, t);
      });
      var lines = (S.q && S.q.lines || []).filter(function (l) { return l.cents; });
      return '<article class="o-doc"><header><h3>' + esc(s.name) + '</h3><p>' + esc(cfg.name) + '</p></header><dl>' + row('Date', day) + row('Submitted by', f.name.value) + row('Email', f.email.value) +
        (f.phone && f.phone.value ? row('Phone', f.phone.value) : '') + (S.member ? row('Membership', S.member.plan) : '') + rows + '</dl>' +
        (lines.length ? '<table><tbody>' + lines.map(function (l) { return '<tr><td>' + esc(l.label) + '</td><td>' + money(l.cents) + '</td></tr>'; }).join('') + '</tbody><tfoot><tr><td>Total</td><td>' + money(priceNow()) + '</td></tr></tfoot></table>' : '') + '</article>';
    }
    // A fresh price first: the last change may still be on its way, and the preview must show what Submit sends.
    function preview() {
      var go = $('.o-go'), alert = $('.o-alert');
      readDetails(); clearTimeout(qTimer); go.disabled = true;
      var my = ++qToken;
      fetch(api('/quote'), { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(quoteBody()) }).then(function (r) { return r.json(); }).then(function (d) {
        if (my !== qToken) return;
        S.q = d; showQuoteState(); renderPlan(); summary(); go.disabled = false;
        if (d.error || d.incomplete) { alert.textContent = d.error || d.incomplete; alert.hidden = false; return; }
        showPreview();
      }).catch(function () { go.disabled = false; alert.textContent = 'Network problem. Try again.'; alert.hidden = false; });
    }
    function showPreview() {
      var grid = $('.o-grid'), p = document.createElement('div'), due = priceNow();
      p.className = 'o-preview';
      p.innerHTML = '<p class="o-fine">Check everything before you submit. This is what ' + esc(cfg.name) + ' receives.</p>' + doc() +
        '<div class="o-nav o-pnav"><button type="button" class="o-quiet" data-edit>Edit</button><button type="button" class="o-quiet" data-print>Print</button><button type="button" class="o-go" data-send>Submit</button></div>' +
        (due > 0 && !cfg.demo ? '<p class="o-fine">Submit opens secure payment for ' + money(due) + '.</p>' : '');
      grid.hidden = true; box.appendChild(p);
      var h = p.querySelector('h3'); h.tabIndex = -1; h.focus({ preventScroll: true });
      box.scrollIntoView({ block: 'start', behavior: reduce ? 'auto' : 'smooth' });
    }
    function closePreview() { var p = box.querySelector('.o-preview'); if (p) p.remove(); $('.o-grid').hidden = false; }
    function printDoc() {
      var w = window.open('', '_blank'); if (!w) return;
      w.document.write('<!doctype html><meta charset="utf-8"><title>' + esc(svc().name) + '</title><style>body{font:14px/1.5 system-ui,sans-serif;max-width:720px;margin:32px auto;padding:0 16px;color:#111}h3{font-size:22px;margin:0}header p{margin:0 0 16px;color:#555}h4{margin:20px 0 4px;font-size:15px;border-bottom:1px solid #999}dl{margin:0}dl div{display:grid;grid-template-columns:40% 1fr;gap:12px;padding:6px 0;border-bottom:1px solid #ddd}dt{color:#444}dd{margin:0}.o-blank{color:#999}table{width:100%;margin-top:20px;border-collapse:collapse}td{padding:4px 0;border-bottom:1px solid #ddd}td+td{text-align:right}tfoot td{font-weight:600}</style>' + doc());
      w.document.close(); w.focus(); w.print();
    }

    function done() {
      var s = svc(), said = $('.o-summary').textContent, plan = $('.o-plan').outerHTML;
      if (s.preview || s.form) said = 'Your ' + s.name + ' is in with ' + cfg.name + '.' + (s.orderNote ? ' ' + s.orderNote : '');
      else if (s.digital) said = 'Thank you for ordering ' + s.name + '.' + (s.orderNote ? ' ' + s.orderNote : ' Your access arrives by email.');
      if (S.pay === 'invoice' && invoicing()) said += ' The invoice is on its way to ' + form.elements.email.value + '.';
      box.innerHTML = '<div class="o-done">' +
        ORBIT +
        '<h3>' + (s.preview || s.form ? 'Submitted.' : s.unit === 'order' ? 'Order placed.' : tx('done', 'You\'re booked.')) + '</h3><p class="o-summary">' + esc(said) + '</p>' +
        (cfg.demo ? '<p class="o-fine">Showcase page: nothing was saved or charged, and no email was sent.</p>' : '') + plan +
        '<button type="button" class="o-quiet" data-again>Book another</button></div>';
      box.querySelector('[data-again]').addEventListener('click', function () { box.innerHTML = ''; Booker(box, cfg); });
      var h = box.querySelector('h3'); h.tabIndex = -1; h.focus({ preventScroll: true });
      box.scrollIntoView({ block: 'start', behavior: reduce ? 'auto' : 'smooth' });
    }

    if (cfg.offer) { S.offer = cfg.offer; var op = parts(cfg.offer.start, TZ()); S.from = op.date < cfg.today ? cfg.today : op.date; }
    renderLocs(); renderMember(); switchService();
    if (cfg.members && stored()) useCode(stored(), true);
    if (S.offer) { var held = $('.o-alert'); held.textContent = 'A place opened and is held for you until ' + time(S.offer.until, TZ()) + '. Add your details to book it.'; held.hidden = false; held.classList.add('good'); }
    if (box.querySelector('.o-zone')) box.querySelectorAll('.o-zone button').forEach(function (b) { b.setAttribute('aria-pressed', String(b.dataset.zone === S.zone)); });
    beacon('view');
  }


  // The booked moment: a planet settling onto its orbit around the business's accent.
  var ORBIT = '<svg class="o-orbit" viewBox="0 0 96 96" aria-hidden="true"><g transform="rotate(-24 48 48)"><ellipse class="ring" cx="48" cy="48" rx="44" ry="17"/></g><circle class="sun" cx="48" cy="48" r="14"/>' +
    '<g transform="rotate(-24 48 48)"><circle class="planet" r="4.5"' + (reduce ? ' cx="4" cy="48"' : '') + '>' +
    (reduce ? '' : '<animateMotion dur="1.6s" fill="freeze" calcMode="spline" keyPoints="0;0.5" keyTimes="0;1" keySplines=".16 1 .3 1" path="M92,48 A44,17 0 1,1 4,48 A44,17 0 1,1 92,48"/>') + '</circle></g></svg>';

  // Every window on a business's site carries the credit inside it; their own site footer is never touched.
  var CREDIT = '<p class="o-credit"><a href="https://arok.ai/orrery/" target="_blank" rel="noopener">Bookings by Orrery</a></p>';
  var credit = function () { var t = document.createElement('template'); t.innerHTML = CREDIT; return t.content; };

  function inline(host, cfg, ref) {
    if (ref) follow(host, cfg, ref.getAttribute('data-accent'));
    var root = shadow(host, cfg), box = document.createElement('div');
    box.className = 'o'; root.appendChild(box);
    if (ref) root.appendChild(credit()); // ponytail: Orrery's own page already has it in the page footer
    Booker(box, cfg);
  }

  // The floating button takes its label, colour, shape, size, side and icon from the business's Setup.
  function button(cfg, trigger) {
    var bs = cfg.button || {}, host = document.createElement('div');
    document.body.appendChild(host);
    follow(host, cfg, trigger && trigger.getAttribute('data-accent'), true);
    var c = rgb(bs.color);
    if (c) { host.style.setProperty('--o-fab', bs.color); host.style.setProperty('--o-on-fab', lum(c) > 0.32 ? '#17161a' : '#fbf8f2'); }
    var root = shadow(host, cfg);
    var wrap = document.createElement('div');
    wrap.innerHTML = '<button type="button" class="o-fab" data-shape="' + esc(bs.shape || 'pill') + '" data-size="' + esc(bs.size || 'regular') + '" data-side="' + esc(bs.side || 'right') + '" aria-haspopup="dialog">' + (bs.icon === false ? '' : ICON.mark) + esc(bs.label || 'Book') + '</button>' +
      '<dialog class="o-panel" data-side="' + esc(bs.side || 'right') + '" aria-label="Book with ' + esc(cfg.name) + '"><div class="o-panel-in"><div class="o-panel-head"><h2>' + (cfg.logo ? '<img class="o-logo" src="' + esc(cfg.logo) + '" alt="' + esc(cfg.name) + '">' : esc(cfg.name)) + '</h2><button type="button" class="o-close" aria-label="Close">' + ICON.close + '</button></div><div class="o"></div>' + CREDIT + '</div></dialog>';
    root.appendChild(wrap);
    var dlg = wrap.querySelector('dialog'), started = false;
    function show(e) { if (e) e.preventDefault(); if (!started) { started = true; Booker(wrap.querySelector('.o'), cfg); } dlg.showModal(); }
    wrap.querySelector('.o-fab').addEventListener('click', show);
    wrap.querySelector('.o-close').addEventListener('click', function () { dlg.close(); });
    dlg.addEventListener('click', function (e) { if (e.target === dlg) dlg.close(); });
    if (trigger && trigger.tagName === 'A') trigger.addEventListener('click', show);
    if (trigger && trigger.hasAttribute('data-float')) trigger.style.display = 'none'; // the plugin's stand-in for this button, not a link of the site's own
  }

  function boot() {
    // Orrery's own booking page carries its settings inline.
    var own = document.getElementById('orrery-widget'), ownCfg = document.getElementById('orrery-cfg');
    if (own && ownCfg && !own.shadowRoot) {
      var c0 = JSON.parse(ownCfg.textContent), site = ownCfg.hasAttribute('data-host') && !document.querySelector('.book-page');
      inline(own, c0, site ? own : null); // the editor's stand-in for a business's site: read it like one
      if (site) button(c0, null);
    }
    // Businesses' sites: <div data-orrery="slug"></div>, <a href=".../b/slug" data-orrery>Book</a>, or data-mode="button".
    Array.prototype.forEach.call(document.querySelectorAll('[data-orrery]'), function (node) {
      if (node.__orrery) return;
      node.__orrery = true;
      var href = node.getAttribute('href'), attr = node.getAttribute('data-orrery') || '';
      var fromHref = href && /\/b\/([a-z0-9-]+)/.exec(new URL(href, location.href).pathname);
      var slug = fromHref ? fromHref[1] : attr;
      var mode = node.getAttribute('data-mode') || (attr === 'button' ? 'button' : 'inline');
      if (!slug || slug === 'button') return;
      fetch(ORIGIN + '/v1/' + slug + '/config').then(function (r) { return r.ok ? r.json() : null; }).then(function (cfg) {
        if (!cfg) return; // the link keeps working on its own
        cfg.tab = node.getAttribute('data-tab') || '';
        if (mode === 'button') { button(cfg, node); return; }
        var host = document.createElement('div');
        host.className = 'orrery-booking';
        node.parentNode.insertBefore(host, node);
        inline(host, cfg, node); // read the page from where the embed sits (and its data-accent) before it goes
        node.remove();
        host.dispatchEvent(new CustomEvent('orrery:ready', { bubbles: true }));
      }).catch(function () {});
    });
  }
  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', boot); else boot();
})();
