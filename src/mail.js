// Transactional email. A business's notifications go out from its own address, never anyone else's: either through
// its WordPress site (the Orrery plugin hands them to wp_mail, so the site's own mail setup sends) or through its own
// mailbox over SMTP (mail_url smtp://host:port, login sealed in mail_secret).
// Orrery's own account emails go through the AROK.AI site (WP_MAIL_URL, WP_MAIL_SECRET). Every request is signed:
// HMAC-SHA256 of "timestamp.body" with that site's shared secret.
import { unseal, id, nowTs } from './util.js';
import { smtpSend } from './smtp.js';

const enc = new TextEncoder();
const hex = (buf) => [...new Uint8Array(buf)].map((b) => b.toString(16).padStart(2, '0')).join('');
const b64 = (s) => btoa(String.fromCharCode(...enc.encode(s)));

export async function mailSignature(secret, ts, body) {
  const key = await crypto.subtle.importKey('raw', enc.encode(secret), { name: 'HMAC', hash: 'SHA-256' }, false, ['sign']);
  return hex(await crypto.subtle.sign('HMAC', key, enc.encode(`${ts}.${body}`)));
}

async function signedPost(url, secret, payload) {
  const body = JSON.stringify(payload), ts = String(Math.floor(Date.now() / 1000));
  return fetch(url, { method: 'POST', body, headers: { 'content-type': 'application/json', 'x-orrery-timestamp': ts, 'x-orrery-signature': await mailSignature(secret, ts, body) } });
}

/**
 * via: the business (or a booking row carrying its mail settings). A business's notifications only ever go out from
 * its own site and address; if that can't happen, nothing is sent and the business sees it in Needs review.
 * Without via, it's Orrery's own account email (sign-in links), sent from the AROK.AI site.
 */
export async function send(env, { to, subject, text, replyTo, ics, via, listUnsubscribe }) {
  let r = null;
  if (via) {
    if (!via.mail_url || !via.mail_secret) return trouble(env, via, 'Booking emails are not being sent: connect your email under Setup, Connections, Email.');
    try { r = { url: via.mail_url, secret: await unseal(env.SIGNING_KEY, via.mail_secret) }; }
    catch { return trouble(env, via, 'Booking emails are not being sent: reconnect your email under Setup, Connections, Email.'); }
    if (r.url.startsWith('smtp://')) {
      const u = new URL(r.url);
      try { await smtpSend(smtpConfig(u, JSON.parse(r.secret), via.mail_from), { fromName: via.biz_name || via.name, to, subject, text, replyTo, ics, listUnsubscribe }, { plain: env.SMTP_PLAIN === '1' }); return { ok: true }; }
      catch (e) { console.log(`[mail] smtp ${u.hostname}: ${e.message}`); return trouble(env, via, `Booking emails from your mailbox at ${u.hostname} are failing: ${e.message}. Check Setup, Connections, Email.`); }
    }
  } else if (env.WP_MAIL_URL && env.WP_MAIL_SECRET) r = { url: env.WP_MAIL_URL, secret: env.WP_MAIL_SECRET };
  if (!r) { console.log(`[mail] to=${to} subject=${subject}\n${text}`); return { logged: true }; }
  const payload = { to: [to], subject, text, reply_to: replyTo || null, ...(listUnsubscribe ? { list_unsubscribe: listUnsubscribe } : {}), ...(ics ? { attachments: [{ filename: 'invite.ics', content_type: `text/calendar; method=${ics.method}`, content: b64(ics.body) }] } : {}) };
  const host = new URL(r.url).host;
  try {
    const res = await signedPost(r.url, r.secret, payload);
    if (res.ok) return { ok: true };
    const why = res.status === 401 ? 'the shared secret no longer matches (it may have been replaced in WordPress)' : res.status === 404 ? 'the Orrery plugin is not active on the site' : res.status === 502 ? 'WordPress could not send; check its mail settings' : `the site answered ${res.status}`;
    console.log(`[mail] ${host} refused ${res.status}: ${(await res.text()).slice(0, 300)}`);
    return via ? trouble(env, via, `Booking emails from ${host} are failing: ${why}. Check Setup, Connections, Email.`) : { ok: false };
  } catch (e) {
    console.log(`[mail] ${host} unreachable: ${e.message}`);
    return via ? trouble(env, via, `Booking emails from ${host} are failing: the site could not be reached. Check Setup, Connections, Email.`) : { ok: false };
  }
}

/** One open Needs review item per business while its email is broken; no client details in it. */
async function trouble(env, via, message) {
  const businessId = via.business_id || via.id;
  console.log(`[mail] ${businessId}: ${message}`);
  const open = await env.DB.prepare("SELECT id FROM reviews WHERE business_id = ? AND kind = 'mail_failed' AND resolved_at IS NULL").bind(businessId).first();
  if (!open) await env.DB.prepare("INSERT INTO reviews (id, business_id, booking_id, kind, message, created_at) VALUES (?, ?, NULL, 'mail_failed', ?, ?)").bind(id('rv'), businessId, message, nowTs()).run();
  return { ok: false, notSent: true };
}

export const smtpConfig = (u, login, from) => ({ host: u.hostname, port: Number(u.port) || 465, user: login.user, pass: login.pass, from });

/** Check a business's site and secret, and tell its plugin which booking page and app it belongs to. Returns { from, from_name } or throws with a reason to show them. */
export async function hello(siteUrl, secret, info = {}) {
  const base = new URL(siteUrl);
  if (base.protocol !== 'https:') throw new Error('The site address must start with https://');
  const url = new URL('/wp-json/orrery/v1/hello', base).toString();
  let res;
  try { res = await signedPost(url, secret, info); } catch (e) { throw new Error(`couldn't reach ${base.host}`); }
  if (res.status === 404) throw new Error(`the Orrery plugin isn't active on ${base.host}`);
  if (res.status === 401) throw new Error('the shared secret doesn\'t match the one on the Orrery page in WordPress');
  if (!res.ok) throw new Error(`${base.host} answered ${res.status}; a security plugin or firewall may be blocking /wp-json/orrery/v1/`);
  const d = await res.json();
  return { url: new URL('/wp-json/orrery/v1/mail', base).toString(), from: String(d.from || ''), from_name: String(d.from_name || '') };
}
