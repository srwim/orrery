// Stripe calls for Orrery: connected accounts (v1, Standard-equivalent controller settings, as Aperture
// Connect uses), Checkout for the due-now piece with the card saved, off-session balances, refunds.
// All money moves as direct charges on the business's account with AROK.AI's application fee.

function form(obj, prefix = '', out = new URLSearchParams()) {
  for (const [k, v] of Object.entries(obj)) {
    if (v === undefined || v === null) continue;
    const key = prefix ? `${prefix}[${k}]` : k;
    if (typeof v === 'object') form(v, key, out); else out.append(key, String(v));
  }
  return out;
}

async function call(env, method, path, params, { account, idem } = {}) {
  const headers = { authorization: `Bearer ${env.STRIPE_SECRET_KEY}` };
  if (account) headers['stripe-account'] = account;
  if (idem) headers['idempotency-key'] = idem;
  let url = `${env.STRIPE_API || 'https://api.stripe.com'}/v1/${path}`, body;
  if (method === 'GET' && params) url += `?${form(params)}`;
  else if (params) { body = form(params); headers['content-type'] = 'application/x-www-form-urlencoded'; }
  const res = await fetch(url, { method, headers, body });
  const data = await res.json();
  if (!res.ok) { const e = new Error(data.error?.message || `Stripe ${res.status}`); e.code = data.error?.code; e.status = res.status; throw e; }
  return data;
}

export const createAccount = (env, { country, email }) => call(env, 'POST', 'accounts', {
  country, email,
  controller: { losses: { payments: 'stripe' }, fees: { payer: 'account' }, stripe_dashboard: { type: 'full' }, requirement_collection: 'stripe' }
});
export const accountLink = (env, account, refresh, ret) => call(env, 'POST', 'account_links', { account, refresh_url: refresh, return_url: ret, type: 'account_onboarding' });
export async function accountReady(env, account) {
  const a = await call(env, 'GET', `accounts/${account}`);
  return !!(a.charges_enabled && a.capabilities?.card_payments === 'active');
}

/** Checkout for the due-now piece. saveCard when a balance will be charged later. */
export const checkout = (env, account, { amount, currency, name, email, saveCard, fee, bookingId, success, cancel, expiresAt, tax }) =>
  call(env, 'POST', 'checkout/sessions', {
    mode: 'payment', customer_creation: 'always', customer_email: email,
    // Stripe Tax, when the business turned it on: Checkout asks for the address and shows the tax before paying.
    ...(tax ? { automatic_tax: { enabled: true }, billing_address_collection: 'required' } : {}),
    line_items: { 0: { quantity: 1, price_data: { currency, unit_amount: amount, product_data: { name } } } },
    payment_intent_data: { application_fee_amount: fee, setup_future_usage: saveCard ? 'off_session' : undefined, metadata: { booking: bookingId } },
    metadata: { booking: bookingId }, success_url: success, cancel_url: cancel, expires_at: expiresAt
  }, { account, idem: `checkout-${bookingId}` });

/**
 * An invoice the client pays on Stripe's page within `days`. Not emailed by Stripe (auto_advance off): Orrery emails the
 * link from the business's own address. Lines are the order's price lines, so the invoice reads like the receipt.
 */
// ---- How a page's invoices look: a template made in the business's Stripe Dashboard, plus a memo, a footer and up to
// four custom fields (Setup, Invoices). Logo and colors come from the account's own Stripe branding.
export const invoiceLook = (biz) => { try { return JSON.parse(biz.invoice_look || '{}') || {}; } catch { return {}; } };
const lookParams = (look) => ({
  ...(look.footer ? { footer: look.footer } : {}),
  ...(look.fields?.length ? { custom_fields: Object.fromEntries(look.fields.map((f, i) => [i, { name: f.name, value: f.value }])) } : {})
});
/** The active templates on the business's account, for Setup's picker. */
export const invoiceTemplates = async (env, account) => (await call(env, 'GET', 'invoice_rendering_templates', { status: 'active', limit: 25 }, { account })).data
  .map((t) => ({ id: t.id, name: t.nickname || t.id }));

export async function invoice(env, account, { customer, email, name, currency, lines, total, days, fee, orderId, description, look = {} }) {
  const cus = customer || (await call(env, 'POST', 'customers', { email, name, metadata: { order: orderId } }, { account, idem: `inv-cus-${orderId}` })).id;
  const inv = await call(env, 'POST', 'invoices', { customer: cus, collection_method: 'send_invoice', days_until_due: days, currency, auto_advance: false,
    application_fee_amount: fee, description: look.memo ? `${description}\n\n${look.memo}` : description, metadata: { booking: orderId }, pending_invoice_items_behavior: 'exclude',
    ...lookParams(look), ...(look.template ? { rendering: { template: look.template } } : {}) }, { account, idem: `inv-${orderId}` });
  const items = lines.reduce((a, l) => a + l.cents, 0) === total ? lines.filter((l) => l.cents) : [{ label: description, cents: total }];
  for (const [i, l] of items.entries()) await call(env, 'POST', 'invoiceitems', { customer: cus, invoice: inv.id, currency, amount: l.cents, description: l.label }, { account, idem: `inv-${orderId}-${i}` });
  const fin = await call(env, 'POST', `invoices/${inv.id}/finalize`, { auto_advance: false }, { account, idem: `inv-fin-${orderId}` });
  return { id: fin.id, url: fin.hosted_invoice_url, due: fin.due_date, customer: cus };
}
export const getInvoice = (env, account, id) => call(env, 'GET', `invoices/${id}`, { expand: { 0: 'payments' } }, { account });
export const voidInvoice = (env, account, id) => call(env, 'POST', `invoices/${id}/void`, {}, { account, idem: `inv-void-${id}` });

/** Close an unpaid Checkout session so a client who backed out can't still pay for a released time. */
export const expireCheckout = (env, account, sessionId) => call(env, 'POST', `checkout/sessions/${sessionId}/expire`, {}, { account });

export const getCheckout = (env, account, sessionId) => call(env, 'GET', `checkout/sessions/${sessionId}`, { expand: { 0: 'payment_intent', 1: 'setup_intent' } }, { account });

/** Charge a saved card while the client is away (balance, no-show). */
export const chargeSaved = (env, account, { customer, paymentMethod, amount, currency, fee, description, idem }) =>
  call(env, 'POST', 'payment_intents', {
    amount, currency, customer, payment_method: paymentMethod, off_session: true, confirm: true,
    application_fee_amount: fee, description
  }, { account, idem });

export const refund = (env, account, paymentIntent, amount, idem) =>
  call(env, 'POST', 'refunds', { payment_intent: paymentIntent, amount, refund_application_fee: true }, { account, idem });

/** Remove a client's saved card and contact details from the business's Stripe account. Payment records stay with Stripe. */
export const deleteCustomer = (env, account, customer) => call(env, 'DELETE', `customers/${customer}`, null, { account });

/** Save a card with nothing to pay now (a stay or rental with a damage hold but no deposit). */
export const setupCheckout = (env, account, { currency, email, bookingId, success, cancel, expiresAt }) =>
  call(env, 'POST', 'checkout/sessions', {
    mode: 'setup', currency, customer_creation: 'always', customer_email: email, payment_method_types: { 0: 'card' },
    metadata: { booking: bookingId }, success_url: success, cancel_url: cancel, expires_at: expiresAt
  }, { account, idem: `setup-${bookingId}` });

/** Damage hold: authorise the saved card without charging it. Cards hold an authorisation for about 7 days. */
export const authorize = (env, account, { customer, paymentMethod, amount, currency, description, idem }) =>
  call(env, 'POST', 'payment_intents', {
    amount, currency, customer, payment_method: paymentMethod, off_session: true, confirm: true, capture_method: 'manual', description
  }, { account, idem });
/** Take some or all of a hold (damage); the rest is released. AROK.AI's fee applies to what's taken. */
export const capture = (env, account, pi, amount, fee) => call(env, 'POST', `payment_intents/${pi}/capture`, { amount_to_capture: amount, application_fee_amount: fee }, { account, idem: `capture-${pi}` });
export const releaseHold = (env, account, pi) => call(env, 'POST', `payment_intents/${pi}/cancel`, {}, { account, idem: `release-${pi}` });

// ---- Memberships: subscriptions on the business's account, AROK.AI's fee as a percent of each invoice ----
/** Checkout for a monthly or yearly membership. The plan's price travels inline, so nothing is set up in Stripe first. */
export const subscribe = (env, account, { amount, currency, interval, name, email, feePct, memberId, success, cancel }) =>
  call(env, 'POST', 'checkout/sessions', {
    mode: 'subscription', customer_email: email,
    line_items: { 0: { quantity: 1, price_data: { currency, unit_amount: amount, recurring: { interval }, product_data: { name } } } },
    subscription_data: { application_fee_percent: feePct, metadata: { member: memberId } },
    metadata: { member: memberId }, success_url: success, cancel_url: cancel
  }, { account, idem: `subscribe-${memberId}` });

/**
 * A membership billed by invoice: a subscription with send_invoice on the business's account. The first invoice is finalized
 * here so its link can go in Orrery's email; renewals are invoiced by Stripe under the business's own Stripe email settings.
 */
export async function subscribeByInvoice(env, account, { amount, currency, interval, name, email, customerName, days, feePct, memberId, look = {} }) {
  // The look goes on the customer, so renewal invoices Stripe makes later carry it too.
  const cus = await call(env, 'POST', 'customers', { email, name: customerName, metadata: { member: memberId },
    invoice_settings: { ...lookParams(look), ...(look.template ? { rendering_options: { template: look.template } } : {}) } }, { account, idem: `subinv-cus-${memberId}` });
  // ponytail: a product per membership; one per plan (saved on the plan) if the Stripe product list gets cluttered
  const product = await call(env, 'POST', 'products', { name }, { account, idem: `subinv-prod-${memberId}` });
  const sub = await call(env, 'POST', 'subscriptions', { customer: cus.id, collection_method: 'send_invoice', days_until_due: days,
    items: { 0: { price_data: { currency, unit_amount: amount, recurring: { interval }, product: product.id } } },
    application_fee_percent: feePct, metadata: { member: memberId }, description: look.memo || undefined, expand: { 0: 'latest_invoice' } }, { account, idem: `subinv-${memberId}` });
  let inv = typeof sub.latest_invoice === 'string' ? await getInvoice(env, account, sub.latest_invoice) : sub.latest_invoice;
  if (inv.status === 'draft') inv = await call(env, 'POST', `invoices/${inv.id}/finalize`, {}, { account, idem: `subinv-fin-${memberId}` });
  return { sub: sub.id, customer: cus.id, invoice: inv.id, url: inv.hosted_invoice_url, due: inv.due_date };
}
export const getSubscribeCheckout = (env, account, sessionId) => call(env, 'GET', `checkout/sessions/${sessionId}`, { expand: { 0: 'subscription' } }, { account });
export const getSubscription = (env, account, id) => call(env, 'GET', `subscriptions/${id}`, null, { account });
/** Stop renewing (the member keeps what they paid for until the period ends), or end now. */
export const cancelSubscription = (env, account, id, now = false) => now
  ? call(env, 'DELETE', `subscriptions/${id}`, null, { account })
  : call(env, 'POST', `subscriptions/${id}`, { cancel_at_period_end: true }, { account });

/** Stripe's own page where a member updates their card, sees invoices or cancels. Made once per business account. */
export async function billingPortal(env, account, customer, returnUrl) {
  const list = await call(env, 'GET', 'billing_portal/configurations', { is_default: true, limit: 1 }, { account });
  const config = list.data?.[0]?.id || (await call(env, 'POST', 'billing_portal/configurations', {
    business_profile: { headline: 'Your membership' },
    features: { payment_method_update: { enabled: true }, invoice_history: { enabled: true }, customer_update: { enabled: true, allowed_updates: { 0: 'email' } },
      subscription_cancel: { enabled: true, mode: 'at_period_end' } }
  }, { account })).id;
  return call(env, 'POST', 'billing_portal/sessions', { customer, return_url: returnUrl, configuration: config }, { account });
}
/** A subscription's state in our words, across Stripe API versions (the period end moved onto the item in 2025). */
export function subState(sub) {
  const end = sub.current_period_end ?? sub.items?.data?.[0]?.current_period_end ?? null;
  const status = ['active', 'trialing'].includes(sub.status) ? 'active' : sub.status === 'past_due' ? 'past_due' : sub.status === 'incomplete' ? 'pending' : 'cancelled';
  return { status, renewsAt: status === 'cancelled' || sub.cancel_at_period_end ? null : end, endsAt: status === 'cancelled' ? (sub.ended_at || sub.canceled_at || Math.floor(Date.now() / 1000)) : sub.cancel_at_period_end ? (sub.cancel_at || end) : null };
}

/** The payment behind a paid invoice, across Stripe API versions (it moved into invoice payments in 2025). */
export const invoicePaymentIntent = (inv) => inv.payments?.data?.find((x) => x.status === 'paid')?.payment?.payment_intent || inv.payment_intent || null;
