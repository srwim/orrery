// Pure booking logic: availability, the payment plan, cancellation outcomes. No I/O here.
import { zonedTs, local, addDays } from './time.js';

export const UNIT = 300; // occupancy unit: 5 minutes

/** Occupancy units covering [from, to). */
export function units(from, to) {
  const out = [];
  for (let u = Math.floor(from / UNIT); u * UNIT < to; u++) out.push(u);
  return out;
}

/**
 * The span a booking blocks. len: its length in minutes (the service's unless chosen), window: an arrival window,
 * ret: minutes to get back afterwards (a delivery's return drive). Buffers sit either side.
 */
export function blockSpan(start, service, { len = service.minutes, window = 0, ret = 0 } = {}) {
  return [start - service.buffer_before * 60, start + (window + len + ret + service.buffer_after) * 60];
}

/**
 * Bookable starts on one local date.
 * hours: { [weekday]: [opens, closes] } in minutes; staffHours: { [id]: hours } for those on another location's hours.
 * taken: `${id}:${unit}` to seats in use (a Set counts as one seat each); cap: { [id]: capacity }; need: seats asked for.
 * busy: { [id]: [[from, to], ...] } from Google and closures, always blocks;
 * open: { [id]: [[from, to], ...] } for staff who set their own open time in Google: they're bookable only inside
 * those windows (business hours don't apply to them), and an empty list means not bookable at all.
 * fixed: start minutes for this weekday when the service runs at set times (classes, tours), else null.
 * Returns [{ start, end, staff: [ids] }].
 */
export function slots({ date, tz, hours, staffHours = {}, service, len = service.minutes, window = 0, ret = 0, fixed = null, staff, taken, cap = {}, need = 1, busy = {}, open = {}, now, leadMinutes, windowDays, step }) {
  const weekday = local(zonedTs(date, 720, tz), tz).weekday, span = window + len;
  const hoursOf = (id) => (staffHours[id] || hours)[weekday];
  const starts = new Set();
  if (fixed) for (const m of fixed) starts.add(zonedTs(date, m, tz));
  else {
    for (const h of new Set(staff.filter((id) => !open[id]).map(hoursOf).filter(Boolean).map((h) => h.join('-')))) {
      const [o, c] = h.split('-').map(Number);
      for (let m = o; m + span <= c; m += step) starts.add(zonedTs(date, m, tz));
    }
    for (const id of staff) for (const [f, t] of open[id] || []) for (let s = f; s + span * 60 <= t; s += step * 60) if (local(s, tz).date === date) starts.add(s);
  }
  const inHours = (id, start, end) => { const h = hoursOf(id); return fixed ? true : h && start >= zonedTs(date, h[0], tz) && end <= zonedTs(date, h[1], tz); };
  const used = (k) => taken instanceof Map ? taken.get(k) || 0 : taken.has(k) ? 1 : 0;
  const out = [];
  for (const start of [...starts].sort((a, b) => a - b)) {
    const end = start + span * 60;
    if (start < now + leadMinutes * 60 || start > now + windowDays * 86400) continue;
    const [bs, be] = blockSpan(start, service, { len, window, ret }), us = units(bs, be);
    const free = staff.filter((id) => {
      const c = cap[id] || 1, n = c > 1 ? need : 1;
      return n <= c &&
        (open[id] ? open[id].some(([f, t]) => f <= start && t >= end) : inHours(id, start, end)) &&
        us.every((u) => used(`${id}:${u}`) + n <= c) &&
        !(busy[id] || []).some(([f, t]) => f < be && t > bs);
    });
    if (free.length) out.push({ start, end, staff: free });
  }
  return out;
}

/**
 * Nightly stays: for each check-in date, who (which cabin, room, site or kennel block) is free for that one night.
 * spans: { [id]: [[from, to, seats], ...] } already booked (seats taken), closed or busy (no seats count: all of it).
 * cap: { [id]: capacity }; need: places asked for. A range is free when one id is free every night.
 */
export function nights({ dates, tz, checkin, checkout, staff, spans = {}, turnover = 0, cap = {}, need = 1 }) {
  return dates.map((date) => {
    const a = zonedTs(date, checkin, tz) - turnover * 60, b = zonedTs(addDays(date, 1), checkout, tz) + turnover * 60; // cleaning time either side
    return { date, free: staff.filter((id) => {
      const c = cap[id] || 1, n = c > 1 ? need : 1;
      // ponytail: adds up every stay touching the night rather than the busiest moment; exact enough for a night's grain
      const used = (spans[id] || []).filter(([f, t]) => f < b && t > a).reduce((sum, [, , seats]) => sum + (seats == null ? Infinity : c > 1 ? seats : 1), 0);
      return used + n <= c;
    }) };
  });
}

/** What is due now and later. credit (cents) is the client's credit with this business. */
export function plan({ priceCents, pct, credit = 0 }) {
  const due = Math.round(priceCents * pct / 100);
  const creditUsed = Math.min(credit, due);
  return { dueCents: due, creditUsed, nowCents: due - creditUsed, balanceCents: priceCents - due };
}

/** What a cancellation returns, given the rules snapshotted at booking. */
export function cancelOutcome({ rules, start, now, nowPaid, creditUsed }) {
  const held = nowPaid + creditUsed;
  if (now >= start - rules.cutoff_hours * 3600 || held === 0) return { refund: 0, credit: 0, restoreCredit: 0, late: now >= start - rules.cutoff_hours * 3600 };
  if (rules.refund_rule === 'refund') return { refund: nowPaid, credit: 0, restoreCredit: creditUsed, late: false };
  if (rules.refund_rule === 'credit') return { refund: 0, credit: nowPaid, restoreCredit: creditUsed, late: false };
  return { refund: 0, credit: 0, restoreCredit: 0, late: false };
}

/** AROK.AI's application fee in cents. */
export function fee(cents, bps) { return Math.round(cents * bps / 10000); }

