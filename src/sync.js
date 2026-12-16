// Marketing consent to the business's own Mailchimp audience or HubSpot account (set up under Clients, Marketing
// email). Kept apart from src/crm.js so privacy.js can unsubscribe someone whose details are deleted.
import { unseal } from './util.js';
import { marketing as settings } from './modules.js';

const split = (name) => { const [first, ...rest] = String(name || '').trim().split(/\s+/); return { first: first || '', last: rest.join(' ') }; };
const mcBase = (env, key) => env.MAILCHIMP_API || `https://${(/-(\w+)$/.exec(key) || [])[1] || 'us1'}.api.mailchimp.com`;
const mcAuth = (key) => ({ authorization: `Basic ${btoa(`orrery:${key}`)}`, 'content-type': 'application/json' });
const hsBase = (env) => env.HUBSPOT_API || 'https://api.hubapi.com';
const hsAuth = (key) => ({ authorization: `Bearer ${key}`, 'content-type': 'application/json' });

/** Is the key good? Mailchimp: the audience exists (returns its name). HubSpot: contacts can be read. */
export async function checkSync(env, s, key) {
  try {
    if (s.sync === 'mailchimp') {
      if (!/-\w+$/.test(key)) return { error: 'That doesn\'t look like a Mailchimp API key: it ends with a dash and your data centre, such as -us21.' };
      const r = await fetch(`${mcBase(env, key)}/3.0/lists/${encodeURIComponent(s.list)}?fields=name`, { headers: mcAuth(key) });
      if (r.status === 401) return { error: 'Mailchimp didn\'t accept that API key.' };
      if (r.status === 404) return { error: 'Mailchimp has no audience with that ID on this account.' };
      if (!r.ok) return { error: `Mailchimp answered ${r.status}. Try again.` };
      return { name: (await r.json()).name || '' };
    }
    const r = await fetch(`${hsBase(env)}/crm/v3/objects/contacts?limit=1`, { headers: hsAuth(key) });
    if (r.status === 401) return { error: 'HubSpot didn\'t accept that token.' };
    if (r.status === 403) return { error: 'That private app is missing the crm.objects.contacts.write scope.' };
    if (!r.ok) return { error: `HubSpot answered ${r.status}. Try again.` };
    return {};
  } catch { return { error: 'Couldn\'t reach the service. Try again.' }; }
}

/** Send consent to the business's own list. { error, partial }: partial means some went across and the rest were refused. */
export async function push(env, s, key, rows) {
  if (s.sync === 'mailchimp') {
    const r = await fetch(`${mcBase(env, key)}/3.0/lists/${encodeURIComponent(s.list)}`, { method: 'POST', headers: mcAuth(key), body: JSON.stringify({ update_existing: true,
      members: rows.map((x) => ({ email_address: x.email, status: x.marketing ? 'subscribed' : 'unsubscribed', merge_fields: { FNAME: split(x.name).first, LNAME: split(x.name).last } })) }) });
    if (!r.ok) return { error: r.status === 401 ? 'Mailchimp no longer accepts the API key: connect again.' : `Mailchimp answered ${r.status}; trying again in 5 minutes.` };
    const d = await r.json();
    return d.error_count ? { partial: true, error: `Mailchimp refused ${d.error_count}: ${d.errors?.[0]?.email_address || ''} ${d.errors?.[0]?.error || ''}`.trim() } : {};
  }
  const subs = rows.filter((x) => x.marketing), outs = rows.filter((x) => !x.marketing);
  if (subs.length) {
    const r = await fetch(`${hsBase(env)}/crm/v3/objects/contacts/batch/upsert`, { method: 'POST', headers: hsAuth(key), body: JSON.stringify({
      inputs: subs.map((x) => ({ idProperty: 'email', id: x.email, properties: { email: x.email, firstname: split(x.name).first, lastname: split(x.name).last } })) }) });
    if (!r.ok) return { error: r.status === 401 ? 'HubSpot no longer accepts the token: connect again.' : `HubSpot answered ${r.status} adding contacts; trying again in 5 minutes.` };
  }
  let refused = 0;
  for (const x of outs) {
    const r = await fetch(`${hsBase(env)}/communication-preferences/v4/statuses/${encodeURIComponent(x.email)}/unsubscribe-all?channel=EMAIL`, { method: 'POST', headers: hsAuth(key) });
    if (!r.ok) refused++;
  }
  return refused ? { partial: true, error: `HubSpot refused ${refused} unsubscribe${refused === 1 ? '' : 's'}: the private app needs the communication_preferences.write scope. Unsubscribe them in HubSpot too.` } : {};
}

/** Before a client's details are deleted: unsubscribe them from the business's own list, so the list forgets them too. */
export async function forget(env, c) {
  if (!c.marketing) return;
  const biz = await env.DB.prepare('SELECT marketing, marketing_key FROM businesses WHERE id = ?').bind(c.business_id).first();
  if (!biz?.marketing_key || !settings(biz).sync) return;
  try { await push(env, settings(biz), await unseal(env.SIGNING_KEY, biz.marketing_key), [{ ...c, marketing: 0 }]); } catch (e) { console.log(`[crm] forget: ${e.message}`); }
}
