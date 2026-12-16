// Orders: services bought with no calendar (a lab test, a print, a cake). Paid in full at Checkout, then moved along by
// staff: ordered, received, in progress, results ready, closed. Result files live in R2 and reach the client through
// their private order page, or a public link they choose to turn on when the business allows it.
import { id, nowTs, money, esc } from './util.js';
import { fmtWhen, fmtDay } from './time.js';
import { fee } from './core.js';
import * as stripe from './stripe.js';
import { send } from './mail.js';
import { quote, extras, loadBusiness, codeFor, CODE } from './bookings.js';
export { codeFor, CODE };
import qrcode from './vendor/qrcode.js';
import { answerText } from './opts.js';

export const STEPS = ['ordered', 'received', 'in_progress', 'ready', 'closed'];
export const STEP_TEXT = { held: 'Waiting for payment', ordered: 'Ordered', received: 'Received', in_progress: 'In progress', ready: 'Results ready', closed: 'Closed', cancelled: 'Cancelled' };
// A form (a verification, an application) has no sample: it's submitted, reviewed, and closed.
export const isForm = (opts) => !!opts?.form;
const FORM_TEXT = { ...STEP_TEXT, ordered: 'Submitted', in_progress: 'In review', ready: 'Reviewed' };
// Digital (a course, a download): paid, then delivered by email or another system. No labels, nothing moves along.
export const isDigital = (opts) => !!opts?.digital && !opts?.form;
const DIGITAL_TEXT = { ...STEP_TEXT, ordered: 'Paid', closed: 'Closed' };
export const flow = (opts) => isDigital(opts) ? { steps: ['ordered', 'closed'], text: DIGITAL_TEXT, next: { ordered: ['closed', 'Close'] } }
  : isForm(opts)
  ? { steps: ['ordered', 'in_progress', 'ready', 'closed'], text: FORM_TEXT, next: { ordered: ['in_progress', 'Start the review'], in_progress: ['ready', 'Reviewed: tell them'], ready: ['closed', 'Close'] } }
  : { steps: STEPS, text: STEP_TEXT, next: { ordered: ['received', 'Mark the sample received'], received: ['in_progress', 'Start work'], in_progress: ['ready', 'Results ready: tell the client'], ready: ['closed', 'Close the order'] } };
const ALPHA = 'ABCDEFGHJKMNPQRSTUVWXYZ23456789';
const number = () => Array.from(crypto.getRandomValues(new Uint8Array(6)), (b) => ALPHA[b % ALPHA.length]).join('');
const bps = (env) => Number(env.FEE_BPS || 100);
const str = (v, max = 300) => String(v ?? '').trim().slice(0, max);
const json = (s, d) => { try { return s ? JSON.parse(s) : d; } catch { return d; } };
// Result files: documents and images people expect from a lab or a studio. Anything else is refused at upload.
export const FILE_TYPES = { 'application/pdf': 'pdf', 'image/png': 'png', 'image/jpeg': 'jpg', 'text/csv': 'csv', 'text/plain': 'txt', 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet': 'xlsx' };
export const MAX_FILE = 25 * 1024 * 1024;

// ponytail: a use is taken when the order is placed; an abandoned card checkout keeps it. Give uses back on Checkout expiry if that matters.
const takeCode = async (env, codeId) => !!(await env.DB.prepare('UPDATE codes SET uses = uses + 1 WHERE id = ? AND active = 1 AND (max_uses IS NULL OR uses < max_uses)').bind(codeId).run()).meta.changes;
const giveCode = (env, codeId) => codeId ? env.DB.prepare('UPDATE codes SET uses = MAX(0, uses - 1) WHERE id = ?').bind(codeId).run() : null;

/** Place an order: price it like a booking (member prices and included visits too), then Checkout, or confirm a free one. */
export async function placeOrder(env, biz, input, base) {
  const service = biz.services.find((s) => s.id === input.service && s.o.unit === 'order');
  if (!service) return { error: 'That isn\'t something to order here.' };
  const q = await quote(env, biz, service, input);
  if (q.error || q.incomplete) return { error: q.error || q.incomplete, quote: !!q.quote };
  if (q.quote) return { error: 'This one needs a quote first. Use Ask for a quote and we reply by email.', quote: true };
  if (q.member?.mismatch) return { error: 'That member code belongs to another email. Use the email your membership is under.' };
  if (q.member?.invalid) return { error: "That member code isn't current. Check your welcome email, or order without it." };
  if (q.discount?.why) return { error: q.discount.why };
  if (service.o.waiver && str(input.waiver).length < 3) return { error: 'Type your full name to sign the waiver.' };
  if (q.total > 0 && !biz.stripe_ready) return { error: `${biz.name} is not taking online payments yet. Please contact them to order.` };
  // Pay by invoice: members whose plan allows it, with no invoice past due.
  const byInvoice = input.pay === 'invoice' && q.total > 0;
  if (byInvoice && !q.member?.invoiceDays) return { error: `${service.name} can't be paid by invoice${q.member && !q.member.invalid ? ' on your membership' : ''}. Pay by card instead.` };
  // ponytail: Stripe Tax needs the client's address on the invoice; until that's asked for, taxed businesses take cards only
  if (byInvoice && biz.stripe_tax) return { error: `${biz.name} takes cards for orders. Pay by card instead.` };
  const db = env.DB, now = nowTs();
  let c = await db.prepare('SELECT id, stripe_customer FROM customers WHERE business_id = ? AND email = ?').bind(biz.id, input.email).first();
  if (byInvoice && c) {
    const late = await db.prepare("SELECT number FROM orders WHERE customer_id = ? AND invoice_id IS NOT NULL AND invoice_paid IS NULL AND invoice_due < ? AND status != 'cancelled' LIMIT 1").bind(c.id, now).first();
    if (late) return { error: `The invoice for order ${late.number} is past due, so this one needs a card. Pay that invoice from its email, or pay by card now.` };
  }
  if (!c) { c = { id: id('cus') }; await db.prepare("INSERT INTO customers (id, business_id, name, email, phone, created_at, seen_at, source) VALUES (?, ?, ?, ?, ?, ?6, ?6, 'order')").bind(c.id, biz.id, input.name, input.email, input.phone || null, nowTs()).run(); }
  else await db.prepare('UPDATE customers SET name = ?, phone = COALESCE(?, phone) WHERE id = ?').bind(input.name, input.phone || null, c.id).run();
  const answers = { fields: service.o.fields.map((f) => ({ label: f.label, value: answerText(f, q.answers[f.id]) })).filter((x) => x.value),
    ...(service.o.waiver ? { waiver: { name: str(input.waiver, 120), at: now, text: service.o.waiver } } : {}) };
  const codeId = q.discount?.id || null;
  if (codeId && !(await takeCode(env, codeId))) return { error: 'That code has just been used up.' };
  const orderId = id('or');
  let num = number();
  for (let i = 0; i < 3 && await db.prepare('SELECT 1 FROM orders WHERE number = ?').bind(num).first(); i++) num = number();
  await db.prepare(`INSERT INTO orders (id, business_id, service_id, customer_id, member_id, member_visits, number, qty, answers, lines, price_cents, status, token, updated_at, created_at)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'held', ?, ?, ?)`).bind(orderId, biz.id, service.id, c.id, q.memberId, q.memberVisits || 0, num, q.qty, JSON.stringify(answers), JSON.stringify(q.lines), q.total, id('ot'), now, now).run();
  if (byInvoice) {
    try {
      const inv = await stripe.invoice(env, biz.stripe_account, { customer: c.stripe_customer, email: input.email, name: input.name, currency: biz.currency, lines: q.lines, total: q.total, days: q.member.invoiceDays,
        fee: fee(q.total, bps(env)), orderId, look: stripe.invoiceLook(biz), description: `${service.name}${q.qty > 1 ? `, ${q.qty}` : ''} (order ${num})` });
      await db.prepare('UPDATE orders SET invoice_id = ?, invoice_url = ?, invoice_due = ?, invoice_checked = ? WHERE id = ?').bind(inv.id, inv.url, inv.due, now, orderId).run();
      if (!c.stripe_customer) await db.prepare('UPDATE customers SET stripe_customer = ? WHERE id = ?').bind(inv.customer, c.id).run();
    } catch (e) {
      console.log(`[stripe] invoice: ${e.message}`);
      await db.prepare('DELETE FROM orders WHERE id = ?').bind(orderId).run(); await giveCode(env, codeId);
      return { error: 'The invoice could not be made. Nothing was charged; try again, or pay by card.' };
    }
  }
  if (q.total === 0 || byInvoice) { await confirmOrder(env, biz, orderId, base); return { redirect: `${base}/b/${biz.slug}/order?o=${orderId}` }; }
  try {
    const s = await stripe.checkout(env, biz.stripe_account, { amount: q.total, currency: biz.currency, name: `${service.name}${q.qty > 1 ? `, ${q.qty}` : ''} (order ${num})`, email: input.email, saveCard: false, fee: fee(q.total, bps(env)), bookingId: orderId,
      success: `${base}/b/${biz.slug}/order?o=${orderId}`, cancel: `${base}/b/${biz.slug}`, expiresAt: now + 31 * 60, tax: !!biz.stripe_tax });
    await db.prepare('UPDATE orders SET checkout_session = ? WHERE id = ?').bind(s.id, orderId).run();
    return { redirect: s.url };
  } catch (e) {
    console.log(`[stripe] order: ${e.message}`);
    await db.prepare('DELETE FROM orders WHERE id = ?').bind(orderId).run(); await giveCode(env, codeId);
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
  if (o.price_cents > 0 && !o.checkout_session && !o.invoice_id) return o; // never reached Checkout: nothing was paid
  let pi = null, tax = 0;
  if (o.checkout_session) {
    const s = await stripe.getCheckout(env, biz.stripe_account, o.checkout_session);
    if (s.payment_status !== 'paid') return o;
    pi = s.payment_intent?.id || null; tax = s.total_details?.amount_tax || 0;
  }
  const r = await env.DB.prepare("UPDATE orders SET status = 'ordered', payment_intent = ?, tax_cents = ?, updated_at = ? WHERE id = ? AND status = 'held'").bind(pi, tax, nowTs(), orderId).run();
  if (!r.meta.changes) return loadOrder(env, orderId);
  const opts = json(o.service_opts, {}), page = `${base}/o/${o.token}`, form = isForm(opts), digital = isDigital(opts);
  const lines = extras({ ...o, member_visits: 0, member_id: null });
  const paid = o.invoice_id ? `\nInvoice: ${money(o.price_cents, o.currency)}, due ${fmtDay(o.invoice_due, o.tz)}. Pay it here: ${o.invoice_url}`
    : o.price_cents + tax ? `\nPaid: ${money(o.price_cents + tax, o.currency)}${tax ? ` (${money(tax, o.currency)} tax)` : ''}` : '';
  await send(env, { via: biz, to: o.client_email, subject: `${form ? 'Received' : 'Order'} ${o.number}: ${o.service_name}, ${biz.name}`, text: form
    ? `${o.client_name},\n\nYour ${o.service_name} is in. Reference ${o.number}.${paid}\n\n${opts.orderNote ? `${opts.orderNote}\n\n` : ''}Your answers and status: ${page}\n\nWe email you when it's reviewed.\n\n${biz.name}`
    : digital ? `${o.client_name},\n\nThanks for your order: ${o.service_name}${o.qty > 1 ? `, ${o.qty}` : ''}. Order number ${o.number}.${paid}${lines.length ? `\n${lines.join('\n')}` : ''}\n\n${opts.orderNote ? `${opts.orderNote}\n\n` : ''}Your order and receipt: ${page}\n\n${biz.name}`
    : `${o.client_name},\n\nThanks for your order: ${o.service_name}${o.qty > 1 ? `, ${o.qty}` : ''}. Order number ${o.number}.${paid}${lines.length ? `\n${lines.join('\n')}` : ''}\n\n${opts.orderNote ? `What to do next:\n${opts.orderNote}\n\n` : ''}Labels to print, status and results: ${page}\n\nWe email you as it moves along.\n\n${biz.name}` });
  const owner = await env.DB.prepare("SELECT email FROM staff WHERE business_id = ? AND role = 'owner' AND active = 1 LIMIT 1").bind(biz.id).first();
  if (owner) await send(env, { via: biz, to: owner.email, replyTo: o.client_email, subject: `New ${form ? 'submission' : 'order'} ${o.number}: ${o.service_name}, ${o.client_name}`, text: `${o.client_name} <${o.client_email}> ${form ? 'submitted' : 'ordered'} ${o.service_name}${o.qty > 1 ? `, ${o.qty}` : ''}.${o.invoice_id ? ` By invoice, ${money(o.price_cents, o.currency)} due ${fmtDay(o.invoice_due, o.tz)}.` : ''}\n${lines.join('\n')}\n\nOrders: ${base}/app/orders` });
  return loadOrder(env, orderId);
}

/** Staff move an order along. Each step that matters to the client sends them an email. */
export async function advance(env, biz, orderId, to, base) {
  const o = await loadOrder(env, orderId);
  if (!o || o.business_id !== biz.id) return { error: 'That order is gone.' };
  const f = flow(json(o.service_opts, {})), form = isForm(json(o.service_opts, {}));
  const from = f.steps.indexOf(o.status), want = f.steps.indexOf(to);
  if (from < 0 || want < 0 || want === from) return { error: `It's ${(f.text[o.status] || o.status).toLowerCase()} already.` };
  if (to === 'ready' && !form && !(await orderFiles(env, orderId)).length) return { error: 'Add the result files first, then mark the results ready.' };
  const r = await env.DB.prepare('UPDATE orders SET status = ?, updated_at = ? WHERE id = ? AND status = ?').bind(to, nowTs(), orderId, o.status).run();
  if (!r.meta.changes) return { error: 'Someone else just changed it. Refresh and try again.' };
  const page = `${base}/o/${o.token}`, say = form ? {
    in_progress: ['In review', `We've started reviewing your ${o.service_name} (${o.number}).`],
    ready: ['Reviewed', `Your ${o.service_name} (${o.number}) has been reviewed.${(await orderFiles(env, orderId)).length ? ' The documents are on your page.' : ''}`]
  }[to] : {
    received: [`We have your sample${o.qty > 1 ? 's' : ''}`, `We received your sample${o.qty > 1 ? 's' : ''} for order ${o.number} (${o.service_name}). We'll email you when work starts and when results are ready.`],
    in_progress: [`Work has started`, `Work has started on order ${o.number} (${o.service_name}).`],
    ready: [`Your results are ready`, `Results for order ${o.number} (${o.service_name}) are ready.`]
  }[to];
  if (say) await send(env, { via: biz, to: o.client_email, subject: `${say[0]}: order ${o.number}`, text: `${o.client_name},\n\n${say[1]}\n\n${to === 'ready' && !form ? 'Download them' : 'Status'}: ${page}\n\n${biz.name}` });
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
  let paid = o.price_cents + o.tax_cents, said = '';
  const rule = by === 'staff' ? 'refund' : o.refund_rule;
  if (o.invoice_id && !o.invoice_paid) {
    paid = 0;
    try { await stripe.voidInvoice(env, o.stripe_account, o.invoice_id); said = 'The invoice is cancelled; nothing is owed.'; }
    catch (e) { console.log(`[stripe] void invoice: ${e.message}`); said = `${biz.name} will cancel the invoice.`; }
  }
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

/** Open invoices: asked about once an hour; paid ones are marked, with their payment so a cancel can refund it. */
async function invoiceTick(env) {
  const now = nowTs();
  const open = await env.DB.prepare("SELECT o.id, o.invoice_id, z.stripe_account FROM orders o JOIN businesses z ON z.id = o.business_id WHERE o.invoice_id IS NOT NULL AND o.invoice_paid IS NULL AND o.status != 'cancelled' AND COALESCE(o.invoice_checked, 0) < ? ORDER BY o.invoice_checked LIMIT 25").bind(now - 3600).all();
  for (const r of open.results) {
    try {
      const inv = await stripe.getInvoice(env, r.stripe_account, r.invoice_id);
      const p = stripe.invoicePaymentIntent(inv), pi = typeof p === 'string' ? p : p?.id || null;
      // Paid: updated_at moves to now (not to the paid time, which can be older than a reader's cursor), so the order feed sees it.
      await env.DB.prepare('UPDATE orders SET invoice_checked = ?, invoice_paid = ?, payment_intent = COALESCE(?, payment_intent), updated_at = COALESCE(?, updated_at) WHERE id = ?')
        .bind(now, inv.status === 'paid' ? inv.status_transitions?.paid_at || now : null, inv.status === 'paid' ? pi : null, inv.status === 'paid' ? now : null, r.id).run();
    } catch (e) { console.log(`[order] invoice ${r.id}: ${e.message}`); await env.DB.prepare('UPDATE orders SET invoice_checked = ? WHERE id = ?').bind(now, r.id).run(); }
  }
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
  await invoiceTick(env);
}

// ---- The order feed: another system (AROK Academy's course platform) polls GET /v1/<slug>/orders?since=<cursor> with the
// page's feed key, server to server, and learns when orders for services with a SKU are paid or cancelled. Orrery has no
// webhooks; this is the read side. Orders come oldest change first, by (updated_at, id); every status or payment change
// bumps updated_at, so a changed order comes round again.
export const feedKeyHash = async (key) => [...new Uint8Array(await crypto.subtle.digest('SHA-256', new TextEncoder().encode(key)))].map((b) => b.toString(16).padStart(2, '0')).join('');
export const newFeedKey = () => 'ofk_' + [...crypto.getRandomValues(new Uint8Array(32))].map((b) => b.toString(16).padStart(2, '0')).join('');

// Settling: updated_at is in whole seconds, so a reader in second T could pass a change written later in T (to the same
// order, or to one whose id sorts before the cursor's) and never see it. The feed only returns orders at least SETTLE
// seconds old, so the cursor never enters a second that can still be written. A 30-second poll never notices.
const SETTLE = 2;
export async function orderFeed(env, businessId, since, limit) {
  let t = -1, i = '';
  if (since) {
    const m = /^(\d{1,12})\.([A-Za-z0-9_-]{1,64})$/.exec(since);
    if (!m) return { error: 'since is the "next" value from the last page, like 1764260000.ord_9f2c, or empty for the start.' };
    t = Number(m[1]); i = m[2];
  }
  const rows = (await env.DB.prepare(`SELECT o.id, o.number, json_extract(s.opts, '$.sku') AS sku, o.status, o.invoice_id, o.invoice_paid, c.email, c.name, o.qty, o.updated_at
      FROM orders o JOIN services s ON s.id = o.service_id JOIN customers c ON c.id = o.customer_id
      WHERE o.business_id = ? AND (o.updated_at > ? OR (o.updated_at = ? AND o.id > ?)) AND o.updated_at <= ? AND COALESCE(json_extract(s.opts, '$.sku'), '') != ''
      ORDER BY o.updated_at, o.id LIMIT ?`).bind(businessId, t, t, i, nowTs() - SETTLE, limit).all()).results;
  const orders = rows.map((r) => ({ id: r.id, number: r.number, sku: r.sku, status: r.status, paid: r.status !== 'held' && (!r.invoice_id || r.invoice_paid != null),
    email: r.email, name: r.name, qty: r.qty, updated_at: r.updated_at }));
  const last = orders.at(-1);
  return { orders, next: last ? `${last.updated_at}.${last.id}` : since };
}
