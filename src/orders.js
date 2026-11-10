// Orders: services bought with no calendar (a lab test, a print, a cake). Paid in full at Checkout, then moved along by
// staff: ordered, received, in progress, results ready, closed. Result files live in R2 and reach the client through
// their private order page, or a public link they choose to turn on when the business allows it.
import { id, nowTs, money, esc } from './util.js';
import { fmtWhen } from './time.js';
import { fee } from './core.js';
import * as stripe from './stripe.js';
import { send } from './mail.js';
import { quote, extras, loadBusiness } from './bookings.js';
import qrcode from './vendor/qrcode.js';

export const STEPS = ['ordered', 'received', 'in_progress', 'ready', 'closed'];
export const STEP_TEXT = { held: 'Waiting for payment', ordered: 'Ordered', received: 'Received', in_progress: 'In progress', ready: 'Results ready', closed: 'Closed', cancelled: 'Cancelled' };
const ALPHA = 'ABCDEFGHJKMNPQRSTUVWXYZ23456789';
const number = () => Array.from(crypto.getRandomValues(new Uint8Array(6)), (b) => ALPHA[b % ALPHA.length]).join('');
const bps = (env) => Number(env.FEE_BPS || 100);
const str = (v, max = 300) => String(v ?? '').trim().slice(0, max);
const json = (s, d) => { try { return s ? JSON.parse(s) : d; } catch { return d; } };
// Result files: documents and images people expect from a lab or a studio. Anything else is refused at upload.
export const FILE_TYPES = { 'application/pdf': 'pdf', 'image/png': 'png', 'image/jpeg': 'jpg', 'text/csv': 'csv', 'text/plain': 'txt', 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet': 'xlsx' };
export const MAX_FILE = 25 * 1024 * 1024;

/** Place an order: price it like a booking (member prices and included visits too), then Checkout, or confirm a free one. */
export async function placeOrder(env, biz, input, base) {
  const service = biz.services.find((s) => s.id === input.service && s.o.unit === 'order');
  if (!service) return { error: 'That isn\'t something to order here.' };
  const q = await quote(env, biz, service, input);
  if (q.error || q.incomplete) return { error: q.error || q.incomplete, quote: !!q.quote };
  if (q.quote) return { error: 'This one needs a quote first. Use Ask for a quote and we reply by email.', quote: true };
  if (q.member?.mismatch) return { error: 'That member code belongs to another email. Use the email your membership is under.' };
  if (q.member?.invalid) return { error: "That member code isn't current. Check your welcome email, or order without it." };
  if (service.o.waiver && str(input.waiver).length < 3) return { error: 'Type your full name to sign the waiver.' };
  if (q.total > 0 && !biz.stripe_ready) return { error: `${biz.name} is not taking online payments yet. Please contact them to order.` };
  const db = env.DB, now = nowTs();
  let c = await db.prepare('SELECT id FROM customers WHERE business_id = ? AND email = ?').bind(biz.id, input.email).first();
  if (!c) { c = { id: id('cus') }; await db.prepare('INSERT INTO customers (id, business_id, name, email, phone) VALUES (?, ?, ?, ?, ?)').bind(c.id, biz.id, input.name, input.email, input.phone || null).run(); }
  else await db.prepare('UPDATE customers SET name = ?, phone = COALESCE(?, phone) WHERE id = ?').bind(input.name, input.phone || null, c.id).run();
  const answers = { fields: service.o.fields.filter((f) => q.answers[f.id] !== '' && q.answers[f.id] !== false && q.answers[f.id] != null).map((f) => ({ label: f.label, value: f.type === 'check' ? 'Yes' : `${q.answers[f.id]}${f.unit ? ` ${f.unit}` : ''}` })),
    ...(service.o.waiver ? { waiver: { name: str(input.waiver, 120), at: now, text: service.o.waiver } } : {}) };
  const orderId = id('or');
  let num = number();
  for (let i = 0; i < 3 && await db.prepare('SELECT 1 FROM orders WHERE number = ?').bind(num).first(); i++) num = number();
  await db.prepare(`INSERT INTO orders (id, business_id, service_id, customer_id, member_id, member_visits, number, qty, answers, lines, price_cents, status, token, updated_at, created_at)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'held', ?, ?, ?)`).bind(orderId, biz.id, service.id, c.id, q.memberId, q.memberVisits || 0, num, q.qty, JSON.stringify(answers), JSON.stringify(q.lines), q.total, id('ot'), now, now).run();
  if (q.total === 0) { await confirmOrder(env, biz, orderId, base); return { redirect: `${base}/b/${biz.slug}/order?o=${orderId}` }; }
  try {
    const s = await stripe.checkout(env, biz.stripe_account, { amount: q.total, currency: biz.currency, name: `${service.name}${q.qty > 1 ? `, ${q.qty}` : ''} (order ${num})`, email: input.email, saveCard: false, fee: fee(q.total, bps(env)), bookingId: orderId,
      success: `${base}/b/${biz.slug}/order?o=${orderId}`, cancel: `${base}/b/${biz.slug}`, expiresAt: now + 31 * 60, tax: !!biz.stripe_tax });
    await db.prepare('UPDATE orders SET checkout_session = ? WHERE id = ?').bind(s.id, orderId).run();
    return { redirect: s.url };
  } catch (e) {
    console.log(`[stripe] order: ${e.message}`);
    await db.prepare('DELETE FROM orders WHERE id = ?').bind(orderId).run();
    return { error: 'Payment could not be started. Nothing was charged; please try again.' };
  }
}

const orderRow = (env, where, value) => env.DB.prepare(`SELECT o.*, s.name AS service_name, s.opts AS service_opts, c.name AS client_name, c.email AS client_email, z.slug, z.name AS biz_name, z.tz, z.currency, z.stripe_account, z.refund_rule
    FROM orders o JOIN services s ON s.id = o.service_id JOIN customers c ON c.id = o.customer_id JOIN businesses z ON z.id = o.business_id WHERE o.${where} = ?`).bind(value).first();
export const loadOrder = (env, orderId) => orderRow(env, 'id', orderId);
export const orderByToken = (env, token) => orderRow(env, 'token', String(token || ''));
export const orderByShare = (env, token) => orderRow(env, 'share_token', String(token || ''));
export const orderFiles = async (env, orderId) => (await env.DB.prepare('SELECT * FROM order_files WHERE order_id = ? ORDER BY created_at').bind(orderId).all()).results;

/** Back from Checkout (or a free order): mark it ordered, tell the client what to do next and the business what came in. */
export async function confirmOrder(env, biz, orderId, base) {
  const o = await loadOrder(env, orderId);
  if (!o || o.business_id !== biz.id || o.status !== 'held') return o;
  if (o.price_cents > 0 && !o.checkout_session) return o; // never reached Checkout: nothing was paid
  let pi = null, tax = 0;
  if (o.checkout_session) {
    const s = await stripe.getCheckout(env, biz.stripe_account, o.checkout_session);
    if (s.payment_status !== 'paid') return o;
    pi = s.payment_intent?.id || null; tax = s.total_details?.amount_tax || 0;
  }
  const r = await env.DB.prepare("UPDATE orders SET status = 'ordered', payment_intent = ?, tax_cents = ?, updated_at = ? WHERE id = ? AND status = 'held'").bind(pi, tax, nowTs(), orderId).run();
  if (!r.meta.changes) return loadOrder(env, orderId);
  const opts = json(o.service_opts, {}), page = `${base}/o/${o.token}`;
  const lines = extras({ ...o, member_visits: 0, member_id: null });
  await send(env, { via: biz, to: o.client_email, subject: `Order ${o.number}: ${o.service_name}, ${biz.name}`, text: `${o.client_name},\n\nThanks for your order: ${o.service_name}${o.qty > 1 ? `, ${o.qty}` : ''}. Order number ${o.number}.\nPaid: ${money(o.price_cents + tax, o.currency)}${tax ? ` (${money(tax, o.currency)} tax)` : ''}${lines.length ? `\n${lines.join('\n')}` : ''}\n\n${opts.orderNote ? `What to do next:\n${opts.orderNote}\n\n` : ''}Labels to print, status and results: ${page}\n\nWe email you as it moves along.\n\n${biz.name}` });
  const owner = await env.DB.prepare("SELECT email FROM staff WHERE business_id = ? AND role = 'owner' AND active = 1 LIMIT 1").bind(biz.id).first();
  if (owner) await send(env, { via: biz, to: owner.email, replyTo: o.client_email, subject: `New order ${o.number}: ${o.service_name}, ${o.client_name}`, text: `${o.client_name} <${o.client_email}> ordered ${o.service_name}${o.qty > 1 ? `, ${o.qty}` : ''}.\n${lines.join('\n')}\n\nOrders: ${base}/app/orders` });
  return loadOrder(env, orderId);
}

/** Staff move an order along. Each step that matters to the client sends them an email. */
export async function advance(env, biz, orderId, to, base) {
  const o = await loadOrder(env, orderId);
  if (!o || o.business_id !== biz.id) return { error: 'That order is gone.' };
  const from = STEPS.indexOf(o.status), want = STEPS.indexOf(to);
  if (from < 0 || want < 0 || want === from) return { error: `It's ${STEP_TEXT[o.status].toLowerCase()} already.` };
  if (to === 'ready' && !(await orderFiles(env, orderId)).length) return { error: 'Add the result files first, then mark the results ready.' };
  const r = await env.DB.prepare('UPDATE orders SET status = ?, updated_at = ? WHERE id = ? AND status = ?').bind(to, nowTs(), orderId, o.status).run();
  if (!r.meta.changes) return { error: 'Someone else just changed it. Refresh and try again.' };
  const page = `${base}/o/${o.token}`, say = {
    received: [`We have your sample${o.qty > 1 ? 's' : ''}`, `We received your sample${o.qty > 1 ? 's' : ''} for order ${o.number} (${o.service_name}). We'll email you when work starts and when results are ready.`],
    in_progress: [`Work has started`, `Work has started on order ${o.number} (${o.service_name}).`],
    ready: [`Your results are ready`, `Results for order ${o.number} (${o.service_name}) are ready.`]
  }[to];
  if (say) await send(env, { via: biz, to: o.client_email, subject: `${say[0]}: order ${o.number}`, text: `${o.client_name},\n\n${say[1]}\n\n${to === 'ready' ? 'Download them' : 'Status'}: ${page}\n\n${biz.name}` });
  return { ok: true, status: to };
}

/** Cancel before the sample arrives: the business's refund rule applies (refund, credit, or kept). */
export async function cancelOrder(env, biz, orderId, by) {
  const o = await loadOrder(env, orderId);
  if (!o || o.business_id !== biz.id) return { error: 'That order is gone.' };
  if (o.status !== 'ordered' && !(by === 'staff' && ['received', 'in_progress'].includes(o.status))) return { error: o.status === 'cancelled' ? 'It\'s already cancelled.' : 'Work has started on this order, so it can\'t be cancelled online. Contact us.' };
  // Cancelled before work starts, an included visit goes back to the membership.
  const r = await env.DB.prepare("UPDATE orders SET status = 'cancelled', member_visits = 0, updated_at = ? WHERE id = ? AND status = ?").bind(nowTs(), orderId, o.status).run();
  if (!r.meta.changes) return { error: 'Someone else just changed it. Refresh and try again.' };
  const paid = o.price_cents + o.tax_cents, rule = by === 'staff' ? 'refund' : o.refund_rule;
  let said = '';
  if (paid && o.payment_intent && rule === 'refund') {
    try { await stripe.refund(env, o.stripe_account, o.payment_intent, paid, `refund-${orderId}`); said = `${money(paid, o.currency)} is on its way back to your card.`; }
    catch (e) { console.log(`[stripe] order refund: ${e.message}`); said = `The refund didn't go through automatically; ${biz.name} will sort it out.`; }
  } else if (paid && rule === 'credit') { await env.DB.prepare('UPDATE customers SET credit_cents = credit_cents + ? WHERE id = ?').bind(o.price_cents, o.customer_id).run(); said = `${money(o.price_cents, o.currency)} is saved as credit.`; }
  else if (paid) said = 'The payment was non-refundable.';
  await send(env, { via: biz, to: o.client_email, subject: `Order ${o.number} cancelled: ${biz.name}`, text: `${o.client_name},\n\nOrder ${o.number} (${o.service_name}) is cancelled${by === 'staff' ? ` by ${biz.name}` : ''}. ${said}\n\n${biz.name}` });
  return { ok: true, said };
}

/** A result file from staff: kept in R2, listed on the order. */
export async function addFile(env, biz, orderId, file) {
  const o = await loadOrder(env, orderId);
  if (!o || o.business_id !== biz.id) return { error: 'That order is gone.' };
  if (!['received', 'in_progress', 'ready'].includes(o.status)) return { error: 'Mark the sample received before adding results.' };
  if (!file || typeof file === 'string' || !file.size) return { error: 'Choose a file.' };
  const type = file.type || '';
  if (!FILE_TYPES[type]) return { error: 'Results can be PDF, PNG, JPEG, CSV, text or Excel files.' };
  if (file.size > MAX_FILE) return { error: 'That file is over 25 MB.' };
  if (!env.FILES) return { error: 'File storage isn\'t set up yet. Run deploy.ps1 again to create it.' };
  const fid = id('of'), key = `${biz.id}/${orderId}/${fid}`;
  await env.FILES.put(key, file, { httpMetadata: { contentType: type } }); // the File itself: R2 needs a known length
  const name = str(file.name, 120).replace(/[\\/:*?"<>|\r\n]+/g, '-') || `results.${FILE_TYPES[type]}`;
  await env.DB.prepare('INSERT INTO order_files (id, order_id, name, type, size, key, created_at) VALUES (?, ?, ?, ?, ?, ?, ?)').bind(fid, orderId, name, type, file.size, key, nowTs()).run();
  return { ok: true, name };
}

export async function removeFile(env, biz, orderId, fileId) {
  const f = await env.DB.prepare('SELECT f.* FROM order_files f JOIN orders o ON o.id = f.order_id WHERE f.id = ? AND o.id = ? AND o.business_id = ?').bind(fileId, orderId, biz.id).first();
  if (!f) return { error: 'That file is gone.' };
  if (env.FILES) await env.FILES.delete(f.key);
  await env.DB.prepare('DELETE FROM order_files WHERE id = ?').bind(fileId).run();
  return { ok: true };
}

/** Stream a result file, always as a download, never rendered on our domain. */
export async function fileResponse(env, orderId, fileId) {
  const f = await env.DB.prepare('SELECT * FROM order_files WHERE id = ? AND order_id = ?').bind(String(fileId || ''), orderId).first();
  const obj = f && env.FILES ? await env.FILES.get(f.key) : null;
  if (!obj) return new Response('Not found', { status: 404 });
  // Header values are Latin-1 at most: an ASCII name for old clients, the real one (any script) in filename*.
  const ascii = f.name.replace(/[^\x20-\x7e]|["\\]/g, '_'), star = ascii === f.name ? '' : `; filename*=UTF-8''${encodeURIComponent(f.name)}`;
  return new Response(obj.body, { headers: { 'content-type': f.type, 'content-length': String(f.size), 'content-disposition': `attachment; filename="${ascii}"${star}`, 'cache-control': 'private, no-store', 'x-content-type-options': 'nosniff' } });
}

/** The client turns a public results link on or off, when the business allows it for that service. */
export async function setShare(env, o, on) {
  if (!json(o.service_opts, {}).shareResults) return { error: 'Sharing results isn\'t offered for this one.' };
  if (on && o.status !== 'ready' && o.status !== 'closed') return { error: 'Results can be shared once they\'re ready.' };
  const token = on ? id('rs') : null;
  await env.DB.prepare('UPDATE orders SET share_token = ? WHERE id = ?').bind(token, o.id).run();
  return { ok: true, token };
}

/** A QR code as an SVG string: the order's staff link, scanned to open it and mark the sample received. */
export function qrSvg(text) {
  const qr = qrcode(0, 'M');
  qr.addData(text);
  qr.make();
  return qr.createSvgTag({ cellSize: 3, margin: 0, scalable: true });
}

/** Label sheet: one label per sample, each with the order number, the sample's place in the order and a QR code. */
export function labelsHtml(o, base) {
  const svg = qrSvg(`${base}/app/order/${o.id}`);
  return Array.from({ length: Math.max(1, o.qty) }, (_, i) => `<div class="label"><div class="qr">${svg}</div><div><strong>${esc(o.number)}</strong><span>${esc(o.service_name)}</span><span>Sample ${i + 1} of ${Math.max(1, o.qty)}</span><span>${esc(o.client_name)}</span><span>${esc(o.biz_name)}</span><span>${esc(fmtWhen(o.created_at, o.tz))}</span></div></div>`).join('');
}

/** Every 5 minutes: orders paid but never returned from Checkout are confirmed; ones abandoned at Checkout are dropped. */
export async function orderTick(env, base) {
  const now = nowTs();
  // Held orders with no Checkout session (a free one whose confirmation failed, or one cut off before Checkout) are swept the same way.
  const held = await env.DB.prepare("SELECT o.id, o.business_id, o.created_at FROM orders o WHERE o.status = 'held' AND o.created_at < ? ORDER BY o.created_at LIMIT 25").bind(now - 5 * 60).all();
  const bizCache = {};
  for (const h of held.results) {
    try {
      const biz = bizCache[h.business_id] ||= await loadBusiness(env.DB, 'id', h.business_id);
      const o = await confirmOrder(env, biz, h.id, base);
      if (o?.status === 'held' && h.created_at < now - 40 * 60) await env.DB.prepare("DELETE FROM orders WHERE id = ? AND status = 'held'").bind(h.id).run(); // Checkout expired at 31 minutes
    } catch (e) { console.log(`[order] tick ${h.id}: ${e.message}`); }
  }
}
