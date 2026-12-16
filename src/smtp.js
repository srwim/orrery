// Send one message through a business's own mailbox over SMTP (for sites not on WordPress).
// TLS always: port 465 is TLS from the start, 587 upgrades with STARTTLS. Port 25 is blocked on Workers.
import { connect } from 'cloudflare:sockets';

const enc = new TextEncoder(), dec = new TextDecoder();
const b64 = (s) => { const b = enc.encode(s); let out = ''; for (let i = 0; i < b.length; i += 0x8000) out += String.fromCharCode(...b.subarray(i, i + 0x8000)); return btoa(out); };
const wrap = (s) => s.replace(/.{1,76}/g, '$&\r\n');
const oneLine = (s) => String(s || '').replace(/[\r\n]+/g, ' ').trim();
const ascii = (s) => /^[\x20-\x7e]*$/.test(s);
// RFC 2047 for non-ASCII headers: encoded words of at most 75 characters, folded onto continuation lines.
const word = (s) => ascii(s) ? s : [...s].reduce((parts, ch) => { const last = parts.length - 1; if ([...parts[last]].length >= 10) parts.push(ch); else parts[last] += ch; return parts; }, [''])
  .map((part) => `=?UTF-8?B?${b64(part)}?=`).join('\r\n ');
const display = (name) => { const n = oneLine(name); return ascii(n) ? `"${n.replace(/["\\]/g, '')}"` : word(n); };
const addr = (s) => { const a = oneLine(s); if (!/^[^\s<>@]+@[^\s<>@]+$/.test(a)) throw new Error(`not an email address: ${a}`); return a; };

/** The message as sent: plain text, plus the calendar invite as a second part when there is one. */
export function message({ from, fromName, to, subject, text, replyTo, ics, domain, listUnsubscribe }) {
  const h = [`From: ${display(fromName)} <${addr(from)}>`, `To: <${addr(to)}>`, `Subject: ${word(oneLine(subject))}`, `Date: ${new Date().toUTCString()}`, `Message-ID: <${crypto.randomUUID()}@${domain}>`, 'MIME-Version: 1.0'];
  if (replyTo) h.push(`Reply-To: <${addr(replyTo)}>`);
  if (listUnsubscribe && /^https:\/\/\S+$/.test(listUnsubscribe)) h.push(`List-Unsubscribe: <${listUnsubscribe}>`, 'List-Unsubscribe-Post: List-Unsubscribe=One-Click'); // marketing email: one-click unsubscribe in mail apps
  const body = `Content-Type: text/plain; charset=UTF-8\r\nContent-Transfer-Encoding: base64\r\n\r\n${wrap(b64(text))}`;
  if (!ics) return `${h.join('\r\n')}\r\n${body}`;
  const bd = `orrery-${crypto.randomUUID()}`;
  return `${h.join('\r\n')}\r\nContent-Type: multipart/mixed; boundary="${bd}"\r\n\r\n--${bd}\r\n${body}--${bd}\r\nContent-Type: text/calendar; charset=UTF-8; method=${ics.method}\r\nContent-Transfer-Encoding: base64\r\nContent-Disposition: attachment; filename="invite.ics"\r\n\r\n${wrap(b64(ics.body))}--${bd}--\r\n`;
}

/** cfg: { host, port, user, pass, from }. Throws with the server's own words when it refuses. */
export async function smtpSend(cfg, mail, { plain = false } = {}) {
  const port = Number(cfg.port), implicit = port === 465;
  let sock = connect({ hostname: cfg.host, port }, { secureTransport: implicit ? 'on' : plain ? 'off' : 'starttls', allowHalfOpen: false });
  let reader, writer, buf = '';
  const attach = () => { reader = sock.readable.getReader(); writer = sock.writable.getWriter(); };
  const reply = async () => {
    for (;;) {
      const m = /(?:^|\r\n)(\d{3})(?: [^\r\n]*)?\r\n/.exec(buf);
      if (m) { const text = buf.slice(0, m.index + m[0].length); buf = buf.slice(text.length); return { code: Number(m[1]), text: text.trim() }; }
      const { value, done } = await reader.read();
      if (done) throw new Error('the mail server closed the connection');
      buf += dec.decode(value, { stream: true });
    }
  };
  const step = async (line, want, shown = line) => {
    if (line !== null) await writer.write(enc.encode(`${line}\r\n`));
    const r = await reply();
    if (Math.floor(r.code / 100) !== want) throw new Error(`${shown.split(' ')[0] || 'connect'}: ${r.text.split('\r\n').pop()}`);
    return r.text;
  };
  const run = async () => {
    attach();
    await step(null, 2, '');
    let ehlo = await step('EHLO orrery.arok.ai', 2);
    if (!implicit && !plain) {
      if (!/STARTTLS/i.test(ehlo)) throw new Error('the server does not offer STARTTLS on this port; try port 465');
      await step('STARTTLS', 2);
      reader.releaseLock(); writer.releaseLock();
      sock = sock.startTls(); attach(); buf = '';
      ehlo = await step('EHLO orrery.arok.ai', 2);
    }
    if (/AUTH[ =][^\r\n]*PLAIN/i.test(ehlo)) await step(`AUTH PLAIN ${b64(`\0${cfg.user}\0${cfg.pass}`)}`, 2, 'AUTH');
    else { await step('AUTH LOGIN', 3); await step(b64(cfg.user), 3, 'AUTH'); await step(b64(cfg.pass), 2, 'AUTH'); }
    await step(`MAIL FROM:<${addr(cfg.from)}>`, 2);
    await step(`RCPT TO:<${addr(mail.to)}>`, 2);
    await step('DATA', 3);
    // Every body line is base64 or a header, so none starts with a dot; no dot-stuffing needed.
    await step(`${message({ ...mail, from: cfg.from, domain: cfg.from.split('@')[1] }).replace(/\r\n$/, '')}\r\n.`, 2, 'DATA');
    await writer.write(enc.encode('QUIT\r\n')).catch(() => {});
  };
  let timer;
  try { await Promise.race([run(), new Promise((_, no) => { timer = setTimeout(() => no(new Error('the mail server took too long to answer')), 20000); })]); }
  finally { clearTimeout(timer); try { await sock.close(); } catch { /* already closed */ } }
}
