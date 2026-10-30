// Orrery's SMTP sending, end to end against a local mail server (the real mail.js and smtp.js on workerd).
import test, { before, after } from 'node:test';
import assert from 'node:assert/strict';
import { createServer } from 'node:net';
import { Miniflare } from 'miniflare';

let mf, db;
before(async () => {
  mf = new Miniflare({
    modules: true, scriptPath: 'test/smtp-worker.js', modulesRoot: '.', modulesRules: [{ type: 'ESModule', include: ['**/*.js'] }],
    compatibilityDate: '2026-09-01', d1Databases: ['DB'], bindings: { SIGNING_KEY: 'test-signing-key-0123456789', SMTP_PLAIN: '1' }
  });
  db = await mf.getD1Database('DB');
  await db.prepare('CREATE TABLE reviews (id TEXT, business_id TEXT, booking_id TEXT, kind TEXT, message TEXT, created_at INTEGER, resolved_at INTEGER)').run();
});
after(() => mf.dispose());
const run = (body) => mf.dispatchFetch('http://x/', { method: 'POST', body: JSON.stringify(body) }).then((r) => r.json());
const part = (raw, type) => { const m = new RegExp(`Content-Type: ${type}[^\\r]*\\r\\nContent-Transfer-Encoding: base64\\r\\n(?:Content-Disposition[^\\r]*\\r\\n)?\\r\\n([A-Za-z0-9+/=\\r\\n]+)`).exec(raw); return m && Buffer.from(m[1].replace(/\\s/g, ''), 'base64').toString(); };

function fakeSmtp(login, auth = 'LOGIN') {
  const got = [];
  const server = createServer((c) => {
    let buf = '', data = null, authed = false, step = '';
    const say = (l) => c.write(`${l}\r\n`);
    say('220 mail.test ready');
    c.on('data', (chunk) => {
      buf += chunk.toString('latin1');
      let i;
      while ((i = buf.indexOf('\r\n')) >= 0) {
        const line = buf.slice(0, i); buf = buf.slice(i + 2);
        if (data !== null) { if (line === '.') { got.at(-1).raw = data.join('\r\n'); data = null; say('250 queued'); } else data.push(line); continue; }
        if (step === 'user') { step = 'pass'; got.user = Buffer.from(line, 'base64').toString(); say('334 UGFzc3dvcmQ6'); continue; }
        if (step === 'pass') { step = ''; authed = got.user === login.user && Buffer.from(line, 'base64').toString() === login.pass; say(authed ? '235 ok' : '535 5.7.8 Authentication credentials invalid'); continue; }
        const [verb] = line.split(' ');
        if (verb === 'EHLO') { say('250-mail.test'); say(`250-AUTH ${auth}`); say('250 SIZE 10240000'); }
        else if (line === 'AUTH LOGIN') { step = 'user'; say('334 VXNlcm5hbWU6'); }
        else if (line.startsWith('AUTH PLAIN ')) { const [, u, p] = Buffer.from(line.slice(11), 'base64').toString().split('\0'); got.user = u; authed = u === login.user && p === login.pass; say(authed ? '235 ok' : '535 bad'); }
        else if (verb === 'MAIL') say(authed ? (got.push({ from: line }), '250 ok') : '530 auth first');
        else if (verb === 'RCPT') { got.at(-1).to = line; say('250 ok'); }
        else if (verb === 'DATA') { data = []; say('354 go'); }
        else if (verb === 'QUIT') { say('221 bye'); c.end(); }
        else say('502 no');
      }
    });
    c.on('error', () => {});
  });
  return new Promise((ok) => server.listen(0, '127.0.0.1', () => ok({ got, port: server.address().port, close: () => server.close() })));
}

test('sends through the mailbox with AUTH LOGIN: from the business, text and invite intact, a lone dot line safe', async () => {
  const s = await fakeSmtp({ user: 'hello@juniper.test', pass: 'pw' });
  try {
    const r = await run({ port: s.port, login: { user: 'hello@juniper.test', pass: 'pw' }, ics: { method: 'REQUEST', body: 'BEGIN:VCALENDAR\r\nEND:VCALENDAR' } });
    assert.deepEqual(r, { ok: true });
    const m = s.got[0];
    assert.match(m.from, /^MAIL FROM:<hello@juniper\.test>$/);
    assert.match(m.to, /^RCPT TO:<jess@example\.com>$/);
    assert.match(m.raw, /^From: "Studio Sol" <hello@juniper\.test>$/m);
    assert.match(m.raw, /^Reply-To: <mara@studio\.test>$/m);
    assert.match(m.raw, /^Subject: Your booking with Studio Sol$/m);
    assert.equal(part(m.raw, 'text/plain'), 'Jess,\n\nSee you Thursday at 10:00 am. Café on the corner.\n.\nStudio Sol');
    assert.equal(part(m.raw, 'text/calendar'), 'BEGIN:VCALENDAR\r\nEND:VCALENDAR');
  } finally { s.close(); }
});

test('AUTH PLAIN when offered; non-ASCII names encoded; a header injection attempt stays on one line', async () => {
  const s = await fakeSmtp({ user: 'u', pass: 'p' }, 'PLAIN LOGIN');
  try {
    assert.deepEqual(await run({ port: s.port, login: { user: 'u', pass: 'p' }, fromName: 'Café Sol', subject: 'Hi\r\nBcc: everyone@example.com' }), { ok: true });
    const raw = s.got[0].raw;
    assert.match(raw, /^From: =\?UTF-8\?B\?[A-Za-z0-9+/=]+\?= <hello@juniper\.test>$/m); // encoded words never inside quotes (RFC 2047)
    const long = s.got.length;
    await run({ port: s.port, login: { user: 'u', pass: 'p' }, subject: 'Réservé: Coupe et couleur avec Mara, jeudi 4 mars à 10 h 30' });
    const folded = /^Subject: ((?:.*\r\n )*.*)$/m.exec(s.got[long].raw)[1];
    assert.ok(folded.split('\r\n ').every((w) => /^=\?UTF-8\?B\?[A-Za-z0-9+/=]+\?=$/.test(w) && w.length <= 75), folded);
    const decoded = folded.split('\r\n ').map((w) => Buffer.from(w.slice(10, -2), 'base64').toString()).join('');
    assert.equal(decoded, 'Réservé: Coupe et couleur avec Mara, jeudi 4 mars à 10 h 30');
    assert.doesNotMatch(raw, /^Bcc:/m);
    assert.match(raw, /^Subject: Hi Bcc: everyone@example\.com$/m);
  } finally { s.close(); }
});

test('a refused login sends nothing and opens one Needs review item with the server\'s reason', async () => {
  const s = await fakeSmtp({ user: 'u', pass: 'right' });
  try {
    const r = await run({ port: s.port, login: { user: 'u', pass: 'wrong' } });
    assert.equal(r.notSent, true);
    assert.equal(s.got.length, 0);
    await run({ port: s.port, login: { user: 'u', pass: 'wrong' } });
    const rows = await db.prepare("SELECT message FROM reviews WHERE kind = 'mail_failed'").all();
    assert.equal(rows.results.length, 1);
    assert.match(rows.results[0].message, /mailbox at 127\.0\.0\.1 are failing: AUTH: 535 5\.7\.8 Authentication credentials invalid/);
  } finally { s.close(); }
});
