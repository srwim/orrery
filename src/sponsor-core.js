// Sponsorships, the pure part: slots, dates, quotes and copy checks against the rate card. No I/O here.
import { RATES } from './sponsor-rates.js';
import { addDays } from './time.js';

const money = (cents, cur) => new Intl.NumberFormat('en-US', { style: 'currency', currency: cur.toUpperCase() }).format(cents / 100);

/** The slot a campaign occupies each day: one per placement, one per section for section sponsors. */
export const slotOf = (type, category) => (RATES.types[type]?.byCategory ? `section:${category}` : type);

/** Every date from start to end, inclusive. */
export function datesBetween(start, end) {
  const out = [];
  for (let d = start; d <= end && out.length <= RATES.windowDays; d = addDays(d, 1)) out.push(d);
  return out;
}

/** What a campaign costs: the per-issue price, the length discount, the total. */
export function quote(type, category, days, rates = RATES) {
  const t = rates.types[type];
  if (!t || days < 1) return null;
  const unitCents = (t.byCategory && rates.categories[category]?.cents) || t.cents;
  const subtotalCents = unitCents * days;
  const discountPct = (rates.discounts.find(([min]) => days >= min) || [0, 0])[1];
  return { unitCents, days, subtotalCents, discountPct, priceCents: subtotalCents - Math.round(subtotalCents * discountPct / 100) };
}

const len = (s) => [...s].length; // characters as people count them, not UTF-16 units
export const tidy = (v) => String(v ?? '').replace(/[\u0000-\u001f\u007f]/g, ' ').replace(/\s+/g, ' ').trim();

/** Copy and dates as entered, checked against the rate card. Returns { c, errors } with c ready to save. */
export function checkCampaign(input, today, rates = RATES) {
  const errors = [], type = String(input.type || ''), t = rates.types[type];
  if (!t) return { c: null, errors: ['Choose a placement.'] };
  const category = t.byCategory ? String(input.category || '') : null;
  if (t.byCategory && !rates.categories[category]) errors.push('Choose the section you want to sponsor.');
  const c = { type, category, title: '', body: '', linkText: '', line: '' };
  for (const [f, max] of Object.entries(t.fields)) {
    c[f] = tidy(input[f]);
    if (len(c[f]) > max) errors.push(`${rates.labels[f]} is ${len(c[f])} characters; the limit is ${max}.`);
    if (/[<>]/.test(c[f])) errors.push(`${rates.labels[f]} can't contain < or >.`);
  }
  for (const f of t.required) if (!c[f]) errors.push(`${rates.labels[f]} is required.`);
  let url = null;
  try { url = new URL(tidy(input.url)); } catch { url = null; }
  if (!url || url.protocol !== 'https:' || !url.hostname.includes('.')) errors.push('The link must be a full web address starting with https://');
  c.url = url ? url.toString().slice(0, 500) : '';

  const date = /^\d{4}-\d{2}-\d{2}$/;
  c.start = String(input.start || ''); c.end = String(input.end || '');
  if (!date.test(c.start) || !date.test(c.end)) errors.push('Choose a first and last issue.');
  else {
    const first = addDays(today, rates.leadDays), last = addDays(today, rates.windowDays);
    if (c.start < first) errors.push(`The first issue can be ${first} at the earliest, so there's time to review your copy.`);
    if (c.end < c.start) errors.push('The last issue is before the first.');
    if (c.end > last) errors.push(`Campaigns can be booked up to ${last}.`);
    c.days = datesBetween(c.start, c.end).length;
    if (c.days > rates.maxDays) errors.push(`A single campaign can run up to ${rates.maxDays} issues.`);
  }
  c.pay = input.pay === 'invoice' ? 'invoice' : 'card';
  if (!errors.length) {
    c.q = quote(type, category, c.days, rates);
    if (c.pay === 'invoice' && c.q.priceCents < rates.invoiceMinCents) errors.push(`Invoices are for campaigns of ${money(rates.invoiceMinCents, rates.currency)} or more; pay this one by card.`);
  }
  return { c, errors };
}

