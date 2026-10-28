// Orrery demo: booking-page behaviour. No network, no storage beyond the theme choice.
// Each booking page carries its settings in <script type="application/json" id="cfg">.
(function () {
  'use strict';
  var $ = function (s, r) { return (r || document).querySelector(s); };
  var $$ = function (s, r) { return Array.prototype.slice.call((r || document).querySelectorAll(s)); };
  var DOW = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'];
  var MON = ['January', 'February', 'March', 'April', 'May', 'June', 'July', 'August', 'September', 'October', 'November', 'December'];
  function day(iso) { var p = iso.split('-'); return new Date(Date.UTC(+p[0], +p[1] - 1, +p[2])); }
  function iso(d) { return d.toISOString().slice(0, 10); }
  function add(d, n) { return new Date(d.getTime() + n * 864e5); }
  function label(d) { return DOW[d.getUTCDay()] + ' ' + d.getUTCDate() + ' ' + MON[d.getUTCMonth()]; }
  function short(d) { return d.getUTCDate() + ' ' + MON[d.getUTCMonth()].slice(0, 3); }
  function money(n) { return '$' + n.toFixed(2); }
  function esc(s) { return String(s).replace(/[&<>"]/g, function (c) { return { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]; }); }

  // Theme: the page's default, then the visitor's choice.
  var root = document.documentElement, toggle = $('[data-theme-toggle]');
  try { var saved = localStorage.getItem('orrery-theme'); if (saved && toggle) root.dataset.theme = saved; } catch (e) {}
  if (toggle) toggle.addEventListener('click', function () {
    root.dataset.theme = root.dataset.theme === 'bone' ? 'night' : 'bone';
    try { localStorage.setItem('orrery-theme', root.dataset.theme); } catch (e) {}
  });

  var cfgEl = $('#cfg');
  if (!cfgEl) return;
  var cfg = JSON.parse(cfgEl.textContent), state = { qty: cfg.qty || 1, on: {}, time: cfg.time || null, day: cfg.day };

  function planHTML(items, due) {
    return '<section class="plan" aria-label="Payment plan"><ol>' + items.map(function (it) {
      return '<li class="' + (it.kind || '') + '"><span class="when">' + esc(it.when) + '</span><span class="what"><span class="label">' + esc(it.label) +
        (it.kind === 'hold' ? ' <span class="chip chip-warn">Hold, not a charge</span>' : '') + '</span>' +
        (it.rule ? '<span class="rule">' + esc(it.rule) + '</span>' : '') + '</span><span class="amt">' + money(it.amount) + '</span></li>';
    }).join('') + '</ol><div class="due"><span>Due today</span><span class="amt">' + money(due) + '</span></div></section>';
  }

  // Single-choice button groups: <div data-group="time"><button class="pick" data-value="...">
  function bindGroup(el) {
    el.addEventListener('click', function (e) {
      var b = e.target.closest('button.pick');
      if (!b || b.disabled) return;
      $$('button.pick', el).forEach(function (x) { x.setAttribute('aria-pressed', String(x === b)); });
      state[el.dataset.group] = b.dataset.value;
      if (el.dataset.group === 'day') renderSlots();
      render();
    });
  }
  $$('[data-group]').forEach(bindGroup);
  $$('[data-addon]').forEach(function (c) { c.addEventListener('change', function () { state.on[c.value] = c.checked; render(); }); });
  $$('[data-step]').forEach(function (b) {
    b.addEventListener('click', function () {
      state.qty = Math.max(1, Math.min(cfg.maxQty || 1, state.qty + Number(b.dataset.step)));
      $('#qty').value = state.qty; $('#qty').textContent = state.qty; render();
    });
  });
  // Initial picks come from the markup.
  $$('[data-group] button.pick[aria-pressed="true"]').forEach(function (b) { state[b.closest('[data-group]').dataset.group] = b.dataset.value; });

  function renderSlots() {
    var box = $('[data-group="time"]');
    if (!box || !cfg.slots) return;
    var taken = cfg.taken[state.day] || [];
    if (taken.indexOf(state.time) >= 0) state.time = null;
    box.innerHTML = cfg.slots.map(function (t) {
      var off = taken.indexOf(t) >= 0;
      return '<button type="button" class="pick" data-value="' + t + '" aria-pressed="' + (t === state.time) + '"' + (off ? ' disabled' : '') +
        '><span class="pick-main">' + t + '</span><span class="pick-note">' + (off ? 'Taken' : cfg.slotNote) + '</span></button>';
    }).join('');
  }

  // Stay calendar: first click picks arrival, second picks departure.
  function renderCal() {
    var box = $('#cal');
    if (!box) return;
    var first = day(cfg.month + '-01'), lead = (first.getUTCDay() + 6) % 7, html = ['Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat', 'Sun'].map(function (w) { return '<span class="dow" aria-hidden="true">' + w + '</span>'; }).join('');
    for (var i = 0; i < lead; i++) html += '<span></span>';
    for (var d = first; d.getUTCMonth() === first.getUTCMonth(); d = add(d, 1)) {
      var k = iso(d), booked = cfg.booked.indexOf(k) >= 0, cls = '';
      if (state.from && state.to && k > state.from && k < state.to) cls = 'in';
      if (k === state.from || k === state.to) cls = 'end';
      html += '<button type="button" data-date="' + k + '" class="' + cls + '"' + (booked ? ' disabled aria-label="' + label(d) + ', booked"' : ' aria-label="' + label(d) + '"') + '>' + d.getUTCDate() + '</button>';
    }
    box.innerHTML = html;
  }
  if ($('#cal')) {
    state.from = cfg.from; state.to = cfg.to;
    $('#cal').addEventListener('click', function (e) {
      var b = e.target.closest('button[data-date]');
      if (!b) return;
      var k = b.dataset.date;
      if (!state.from || state.to || k <= state.from) { state.from = k; state.to = null; }
      else {
        var clash = cfg.booked.some(function (x) { return x > state.from && x < k; });
        if (clash) { state.from = k; state.to = null; } else state.to = k;
      }
      renderCal(); render();
    });
  }

  function plan() {
    var items = [], due = 0, msg = '', ok = true, extras = 0;
    (cfg.addons || []).forEach(function (a) { if (state.on[a.id]) extras += a.price * (a.perQty ? state.qty : 1); });
    if (cfg.kind === 'appointment') {
      var svc = cfg.services[state.service], total = svc.price + extras, now = total * cfg.pct / 100, when = day(state.day);
      ok = !!state.time;
      var cut = add(when, -1);
      items.push({ when: 'Today', label: 'Non-refundable deposit', rule: 'Holds your time. Cancel by ' + label(cut) + ', ' + (state.time || 'the same time') + ' and it moves to another visit.', amount: now, kind: 'now' });
      items.push({ when: short(when), label: 'Balance', rule: 'Charged to this card when your appointment ends, or pay at the salon.', amount: total - now, kind: 'later' });
      due = now;
      msg = ok ? 'Pay ' + money(now) + ' today, non-refundable, to hold ' + label(when) + ' at ' + state.time + '. Pay ' + money(total - now) + ' at your appointment.' : 'Pick a time to see what you pay today.';
    } else if (cfg.kind === 'stay') {
      ok = !!(state.from && state.to);
      var nights = ok ? Math.round((day(state.to) - day(state.from)) / 864e5) : 0;
      if (ok && nights < cfg.minNights) { ok = false; msg = 'Stays here are ' + cfg.minNights + ' nights or more. Pick a later departure.'; }
      if (ok) {
        var t = nights * cfg.nightly + cfg.cleaning + extras, half = t / 2, a = day(state.from);
        items.push({ when: 'Today', label: 'Non-refundable deposit', rule: 'Half the stay. Holds ' + short(a) + ' to ' + short(day(state.to)) + ' for you.', amount: half, kind: 'now' });
        items.push({ when: short(add(a, -6)), label: 'Balance', rule: 'Charged to the card you use today. Cancel by ' + label(add(a, -7)) + ' and this part is not charged.', amount: half, kind: 'later' });
        items.push({ when: short(add(a, -1)), label: 'Damage hold', rule: 'Released within 2 days of checkout unless something is damaged.', amount: cfg.hold, kind: 'hold' });
        due = half;
        msg = nights + ' nights, ' + label(a) + ' to ' + label(day(state.to)) + '.';
      } else if (!msg) msg = state.from ? 'Now pick your departure day.' : 'Pick your arrival day.';
    } else if (cfg.kind === 'rental') {
      var p = cfg.durations[state.duration] * state.qty + extras;
      ok = !!state.time && $('#waiver').checked;
      items.push({ when: 'Today', label: 'Rental, ' + state.qty + (state.qty > 1 ? ' bikes' : ' bike') + ', ' + state.duration, rule: 'Refundable until 24 hours before pickup.', amount: p, kind: 'now' });
      items.push({ when: 'Pickup', label: 'Liability hold', rule: '$' + cfg.hold + ' a bike, released when the bikes come back undamaged.', amount: cfg.hold * state.qty, kind: 'hold' });
      due = p;
      msg = !state.time ? 'Pick a start time.' : !$('#waiver').checked ? 'Accept the waiver to continue.' : 'Pickup ' + cfg.dayLabel + ' at ' + state.time + '.';
    } else if (cfg.kind === 'mobile') {
      // ponytail: the demo picks a sample address with a known distance; the real worker geocodes and routes.
      var miles = Number(state.addr), price = cfg.services[state.service].price + extras;
      if (miles > cfg.area) return { items: [], due: 0, ok: false, out: true, msg: 'That is ' + miles + ' miles away, past the ' + cfg.area + '-mile service area. Ask for a quote instead.' };
      var dep = price * cfg.pct / 100, fee = Math.max(0, miles - cfg.freeMiles) * cfg.perMile, v = day(state.day);
      ok = !!state.time;
      items.push({ when: 'Today', label: 'Refundable deposit', rule: cfg.pct + '% of the ' + money(price) + ' massage. Refunded if you cancel by ' + label(add(v, -1)) + ', ' + (state.time || 'the same time') + '.', amount: dep, kind: 'now' });
      if (fee > 0) items.push({ when: 'Today', label: 'Travel fee', rule: miles + ' miles from your therapist\'s base. The first ' + cfg.freeMiles + ' are free, then ' + money(cfg.perMile) + ' a mile. Same refund rule.', amount: fee, kind: 'now' });
      items.push({ when: short(v), label: 'Balance', rule: 'Charged to this card after your massage.', amount: price - dep, kind: 'later' });
      due = dep + fee;
      msg = !ok ? 'Pick a time.' : (fee > 0 ? 'Travel fee ' + money(fee) + ' for ' + miles + ' miles. ' : 'No travel fee within ' + cfg.freeMiles + ' miles. ') + 'Dana arrives ' + label(v) + ' at ' + state.time + '.';
    } else if (cfg.kind === 'cleaning') {
      // ponytail: ZIP zones stand in for a maps key; the real worker matches the client's ZIP to the business's zones.
      if (state.zone === 'out') return { items: [], due: 0, ok: false, out: true, msg: 'That ZIP is outside our zones. Ask for a quote instead.' };
      var size = cfg.sizes[state.size], off = cfg.freq[state.freq], visit = size.price * (1 - off / 100), zf = Number(state.zone), first = visit + extras + zf, v2 = day(state.day);
      ok = !!state.time;
      items.push({ when: 'Today', label: 'Card saved', rule: 'Nothing is charged until the clean is done.', amount: 0, kind: 'now' });
      items.push({ when: short(v2), label: 'First clean', rule: size.label + (off ? ', ' + off + '% off for ' + state.freq : '') + (extras ? ', extras ' + money(extras) : '') + (zf ? ', zone fee ' + money(zf) : '') + '. Charged when the crew finishes.', amount: first, kind: 'later' });
      if (state.freq !== 'once') items.push({ when: state.freq === 'weekly' ? 'Weekly' : 'Every 2 wks', label: 'Each clean after', rule: 'Same day and window. Skip or cancel any visit up to 24 hours ahead.', amount: visit + zf, kind: 'later' });
      items.push({ when: 'Only if late', label: 'Late cancellation fee', rule: 'Charged only if you cancel after ' + label(add(v2, -1)) + ', ' + (state.time ? state.time.split(' to ')[0] : 'the start of your window') + '. Otherwise never.', amount: cfg.lateFee, kind: 'later' });
      due = 0;
      msg = !ok ? 'Pick an arrival window.' : 'The crew arrives ' + label(v2) + ', ' + state.time + '. Nothing is charged today.';
    }
    return { items: items, due: due, msg: msg, ok: ok };
  }

  function render() {
    var r = plan(), box = $('#plan');
    if (box) box.innerHTML = r.items.length ? planHTML(r.items, r.due) : '';
    var m = $('#summary'); if (m) m.textContent = r.msg;
    var ia = $('#in-area'); if (ia) ia.hidden = !!r.out;
    var q = $('#quote'); if (q) q.hidden = !r.out;
    $$('[data-pay]').forEach(function (b) { b.disabled = !r.ok; b.querySelector('.amt').textContent = money(r.due); });
    $$('[data-gate]').forEach(function (b) { b.disabled = !r.ok; });
    state.last = r;
  }
  var waiver = $('#waiver'); if (waiver) waiver.addEventListener('change', render);

  // Continue to details, then pay (demo: nothing is charged).
  var next = $('[data-next]');
  if (next) next.addEventListener('click', function () { $('#details').hidden = false; next.hidden = true; $('#details input').focus(); });
  var form = $('#details');
  if (form) form.addEventListener('submit', function (e) {
    e.preventDefault();
    var r = state.last, email = ($('#email') || {}).value || 'your email';
    $('#sheet-steps').hidden = true;
    var done = $('#done');
    done.hidden = false;
    done.innerHTML = '<h2>Booked</h2><p style="margin:0">' + esc(r.msg) + ' A receipt with this plan is on its way to ' + esc(email) + '.</p>' + planHTML(r.items, r.due) +
      '<p class="notice">Demo only: no card was charged and nothing was sent.</p>';
    done.focus();
  });

  // Classes: book with a pack credit, or join the waitlist.
  $$('[data-class]').forEach(function (b) {
    b.addEventListener('click', function () {
      var left = $('#pack-left'), n = Number(left.textContent);
      if (b.dataset.class === 'book') {
        if (n < 1) return;
        left.textContent = n - 1;
        b.outerHTML = '<span class="chip chip-good">Booked, 1 class used</span>';
      } else {
        b.outerHTML = '<span class="chip chip-warn">On the waitlist</span>';
      }
    });
  });

  renderSlots(); renderCal(); render();
})();
