// Pure booking logic: availability, the payment plan, cancellation outcomes. No I/O here.
import { zonedTs, local } from './time.js';

export const UNIT = 300; // occupancy unit: 5 minutes

/** Occupancy units covering [from, to). */
export function units(from, to) {
  const out = [];
  for (let u = Math.floor(from / UNIT); u * UNIT < to; u++) out.push(u);
  return out;
}

/** The span a booking blocks: the service plus its buffers. */
export function blockSpan(start, service) {
  return [start - service.buffer_before * 60, start + (service.minutes + service.buffer_after) * 60];
}

/**
 * Bookable starts on one local date.
 * hours: { [weekday]: [opens, closes] } in minutes; taken: Set of `${staffId}:${unit}`;
 * busy: { [staffId]: [[from, to], ...] } from Google, always blocks;
 * open: { [staffId]: [[from, to], ...] } for staff who set their own open time in Google: they're bookable only inside
 * those windows (business hours don't apply to them), and an empty list means not bookable at all.
 * Returns [{ start, end, staff: [ids] }].
 */
export function slots({ date, tz, hours, service, staff, taken, busy = {}, open = {}, now, leadMinutes, windowDays, step }) {
  const h = hours[local(zonedTs(date, 720, tz), tz).weekday], len = service.minutes * 60;
  const starts = new Set();
  if (h && staff.some((id) => !open[id])) for (let m = h[0]; m + service.minutes <= h[1]; m += step) starts.add(zonedTs(date, m, tz));
  for (const id of staff) for (const [f, t] of open[id] || []) for (let s = f; s + len <= t; s += step * 60) if (local(s, tz).date === date) starts.add(s);
  const inHours = (start, end) => h && start >= zonedTs(date, h[0], tz) && end <= zonedTs(date, h[1], tz);
  const out = [];
  for (const start of [...starts].sort((a, b) => a - b)) {
    const end = start + len;
    if (start < now + leadMinutes * 60 || start > now + windowDays * 86400) continue;
    const [bs, be] = blockSpan(start, service), us = units(bs, be);
    const free = staff.filter((id) =>
      (open[id] ? open[id].some(([f, t]) => f <= start && t >= end) : inHours(start, end)) &&
      us.every((u) => !taken.has(`${id}:${u}`)) &&
      !(busy[id] || []).some(([f, t]) => f < be && t > bs));
    if (free.length) out.push({ start, end, staff: free });
  }
  return out;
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

/** Trade presets: the starting switches setup applies. */
export const TRADES = {
  consulting: { label: 'Consulting and coaching', pct: 100, refund_rule: 'refund', cutoff_hours: 24, video: 1 },
  hair: { label: 'Hair and beauty', pct: 50, refund_rule: 'credit', cutoff_hours: 24, video: 0 },
  wellness: { label: 'Massage and wellness', pct: 25, refund_rule: 'refund', cutoff_hours: 24, video: 0 },
  tattoo: { label: 'Tattoo and piercing', pct: 30, refund_rule: 'keep', cutoff_hours: 48, video: 0 },
  lessons: { label: 'Tutoring and lessons', pct: 100, refund_rule: 'credit', cutoff_hours: 24, video: 0 },
  custom: { label: 'Something else', pct: 50, refund_rule: 'keep', cutoff_hours: 24, video: 0 }
};
