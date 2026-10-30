// Small shared helpers: ids, HTML escaping, signing and sealing with the worker's SIGNING_KEY.
const enc = new TextEncoder(), dec = new TextDecoder();

export const id = (p) => `${p}_${crypto.randomUUID().replace(/-/g, '').slice(0, 20)}`;
export const nowTs = () => Math.floor(Date.now() / 1000);
export const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
export const money = (cents, cur = 'usd') => new Intl.NumberFormat('en-US', { style: 'currency', currency: cur.toUpperCase() }).format(cents / 100);
export const b64u = (buf) => btoa(String.fromCharCode(...new Uint8Array(buf))).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
const unb64u = (s) => Uint8Array.from(atob(s.replace(/-/g, '+').replace(/_/g, '/')), (c) => c.charCodeAt(0));

async function hmacKey(secret) {
  return crypto.subtle.importKey('raw', enc.encode(secret), { name: 'HMAC', hash: 'SHA-256' }, false, ['sign', 'verify']);
}

/** A signed, expiring token: payload.expiry.signature (used for sign-in links, sessions, OAuth state). */
export async function sign(secret, payload, ttlSeconds) {
  const body = b64u(enc.encode(JSON.stringify({ ...payload, exp: nowTs() + ttlSeconds })));
  const sig = b64u(await crypto.subtle.sign('HMAC', await hmacKey(secret), enc.encode(body)));
  return `${body}.${sig}`;
}
export async function verify(secret, token) {
  const [body, sig] = String(token || '').split('.');
  if (!body || !sig) return null;
  try {
    const ok = await crypto.subtle.verify('HMAC', await hmacKey(secret), unb64u(sig), enc.encode(body));
    if (!ok) return null;
    const p = JSON.parse(dec.decode(unb64u(body)));
    return p.exp > nowTs() ? p : null;
  } catch { return null; } // malformed tokens are just invalid
}

async function aesKey(secret) {
  const raw = await crypto.subtle.digest('SHA-256', enc.encode(`orrery-seal:${secret}`));
  return crypto.subtle.importKey('raw', raw, 'AES-GCM', false, ['encrypt', 'decrypt']);
}
/** Seal third-party tokens at rest (AES-GCM, key derived from SIGNING_KEY). */
export async function seal(secret, text) {
  const iv = crypto.getRandomValues(new Uint8Array(12));
  const ct = await crypto.subtle.encrypt({ name: 'AES-GCM', iv }, await aesKey(secret), enc.encode(text));
  return `${b64u(iv)}.${b64u(ct)}`;
}
export async function unseal(secret, sealed) {
  const [iv, ct] = sealed.split('.');
  return dec.decode(await crypto.subtle.decrypt({ name: 'AES-GCM', iv: unb64u(iv) }, await aesKey(secret), unb64u(ct)));
}

export const html = (body, status = 200, headers = {}) => new Response(body, { status, headers: { 'content-type': 'text/html; charset=utf-8', ...headers } });
export const json = (data, status = 200) => new Response(JSON.stringify(data), { status, headers: { 'content-type': 'application/json' } });
export const redirect = (to, headers = {}) => new Response(null, { status: 303, headers: { location: to, ...headers } });
export const validEmail = (e) => /^[^\s@]{1,64}@[^\s@]{1,190}\.[^\s@]{2,}$/.test(e || '');

/** Workers Rate Limiting: true when this caller is over the binding's limit. Without the binding (tests, local) nothing is limited. */
export async function limited(binding, req, scope) {
  if (!binding) return false;
  const { success } = await binding.limit({ key: `${scope}:${req.headers.get('cf-connecting-ip') || 'unknown'}` });
  return !success;
}
