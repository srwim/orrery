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
  function rgb(c) {
    if (!c) return null;
    if (c[0] === '#') { var n = parseInt(c.slice(1).replace(/^(.)(.)(.)$/, '$1$1$2$2$3$3'), 16); return [n >> 16 & 255, n >> 8 & 255, n & 255, 1]; }
    var m = c.match(/[\d.]+/g); return m ? [+m[0], +m[1], +m[2], m[3] == null ? 1 : +m[3]] : null;
  }
  function lum(c) { return c.slice(0, 3).map(function (v) { v /= 255; return v <= 0.03928 ? v / 12.92 : Math.pow((v + 0.055) / 1.055, 2.4); }).reduce(function (a, v, i) { return a + v * [0.2126, 0.7152, 0.0722][i]; }, 0); }
  function contrast(a, b) { var x = lum(a), y = lum(b); return (Math.max(x, y) + 0.05) / (Math.min(x, y) + 0.05); }
  function adapt(host, ref, cfg) {
    var bg = null;
    for (var n = ref; n && n.nodeType === 1; n = n.parentElement) { var b = rgb(getComputedStyle(n).backgroundColor); if (b && b[3] > 0.5) { bg = b; break; } }
    bg = bg || [255, 255, 255, 1];
    var fg = rgb(getComputedStyle(ref).color) || [28, 27, 31, 1];
    var ac = rgb(ref.getAttribute('data-accent') || cfg.accent) || fg;
    if (contrast(ac, bg) < 2.4) ac = fg;
    var css = function (c) { return 'rgb(' + c.slice(0, 3).join(' ') + ')'; };
    host.style.setProperty('--o-ground', css(bg));
    host.style.setProperty('--o-text', css(fg));
    host.style.setProperty('--o-accent', css(ac));
    host.style.setProperty('--o-on-accent', lum(ac) > 0.32 ? '#17161a' : '#fbf8f2');
  }

  function shadow(host) {
    var root = host.shadowRoot || host.attachShadow({ mode: 'open' });
    root.innerHTML = '<style>' + CSS + '</style>';
    return root;
  }

  function Booker(box, cfg) {
    var api = function (p) { return cfg.base + '/v1/' + cfg.slug + p; };
    var money = function (c) { return new Intl.NumberFormat('en-US', { style: 'currency', currency: cfg.currency.toUpperCase() }).format(c / 100); };
    var myTz = (Intl.DateTimeFormat().resolvedOptions().timeZone) || cfg.tz;
    var S = { svc: cfg.services[0] && cfg.services[0].id, staff: '', from: cfg.today, day: null, start: null, who: null, cache: {}, sent: {}, prev: {}, zone: myTz !== cfg.tz && cfg.session !== 'in_person' ? 'me' : 'biz' };
    var last = addDays(cfg.today, cfg.windowDays);
    var $ = function (s) { return box.querySelector(s); };
    var beacon = function (step) { if (S.sent[step] || cfg.demo) return; S.sent[step] = 1; try { navigator.sendBeacon(api('/e'), step); } catch (e) { /* counting is best-effort */ } };
    var tz = function () { return S.zone === 'me' ? myTz : cfg.tz; };
    var svc = function () { return cfg.services.filter(function (s) { return s.id === S.svc; })[0]; };
    var name = function (id) { var p = cfg.staff.filter(function (s) { return s.id === id; })[0]; return p ? p.name : ''; };

    if (!cfg.ready) { box.innerHTML = '<p class="o-empty">' + esc(cfg.name) + ' is still setting up online booking.</p>'; return; }

    box.innerHTML =
      '<div class="o-grid"><div class="o-main">' +
        '<section><h3 class="o-h" id="o-h-svc">Service</h3><div class="o-svcs" role="group" aria-labelledby="o-h-svc"></div></section>' +
        (cfg.staff.length > 1 ? '<section><h3 class="o-h" id="o-h-who">With</h3><div class="o-people" role="group" aria-labelledby="o-h-who"></div></section>' : '') +
        '<section><div class="o-row" style="margin-bottom:10px"><span class="o-month" aria-live="polite"></span><span class="o-nav">' +
          '<button type="button" class="o-icon" data-prev aria-label="Earlier days">' + ICON.prev + '</button><button type="button" class="o-icon" data-next aria-label="Later days">' + ICON.next + '</button></span></div>' +
          '<div class="o-week" role="group" aria-label="Day"></div></section>' +
        '<section><div class="o-row" style="margin-bottom:10px"><h3 class="o-h" style="margin:0">Time</h3>' +
          (myTz !== cfg.tz ? '<span class="o-zone" role="group" aria-label="Show times in"><button type="button" data-zone="me">Your time, ' + esc(city(myTz)) + '</button><button type="button" data-zone="biz">' + esc(city(cfg.tz)) + '</button></span>' : '') +
          '</div><div class="o-times" aria-live="polite"></div></section>' +
      '</div><div class="o-side">' +
        '<section class="o-plan" aria-labelledby="o-plan-t"><h3 class="title" id="o-plan-t">What you pay, and when</h3><ol class="o-tl"></ol>' +
          '<div class="o-due"><span>Due today</span><span class="big" data-due></span></div><p class="o-note" data-note hidden></p></section>' +
        '<p class="o-summary" aria-live="polite"></p>' +
        '<div class="o-reveal"><div><form class="o-form">' +
          '<label class="o-field">Your name<input name="name" autocomplete="name" required maxlength="80"></label>' +
          '<label class="o-field">Email for your receipt<input name="email" type="email" autocomplete="email" required maxlength="200"></label>' +
          (cfg.phone !== 'none' ? '<label class="o-field">' + (cfg.phone === 'required' ? 'Phone for the call' : 'Mobile for text reminders (optional)') + '<input name="phone" type="tel" autocomplete="tel" maxlength="20"' + (cfg.phone === 'required' ? ' required' : '') + '></label>' : '') +
          (cfg.phone !== 'none' && cfg.sms ? '<label class="o-consent"><input type="checkbox" name="sms">Text me a reminder the day before and 15 minutes before. Reply STOP to end texts.</label>' : '') +
          '<p class="o-alert" role="alert" hidden></p>' +
          '<button type="submit" class="o-go" disabled>Book</button>' +
          '<p class="o-fine">' + esc(cfg.rule) + ' ' + esc(cfg.sessionText || '') + (cfg.demo ? ' Showcase page: nothing is saved or charged.' : '') + ' <a href="' + esc(cfg.privacy) + '" target="_blank" rel="noopener">Privacy</a> · <a href="' + esc(cfg.data) + '" target="_blank" rel="noopener">Your data</a></p>' +
        '</form></div></div>' +
      '</div></div>';

    // Service
    function renderServices() {
      $('.o-svcs').innerHTML = cfg.services.map(function (s) {
        return '<button type="button" class="o-svc" data-svc="' + esc(s.id) + '" aria-pressed="' + (s.id === S.svc) + '"><span class="dot"></span><span><span class="name">' + esc(s.name) + '</span><span class="meta">' + length(s.minutes) + '</span></span><span class="price">' + money(s.price) + '</span></button>';
      }).join('');
    }
    // People
    function face(p) { return '<span class="o-face" aria-hidden="true">' + (p.photo ? '<img src="' + esc(p.photo) + '" alt="" loading="lazy">' : esc(p.name.split(/\s+/).map(function (w) { return w[0]; }).join('').slice(0, 2).toUpperCase())) + '</span>'; }
    function renderPeople() {
      var box2 = $('.o-people'); if (!box2) return;
      box2.innerHTML = '<button type="button" class="o-person anyone" data-who="" aria-pressed="' + (S.staff === '') + '"><span class="o-face" aria-hidden="true">+</span>Anyone</button>' +
        cfg.staff.map(function (p) { return '<button type="button" class="o-person" data-who="' + esc(p.id) + '" aria-pressed="' + (S.staff === p.id) + '">' + face(p) + esc(p.name) + '</button>'; }).join('');
    }

    // Week data: one request per 7 days, cached, with the following week fetched ahead.
    function week(from, fresh) {
      var key = S.svc + '|' + from;
      if (fresh) delete S.cache[key];
      if (!S.cache[key]) S.cache[key] = fetch(api('/week?service=' + encodeURIComponent(S.svc) + '&from=' + from)).then(function (r) { if (!r.ok) throw new Error(); return r.json(); }).catch(function (e) { delete S.cache[key]; throw e; });
      return S.cache[key];
    }
    function open(day) { return day.slots.filter(function (x) { return !S.staff || x.staff.indexOf(S.staff) >= 0; }); }

    function renderWeek(data) {
      var w = $('.o-week');
      $('[data-prev]').disabled = S.from <= cfg.today;
      $('[data-next]').disabled = addDays(S.from, 7) > last;
      var a = dateParts(S.from), b = dateParts(addDays(S.from, 6));
      $('.o-month').textContent = a.m === b.m ? MONTH[a.m] + ' ' + a.y : MONTH[a.m] + ' to ' + MONTH[b.m] + ' ' + b.y;
      if (!data) { w.innerHTML = Array(7).join('.').split('.').map(function () { return '<div class="sk" style="height:76px"></div>'; }).join(''); return; }
      w.innerHTML = data.days.map(function (d) {
        var n = open(d).length, p = dateParts(d.date), fill = d.max ? Math.min(100, Math.round(n / d.max * 100)) : 0;
        var tag = !d.max ? 'Closed' : !n ? 'Full' : '';
        return '<button type="button" class="o-day" data-day="' + d.date + '" aria-pressed="' + (d.date === S.day) + '"' + (n ? '' : ' disabled') +
          ' aria-label="' + p.long + ' ' + p.d + ' ' + MONTH[p.m] + ', ' + (tag || n + (n === 1 ? ' time' : ' times') + ' open') + '">' +
          '<span class="wd">' + p.wd + '</span><span class="dn">' + p.d + '</span>' + (tag ? '<span class="tag">' + tag + '</span>' : '<span class="meter"><i style="--fill:' + Math.max(fill, 8) + '%"></i></span>') + '</button>';
      }).join('');
    }

    function renderTimes(data, msg) {
      var t = $('.o-times');
      var z = box.querySelector('.o-zone');
      if (z) z.querySelectorAll('button').forEach(function (b) { b.setAttribute('aria-pressed', String(b.dataset.zone === S.zone)); });
      if (msg) { t.innerHTML = '<p class="o-empty">' + msg + '</p>'; return; }
      if (!data) { t.innerHTML = '<div class="o-slots">' + Array(9).join('.').split('.').map(function () { return '<div class="sk" style="height:44px"></div>'; }).join('') + '</div>'; return; }
      var day = data.days.filter(function (d) { return d.date === S.day; })[0];
      if (!day) {
        t.innerHTML = '<div class="o-empty"><span>No openings these 7 days' + (S.staff ? ' with ' + esc(name(S.staff)) : '') + '.</span>' +
          (addDays(S.from, 7) <= last ? '<button type="button" class="o-quiet" data-next>See the next 7 days</button>' : '') + '</div>';
        return;
      }
      var groups = [['Morning', []], ['Afternoon', []], ['Evening', []]], zone = tz();
      open(day).forEach(function (x) { var m = parts(x.start, zone).min; groups[m < 720 ? 0 : m < 1020 ? 1 : 2][1].push(x); });
      var html = groups.filter(function (g) { return g[1].length; }).map(function (g) {
        return '<div class="o-group"><h4 class="o-h">' + g[0] + '</h4><div class="o-slots">' + g[1].map(function (x) {
          var shift = S.zone === 'me' && parts(x.start, zone).date !== day.date ? (parts(x.start, zone).date > day.date ? 'next day' : 'day before') : '';
          return '<button type="button" class="o-slot" data-start="' + x.start + '" aria-pressed="' + (x.start === S.start) + '">' + time(x.start, zone) + (shift ? '<small>' + shift + '</small>' : '') + '</button>';
        }).join('') + '</div></div>';
      }).join('');
      if (reduce) { t.innerHTML = html; return; }
      t.classList.add('swap');
      setTimeout(function () { t.innerHTML = html; t.classList.remove('swap'); }, 120);
    }

    // The payment plan: today, the last moment to cancel, and what comes later.
    function tween(node, key, to) {
      var from = S.prev[key] == null ? 0 : S.prev[key];
      S.prev[key] = to;
      if (reduce || from === to) { node.textContent = money(to); return; }
      var t0 = performance.now();
      (function step(t) {
        var p = Math.min(1, (t - t0) / 520), e = p === 1 ? 1 : 1 - Math.pow(2, -10 * p);
        node.textContent = money(Math.round(from + (to - from) * e));
        if (p < 1) requestAnimationFrame(step);
      })(t0);
    }
    function renderPlan() {
      var s = svc(), due = Math.round(s.price * cfg.pct / 100), bal = s.price - due, st = S.start, zone = tz();
      var at = function (ts) { return dayLabel(ts, zone) + ', ' + time(ts, zone); };
      var steps = [];
      if (due > 0) steps.push({ k: 'now', when: 'Today', what: cfg.pct === 100 ? 'Paid in full' : { keep: 'Deposit, non-refundable', refund: 'Refundable deposit', credit: 'Deposit' }[cfg.refund], rule: cfg.pct === 100 ? '' : 'Holds your time.', amt: due });
      else steps.push({ k: 'now', when: 'Today', what: 'Nothing to pay now', rule: 'Your time is held without a card.', amt: 0 });
      var late = st && st - cfg.cutoff * 3600 <= Date.now() / 1000;
      if (due > 0 && cfg.refund !== 'keep') steps.push(late
        ? { k: 'cut', when: 'Within ' + cfg.cutoff + ' hours', what: 'Too close to cancel for ' + (cfg.refund === 'refund' ? 'a refund' : 'credit'), rule: 'This time starts sooner than the cancellation window, so the payment is kept if you cancel.', text: '' }
        : { k: 'cut', when: st ? at(st - cfg.cutoff * 3600) : cfg.cutoff + ' hours before', what: cfg.refund === 'refund' ? 'Last moment to cancel for a full refund' : 'Last moment to cancel and keep it as credit', text: cfg.refund === 'refund' ? money(due) + ' back' : money(due) + ' credit' });
      if (bal > 0) steps.push({ k: 'later', when: st ? at(st + s.minutes * 60) : 'After your visit', what: due > 0 ? 'Balance, charged to the same card' : 'Pay at your appointment', rule: due > 0 ? 'When your appointment ends.' : '', amt: bal });
      var ol = $('.o-tl'), fresh = !ol.children.length;
      ol.innerHTML = steps.map(function (x) {
        var dated = x.k !== 'now';
        return '<li class="' + x.k + (dated && !st ? ' pending' : '') + '"><span class="node"></span><span><span class="when' + (dated && st && S.prevStart !== st ? ' pop' : '') + '">' + esc(x.when) + '</span><span class="what">' + esc(x.what) + '</span>' + (x.rule ? '<span class="rule">' + esc(x.rule) + '</span>' : '') + '</span>' +
          '<span class="amt" data-k="' + x.k + '">' + (x.text ? esc(x.text) : '') + '</span></li>';
      }).join('');
      steps.forEach(function (x) { if (x.amt != null) tween(ol.querySelector('[data-k="' + x.k + '"]'), x.k, x.amt); });
      tween($('[data-due]'), 'due', due);
      var note = $('[data-note]');
      note.hidden = !(cfg.noshow && bal > 0 && due > 0);
      note.textContent = 'If you miss the appointment, the balance is charged.';
      S.prevStart = st;
      var go = $('.o-go');
      go.textContent = due > 0 ? 'Pay ' + money(due) + ' and book' : 'Book';
      if (fresh && !reduce) ol.classList.add('pop');
    }

    function summary() {
      var p = $('.o-summary'), s = svc();
      if (!S.start) { p.textContent = 'Pick a day and a time.'; return; }
      var who = S.staff || S.who;
      p.textContent = s.name + (who ? ' with ' + name(who) : '') + ', ' + dayLabel(S.start, tz()) + ' at ' + time(S.start, tz()) + (S.zone === 'me' ? ' your time.' : (myTz !== cfg.tz ? ' ' + city(cfg.tz) + ' time.' : '.'));
    }

    function reveal(on) { var r = $('.o-reveal'); r.classList.toggle('open', on); r.inert = !on; $('.o-go').disabled = !on; }

    // Flow
    var token = 0;
    function load(fresh) {
      var my = ++token;
      renderWeek(null); renderTimes(null);
      return week(S.from, fresh).then(function (data) {
        if (my !== token) return;
        var days = data.days.filter(function (d) { return open(d).length; });
        if (!days.some(function (d) { return d.date === S.day; })) S.day = days.length ? days[0].date : null;
        renderWeek(data); renderTimes(data);
        if (addDays(S.from, 7) <= last) week(addDays(S.from, 7)).catch(function () {});
        S.data = data;
      }).catch(function () { if (my === token) renderTimes(null, 'Times could not load. Check your connection and try again.'); });
    }
    function choose(start, staffList) {
      // Name a person only when it's certain: chosen, or the only one free. Otherwise the server picks whoever is least booked.
      S.start = start; S.who = S.staff || (staffList && staffList.length === 1 ? staffList[0] : null);
      box.querySelectorAll('.o-slot').forEach(function (b) { b.setAttribute('aria-pressed', String(+b.dataset.start === start)); });
      renderPlan(); summary(); reveal(!!start); beacon('time');
    }
    function reset() { S.start = null; S.who = null; renderPlan(); summary(); reveal(false); }

    box.addEventListener('click', function (e) {
      var b = e.target.closest('button'); if (!b || b.disabled) return;
      if (b.dataset.svc) { S.svc = b.dataset.svc; renderServices(); reset(); load(); }
      else if (b.dataset.who != null) { S.staff = b.dataset.who; renderPeople(); reset(); if (S.data) { var d = S.data.days.filter(function (x) { return open(x).length; }); if (!d.some(function (x) { return x.date === S.day; })) S.day = d.length ? d[0].date : null; renderWeek(S.data); renderTimes(S.data); } }
      else if (b.dataset.day) { S.day = b.dataset.day; reset(); renderWeek(S.data); renderTimes(S.data); }
      else if (b.hasAttribute('data-prev')) { S.from = addDays(S.from, -7) < cfg.today ? cfg.today : addDays(S.from, -7); S.day = null; reset(); load(); }
      else if (b.hasAttribute('data-next')) { S.from = addDays(S.from, 7); S.day = null; reset(); load(); }
      else if (b.dataset.zone) { S.zone = b.dataset.zone; renderTimes(S.data); renderPlan(); summary(); }
      else if (b.dataset.start) {
        var start = +b.dataset.start, day = S.data && S.data.days.filter(function (d) { return d.date === S.day; })[0];
        var slot = day && day.slots.filter(function (x) { return x.start === start; })[0];
        choose(start, slot && slot.staff);
      } else if (b.dataset.alt) {
        var parts2 = b.dataset.alt.split('|'); S.day = parts2[0]; renderWeek(S.data); renderTimes(S.data);
        var day2 = S.data.days.filter(function (d) { return d.date === S.day; })[0], s2 = day2.slots.filter(function (x) { return x.start === +parts2[1]; })[0];
        setTimeout(function () { choose(+parts2[1], s2 && s2.staff); $('.o-alert').hidden = true; }, reduce ? 0 : 140);
      }
    });
    var form = $('.o-form');
    form.addEventListener('focusin', function () { beacon('details'); });
    form.addEventListener('submit', function (e) {
      e.preventDefault();
      if (!form.reportValidity()) return;
      var go = $('.o-go'), alert = $('.o-alert'), label = go.textContent, f = form.elements;
      go.disabled = true; go.textContent = cfg.pct > 0 && !cfg.demo ? 'Opening secure payment' : 'Booking'; alert.hidden = true;
      var body = { service: S.svc, start: S.start, staff: S.staff, name: f.name.value, email: f.email.value, phone: f.phone ? f.phone.value : '', sms: !!(f.sms && f.sms.checked) };
      fetch(api('/hold'), { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) })
        .then(function (r) { return r.json(); })
        .then(function (d) {
          if (d.redirect) { location.assign(d.redirect); return; }
          if (d.demo) { done(); return; }
          go.disabled = false; go.textContent = label;
          if (!d.taken) { alert.textContent = d.error || 'Something went wrong. Nothing was charged.'; alert.hidden = false; return; }
          // Taken while they were deciding: refresh, and offer the nearest open times right here.
          var tried = S.start;
          S.start = null;
          week(S.from, true).then(function (data) {
            S.data = data; renderWeek(data); renderTimes(data); renderPlan(); reveal(false);
            var near = [];
            data.days.forEach(function (d) { open(d).forEach(function (x) { near.push({ d: d.date, s: x.start }); }); });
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

    function done() {
      var s = svc(), who = S.staff || S.who, plan = $('.o-plan').outerHTML;
      box.innerHTML = '<div class="o-done">' +
        ORBIT +
        '<h3>You\'re booked.</h3><p class="o-summary">' + esc(s.name) + (who ? ' with ' + esc(name(who)) : '') + ', ' + esc(dayLabel(S.start, tz())) + ' at ' + esc(time(S.start, tz())) + '.</p>' +
        (cfg.demo ? '<p class="o-fine">Showcase page: nothing was saved or charged, and no email was sent.</p>' : '') + plan +
        '<button type="button" class="o-quiet" data-again>Book another time</button></div>';
      box.querySelector('[data-again]').addEventListener('click', function () { box.innerHTML = ''; Booker(box, cfg); });
      var h = box.querySelector('h3'); h.tabIndex = -1; h.focus({ preventScroll: true });
      box.scrollIntoView({ block: 'start', behavior: reduce ? 'auto' : 'smooth' });
    }

    renderServices(); renderPeople(); renderPlan(); summary(); reveal(false);
    if (box.querySelector('.o-zone')) box.querySelectorAll('.o-zone button').forEach(function (b) { b.setAttribute('aria-pressed', String(b.dataset.zone === S.zone)); });
    load();
    beacon('view');
  }

  // The booked moment: a planet settling onto its orbit around the business's accent.
  var ORBIT = '<svg class="o-orbit" viewBox="0 0 96 96" aria-hidden="true"><g transform="rotate(-24 48 48)"><ellipse class="ring" cx="48" cy="48" rx="44" ry="17"/></g><circle class="sun" cx="48" cy="48" r="14"/>' +
    '<g transform="rotate(-24 48 48)"><circle class="planet" r="4.5"' + (reduce ? ' cx="4" cy="48"' : '') + '>' +
    (reduce ? '' : '<animateMotion dur="1.6s" fill="freeze" calcMode="spline" keyPoints="0;0.5" keyTimes="0;1" keySplines=".16 1 .3 1" path="M92,48 A44,17 0 1,1 4,48 A44,17 0 1,1 92,48"/>') + '</circle></g></svg>';

  function inline(host, cfg, ref) {
    if (ref) adapt(host, ref, cfg);
    var root = shadow(host), box = document.createElement('div');
    box.className = 'o'; root.appendChild(box);
    Booker(box, cfg);
  }

  // The floating button takes its label, colour, shape, size, side and icon from the business's Setup.
  function button(cfg, trigger) {
    var bs = cfg.button || {}, host = document.createElement('div');
    document.body.appendChild(host);
    adapt(host, document.body, cfg);
    var c = rgb(bs.color);
    if (c) { host.style.setProperty('--o-fab', bs.color); host.style.setProperty('--o-on-fab', lum(c) > 0.32 ? '#17161a' : '#fbf8f2'); }
    var root = shadow(host);
    var wrap = document.createElement('div');
    wrap.innerHTML = '<button type="button" class="o-fab" data-shape="' + esc(bs.shape || 'pill') + '" data-size="' + esc(bs.size || 'regular') + '" data-side="' + esc(bs.side || 'right') + '" aria-haspopup="dialog">' + (bs.icon === false ? '' : ICON.mark) + esc(bs.label || 'Book') + '</button>' +
      '<dialog class="o-panel" data-side="' + esc(bs.side || 'right') + '" aria-label="Book with ' + esc(cfg.name) + '"><div class="o-panel-in"><div class="o-panel-head"><h2>' + esc(cfg.name) + '</h2><button type="button" class="o-close" aria-label="Close">' + ICON.close + '</button></div><div class="o"></div></div></dialog>';
    root.appendChild(wrap);
    var dlg = wrap.querySelector('dialog'), started = false;
    function show(e) { if (e) e.preventDefault(); if (!started) { started = true; Booker(wrap.querySelector('.o'), cfg); } dlg.showModal(); }
    wrap.querySelector('.o-fab').addEventListener('click', show);
    wrap.querySelector('.o-close').addEventListener('click', function () { dlg.close(); });
    dlg.addEventListener('click', function (e) { if (e.target === dlg) dlg.close(); });
    if (trigger && trigger.tagName === 'A') trigger.addEventListener('click', show);
  }

  function boot() {
    // Orrery's own booking page carries its settings inline.
    var own = document.getElementById('orrery-widget'), ownCfg = document.getElementById('orrery-cfg');
    if (own && ownCfg && !own.shadowRoot) inline(own, JSON.parse(ownCfg.textContent), null);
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
        if (mode === 'button') { button(cfg, node); return; }
        var host = document.createElement('div');
        host.className = 'orrery-booking';
        node.parentNode.insertBefore(host, node);
        inline(host, cfg, node.parentNode);
        node.remove();
        host.dispatchEvent(new CustomEvent('orrery:ready', { bubbles: true }));
      }).catch(function () {});
    });
  }
  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', boot); else boot();
})();
