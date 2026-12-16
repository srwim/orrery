// Modules: parts of Orrery a page's owner turns on or off in Setup, Modules. Off hides the part everywhere: the side
// panel, Setup, the app's pages and the public endpoints. The setup guide switches them to suit the kind of business
// chosen; a page made before modules existed keeps everything it had (memberships and orders on).
const parse = (s) => { try { return JSON.parse(s || 'null'); } catch { return null; } };

const NO_MEMBERS = ['stays', 'venues', 'courier', 'moving', 'party', 'publishing'];
export const MODULES = [
  { k: 'clients', name: 'Clients', blurb: 'Everyone who books, orders, joins or asks for a quote: their history, leads, a quote pipeline, email and marketing email.', nav: ['Clients', '/app/clients'],
    dflt: () => true },
  { k: 'memberships', name: 'Memberships', blurb: 'Plans with member prices, included visits, members-only services and a member code.', nav: ['Members', '/app/members'],
    dflt: (trade) => !NO_MEMBERS.includes(trade) },
  { k: 'orders', name: 'Orders and forms', blurb: 'Services ordered with no calendar: samples to test, applications and verification forms, moved along on the Orders board.', nav: ['Orders', '/app/orders'],
    dflt: (trade) => ['labs', 'custom'].includes(trade) },
  { k: 'invoices', name: 'Invoices', blurb: 'Pay by invoice for the services and memberships you allow, due in the days you set.',
    dflt: (trade) => trade === 'labs' },
  { k: 'sponsorships', name: 'Sponsorships', blurb: 'Sell a newsletter\'s placements by the issue: sponsors write copy, pick dates and pay; you approve before it runs.', nav: ['Sponsors', '/app/sponsors'],
    dflt: (trade) => trade === 'publishing' }
];
const BY = Object.fromEntries(MODULES.map((m) => [m.k, m]));
const LEGACY = { clients: true, memberships: true, orders: true, sponsorships: false }; // a page from before modules: nothing it had goes away

/** Is this module on for the page? Invoices are on when the page has days to pay. */
export function isOn(biz, k) {
  if (!biz) return false;
  if (k === 'invoices') return biz.invoice_days > 0;
  const saved = parse(biz.modules);
  return saved && k in saved ? !!saved[k] : LEGACY[k];
}
/** Marketing email settings (src/crm.js): { on, address, ask, sync, list, listName, error }. */
export const marketing = (biz) => ({ on: false, address: '', ask: '', sync: '', list: '', listName: '', error: '', ...(parse(biz.marketing) || {}) });
/** Marketing email is on when the owner turned it on and gave a postal address, and the Clients module is on. */
export const marketingOn = (biz) => { const s = marketing(biz); return !!(s.on && s.address && isOn(biz, 'clients')); };
/** The words beside the unticked box on the booking form. */
export const askText = (biz) => marketing(biz).ask || `Email me news and offers from ${biz.name}. I can unsubscribe any time.`;
/** The guide's defaults for a kind of business: { memberships, orders, invoices, sponsorships }. */
export const defaultsFor = (trade) => Object.fromEntries(MODULES.map((m) => [m.k, m.dflt(trade)]));
/** Statements that set modules to `want` (missing keys keep their state). Invoices keep their days, or take 30. */
export function setStatements(db, biz, want) {
  const saved = { ...Object.fromEntries(MODULES.filter((m) => m.k !== 'invoices').map((m) => [m.k, isOn(biz, m.k)])), ...want };
  delete saved.invoices;
  const out = [db.prepare('UPDATE businesses SET modules = ? WHERE id = ?').bind(JSON.stringify(saved), biz.id)];
  if ('invoices' in want && !!want.invoices !== isOn(biz, 'invoices')) out.push(db.prepare('UPDATE businesses SET invoice_days = ? WHERE id = ?').bind(want.invoices ? 30 : 0, biz.id));
  if (want.sponsorships === false) out.push(db.prepare('UPDATE businesses SET sponsorships = 0 WHERE id = ?').bind(biz.id)); // off closes the sponsor page too
  return out;
}

/** Why a module can't be turned off right now, or '' when it can. Turning off never strands someone mid-way. */
export async function blocker(env, biz, k, today) {
  const one = (sql, ...b) => env.DB.prepare(sql).bind(...b).first();
  if (k === 'memberships') {
    const n = (await one("SELECT COUNT(*) AS n FROM members WHERE business_id = ? AND status IN ('active', 'pending', 'past_due')", biz.id)).n;
    return n ? `${n} membership${n === 1 ? ' is' : 's are'} still running. End ${n === 1 ? 'it' : 'them'} on the Members page first.` : '';
  }
  if (k === 'orders') {
    const s = await env.DB.prepare("SELECT name FROM services WHERE business_id = ? AND active = 1 AND json_extract(opts, '$.unit') = 'order'").bind(biz.id).all();
    if (s.results.length) return `These are ordered services: ${s.results.map((x) => x.name).join(', ')}. Change how they're booked, or turn them off, first.`;
    const o = await one("SELECT COUNT(*) AS n FROM orders WHERE business_id = ? AND status NOT IN ('closed', 'cancelled', 'held')", biz.id);
    return o.n ? `${o.n} order${o.n === 1 ? ' is' : 's are'} still open. Close ${o.n === 1 ? 'it' : 'them'} on the Orders board first.` : '';
  }
  if (k === 'sponsorships') {
    const c = await one("SELECT COUNT(*) AS n FROM campaigns WHERE business_id = ? AND status IN ('held', 'invoiced', 'paid', 'approved') AND end_date >= ?", biz.id, today);
    return c.n ? `${c.n} sponsor campaign${c.n === 1 ? ' is' : 's are'} booked or running. Let ${c.n === 1 ? 'it' : 'them'} finish, or reject ${c.n === 1 ? 'it' : 'them'} on the Sponsors page, first.` : '';
  }
  if (k === 'clients') {
    const b = await one("SELECT COUNT(*) AS n FROM blasts WHERE business_id = ? AND status = 'sending'", biz.id);
    return b.n ? 'A marketing email is still going out. Let it finish, or stop it under Clients, Marketing email, first.' : '';
  }
  return ''; // invoices: open ones are still followed up; new orders just stop offering it
}

/** The part of a staff URL that belongs to a module that is off, if any. */
export const offRoute = (biz, path) => MODULES.find((m) => m.nav && (path === m.nav[1] || path.startsWith(m.nav[1] + '/')) && !isOn(biz, m.k)) || null;
export const moduleName = (k) => BY[k]?.name || k;
