// Transactional email through Resend's HTTP API. Without RESEND_API_KEY, mail is logged instead
// (ponytail: one provider; swap the fetch below if another sender is chosen).
export async function send(env, { to, subject, text, replyTo }) {
  if (!env.RESEND_API_KEY) { console.log(`[mail] to=${to} subject=${subject}\n${text}`); return { logged: true }; }
  const res = await fetch(env.MAIL_API || 'https://api.resend.com/emails', {
    method: 'POST',
    headers: { authorization: `Bearer ${env.RESEND_API_KEY}`, 'content-type': 'application/json' },
    body: JSON.stringify({ from: env.MAIL_FROM, to: [to], subject, text, reply_to: replyTo })
  });
  if (!res.ok) console.log(`[mail] send failed ${res.status}: ${await res.text()}`);
  return { ok: res.ok };
}
