// Sponsorships: a publisher (a newsletter on Orrery, such as NEXUS) sells placements by the issue.
//
// Sponsors sign in with an emailed link or a passkey, pick a placement (and a section, for a section sponsor) and
// dates, write their copy within the placement's limits, and pay: Stripe Checkout as a direct charge on the
// publisher's own account with AROK.AI's fee, or a Stripe invoice for larger campaigns. Nothing runs until the
// publisher approves the copy; a rejected campaign is refunded in full. The publisher's newsletter reads each day's
// approved campaigns from /v1/<slug>/sponsors.
//
// Pages: /s/<slug> (landing and sign-in), /s/<slug>/portal (campaigns, the editor, passkeys).
// Owner page: /app/sponsors. Rates: src/sponsor-rates.js.
import { isOn } from './modules.js';
import { RATES } from './sponsor-rates.js';
import { slotOf, datesBetween, checkCampaign, tidy } from './sponsor-core.js';
export { quote, checkCampaign } from './sponsor-core.js';
import { html, json, redirect, esc, money, validEmail, sign, verify, limited, id, nowTs, b64u } from './util.js';
import { shell } from './pages.js';
import { send } from './mail.js';
import { local, addDays, fmtDay } from './time.js';
import { fee } from './core.js';
import * as stripe from './stripe.js';
import { challenge, verifyRegistration, verifyAssertion, unb64u } from './passkey.js';

const COOKIE = 'orrery_sp';
const enc = new TextEncoder();
const HOLD_MINUTES = 30; // a card campaign's dates are held this long while the sponsor is at Checkout

// ---- Signing, sessions and single-use tokens ----

async function hmacHex(secret, text) {
  const k = await crypto.subtle.importKey('raw', enc.encode(secret), { name: 'HMAC', hash: 'SHA-256' }, false, ['sign']);
  return [...new Uint8Array(await crypto.subtle.sign('HMAC', k, enc.encode(text)))].map((b) => b.toString(16).padStart(2, '0')).join('');
}
/** The key a publisher's newsletter uses to read its approved campaigns. Derived, so there's nothing to store. */
export const feedKey = async (env, biz) => (await hmacHex(env.SIGNING_KEY, `sponsor-feed:${biz.id}`)).slice(0, 40);

/** Spend a one-time value (a passkey challenge, a sign-in link). False if it was already spent. */
async function spend(env, nonce, exp) {
  try { await env.DB.prepare('INSERT INTO nonces (nonce, exp) VALUES (?, ?)').bind(nonce, exp).run(); return true; }
  catch { return false; } // primary key clash: used before
}

const cookie = (slug, value, maxAge) => `${COOKIE}=${value}; Path=/s/${slug}; HttpOnly; Secure; SameSite=Lax; Max-Age=${maxAge}`;
async function startSession(env, biz, sponsorId, to) {
  const s = await sign(env.SIGNING_KEY, { sp: sponsorId, biz: biz.id }, 30 * 86400);
  return redirect(to, { 'set-cookie': cookie(biz.slug, s, 30 * 86400) });
}
async function sessionOf(req, env, biz) {
  const c = (req.headers.get('cookie') || '').split(/;\s*/).find((x) => x.startsWith(`${COOKIE}=`));
  const p = c && await verify(env.SIGNING_KEY, c.slice(COOKIE.length + 1));
  if (!p || p.biz !== biz.id) return null;
  return env.DB.prepare('SELECT * FROM sponsors WHERE id = ? AND business_id = ?').bind(p.sp, biz.id).first();
}

// ---- Campaigns ----

/** Dates already sold for a slot, between two dates. Public: it says nothing about who bought them. */
export async function takenDates(env, biz, slot, from, to) {
  const r = await env.DB.prepare('SELECT date FROM campaign_days WHERE business_id = ? AND slot = ? AND date BETWEEN ? AND ? ORDER BY date').bind(biz.id, slot, from, to).all();
  return r.results.map((x) => x.date);
}

async function release(env, campaignId, status) {
  await env.DB.batch([
    env.DB.prepare('DELETE FROM campaign_days WHERE campaign_id = ?').bind(campaignId),
    env.DB.prepare('UPDATE campaigns SET status = ?, updated_at = ? WHERE id = ?').bind(status, nowTs(), campaignId)
  ]);
}

const ownerEmail = async (env, biz) => (await env.DB.prepare("SELECT email FROM staff WHERE business_id = ? AND role = 'owner' AND active = 1 LIMIT 1").bind(biz.id).first())?.email;
const placeText = (c) => `${RATES.types[c.type]?.name || c.type}${c.category ? `, ${RATES.categories[c.category]?.name || c.category}` : ''}`;
const runText = (c) => `${c.days} issue${c.days === 1 ? '' : 's'}, ${c.start_date} to ${c.end_date}`;

/**
 * Book a campaign: hold its days, then send the sponsor to Checkout (card) or email a Stripe invoice.
 * Returns { go } (where to send the browser) or { errors, c }.
 */
export async function createCampaign(env, biz, sponsor, input, base) {
  const today = local(nowTs(), biz.tz).date;
  const { c, errors } = checkCampaign(input, today);
  if (errors.length) return { errors, c };
  if (!biz.stripe_account || !biz.stripe_ready) return { errors: [`${biz.name} can't take payments yet. Try again soon.`], c };
  const company = tidy(input.company).slice(0, 80);
  const cid = id('cmp'), now = nowTs(), slot = slotOf(c.type, c.category), dates = datesBetween(c.start, c.end);
  try {
    await env.DB.batch([
      env.DB.prepare(`INSERT INTO campaigns (id, business_id, sponsor_id, type, category, start_date, end_date, days, title, body, link_text, line, url,
        unit_cents, subtotal_cents, discount_pct, price_cents, pay, status, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'held', ?, ?)`)
        .bind(cid, biz.id, sponsor.id, c.type, c.category, c.start, c.end, c.days, c.title, c.body, c.linkText, c.line, c.url,
          c.q.unitCents, c.q.subtotalCents, c.q.discountPct, c.q.priceCents, c.pay, now, now),
      ...dates.map((d) => env.DB.prepare('INSERT INTO campaign_days (business_id, slot, date, campaign_id) VALUES (?, ?, ?, ?)').bind(biz.id, slot, d, cid)),
      ...(company && company !== sponsor.company ? [env.DB.prepare('UPDATE sponsors SET company = ? WHERE id = ?').bind(company, sponsor.id)] : [])
    ]);
  } catch {
    const taken = await takenDates(env, biz, slot, c.start, c.end);
    return { errors: [`Some of those dates are already sold for ${placeText({ type: c.type, category: c.category })}: ${taken.join(', ')}. Pick other dates.`], c };
  }
  const name = `${biz.name} sponsorship: ${placeText({ type: c.type, category: c.category })}, ${c.days} issue${c.days === 1 ? '' : 's'}`;
  const appFee = fee(c.q.priceCents, Number(env.FEE_BPS || 100));
  try {
    if (c.pay === 'card') {
      const cs = await stripe.checkout(env, biz.stripe_account, {
        amount: c.q.priceCents, currency: biz.currency, name, email: sponsor.email, fee: appFee, bookingId: cid,
        success: `${base}/s/${biz.slug}/paid?c=${cid}`, cancel: `${base}/s/${biz.slug}/portal?released=${cid}`, expiresAt: now + (HOLD_MINUTES + 1) * 60
      });
      await env.DB.prepare('UPDATE campaigns SET checkout_session = ? WHERE id = ?').bind(cs.id, cid).run();
      return { go: cs.url };
    }
    // The same invoice as orders (stripe.invoice): made on the publisher's account with the fee; Orrery emails the link.
    const inv = await stripe.invoice(env, biz.stripe_account, { customer: sponsor.stripe_customer, email: sponsor.email, name: company || sponsor.company || sponsor.email, currency: biz.currency,
      lines: [{ label: name, cents: c.q.priceCents }], total: c.q.priceCents, days: RATES.invoiceDueDays, fee: appFee, orderId: cid, description: name, look: stripe.invoiceLook(biz) });
    if (!sponsor.stripe_customer) await env.DB.prepare('UPDATE sponsors SET stripe_customer = ? WHERE id = ?').bind(inv.customer, sponsor.id).run();
    await env.DB.prepare("UPDATE campaigns SET status = 'invoiced', invoice_id = ?, invoice_url = ?, due_at = ?, invoice_checked = ? WHERE id = ?").bind(inv.id, inv.url, inv.due, now, cid).run();
    await send(env, { via: biz, to: sponsor.email, subject: `${biz.name}: your sponsorship invoice`, text: `Your invoice for ${name} is ${money(c.q.priceCents, biz.currency)}, due ${fmtDay(inv.due, biz.tz)}.\nPay it here: ${inv.url}\n\nYour dates are held until then. If it isn't paid by the due date, or by the first issue, the invoice is cancelled and the dates are released.\n\nYour campaigns: ${base}/s/${biz.slug}/portal` });
    return { go: `/s/${biz.slug}/portal?flash=${encodeURIComponent(`Invoice sent to ${sponsor.email}. Your dates are held until it's due in ${RATES.invoiceDueDays} days.`)}` };
  } catch (e) {
    console.log(`[sponsor] stripe ${cid}: ${e.message}`);
    await release(env, cid, 'cancelled');
    return { errors: [`Payment couldn't be started: ${e.message}. Nothing was charged.`], c };
  }
}

/** Paid now: tell the publisher there is copy to review and send the sponsor a receipt line. */
async function markPaid(env, biz, cmp, paymentIntent, base) {
  const r = await env.DB.prepare("UPDATE campaigns SET status = 'paid', payment_intent = ?, paid_at = ?, updated_at = ? WHERE id = ? AND status IN ('held', 'invoiced')")
    .bind(paymentIntent, nowTs(), nowTs(), cmp.id).run();
  if (!r.meta.changes) return;
  const sp = await env.DB.prepare('SELECT email, company FROM sponsors WHERE id = ?').bind(cmp.sponsor_id).first();
  await env.DB.prepare("INSERT INTO reviews (id, business_id, booking_id, kind, message, created_at) VALUES (?, ?, ?, 'sponsor', ?, ?)")
    .bind(id('rv'), biz.id, cmp.id, `Sponsor copy to review: ${sp.company || sp.email}, ${placeText(cmp)}, ${runText(cmp)}.`, nowTs()).run();
  const owner = await ownerEmail(env, biz);
  if (owner) await send(env, { via: biz, to: owner, subject: `New sponsor campaign to review: ${sp.company || sp.email}`, text: `${sp.company || sp.email} paid ${money(cmp.price_cents, biz.currency)} for ${placeText(cmp)}, ${runText(cmp)}.\n\nReview the copy and approve or reject it (rejecting refunds them in full):\n${base}/app/sponsors` });
  await send(env, { via: biz, to: sp.email, subject: `${biz.name}: payment received`, text: `Thanks. We received ${money(cmp.price_cents, biz.currency)} for ${placeText(cmp)}, ${runText(cmp)}.\n\n${biz.name} reviews every campaign before it runs; you'll hear back by email. If it isn't approved you're refunded in full.\n\nYour campaigns: ${base}/s/${biz.slug}/portal` });
}

/** Back from Checkout, or the 5-minute job: confirm a card campaign Stripe says is paid. */
export async function confirmCampaign(env, biz, cid, base) {
  const cmp = await env.DB.prepare('SELECT * FROM campaigns WHERE id = ? AND business_id = ?').bind(cid, biz.id).first();
  if (!cmp || cmp.status !== 'held' || !cmp.checkout_session) return cmp;
  const cs = await stripe.getCheckout(env, biz.stripe_account, cmp.checkout_session);
  if (cs.payment_status === 'paid') await markPaid(env, biz, cmp, cs.payment_intent?.id || cs.payment_intent || null, base);
  return env.DB.prepare('SELECT * FROM campaigns WHERE id = ?').bind(cid).first();
}

/** The sponsor backed out of Checkout: let the dates go now rather than in 30 minutes. */
export async function abandon(env, biz, sponsor, cid) {
  const cmp = await env.DB.prepare("SELECT * FROM campaigns WHERE id = ? AND sponsor_id = ? AND status = 'held'").bind(cid, sponsor.id).first();
  if (!cmp) return;
  const cs = await stripe.getCheckout(env, biz.stripe_account, cmp.checkout_session).catch(() => null);
  if (cs?.payment_status === 'paid') return; // paid after all; the job or the return page confirms it
  if (cmp.checkout_session) await stripe.expireCheckout(env, biz.stripe_account, cmp.checkout_session).catch(() => null);
  await release(env, cmp.id, 'cancelled');
}

/** The publisher's decision. Only paid campaigns are reviewed; a rejection refunds in full and frees the dates. */
export async function review(env, biz, cid, approve, note, base) {
  const cmp = await env.DB.prepare("SELECT c.*, s.email FROM campaigns c JOIN sponsors s ON s.id = c.sponsor_id WHERE c.id = ? AND c.business_id = ? AND c.status = 'paid'").bind(cid, biz.id).first();
  if (!cmp) return { error: 'That campaign is not waiting for review.' };
  const why = tidy(note).slice(0, 500);
  if (approve) {
    await env.DB.prepare("UPDATE campaigns SET status = 'approved', reviewed_at = ?, updated_at = ? WHERE id = ? AND status = 'paid'").bind(nowTs(), nowTs(), cid).run();
    await send(env, { via: biz, to: cmp.email, subject: `${biz.name}: your sponsorship is approved`, text: `Your campaign is approved and will run as written: ${placeText(cmp)}, ${runText(cmp)}.\n\nYour campaigns: ${base}/s/${biz.slug}/portal` });
  } else {
    if (cmp.payment_intent) await stripe.refund(env, biz.stripe_account, cmp.payment_intent, cmp.price_cents, `sponsor-reject-${cid}`);
    await release(env, cid, 'rejected');
    await env.DB.prepare('UPDATE campaigns SET note = ?, reviewed_at = ? WHERE id = ?').bind(why || null, nowTs(), cid).run();
    await send(env, { via: biz, to: cmp.email, subject: `${biz.name}: your sponsorship wasn't approved`, text: `We couldn't run your campaign (${placeText(cmp)}, ${runText(cmp)}).${why ? `\n\nWhy: ${why}` : ''}\n\nYou've been refunded ${money(cmp.price_cents, biz.currency)} in full; it takes 5 to 10 days to show. The dates are free again if you'd like to book with new copy:\n${base}/s/${biz.slug}/portal` });
  }
  await env.DB.prepare("UPDATE reviews SET resolved_at = ? WHERE business_id = ? AND kind = 'sponsor' AND booking_id = ? AND resolved_at IS NULL").bind(nowTs(), biz.id, cid).run(); // booking_id carries the campaign
  return { ok: true };
}

/** Every 5 minutes: settle abandoned Checkouts and invoices, and forget spent nonces. */
export async function sponsorTick(env, base) {
  const db = env.DB, now = nowTs(), bizCache = new Map();
  const bizOf = async (bid) => { if (!bizCache.has(bid)) bizCache.set(bid, await db.prepare('SELECT * FROM businesses WHERE id = ?').bind(bid).first()); return bizCache.get(bid); };
  const held = await db.prepare("SELECT * FROM campaigns WHERE status = 'held' AND created_at < ?").bind(now - HOLD_MINUTES * 60).all();
  for (const c of held.results) {
    try {
      const biz = await bizOf(c.business_id), after = await confirmCampaign(env, biz, c.id, base);
      if (after?.status === 'held') {
        if (c.checkout_session) await stripe.expireCheckout(env, biz.stripe_account, c.checkout_session).catch(() => null);
        await release(env, c.id, 'expired');
      }
    } catch (e) { console.log(`[sponsor] held ${c.id}: ${e.message}`); }
  }
  // Invoices: asked about once an hour, like orders' (invoice_checked).
  const invoiced = await db.prepare("SELECT * FROM campaigns WHERE status = 'invoiced' AND COALESCE(invoice_checked, 0) < ? ORDER BY invoice_checked LIMIT 25").bind(now - 3600).all();
  for (const c of invoiced.results) {
    await db.prepare('UPDATE campaigns SET invoice_checked = ? WHERE id = ?').bind(now, c.id).run();
    try {
      const biz = await bizOf(c.business_id), inv = await stripe.getInvoice(env, biz.stripe_account, c.invoice_id);
      if (inv.status === 'paid') await markPaid(env, biz, c, stripe.invoicePaymentIntent(inv), base);
      else if (['void', 'uncollectible'].includes(inv.status)) await release(env, c.id, 'expired');
      else if (now > c.due_at || c.start_date <= local(now, biz.tz).date) { // overdue, or the first issue arrived unpaid
        // Only let the dates go once the invoice is really void: if it was paid a moment ago the void fails,
        // and the next run sees it paid.
        try { await stripe.voidInvoice(env, biz.stripe_account, c.invoice_id); }
        catch (e) { console.log(`[sponsor] void ${c.id}: ${e.message}`); continue; }
        await release(env, c.id, 'expired');
      }
    } catch (e) { console.log(`[sponsor] invoice ${c.id}: ${e.message}`); }
  }
  await db.prepare('DELETE FROM nonces WHERE exp < ?').bind(now).run();
}

/** The day's approved campaigns, in the shape a newsletter renders: { date, primary, footer, sections: { ai: … } }. */
export async function feed(env, biz, date) {
  const r = await env.DB.prepare("SELECT c.* FROM campaign_days d JOIN campaigns c ON c.id = d.campaign_id WHERE d.business_id = ? AND d.date = ? AND c.status = 'approved'").bind(biz.id, date).all();
  const out = { date, primary: null, footer: null, sections: {} };
  for (const c of r.results) {
    const ad = { id: c.id, title: c.title, body: c.body, linkText: c.link_text, line: c.line, url: c.url };
    if (c.type === 'section') out.sections[c.category] = ad; else out[c.type] = ad;
  }
  return out;
}

// ---- Pages ----

const STATUS = { held: ['Waiting for payment', 'chip-warn'], invoiced: ['Invoice sent', 'chip-warn'], paid: ['Paid, in review', 'chip-brass'], approved: ['Approved', 'chip-good'], rejected: ['Not approved, refunded', 'chip-critical'], cancelled: ['Cancelled', ''], expired: ['Expired, not paid', ''] };
const chip = (s) => `<span class="chip ${STATUS[s]?.[1] || ''}">${STATUS[s]?.[0] || esc(s)}</span>`;
const price = (cents) => money(cents, RATES.currency);
const MARK = '<svg width="18" height="18" viewBox="0 0 64 64" aria-hidden="true"><ellipse cx="32" cy="32" rx="28" ry="11" fill="none" stroke="currentColor" stroke-width="3" transform="rotate(-24 32 32)"/><circle cx="32" cy="32" r="12" fill="var(--sun)"/></svg>';
const powered = '<footer class="sp-foot small muted"><a href="https://arok.ai/orrery/" class="sp-powered">' + MARK + ' Powered by Orrery</a></footer>';

function frame(biz, title, body, { flash = '', signedIn = false, index = false } = {}) {
  return shell({
    title: `${title}: ${biz.name}`, theme: biz.theme, accent: biz.accent, heading: biz.heading,
    description: `Sponsor ${biz.name}: placements, prices and dates.`,
    head: index ? '' : '<meta name="robots" content="noindex">',
    body: `<main class="wrap sp">
<header class="sp-head"><a class="sp-brand" href="/s/${esc(biz.slug)}">${esc(biz.name)} <span class="muted">Sponsorships</span></a>${signedIn ? `<nav class="actions"><a class="btn btn-quiet btn-sm" href="/s/${esc(biz.slug)}/portal">Your campaigns</a><form method="post" action="/s/${esc(biz.slug)}/signout"><button class="btn btn-quiet btn-sm" type="submit">Sign out</button></form></nav>` : ''}</header>
${flash ? `<p class="notice" role="status">${esc(flash)}</p>` : ''}${body}${powered}</main>`
  });
}

function rateCards() {
  const tiers = RATES.discounts.slice().reverse().map(([n, pct]) => `<li><strong>${pct}% off</strong> at ${n}+ issues</li>`).join('');
  const types = Object.entries(RATES.types).map(([k, t]) => `<article class="panel sp-rate"><h3>${esc(t.name)}</h3><p class="sp-price">${t.byCategory ? 'from ' : ''}${price(t.cents)} <span class="small muted">per issue</span></p>
<p class="small">${esc(t.where)}</p><ul class="small muted sp-limits">${Object.entries(t.fields).map(([f, n]) => `<li>${esc(RATES.labels[f])}: up to ${n} characters</li>`).join('')}<li>No images: text only</li></ul></article>`).join('');
  const sec = RATES.types.section.cents;
  const cats = Object.values(RATES.categories).map((c) => `<li><span>${esc(c.name)}</span><span>${price(c.cents || sec)}</span></li>`).join('');
  return `<section class="sp-rates" aria-label="Placements">${types}</section>
<section class="sp-two"><div class="panel"><h3>Sections you can present</h3><ul class="sp-cats small">${cats}</ul></div>
<div class="panel"><h3>Longer runs cost less</h3><ul class="sp-tiers">${tiers}</ul><p class="small muted">The discount applies to the whole campaign. Campaigns of ${price(RATES.invoiceMinCents)} or more can pay by invoice.</p>
<h3>How it works</h3><ol class="small sp-steps"><li>Sign in with your email, or a passkey.</li><li>Pick a placement and dates, and write your copy.</li><li>Pay by card${RATES.invoiceMinCents ? ', or by invoice for larger campaigns' : ''}.</li><li>We review the copy before it runs; if it isn't approved, you're refunded in full.</li></ol></div></section>`;
}

const PASSKEY_JS = `<script>
var B=location.pathname.replace(/\\/(portal|signin|auth).*$/,'').replace(/\\/$/,'');
function b64u(b){return btoa(String.fromCharCode.apply(null,new Uint8Array(b))).replace(/\\+/g,'-').replace(/\\//g,'_').replace(/=+$/,'')}
function unb(s){return Uint8Array.from(atob(s.replace(/-/g,'+').replace(/_/g,'/')),function(c){return c.charCodeAt(0)})}
function say(el,t){if(el){el.textContent=t;el.hidden=!t}}
async function passkeyIn(out){
  if(!window.PublicKeyCredential){say(out,'This browser does not support passkeys. Use the emailed link.');return}
  try{
    var o=await (await fetch(B+'/passkey/start',{method:'POST'})).json();
    var c=await navigator.credentials.get({publicKey:{challenge:unb(o.challenge),rpId:o.rpId,userVerification:'required',timeout:60000}});
    var r=await fetch(B+'/passkey/finish',{method:'POST',headers:{'content-type':'application/json'},body:JSON.stringify({token:o.token,id:b64u(c.rawId),clientDataJSON:b64u(c.response.clientDataJSON),authenticatorData:b64u(c.response.authenticatorData),signature:b64u(c.response.signature),userHandle:c.response.userHandle?b64u(c.response.userHandle):''})});
    var d=await r.json(); if(r.ok){location.href=d.go}else say(out,d.error||'That passkey did not work.');
  }catch(e){say(out,e.name==='NotAllowedError'?'Passkey sign-in was cancelled.':'That passkey did not work. Use the emailed link instead.')}
}
async function passkeyAdd(out){
  if(!window.PublicKeyCredential){say(out,'This browser does not support passkeys.');return}
  try{
    var o=await (await fetch(B+'/passkey/new',{method:'POST'})).json();
    var c=await navigator.credentials.create({publicKey:{challenge:unb(o.challenge),rp:{id:o.rpId,name:o.rpName},user:{id:unb(o.user.id),name:o.user.name,displayName:o.user.name},
      pubKeyCredParams:[{type:'public-key',alg:-7},{type:'public-key',alg:-8},{type:'public-key',alg:-257}],
      authenticatorSelection:{residentKey:'required',userVerification:'required'},attestation:'none',timeout:60000,
      excludeCredentials:o.exclude.map(function(i){return{type:'public-key',id:unb(i)}})}});
    var pk=c.response.getPublicKey&&c.response.getPublicKey();
    if(!pk){say(out,'This browser cannot save passkeys here yet. Keep using the emailed link.');return}
    var r=await fetch(B+'/passkey/save',{method:'POST',headers:{'content-type':'application/json'},body:JSON.stringify({token:o.token,id:b64u(c.rawId),clientDataJSON:b64u(c.response.clientDataJSON),authenticatorData:b64u(c.response.getAuthenticatorData()),publicKey:b64u(pk),alg:c.response.getPublicKeyAlgorithm(),label:navigator.platform||''})});
    var d=await r.json(); if(r.ok)location.href=d.go; else say(out,d.error||'The passkey was not saved.');
  }catch(e){say(out,e.name==='InvalidStateError'?'This device already has a passkey for your account.':e.name==='NotAllowedError'?'Cancelled.':'The passkey was not saved.')}
}
document.querySelectorAll('[data-passkey]').forEach(function(b){var out=document.getElementById(b.dataset.out);b.hidden=false;b.addEventListener('click',function(){b.dataset.passkey==='in'?passkeyIn(out):passkeyAdd(out)})});
</script>`;

function signInPanel(biz, msg = '') {
  return `<section class="panel sp-signin" id="start"><h2>Start a campaign</h2>
${msg ? `<p class="notice" role="status">${esc(msg)}</p>` : ''}
<form method="post" action="/s/${esc(biz.slug)}/signin" class="sp-form"><label class="field" for="email">Work email<input id="email" name="email" type="email" required autocomplete="email webauthn"></label>
<button class="btn btn-primary" type="submit">Email me a sign-in link</button></form>
<p class="small muted">No password. New sponsors get an account when they open the link.</p>
<button class="btn btn-quiet" type="button" data-passkey="in" data-out="pk-msg" hidden>Sign in with a passkey</button><p id="pk-msg" class="error small" role="alert" hidden></p></section>`;
}

export function landingPage(biz, msg = '') {
  const pitch = biz.sponsor_pitch ? `<p class="lede">${esc(biz.sponsor_pitch)}</p>` : '';
  return frame(biz, 'Sponsor', `<section class="sp-hero"><p class="kicker">Sponsor ${esc(biz.name)}</p><h1 class="display">Put your name in front of readers, every morning.</h1>${pitch}
<p class="small muted">Prices are per issue. Pick your dates; you see the total, discount included, before you pay.</p></section>
<div class="sp-grid"><div>${rateCards()}</div>${signInPanel(biz, msg)}</div>${PASSKEY_JS}`, { index: !msg });
}

function authPage(biz, token) {
  return frame(biz, 'Sign in', `<section class="panel sp-narrow"><h1>Sign in</h1><p>Continue to your sponsor account.</p>
<form method="post" action="/s/${esc(biz.slug)}/auth"><input type="hidden" name="t" value="${esc(token)}"><button class="btn btn-primary" type="submit">Continue</button></form></section>`);
}

function campaignRow(c, biz) {
  const copy = c.type === 'section' ? `<strong>${esc(c.title)}</strong>: ${esc(c.line)}` : `<strong>${esc(c.title)}</strong>${c.body ? `<br>${esc(c.body)}` : ''}${c.link_text ? `<br>${esc(c.link_text)} →` : ''}`;
  const act = c.status === 'invoiced' && c.invoice_url ? `<a class="btn btn-quiet btn-sm" href="${esc(c.invoice_url)}">Pay the invoice</a>` : '';
  return `<li class="panel sp-cmp"><div class="row-between"><span><strong>${esc(placeText(c))}</strong> <span class="small muted">${esc(runText(c))}</span></span>${chip(c.status)}</div>
<p class="small sp-copy">${copy}</p><p class="small muted">${price(c.price_cents)}${c.discount_pct ? ` (${c.discount_pct}% off ${price(c.subtotal_cents)})` : ''} · ${c.pay === 'invoice' ? 'invoice' : 'card'}${c.note ? ` · ${esc(c.note)}` : ''}</p>${act}</li>`;
}

function editor(biz, sponsor, c = {}, errors = []) {
  const today = local(nowTs(), biz.tz).date, first = addDays(today, RATES.leadDays), last = addDays(today, RATES.windowDays);
  const v = (k) => esc(c[k] ?? '');
  const opt = (val, label, cur) => `<option value="${esc(val)}"${val === cur ? ' selected' : ''}>${esc(label)}</option>`;
  const picks = Object.entries(RATES.types).map(([k, t]) => `<label class="sp-pick"><input type="radio" name="type" value="${k}"${k === (c.type || 'primary') ? ' checked' : ''}>
<span><strong>${esc(t.name)}</strong><span class="small muted">${esc(t.where)}</span></span><span class="sp-pick-price">${t.byCategory ? 'from ' : ''}${price(t.cents)}<span class="small muted"> an issue</span></span></label>`).join('');
  const cats = Object.entries(RATES.categories).map(([k, x]) => opt(k, `${x.name}: ${price(x.cents || RATES.types.section.cents)} per issue`, c.category || '')).join('');
  const field = (f, max, area) => `<label class="field" data-field="${f}" for="f-${f}"><span class="sp-label">${esc(RATES.labels[f])}<span class="small muted" data-count="${f}">0/${max}</span></span>
${area ? `<textarea id="f-${f}" name="${f}" rows="3" maxlength="${max}">${v(f)}</textarea>` : `<input id="f-${f}" name="${f}" type="text" maxlength="${max}" value="${v(f)}">`}</label>`;
  return `<section class="panel" id="new"><h2>New campaign</h2>
${errors.length ? `<div class="notice" role="alert"><ul>${errors.map((e) => `<li>${esc(e)}</li>`).join('')}</ul></div>` : ''}
<form method="post" action="/s/${esc(biz.slug)}/campaigns" class="sp-form" id="cmp">
<fieldset class="sp-picks"><legend class="kicker">Placement</legend>${picks}</fieldset>
<label class="field" data-cat for="f-category">Section<select id="f-category" name="category"><option value="">Choose a section</option>${cats}</select></label>
<div class="form-grid"><label class="field" for="f-start">First issue<input id="f-start" name="start" type="date" min="${first}" max="${last}" value="${v('start') || first}" required></label>
<label class="field" for="f-end">Last issue<input id="f-end" name="end" type="date" min="${first}" max="${last}" value="${v('end') || addDays(first, 6)}" required></label></div>
<p class="small" id="avail" role="status"></p>
<label class="field" for="f-company">Company<input id="f-company" name="company" type="text" maxlength="80" value="${esc(c.company ?? sponsor.company)}"></label>
${field('title', 40)}${field('body', 180, true)}${field('line', 90)}${field('linkText', 40)}
<label class="field" for="f-url">Link<input id="f-url" name="url" type="url" required placeholder="https://" value="${v('url')}"></label>
<p class="small muted">Use a clean address; tracking tags are added for you.</p>
<div class="sp-preview" aria-label="Preview"><span class="sp-preview-k">Sponsored</span><div id="pv"></div></div>
<section class="sp-plan" aria-live="polite"><h2>What you pay, and when</h2><div id="quote"></div></section>
<fieldset class="field" id="payset"><legend>Pay by</legend><label class="consent"><input type="radio" class="check" name="pay" value="card"${c.pay !== 'invoice' ? ' checked' : ''}> Card, now</label>
<label class="consent" id="inv"><input type="radio" class="check" name="pay" value="invoice"${c.pay === 'invoice' ? ' checked' : ''}> Invoice, due in ${RATES.invoiceDueDays} days</label></fieldset>
<button class="btn btn-primary" type="submit" id="go">Continue to payment</button>
<p class="small muted">Your dates are held while you pay. ${esc(biz.name)} reviews the copy before it runs; if it isn't approved, you're refunded in full.</p></form></section>
<script>(function(){
var R=${JSON.stringify(RATES).replace(/</g, '\\u003c')},f=document.getElementById('cmp'),$=function(n){return f.elements[n]};
var B=location.pathname.replace(/\\/portal.*$/,'');
function money(c){return new Intl.NumberFormat('en-US',{style:'currency',currency:R.currency.toUpperCase()}).format(c/100)}
function days(){var a=$('start').value,b=$('end').value;if(!a||!b||b<a)return 0;return Math.round((Date.parse(b)-Date.parse(a))/864e5)+1}
function esc(s){return String(s).replace(/[&<>"]/g,function(c){return{'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;'}[c]})}
var timer;
function draw(){
  var t=R.types[$('type').value],cat=$('category').value;
  document.querySelector('[data-cat]').hidden=!t.byCategory;
  ['title','body','line','linkText'].forEach(function(k){var w=document.querySelector('[data-field="'+k+'"]'),max=t.fields[k];w.hidden=!max;if(!max)return;
    var el=$(k);el.maxLength=max;var n=Array.from(el.value).length,cnt=document.querySelector('[data-count="'+k+'"]');cnt.textContent=n+'/'+max;cnt.style.color=n>max?'var(--danger,#c33)':''});
  var pv=t.byCategory?'<strong>'+esc((R.categories[cat]||{name:'Section'}).name)+'</strong>, presented by '+esc($('title').value||'You')+': '+esc($('line').value)
    :'<strong>'+esc($('title').value||'Your name')+'</strong>'+(t.fields.body&&$('body').value?'<br>'+esc($('body').value):'')+'<br><a>'+esc($('linkText').value||'Link text')+' →</a>';
  document.getElementById('pv').innerHTML=pv;
  var n=days(),unit=(t.byCategory&&R.categories[cat]&&R.categories[cat].cents)||t.cents,sub=unit*n,pct=0;
  for(var i=0;i<R.discounts.length;i++)if(n>=R.discounts[i][0]){pct=R.discounts[i][1];break}
  var total=sub-Math.round(sub*pct/100),q=document.getElementById('quote');
  var inv=total>=R.invoiceMinCents;document.getElementById('payset').hidden=!inv;if(!inv)$('pay')[0].checked=true;
  var byInv=inv&&$('pay').value==='invoice',next=R.discounts.slice().reverse().find(function(d){return n<d[0]});
  function fmt(d){return new Date(d+'T12:00:00').toLocaleDateString('en-US',{weekday:'short',month:'short',day:'numeric'})}
  function row(k,when,what,amt,note){return '<li class="'+k+'"><span class="node"></span><span><span class="when">'+when+'</span><span class="what">'+what+'</span>'+(note?'<span class="small muted">'+note+'</span>':'')+'</span><span class="amt">'+(amt||'')+'</span></li>'}
  q.innerHTML=!n?'<p class="small muted">Pick a first and last issue.</p>'
    :'<div class="sp-lines"><span>'+n+' issue'+(n===1?'':'s')+' × '+money(unit)+'</span><span>'+money(sub)+'</span>'
      +(pct?'<span>'+pct+'% off for '+n+' issues</span><span>−'+money(sub-total)+'</span>':'')+'</div>'
      +'<ol class="tl">'
      +row('now','Today',byInv?'Invoice emailed, due in '+R.invoiceDueDays+' days':'Paid by card',money(total),byInv?'Your dates are held until it is due.':'Your dates are held while you pay.')
      +row('cut','Before '+fmt($('start').value),'We review your copy','','If it is not approved, you are refunded in full.')
      +row('later',fmt($('start').value)+(n>1?' to '+fmt($('end').value):''),'Your campaign runs',n+' issue'+(n===1?'':'s'))
      +'</ol><div class="sp-due"><span>'+(byInv?'Invoice total':'Due today')+'</span><span class="sp-due-amt">'+money(total)+'</span></div>'
      +(next?'<p class="small muted">'+(next[0]-n)+' more issue'+(next[0]-n===1?'':'s')+' and the whole campaign is '+next[1]+'% off.</p>':'');
  clearTimeout(timer);timer=setTimeout(avail,250);
}
async function avail(){
  var t=$('type').value,slot=R.types[t].byCategory?'section:'+$('category').value:t,out=document.getElementById('avail');
  if(!days()||(R.types[t].byCategory&&!$('category').value)){out.textContent='';return}
  try{var d=await (await fetch(B+'/taken?slot='+encodeURIComponent(slot)+'&from='+$('start').value+'&to='+$('end').value)).json();
    out.textContent=d.taken.length?'Already sold: '+d.taken.join(', ')+'. Pick other dates.':'Those dates are open.';
    out.className='small '+(d.taken.length?'error':'muted');document.getElementById('go').disabled=!!d.taken.length;}catch(e){out.textContent=''}
}
f.addEventListener('input',draw);f.addEventListener('change',draw);draw();
})()</script>`;
}

async function portalPage(env, biz, sponsor, { flash = '', c, errors } = {}) {
  const [cmps, keys] = await env.DB.batch([
    env.DB.prepare('SELECT * FROM campaigns WHERE sponsor_id = ? AND status NOT IN (\'cancelled\') ORDER BY start_date DESC LIMIT 50').bind(sponsor.id),
    env.DB.prepare('SELECT id, label, created_at, used_at FROM passkeys WHERE sponsor_id = ? ORDER BY created_at').bind(sponsor.id)
  ]);
  const list = cmps.results.length ? `<ul class="sp-list">${cmps.results.map((x) => campaignRow(x, biz)).join('')}</ul>` : '<p class="muted">No campaigns yet. Start one below.</p>';
  const pk = keys.results.map((k) => `<li class="row-between"><span>${esc(k.label || 'Passkey')} <span class="small muted">added ${new Date(k.created_at * 1000).toISOString().slice(0, 10)}${k.used_at ? `, last used ${new Date(k.used_at * 1000).toISOString().slice(0, 10)}` : ''}</span></span>
<form method="post" action="/s/${esc(biz.slug)}/passkey/remove"><input type="hidden" name="id" value="${esc(k.id)}"><button class="btn btn-quiet btn-sm" type="submit">Remove</button></form></li>`).join('');
  return frame(biz, 'Your campaigns', `<h1 class="display sp-h1">Your campaigns</h1><p class="small muted">Signed in as ${esc(sponsor.email)}</p>${list}
<div class="sp-grid"><div>${editor(biz, sponsor, c, errors)}</div><aside class="panel"><h2>Passkeys</h2><p class="small">Sign in with your fingerprint, face or device PIN instead of an emailed link.</p>
${pk ? `<ul class="rows small">${pk}</ul>` : ''}<button class="btn btn-quiet" type="button" data-passkey="add" data-out="pk-msg" hidden>Add a passkey</button><p id="pk-msg" class="error small" role="alert" hidden></p>
<h2>Rates</h2><p class="small"><a href="/s/${esc(biz.slug)}">Placements, sections and discounts</a></p></aside></div>${PASSKEY_JS}`, { flash, signedIn: true });
}

// ---- Routes: /s/<slug>/… ----

export async function handleSponsor(req, env, url, base, slug, sub) {
  const biz = await env.DB.prepare('SELECT * FROM businesses WHERE slug = ? AND sponsorships = 1').bind(slug).first();
  if (!biz || !isOn(biz, 'sponsorships')) return html('No sponsor page here.', 404);
  const method = req.method, origin = new URL(base).origin, rpId = new URL(base).hostname;
  if (method === 'POST' && req.headers.get('origin') !== origin) return html('Cross-site request refused.', 403);

  if (sub === '/taken') { // public availability for the editor
    const slot = String(url.searchParams.get('slot') || ''), from = String(url.searchParams.get('from') || ''), to = String(url.searchParams.get('to') || '');
    if (!/^(primary|footer|section:[a-z]+)$/.test(slot) || !/^\d{4}-\d{2}-\d{2}$/.test(from) || !/^\d{4}-\d{2}-\d{2}$/.test(to)) return json({ error: 'bad request' }, 400);
    return json({ taken: await takenDates(env, biz, slot, from, to) });
  }
  if (!sub) {
    if (await sessionOf(req, env, biz)) return redirect(`/s/${biz.slug}/portal`);
    return html(landingPage(biz));
  }
  if (sub === '/signin' && method === 'POST') {
    if (await limited(env.MAIL_LIMIT, req, 'sponsor')) return html(landingPage(biz, 'Too many requests from here. Wait a minute and try again.'), 429);
    let email = '';
    try { email = String((await req.formData()).get('email') || '').trim().toLowerCase(); } catch { email = ''; }
    if (!validEmail(email)) return html(landingPage(biz, 'Enter a valid email address.'), 400);
    const t = await sign(env.SIGNING_KEY, { spl: email, biz: biz.id, iat: Date.now() }, 20 * 60);
    await send(env, { via: biz, to: email, subject: `Your ${biz.name} sponsor sign-in link`, text: `Sign in to sponsor ${biz.name} (the link works once, for 20 minutes):\n${base}/s/${biz.slug}/auth?t=${encodeURIComponent(t)}\n\nIf you didn't ask for this, ignore it.` });
    return html(landingPage(biz, `A sign-in link is on its way to ${email}. It works once, for 20 minutes.`));
  }
  if (sub === '/auth') {
    // A GET only shows a button: mail scanners open every link, and a GET that signed in would spend it.
    if (method !== 'POST') return html(authPage(biz, url.searchParams.get('t') || ''));
    let token = '';
    try { token = String((await req.formData()).get('t') || ''); } catch { token = ''; }
    const t = await verify(env.SIGNING_KEY, token);
    if (!t?.spl || t.biz !== biz.id || !await spend(env, `link:${token.split('.')[1]}`, t.exp)) return html(landingPage(biz, 'That link has expired or was already used. Ask for a new one.'), 400);
    let sp = await env.DB.prepare('SELECT * FROM sponsors WHERE business_id = ? AND email = ?').bind(biz.id, t.spl).first();
    if (sp && (sp.login_at || 0) > t.iat) return html(landingPage(biz, 'A newer sign-in link replaced that one. Use the latest email.'), 400);
    if (!sp) {
      sp = { id: id('sp') };
      await env.DB.prepare('INSERT INTO sponsors (id, business_id, email, login_at, created_at) VALUES (?, ?, ?, ?, ?)').bind(sp.id, biz.id, t.spl, Date.now(), nowTs()).run();
    } else await env.DB.prepare('UPDATE sponsors SET login_at = ? WHERE id = ?').bind(Date.now(), sp.id).run();
    return startSession(env, biz, sp.id, `/s/${biz.slug}/portal`);
  }
  if (sub === '/passkey/start' && method === 'POST') { // sign-in: a challenge for any of this site's passkeys
    const ch = challenge();
    return json({ challenge: ch, rpId, token: await sign(env.SIGNING_KEY, { pkin: ch, biz: biz.id }, 300) });
  }
  if (sub === '/passkey/finish' && method === 'POST') {
    if (await limited(env.HOLD_LIMIT, req, 'passkey')) return json({ error: 'Too many tries. Wait a minute.' }, 429);
    let b = {};
    try { b = await req.json(); } catch { b = {}; }
    const t = await verify(env.SIGNING_KEY, b.token);
    const fail = (why) => { console.log(`[sponsor] passkey sign-in refused: ${why}`); return json({ error: 'That passkey did not work. Use the emailed link instead.' }, 400); };
    if (!t?.pkin || t.biz !== biz.id) return fail('expired challenge');
    const stored = await env.DB.prepare('SELECT k.*, s.business_id FROM passkeys k JOIN sponsors s ON s.id = k.sponsor_id WHERE k.id = ?').bind(String(b.id || '')).first();
    if (!stored || stored.business_id !== biz.id) return fail('unknown passkey');
    if (b.userHandle && b.userHandle !== b64u(enc.encode(stored.sponsor_id))) return fail('user handle mismatch');
    try {
      const count = await verifyAssertion({ clientDataJSON: unb64u(b.clientDataJSON), authenticatorData: unb64u(b.authenticatorData), signature: unb64u(b.signature), stored, challenge: t.pkin, origin, rpId });
      if (!await spend(env, `pk:${t.pkin}`, t.exp)) return fail('challenge reused');
      await env.DB.prepare('UPDATE passkeys SET sign_count = ?, used_at = ? WHERE id = ?').bind(count, nowTs(), stored.id).run();
    } catch (e) { return fail(e.message); }
    const s = await sign(env.SIGNING_KEY, { sp: stored.sponsor_id, biz: biz.id }, 30 * 86400);
    return new Response(JSON.stringify({ go: `/s/${biz.slug}/portal` }), { headers: { 'content-type': 'application/json', 'set-cookie': cookie(biz.slug, s, 30 * 86400) } });
  }

  // Everything below needs a signed-in sponsor.
  const sponsor = await sessionOf(req, env, biz);
  if (!sponsor) return method === 'GET' ? redirect(`/s/${biz.slug}#start`) : json({ error: 'Sign in again.' }, 401);

  if (sub === '/signout' && method === 'POST') return redirect(`/s/${biz.slug}`, { 'set-cookie': cookie(biz.slug, '', 0) });
  if (sub === '/passkey/new' && method === 'POST') {
    const ch = challenge(), keys = await env.DB.prepare('SELECT id FROM passkeys WHERE sponsor_id = ?').bind(sponsor.id).all();
    return json({ challenge: ch, rpId, rpName: `${biz.name} sponsors`, user: { id: b64u(enc.encode(sponsor.id)), name: sponsor.email }, exclude: keys.results.map((k) => k.id), token: await sign(env.SIGNING_KEY, { pkreg: ch, sp: sponsor.id, biz: biz.id }, 300) });
  }
  if (sub === '/passkey/save' && method === 'POST') {
    let b = {};
    try { b = await req.json(); } catch { b = {}; }
    const t = await verify(env.SIGNING_KEY, b.token);
    if (!t?.pkreg || t.sp !== sponsor.id || t.biz !== biz.id) return json({ error: 'That took too long. Try again.' }, 400);
    try {
      const k = await verifyRegistration({ rawId: unb64u(b.id), clientDataJSON: unb64u(b.clientDataJSON), authenticatorData: unb64u(b.authenticatorData), publicKey: unb64u(b.publicKey), alg: Number(b.alg), challenge: t.pkreg, origin, rpId });
      if (!await spend(env, `pk:${t.pkreg}`, t.exp)) throw new Error('challenge reused');
      await env.DB.prepare('INSERT INTO passkeys (id, sponsor_id, public_key, alg, sign_count, label, created_at) VALUES (?, ?, ?, ?, ?, ?, ?)')
        .bind(k.id, sponsor.id, k.publicKey, k.alg, k.signCount, tidy(b.label).slice(0, 40), nowTs()).run();
    } catch (e) { console.log(`[sponsor] passkey save refused: ${e.message}`); return json({ error: 'The passkey was not saved. Try again.' }, 400); }
    return json({ go: `/s/${biz.slug}/portal?flash=${encodeURIComponent('Passkey added. Next time, sign in with it.')}` });
  }
  if (sub === '/passkey/remove' && method === 'POST') {
    const kid = String((await req.formData()).get('id') || '');
    await env.DB.prepare('DELETE FROM passkeys WHERE id = ? AND sponsor_id = ?').bind(kid, sponsor.id).run();
    return redirect(`/s/${biz.slug}/portal?flash=${encodeURIComponent('Passkey removed.')}`);
  }
  if (sub === '/campaigns' && method === 'POST') {
    const input = Object.fromEntries(await req.formData());
    const r = await createCampaign(env, biz, sponsor, input, base);
    if (r.go) return redirect(r.go);
    return html(await portalPage(env, biz, sponsor, { c: { ...input }, errors: r.errors }), 400);
  }
  if (sub === '/paid') {
    let c = null;
    try { c = await confirmCampaign(env, biz, url.searchParams.get('c') || '', base); } catch (e) { console.log(`[sponsor] paid: ${e.message}`); }
    if (!c || c.sponsor_id !== sponsor.id) return redirect(`/s/${biz.slug}/portal`);
    return redirect(`/s/${biz.slug}/portal?flash=${encodeURIComponent(c.status === 'paid' ? `Paid. ${biz.name} will review your copy and email you.` : 'Your payment is still going through. This page updates within a few minutes.')}`);
  }
  if (sub === '/portal') {
    const released = url.searchParams.get('released');
    if (released) { try { await abandon(env, biz, sponsor, released); } catch (e) { console.log(`[sponsor] abandon: ${e.message}`); } }
    return html(await portalPage(env, biz, sponsor, { flash: released ? 'Payment was not completed, so the dates were released and nothing was charged.' : url.searchParams.get('flash') || '' }));
  }
  return html('Not found.', 404);
}

// ---- Owner page: /app/sponsors ----

export async function sponsorsAppPage(env, biz, base) {
  const all = await env.DB.prepare("SELECT c.*, s.email, s.company FROM campaigns c JOIN sponsors s ON s.id = c.sponsor_id WHERE c.business_id = ? AND c.status != 'cancelled' ORDER BY c.start_date DESC LIMIT 200").bind(biz.id).all();
  const by = (st) => all.results.filter((c) => st.includes(c.status));
  const today = local(nowTs(), biz.tz).date;
  const card = (c, actions = '') => `<li class="panel sp-cmp"><div class="row-between"><span><strong>${esc(c.company || c.email)}</strong> <span class="small muted">${esc(c.email)}</span></span>${chip(c.status)}</div>
<p class="small">${esc(placeText(c))} · ${esc(runText(c))} · ${money(c.price_cents, biz.currency)}${c.discount_pct ? ` (${c.discount_pct}% off)` : ''} · ${c.pay}</p>
<div class="sp-preview"><span class="sp-preview-k">Sponsored</span><div>${c.type === 'section' ? `<strong>${esc(RATES.categories[c.category]?.name || c.category)}</strong>, presented by ${esc(c.title)}: ${esc(c.line)}` : `<strong>${esc(c.title)}</strong>${c.body ? `<br>${esc(c.body)}` : ''}<br>${esc(c.link_text)} →`}</div></div>
<p class="small"><a href="${esc(c.url)}" rel="noopener noreferrer">${esc(c.url)}</a></p>${actions}</li>`;
  const reviewForm = (c) => `<div class="actions"><form method="post" action="/app/sponsors/review"><input type="hidden" name="id" value="${esc(c.id)}"><input type="hidden" name="ok" value="1"><button class="btn btn-primary btn-sm" type="submit">Approve</button></form>
<form method="post" action="/app/sponsors/review" class="actions"><input type="hidden" name="id" value="${esc(c.id)}"><input name="note" type="text" maxlength="500" placeholder="Why (sent to them)" aria-label="Reason, sent to the sponsor"><button class="btn btn-quiet btn-sm" type="submit">Reject and refund</button></form></div>`;
  const list = (rows, f) => rows.length ? `<ul class="sp-list">${rows.map(f).join('')}</ul>` : '<p class="small muted">None.</p>';
  const key = await feedKey(env, biz);
  const feedUrl = `${base}/v1/${biz.slug}/sponsors?key=${key}`;
  const ready = biz.stripe_account && biz.stripe_ready;
  // The body only: app.js wraps it in the staff app's page, with its sidebar.
  return `<div class="sp sp-app"><h1 class="display sp-h1">Sponsors</h1>
<section class="panel"><h2>Sponsor page</h2>
<form method="post" action="/app/sponsors/program" class="sp-form"><label class="consent"><input type="checkbox" class="check" name="on"${biz.sponsorships ? ' checked' : ''}> Open the sponsor page at <a href="${base}/s/${esc(biz.slug)}">${base}/s/${esc(biz.slug)}</a></label>
<label class="field" for="pitch">Who reads it (shown on the sponsor page)<textarea id="pitch" name="pitch" rows="2" maxlength="300">${esc(biz.sponsor_pitch || '')}</textarea></label>
<button class="btn btn-primary btn-sm" type="submit">Save</button></form>
${ready ? '' : '<p class="notice">Connect Stripe under Setup, Connections before sponsors can pay.</p>'}
<p class="small">Your newsletter reads each day's approved campaigns from:</p><p class="small"><code>${esc(feedUrl)}&amp;date=YYYY-MM-DD</code></p><p class="small muted">Keep this address private: it shows campaigns before they run. Rates are set in src/sponsor-rates.js.</p></section>
<h2>To review</h2>${list(by(['paid']), (c) => card(c, reviewForm(c)))}
<h2>Booked</h2>${list(by(['approved']).filter((c) => c.end_date >= today), (c) => card(c))}
<h2>Waiting for payment</h2>${list(by(['held', 'invoiced']), (c) => card(c, c.invoice_url ? `<p class="small"><a href="${esc(c.invoice_url)}">The invoice</a></p>` : ''))}
<h2>Past</h2>${list([...by(['approved']).filter((c) => c.end_date < today), ...by(['rejected', 'expired'])].slice(0, 30), (c) => card(c))}</div>`;
}

/** POSTs from the owner page. Returns a flash message. */
export async function sponsorsAppAction(env, biz, base, p, form) {
  if (p === '/app/sponsors/program') {
    await env.DB.prepare('UPDATE businesses SET sponsorships = ?, sponsor_pitch = ? WHERE id = ?').bind(form.on ? 1 : 0, tidy(form.pitch).slice(0, 300) || null, biz.id).run();
    return form.on ? 'Sponsor page is open.' : 'Sponsor page is closed. Booked campaigns still run.';
  }
  if (p === '/app/sponsors/review') {
    try {
      const r = await review(env, biz, String(form.id || ''), !!form.ok, form.note, base);
      return r.error || (form.ok ? 'Approved. The sponsor has been told.' : 'Rejected and refunded. The sponsor has been told.');
    } catch (e) { console.log(`[sponsor] review: ${e.message}`); return `That didn't go through: ${e.message}`; }
  }
  return 'Not found.';
}
