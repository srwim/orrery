// Transactional email, sent by the AROK.AI WordPress site through its own mail setup (the Orrery Mail plugin
// calls wp_mail, so whatever SMTP WordPress is configured with is what sends). Each request is signed:
// HMAC-SHA256 of "timestamp.body" with WP_MAIL_SECRET. Without WP_MAIL_URL and WP_MAIL_SECRET, mail is only logged.
const enc = new TextEncoder();
const hex = (buf) => [...new Uint8Array(buf)].map((b) => b.toString(16).padStart(2, '0')).join('');
const b64 = (s) => btoa(String.fromCharCode(...enc.encode(s)));

export async function mailSignature(secret, ts, body) {
  const key = await crypto.subtle.importKey('raw', enc.encode(secret), { name: 'HMAC', hash: 'SHA-256' }, false, ['sign']);
  return hex(await crypto.subtle.sign('HMAC', key, enc.encode(`${ts}.${body}`)));
}

export async function send(env, { to, subject, text, replyTo, ics }) {
  if (!env.WP_MAIL_URL || !env.WP_MAIL_SECRET) { console.log(`[mail] to=${to} subject=${subject}\n${text}`); return { logged: true }; }
  const body = JSON.stringify({ to: [to], subject, text, reply_to: replyTo || null, ...(ics ? { attachments: [{ filename: 'invite.ics', content_type: `text/calendar; method=${ics.method}`, content: b64(ics.body) }] } : {}) });
  const ts = String(Math.floor(Date.now() / 1000));
  try {
    const res = await fetch(env.WP_MAIL_URL, {
      method: 'POST', body,
      headers: { 'content-type': 'application/json', 'x-orrery-timestamp': ts, 'x-orrery-signature': await mailSignature(env.WP_MAIL_SECRET, ts, body) }
    });
    if (!res.ok) console.log(`[mail] WordPress refused ${res.status}: ${(await res.text()).slice(0, 300)}`);
    return { ok: res.ok };
  } catch (e) { console.log(`[mail] WordPress unreachable: ${e.message}`); return { ok: false }; }
}
