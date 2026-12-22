// Phone sessions and reminders. Runs every minute except those ending in 2 or 7: day-before reminders, 15-minute texts, and bridged calls
// (Orrery rings the staff member, who presses 1 to be connected to the client). Twilio webhooks land in voice().
import { details, review, session, textClient, twilioAccount, MODE_SQL } from './bookings.js';
import { fmtWhen, fmtTime } from './time.js';
import { nowTs, sign, verify } from './util.js';
import { send } from './mail.js';
import * as twilio from './twilio.js';

const DAY = 1, SOON = 2, CALLED = 4;
const first = (name) => String(name || '').split(' ')[0];

/** Claim a notification bit so overlapping runs never send twice. */
async function claim(env, id, bit) {
  const r = await env.DB.prepare('UPDATE bookings SET notified = notified | ? WHERE id = ? AND (notified & ?) = 0').bind(bit, id, bit).run();
  return r.meta.changes > 0;
}

export async function notifyTick(env, base) {
  const now = nowTs(), db = env.DB;
  // Day before: only for bookings made well ahead; anything closer just got its confirmation.
  const day = await db.prepare("SELECT id FROM bookings WHERE status = 'confirmed' AND (notified & 1) = 0 AND start_ts BETWEEN ? AND ? AND start_ts - created_at > 6 * 3600 LIMIT 50").bind(now + 3600, now + 86400).all();
  for (const { id } of day.results) {
    if (!await claim(env, id, DAY)) continue;
    const b = await details(env, id), how = session(b);
    await send(env, { via: b, to: b.client_email, replyTo: b.staff_email, subject: `Tomorrow: ${b.service_name} with ${b.biz_name}, ${fmtWhen(b.start_ts, b.tz)}`,
      text: `${b.client_name},\n\nA reminder: ${b.service_name} with ${b.staff_name}, ${fmtWhen(b.start_ts, b.tz)}.\n${how.client ? `\n${how.client}\n` : ''}\nChange or cancel: ${base}/m/${b.manage_token}\n\n${b.biz_name}` });
    await textClient(env, b, `${b.biz_name}: reminder, ${b.service_name} with ${b.staff_name}, ${fmtWhen(b.start_ts, b.tz)}. ${how.short ? `${how.short} ` : ''}Change or cancel: ${base}/m/${b.manage_token} Reply STOP to opt out.`);
  }
  const soon = await db.prepare("SELECT b.id FROM bookings b JOIN customers c ON c.id = b.customer_id WHERE b.status = 'confirmed' AND (b.notified & 2) = 0 AND c.sms_ok = 1 AND b.start_ts BETWEEN ? AND ? LIMIT 50").bind(now, now + 15 * 60).all();
  for (const { id } of soon.results) {
    if (!await claim(env, id, SOON)) continue;
    const b = await details(env, id), how = session(b);
    await textClient(env, b, `${b.biz_name}: ${b.service_name} starts at ${fmtTime(b.start_ts, b.tz)}. ${how.short}`.trim());
  }
  const calls = await db.prepare(`SELECT b.id, ${MODE_SQL} FROM bookings b JOIN businesses z ON z.id = b.business_id JOIN services s ON s.id = b.service_id WHERE b.status = 'confirmed' AND (b.notified & 4) = 0 AND b.start_ts BETWEEN ? AND ? LIMIT 50`).bind(now - 600, now + 45).all();
  for (const { id, call_mode } of calls.results) if (call_mode === 'bridge' && await claim(env, id, CALLED)) await ring(env, await details(env, id), base);
}

/** Ring the staff member; their answer (press 1) connects the client. */
export async function ring(env, b, base) {
  const acct = await twilioAccount(env, b);
  const missing = !acct ? 'Twilio is not connected' : !b.staff_phone ? `${b.staff_name} has no phone number in Setup` : !b.client_phone ? `${b.client_name} has no phone number on the booking` : '';
  if (missing) { await review(env, b.business_id, b.id, 'call_failed', `Couldn't start the phone session with ${b.client_name} at ${fmtTime(b.start_ts, b.tz)}: ${missing}.`); return { error: missing }; }
  const t = await sign(env.SIGNING_KEY, { vb: b.id }, 3 * 3600);
  try { await twilio.dial(env, acct, b.staff_phone, `${base}/voice/${b.id}/staff?t=${encodeURIComponent(t)}`); return { ok: true }; }
  catch (e) { await review(env, b.business_id, b.id, 'call_failed', `Couldn't ring ${b.staff_name} for ${b.client_name}'s ${fmtTime(b.start_ts, b.tz)} session: ${e.message}`); return { error: e.message }; }
}

/** Twilio webhooks. Every request must carry Twilio's signature for the business's own auth token. */
export async function voice(req, env, url, base) {
  if (req.method !== 'POST') return new Response('Method not allowed', { status: 405 });
  const params = Object.fromEntries(await req.formData());
  const inbound = /^\/voice\/in\/([\w-]+)$/.exec(url.pathname);
  const step = /^\/voice\/([\w-]+)\/(staff|connect|done)$/.exec(url.pathname);
  let b, biz;
  if (inbound) {
    biz = await env.DB.prepare('SELECT id, name, slug, twilio_sid, twilio_token, twilio_from FROM businesses WHERE id = ?').bind(inbound[1]).first();
  } else if (step) {
    const t = await verify(env.SIGNING_KEY, url.searchParams.get('t'));
    if (t?.vb !== step[1]) return new Response('Forbidden', { status: 403 });
    biz = b = await details(env, step[1]);
  }
  const acct = biz && await twilioAccount(env, biz);
  if (!acct || !await twilio.validSignature(acct.token, req.url, params, req.headers.get('x-twilio-signature'))) return new Response('Forbidden', { status: 403 });

  if (inbound) {
    // A client calling the business number back: connect them if their session is on now.
    const now = nowTs();
    const hit = await env.DB.prepare("SELECT b.id FROM bookings b JOIN customers c ON c.id = b.customer_id WHERE b.business_id = ? AND c.phone = ? AND b.status = 'confirmed' AND b.start_ts BETWEEN ? AND ? ORDER BY b.start_ts LIMIT 1").bind(biz.id, params.From || '', now - 3600, now + 900).first();
    const d = hit && await details(env, hit.id);
    if (d?.staff_phone && d.end_ts > now) return twilio.twiml(twilio.say(`Connecting you to ${d.staff_name} at ${d.biz_name}.`) + twilio.connect(d.staff_phone, acct.from, Math.max(300, d.end_ts - now + 900)));
    return twilio.twiml(twilio.say(`Thanks for calling ${biz.name}. This number connects booked phone sessions. To book or change one, use the link in your confirmation email.`));
  }
  const q = `?t=${encodeURIComponent(url.searchParams.get('t'))}`;
  if (b.status !== 'confirmed') return twilio.twiml(twilio.say('This session was cancelled. Goodbye.'));
  if (step[2] === 'staff') {
    return twilio.twiml(twilio.gather(`${base}/voice/${b.id}/connect${q}`, `Orrery. Your ${b.service_name} with ${first(b.client_name)} is starting. Press 1 to connect.`));
  }
  if (step[2] === 'connect') {
    if (params.Digits !== '1') {
      await review(env, b.business_id, b.id, 'call_failed', `${b.staff_name} didn't press 1 for ${b.client_name}'s ${fmtTime(b.start_ts, b.tz)} session, so they weren't connected.`);
      return twilio.twiml(twilio.say('Not connecting. You can ring them again from Today in Orrery.'));
    }
    return twilio.twiml(twilio.say('Connecting.') + twilio.connect(b.client_phone, acct.from, (b.minutes + 15) * 60, `${base}/voice/${b.id}/done${q}`));
  }
  // done: the client leg ended. If it never connected, say so and invite a call back.
  if (params.DialCallStatus && params.DialCallStatus !== 'completed') {
    await review(env, b.business_id, b.id, 'call_failed', `${b.client_name} didn't pick up for the ${fmtTime(b.start_ts, b.tz)} session. They were texted to call back.`);
    const texted = await textClient(env, b, `${b.biz_name}: ${b.staff_name} just called for your ${b.service_name}. Call back on this number to connect.`);
    return twilio.twiml(twilio.say(`${first(b.client_name)} didn't answer.${texted ? ' Orrery texted them to call back on the business number; that call comes to this phone.' : ''}`));
  }
  return twilio.twiml('');
}
