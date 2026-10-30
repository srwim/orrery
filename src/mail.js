// Transactional email, sent by WordPress through the Orrery Mail plugin (wp_mail, so the site's own mail setup sends).
// A business that connects its own WordPress site sends from it; everyone else, and Orrery's own account emails,
// go through the AROK.AI site (WP_MAIL_URL, WP_MAIL_SECRET). Every request is signed: HMAC-SHA256 of
// "timestamp.body" with that site's shared secret. With no site configured, mail is only logged.
import { unseal } from './util.js';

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

/** A business's own WordPress site, when it has connected one: { mail_url, mail_secret (sealed) }. */
async function route(env, via) {
  if (via?.mail_url && via?.mail_secret) {
    try { return { url: via.mail_url, secret: await unseal(env.SIGNING_KEY, via.mail_secret) }; }
    catch (e) { console.log(`[mail] business secret unreadable, using the default site: ${e.message}`); }
  }
  return env.WP_MAIL_URL && env.WP_MAIL_SECRET ? { url: env.WP_MAIL_URL, secret: env.WP_MAIL_SECRET } : null;
}

export async function send(env, { to, subject, text, replyTo, ics, via }) {
  const r = await route(env, via);
  if (!r) { console.log(`[mail] to=${to} subject=${subject}\n${text}`); return { logged: true }; }
  const payload = { to: [to], subject, text, reply_to: replyTo || null, ...(ics ? { attachments: [{ filename: 'invite.ics', content_type: `text/calendar; method=${ics.method}`, content: b64(ics.body) }] } : {}) };
  try {
    const res = await signedPost(r.url, r.secret, payload);
    if (!res.ok) console.log(`[mail] ${new URL(r.url).host} refused ${res.status}: ${(await res.text()).slice(0, 300)}`);
    return { ok: res.ok };
  } catch (e) { console.log(`[mail] ${new URL(r.url).host} unreachable: ${e.message}`); return { ok: false }; }
}

/** Check a business's site and secret; returns { from, from_name } or throws with a reason to show them. */
export async function hello(siteUrl, secret) {
  const base = new URL(siteUrl);
  if (base.protocol !== 'https:') throw new Error('The site address must start with https://');
  const url = new URL('/wp-json/orrery/v1/hello', base).toString();
  let res;
  try { res = await signedPost(url, secret, {}); } catch (e) { throw new Error(`couldn't reach ${base.host}`); }
  if (res.status === 404) throw new Error(`Orrery Mail isn't active on ${base.host}`);
  if (res.status === 401) throw new Error('the shared secret doesn\'t match the one under Settings, Orrery Mail');
  if (!res.ok) throw new Error(`${base.host} answered ${res.status}; a security plugin or firewall may be blocking /wp-json/orrery/v1/`);
  const d = await res.json();
  return { url: new URL('/wp-json/orrery/v1/mail', base).toString(), from: String(d.from || ''), from_name: String(d.from_name || '') };
}
