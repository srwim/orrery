// Test-only worker: runs Orrery's real mail code against a local SMTP server (no fake outbound, so sockets are real).
import { send } from '../src/mail.js';
import { seal } from '../src/util.js';
export default {
  async fetch(req, env) {
    const { login, port, ics, subject = 'Your booking with Studio Sol', fromName = 'Studio Sol' } = await req.json();
    const via = { id: 'biz1', biz_name: fromName, mail_url: `smtp://127.0.0.1:${port}`, mail_secret: await seal(env.SIGNING_KEY, JSON.stringify(login)), mail_from: 'hello@juniper.test' };
    return Response.json(await send(env, { via, to: 'jess@example.com', replyTo: 'mara@studio.test', subject, text: 'Jess,\n\nSee you Thursday at 10:00 am. Café on the corner.\n.\nStudio Sol', ics }));
  }
};
