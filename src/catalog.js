// The catalog API (0.17): another system, such as AROK Academy's course platform, keeps the products it sells on a page
// in step with its own catalog, server to server, with the page's catalog key. It puts each product by SKU as a digital
// ordered service (name, price, an optional sale and what to do after ordering) and lists what it has put. It only ever
// touches services with a SKU, and never turns a bookable service into an ordered one.
import { serviceOpts, SKU } from './opts.js';
import { id } from './util.js';
import { isOn } from './modules.js';

const DAY = /^\d{4}-\d{2}-\d{2}$/;
export const newCatalogKey = () => 'ock_' + [...crypto.getRandomValues(new Uint8Array(32))].map((b) => b.toString(16).padStart(2, '0')).join('');

const view = (r) => {
  const o = serviceOpts(r.opts);
  return { id: r.id, sku: o.sku, name: r.name, price_cents: r.price_cents, sale: o.sale, note: o.orderNote, on: !o.off, sort: r.sort, digital: o.digital };
};

/** Every active service on the page with a SKU, in page order. */
export async function catalogList(env, businessId) {
  const rows = (await env.DB.prepare("SELECT id, name, price_cents, sort, opts FROM services WHERE business_id = ? AND active = 1 AND COALESCE(json_extract(opts, '$.sku'), '') != '' ORDER BY sort, name").bind(businessId).all()).results;
  return { services: rows.map(view) };
}

/** Checks a put; returns the cleaned product, or { error }. */
export function cleanProduct(sku, b) {
  sku = String(sku || '').toUpperCase();
  if (!SKU.test(sku)) return { error: 'The SKU is up to 32 letters, digits and hyphens, like GOV-101.' };
  if (!b || typeof b !== 'object') return { error: 'Send a JSON object: { name, price_cents, sale, note, on, sort }.' };
  const name = typeof b.name === 'string' ? b.name.trim().replace(/\s+/g, ' ') : '';
  if (!name || name.length > 80) return { error: 'name is the service name, 1 to 80 characters.' };
  if (!Number.isInteger(b.price_cents) || b.price_cents < 0 || b.price_cents > 1e8) return { error: 'price_cents is a whole number of cents, 0 to 100000000.' };
  let sale = null;
  if (b.sale != null) {
    const s = b.sale;
    if (!Number.isInteger(s.cents) || s.cents < 0 || s.cents >= b.price_cents) return { error: 'sale.cents is a whole number of cents below price_cents.' };
    if (!DAY.test(s.until || '') || (s.from != null && s.from !== '' && !DAY.test(s.from))) return { error: 'sale.until (and sale.from, if given) are days like 2026-12-31, in the business\'s time zone.' };
    if (s.from && s.from > s.until) return { error: 'sale.from is on or before sale.until.' };
    sale = { cents: s.cents, from: s.from || '', until: s.until };
  }
  if (b.note != null && (typeof b.note !== 'string' || b.note.length > 2000)) return { error: 'note is what to do after ordering, up to 2000 characters.' };
  if (b.on != null && typeof b.on !== 'boolean') return { error: 'on is true (on the booking page) or false (kept, but hidden).' };
  if (b.sort != null && (!Number.isInteger(b.sort) || b.sort < 0 || b.sort > 10000)) return { error: 'sort is a whole number, 0 to 10000: lower comes first.' };
  return { sku, name, price_cents: b.price_cents, sale, note: b.note == null ? null : b.note, on: b.on !== false, sort: b.sort ?? null };
}

/** Creates or updates the page's service with this SKU. Returns { service, created } or { error, status }. */
export async function catalogPut(env, biz, sku, body) {
  const p = cleanProduct(sku, body);
  if (p.error) return { error: p.error, status: 400 };
  const DB = env.DB;
  const row = await DB.prepare("SELECT id, name, price_cents, sort, opts FROM services WHERE business_id = ? AND active = 1 AND json_extract(opts, '$.sku') = ? ORDER BY sort LIMIT 1").bind(biz.id, p.sku).first();
  if (row) {
    let raw = {};
    try { raw = JSON.parse(row.opts || '{}') || {}; } catch { raw = {}; }
    if (serviceOpts(raw).unit !== 'order') return { error: `${row.name} has the SKU ${p.sku} but is booked on a calendar, not ordered. Change it in the page editor.`, status: 409 };
    const opts = { ...raw, digital: true, form: false, sale: p.sale, off: !p.on, ...(p.note != null ? { orderNote: p.note } : {}) };
    await DB.prepare('UPDATE services SET name = ?, price_cents = ?, sort = ?, opts = ? WHERE id = ? AND business_id = ?')
      .bind(p.name, p.price_cents, p.sort ?? row.sort, JSON.stringify(serviceOpts(opts)), row.id, biz.id).run();
    return { service: view({ ...row, name: p.name, price_cents: p.price_cents, sort: p.sort ?? row.sort, opts: JSON.stringify(serviceOpts(opts)) }), created: false };
  }
  if (!isOn(biz, 'orders')) return { error: 'Orders and forms is off for this page. Turn it on in Setup, Modules, then try again.', status: 409 };
  const sort = p.sort ?? ((await DB.prepare('SELECT COALESCE(MAX(sort), -1) + 1 AS n FROM services WHERE business_id = ? AND active = 1').bind(biz.id).first()).n);
  const opts = serviceOpts({ unit: 'order', digital: true, sku: p.sku, sale: p.sale, off: !p.on, orderNote: p.note || '' });
  const sid = id('svc');
  await DB.prepare('INSERT INTO services (id, business_id, name, minutes, price_cents, buffer_before, buffer_after, sort, opts) VALUES (?, ?, ?, 60, ?, 0, 0, ?, ?)')
    .bind(sid, biz.id, p.name, p.price_cents, sort, JSON.stringify(opts)).run();
  return { service: view({ id: sid, name: p.name, price_cents: p.price_cents, sort, opts: JSON.stringify(opts) }), created: true };
}
