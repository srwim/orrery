// Twilio on the business's own account: texts, outbound calls, and the request signature check.
// Each business brings its Account SID, Auth Token and a dedicated number (like the maps key).
const enc = new TextEncoder();
const base = (env) => env.TWILIO_API || 'https://api.twilio.com';

async function call(env, acct, method, path, params) {
  const res = await fetch(`${base(env)}/2010-04-01/Accounts/${acct.sid}${path}`, {
    method,
    headers: { authorization: `Basic ${btoa(`${acct.sid}:${acct.token}`)}`, ...(params ? { 'content-type': 'application/x-www-form-urlencoded' } : {}) },
    body: params ? new URLSearchParams(params) : undefined
  });
  const data = await res.json().catch(() => ({}));
  if (!res.ok) throw new Error(`Twilio: ${data.message || res.status}`);
  return data;
}

/** The number must belong to the account; returns its SID. */
export async function findNumber(env, acct, number) {
  const d = await call(env, acct, 'GET', `/IncomingPhoneNumbers.json?PhoneNumber=${encodeURIComponent(number)}`);
  return d.incoming_phone_numbers?.[0]?.sid || null;
}
/** Clients who call the number back are routed by Orrery. */
export const routeNumber = (env, acct, numberSid, voiceUrl) => call(env, acct, 'POST', `/IncomingPhoneNumbers/${numberSid}.json`, { VoiceUrl: voiceUrl, VoiceMethod: 'POST' });
export const text = (env, acct, to, body) => call(env, acct, 'POST', '/Messages.json', { To: to, From: acct.from, Body: body });
export const dial = (env, acct, to, url) => call(env, acct, 'POST', '/Calls.json', { To: to, From: acct.from, Url: url, Method: 'POST', Timeout: '25' });

/** X-Twilio-Signature: base64 HMAC-SHA1 of the full URL plus the sorted POST params, keyed by the auth token. */
export async function validSignature(authToken, url, params, signature) {
  const data = url + Object.keys(params).sort().map((k) => k + params[k]).join('');
  const key = await crypto.subtle.importKey('raw', enc.encode(authToken), { name: 'HMAC', hash: 'SHA-1' }, false, ['sign']);
  const mac = btoa(String.fromCharCode(...new Uint8Array(await crypto.subtle.sign('HMAC', key, enc.encode(data)))));
  return !!signature && mac === signature;
}

const x = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&apos;' }[c]));
export const twiml = (inner) => new Response(`<?xml version="1.0" encoding="UTF-8"?><Response>${inner}</Response>`, { headers: { 'content-type': 'text/xml' } });
export const say = (s) => `<Say>${x(s)}</Say>`;
export const gather = (action, prompt) => `<Gather numDigits="1" timeout="8" actionOnEmptyResult="true" action="${x(action)}" method="POST">${say(prompt)}</Gather>`;
export const connect = (number, callerId, seconds, action) => `<Dial callerId="${x(callerId)}" timeLimit="${seconds}" timeout="30"${action ? ` action="${x(action)}" method="POST"` : ''}><Number>${x(number)}</Number></Dial>`;

/** E.164 from what people type; assumes the US/Canada when there is no country code. */
export function e164(raw) {
  const s = String(raw || '').trim(), d = s.replace(/\D/g, '');
  if (s.startsWith('+')) return d.length >= 8 && d.length <= 15 ? `+${d}` : null;
  if (d.length === 10) return `+1${d}`;
  if (d.length === 11 && d[0] === '1') return `+${d}`;
  return null;
}
