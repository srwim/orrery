// What a service is, beyond a name, a length and a price: who or what is booked, how time works, where it happens,
// what the client tells you, and the extra rules. Stored as JSON in services.opts; Setup edits it in plain lines.
// Pure functions only: normalising, the plain-line formats Setup uses, and the price.

const int = (v, d, lo = 0, hi = 1e9) => { const n = Math.round(Number(v)); return Number.isFinite(n) ? Math.min(hi, Math.max(lo, n)) : d; };
const str = (v, max = 200) => String(v ?? '').trim().slice(0, max);
const DAYS = ['sun', 'mon', 'tue', 'wed', 'thu', 'fri', 'sat'];
const DAY_NAMES = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'];

/** Every option with its default, so code never has to guess. */
export const SKU = /^[A-Z0-9-]{1,32}$/;   // letters, digits and hyphens: GOV-101
export function serviceOpts(raw) {
  let o = {};
  try { o = typeof raw === 'string' ? JSON.parse(raw || '{}') : raw || {}; } catch { o = {}; }
  return {
    who: Array.isArray(o.who) && o.who.length ? o.who.map(String) : null,   // eligible people or resources; null: every person
    label: str(o.label, 30),                                                 // what the bookable is called on the page: Court, Room, Van
    also: Array.isArray(o.also) && o.also.length ? o.also.map(String) : null, // resources booked alongside (a court with the coach); one of them must be free too
    tiers: (o.tiers || []).map((t) => ({ minutes: int(t.minutes, 60, 5, 24 * 60), cents: int(t.cents, 0) })).sort((a, b) => a.minutes - b.minutes),  // prices by length; replaces chosen length steps
    pack: o.pack && int(o.pack.count, 0) > 1 ? { count: int(o.pack.count, 10, 2, 200), cents: int(o.pack.cents, 0), days: int(o.pack.days, 120, 1, 1095) } : null,
    sale: o.sale && /^\d{4}-\d{2}-\d{2}$/.test(o.sale.until) && int(o.sale.cents, -1) >= 0 ? { cents: int(o.sale.cents, 0), from: /^\d{4}-\d{2}-\d{2}$/.test(o.sale.from) ? o.sale.from : '', until: o.sale.until } : null,  // a sale price from one day through another, in the business's zone
    waitlist: !!o.waitlist,
    membersOnly: !!o.membersOnly,                                            // only members can book it
    plans: Array.isArray(o.plans) ? o.plans.map(String) : [],               // only members on these plans can book it (implies membersOnly)
    hidden: !!o.hidden,                                                      // not shown to anyone who can't book it
    off: !!o.off,                                                            // turned off in the page editor: kept, but not on the booking page
    preview: !!o.preview,                                                    // the client sees the filled form before submitting
    form: !!o.form,                                                          // an order with no sample: a verification, an application (submitted, in review, reviewed)
    digital: !!o.digital && !o.form,                                         // bought online and delivered by email or another system (a course, a download): no labels, nothing to send
    invoice: !!o.invoice,                                                    // members whose plan allows it may pay this by invoice (when the business takes invoices)
    sku: SKU.test(String(o.sku || '').toUpperCase()) ? String(o.sku).toUpperCase() : undefined, // another system (a course platform) reads these orders by SKU from the order feed
    memberCents: o.memberCents == null || o.memberCents === '' ? null : int(o.memberCents, 0),   // members' price, in place of the plan's percent off
    category: str(o.category, 40),                                           // the tab it sits under on the booking page
    meet: ['in_person', 'video', 'bridge', 'own'].includes(o.meet) ? o.meet : '', // how it happens; empty: the business's setting
    leader: o.leader ? String(o.leader) : null,                              // the person who leads every class: busy at its set times
    unit: ['slot', 'night', 'session', 'order'].includes(o.unit) ? o.unit : 'slot',   // order: bought with no calendar
    orderNote: str(o.orderNote, 2000),                                       // what to do after ordering: where to send samples
    shareResults: !!o.shareResults,                                          // clients may turn on a public link to their results
    flexMax: int(o.flexMax, 0, 0, 24 * 60),                                  // longest length a client can choose; 0: fixed
    flexStep: int(o.flexStep, 30, 5, 240),
    extraCents: int(o.extraCents, 0),                                        // per flexStep beyond the base length
    starts: o.starts && typeof o.starts === 'object' ? Object.fromEntries(Object.entries(o.starts).map(([d, l]) => [d, (l || []).map((m) => int(m, 0, 0, 1439))])) : null,
    window: int(o.window, 0, 0, 12 * 60),                                    // arrival window
    partyMax: int(o.partyMax, 1, 1, 500),
    perPerson: !!o.perPerson,
    peak: (o.peak || []).map((p) => ({ days: (p.days || []).map((d) => int(d, 0, 0, 6)), from: int(p.from, 0, 0, 1440), to: int(p.to, 1440, 0, 1440), cents: int(p.cents, 0) })),
    place: ['here', 'client', 'route'].includes(o.place) ? o.place : 'here',
    mileCents: int(o.mileCents, 0),
    freeMiles: int(o.freeMiles, 0),
    driveMinutes: int(o.driveMinutes, 30, 0, 600),                           // a drive estimate when there's no maps key
    fields: uniqueIds((o.fields || []).map(field).filter(Boolean).slice(0, 40)),
    nightsMin: int(o.nightsMin, 1, 1, 60),
    nightsMax: int(o.nightsMax, 28, 1, 365),
    checkin: int(o.checkin, 960, 0, 1439),
    checkout: int(o.checkout, 660, 0, 1439),
    holdCents: int(o.holdCents, 0),                                          // damage hold; for each one when priced per person or item
    fees: (o.fees || []).map((f) => ({ label: str(f.label, 60), cents: int(f.cents, 0) })).filter((f) => f.label && f.cents),
    waiver: str(o.waiver, 8000),
    repeatMax: int(o.repeatMax, 0, 0, 26),
    sessions: (o.sessions || []).map((x, i) => ({ id: str(x.id || `s${i + 1}`, 20), label: str(x.label, 80), start: /^\d{4}-\d{2}-\d{2}$/.test(x.start) ? x.start : '', days: int(x.days, 1, 1, 60), from: int(x.from, 540, 0, 1439), to: int(x.to, 900, 1, 1440) })).filter((x) => x.start),
    guardian: !!o.guardian
  };
}

/** Long questions can start the same way ("I calculated the ..."); each answer needs its own key. */
function uniqueIds(fields) {
  const seen = new Set();
  for (const f of fields) { let i = f.id, n = 2; while (seen.has(i)) i = `${f.id.slice(0, 26)}_${n++}`; seen.add(i); f.id = i; }
  return fields;
}
function field(f) {
  if (!f || !str(f.label)) return null;
  // multi: tick any of the options (each can carry a price); long: a paragraph.
  const type = ['number', 'choice', 'multi', 'check', 'text', 'long', 'address'].includes(f.type) ? f.type : 'text';
  const mc = (v) => v == null || v === '' ? null : int(v, 0);
  return {
    id: str(f.id || f.label.toLowerCase().replace(/[^a-z0-9]+/g, '_'), 30), label: str(f.label, 200), type, required: f.required !== false && type !== 'check',
    unit: str(f.unit, 12), max: f.max == null ? null : int(f.max, null), quoteOver: f.quoteOver == null ? null : int(f.quoteOver, null),
    perUnitCents: int(f.perUnitCents, 0), memberPerUnitCents: mc(f.memberPerUnitCents), free: int(f.free, 0), cents: int(f.cents, 0), minutes: int(f.minutes, 0, 0, 24 * 60),
    section: str(f.section, 60), note: str(f.note, 300),                     // a heading above it; a line of help under it
    mustTick: type === 'check' && !!f.mustTick,                              // a check that has to be ticked: "I have double-checked each entry"
    plans: Array.isArray(f.plans) ? f.plans.map(String) : [],               // only members on these plans see it
    options: (f.options || []).map((x) => ({ label: str(x.label, 60), group: str(x.group, 40), cents: int(x.cents, 0), memberCents: mc(x.memberCents), pct: int(x.pct, 0, 0, 500), minutes: int(x.minutes, 0, 0, 24 * 60), refuse: !!x.refuse, quote: !!x.quote })).filter((x) => x.label)
  };
}

// ---- Plain lines for Setup -------------------------------------------------------------------------------------
const money = (c) => `$${(c / 100).toFixed(c % 100 ? 2 : 0)}`;
const toCents = (s) => Math.round(parseFloat(String(s).replace(/[$,]/g, '')) * 100);
const hm = (m) => { const h = Math.floor(m / 60), mm = m % 60; return `${h % 12 || 12}:${String(mm).padStart(2, '0')} ${h < 12 || h === 24 ? 'am' : 'pm'}`; };
/** "6 pm", "6:30pm", "18:00", "noon" to minutes after midnight. */
export function parseTime(s) {
  const t = String(s).trim().toLowerCase();
  if (t === 'noon') return 720;
  if (t === 'midnight') return 1440;
  const m = /^(\d{1,2})(?::(\d{2}))?\s*(am|pm)?$/.exec(t);
  if (!m) return null;
  let h = +m[1]; const mm = +(m[2] || 0);
  if (m[3] === 'pm' && h < 12) h += 12;
  if (m[3] === 'am' && h === 12) h = 0;
  return h <= 24 && mm < 60 ? h * 60 + mm : null;
}
/** "Mon-Fri", "Sat, Sun", "Tue" to weekday numbers. */
export function parseDays(s) {
  const out = new Set();
  for (const part of String(s).toLowerCase().split(/[,\s]+/).filter(Boolean)) {
    const [a, b] = part.split('-').map((x) => DAYS.indexOf(x.slice(0, 3)));
    if (a < 0) continue;
    if (b == null || b < 0) { out.add(a); continue; }
    for (let d = a; ; d = (d + 1) % 7) { out.add(d); if (d === b) break; }
  }
  return [...out].sort();
}
const fmtDays = (days) => days.length === 7 ? 'Every day' : days.map((d) => DAY_NAMES[d]).join(', ');

/** Fixed start times: one line per day group, "Mon, Wed 6 pm, 7:30 pm". */
export function parseStarts(text) {
  const out = {};
  for (const line of String(text).split('\n').map((l) => l.trim()).filter(Boolean)) {
    const m = /^([a-z ,-]+?)\s+(\d.*)$/i.exec(line);
    if (!m) throw new Error(`Start times: write a day and times, like "Mon, Wed 6 pm" (got "${line}")`);
    const times = m[2].split(',').map(parseTime);
    if (times.some((t) => t == null)) throw new Error(`Start times: couldn't read the times in "${line}"`);
    for (const d of parseDays(m[1])) out[d] = [...new Set([...(out[d] || []), ...times])].sort((a, b) => a - b);
  }
  return Object.keys(out).length ? out : null;
}
export const formatStarts = (starts) => !starts ? '' : Object.entries(starts).map(([d, l]) => `${DAY_NAMES[d]} ${l.map(hm).join(', ')}`).join('\n');

/** Peak prices: "Mon-Fri 5 pm to 10 pm $60". */
export function parsePeak(text) {
  return String(text).split('\n').map((l) => l.trim()).filter(Boolean).map((line) => {
    const m = /^([a-z ,-]+?)\s+(\S+(?:\s*[ap]m)?)\s+to\s+(\S+(?:\s*[ap]m)?)\s+\$?([\d.,]+)$/i.exec(line);
    const from = m && parseTime(m[2]), to = m && parseTime(m[3]);
    if (!m || from == null || to == null) throw new Error(`Peak prices: write "Mon-Fri 5 pm to 10 pm $60" (got "${line}")`);
    return { days: parseDays(m[1]), from, to, cents: toCents(m[4]) };
  });
}
export const formatPeak = (peak) => peak.map((p) => `${fmtDays(p.days)} ${hm(p.from)} to ${hm(p.to)} ${money(p.cents)}`).join('\n');

/** Sessions (camps, courses): "2027-06-14, 5 days, 9 am to 3 pm, Week 1: Explorers". */
export function parseSessions(text) {
  return String(text).split('\n').map((l) => l.trim()).filter(Boolean).map((line, i) => {
    const m = /^(\d{4}-\d{2}-\d{2}),\s*(\d+)\s*days?,\s*(.+?)\s+to\s+([^,]+?)(?:,\s*(.+))?$/i.exec(line);
    const from = m && parseTime(m[3]), to = m && parseTime(m[4]);
    if (!m || from == null || to == null) throw new Error(`Sessions: write "2027-06-14, 5 days, 9 am to 3 pm, Week 1" (got "${line}")`);
    return { id: `s${i + 1}`, start: m[1], days: +m[2], from, to, label: m[5] || '' };
  });
}
export const formatSessions = (list) => list.map((x) => `${x.start}, ${x.days} day${x.days === 1 ? '' : 's'}, ${hm(x.from)} to ${hm(x.to)}${x.label ? `, ${x.label}` : ''}`).join('\n');

/**
 * Questions on the booking form, one per line:
 *   Weight | number | lb | max 150 | quote over 100 | $0.50 per lb over 20
 *   Item type | choice | Parcel, Pallet +$40, Furniture +$60 +30 min, Hazardous (no), Piano (quote)
 *   Tests | multi | AATCC TM100 +$315 member $220, ISO 22196 +$278 member $195
 *   Priority | choice | Normal, Rush +30% | for Corporate
 *   Stairs at dropoff | check | +$25 +15 min
 *   Gate code | text | optional | note On the keypad by the door
 *   Sample identification | long
 * A line "## Application settings" puts a heading above the questions after it.
 * `plans` ({ name: id }) turns "for Corporate, Laboratory" into plan ids.
 */
export function parseFields(text, plans = {}) {
  let section = '';
  return String(text).split('\n').map((l) => l.trim()).filter(Boolean).map((line) => {
    if (line.startsWith('##')) { section = line.replace(/^#+/, '').trim(); return null; }
    const parts = line.split('|').map((x) => x.trim());
    const [label, type = 'text'] = parts, rest = parts.slice(2), f = { label, type: type.toLowerCase(), required: true, options: [], section };
    section = '';
    if (!label || !['number', 'choice', 'multi', 'check', 'text', 'long'].includes(f.type)) throw new Error(`Questions: write "Label | number, choice, multi, check, text or long | ..." (got "${line}")`);
    for (const r of rest) {
      let m;
      if (/^optional$/i.test(r)) f.required = false;
      else if (/^required$/i.test(r) && f.type === 'check') f.mustTick = true;
      else if ((m = /^note\s+(.+)$/i.exec(r))) f.note = m[1];
      else if ((m = /^for\s+(.+)$/i.exec(r))) f.plans = m[1].split(',').map((n) => { const k = Object.keys(plans).find((x) => x.toLowerCase() === n.trim().toLowerCase()); if (!k) throw new Error(`Questions: there's no membership called "${n.trim()}"`); return plans[k]; });
      else if ((m = /^max\s+([\d.]+)$/i.exec(r))) f.max = +m[1];
      else if ((m = /^quote over\s+([\d.]+)$/i.exec(r))) f.quoteOver = +m[1];
      else if ((m = /^\$?([\d.,]+)\s+per\s+\S+(?:\s+over\s+([\d.]+))?(?:\s+member\s+\$?([\d.,]+))?$/i.exec(r))) { f.perUnitCents = toCents(m[1]); f.free = +(m[2] || 0); if (m[3]) f.memberPerUnitCents = toCents(m[3]); }
      else if (f.type === 'check' && /^[+$]/.test(r)) Object.assign(f, extras(r));
      else if (f.type === 'choice' || f.type === 'multi') {
        let group = '';
        f.options = r.split(',').map((o) => o.trim()).filter(Boolean).map((o) => { const g = /^\{([^}]+)\}\s*/.exec(o); if (g) group = g[1].trim(); return { ...option(g ? o.slice(g[0].length) : o), group }; });
      }
      else if (f.type === 'number' && !f.unit && /^[a-z]{1,12}$/i.test(r)) f.unit = r;
      else throw new Error(`Questions: couldn't read "${r}" in "${line}"`);
    }
    if ((f.type === 'choice' || f.type === 'multi') && !f.options.length) throw new Error(`Questions: list the choices for "${label}", separated by commas`);
    if (f.type === 'multi') f.required = f.required && !rest.some((r) => /^optional$/i.test(r));
    return field(f);
  }).filter(Boolean);
}
function extras(s) {
  const c = /\+\$([\d.,]+)/.exec(s), mi = /\+(\d+)\s*min/.exec(s), mc = /member\s+\$([\d.,]+)/i.exec(s), pc = /\+(\d+)\s*%/.exec(s);
  return { cents: c ? toCents(c[1]) : 0, minutes: mi ? +mi[1] : 0, ...(mc ? { memberCents: toCents(mc[1]) } : {}), ...(pc ? { pct: +pc[1] } : {}) };
}
function option(s) {
  const refuse = /\((no|not accepted)\)/i.test(s), quote = /\(quote\)/i.test(s);
  const label = s.replace(/\((no|not accepted|quote)\)/ig, '').replace(/member\s+\$[\d.,]+/i, '').replace(/\+\$[\d.,]+/, '').replace(/\+\d+\s*min/, '').replace(/\+\d+\s*%/, '').trim();
  return { label, refuse, quote, ...extras(s) };
}
export function formatFields(fields, plans = {}) {
  const names = Object.fromEntries(Object.entries(plans).map(([n, i]) => [i, n]));
  const plus = (x) => `${x.cents ? ` +${money(x.cents)}` : ''}${x.memberCents != null ? ` member ${money(x.memberCents)}` : ''}${x.pct ? ` +${x.pct}%` : ''}${x.minutes ? ` +${x.minutes} min` : ''}`;
  return fields.map((f) => `${f.section ? `## ${f.section}\n` : ''}${[f.label, f.type,
    ...(f.type === 'number' ? [f.unit, f.max != null ? `max ${f.max}` : '', f.quoteOver != null ? `quote over ${f.quoteOver}` : '', f.perUnitCents ? `${money(f.perUnitCents)} per ${f.unit || 'unit'}${f.free ? ` over ${f.free}` : ''}${f.memberPerUnitCents != null ? ` member ${money(f.memberPerUnitCents)}` : ''}` : ''] : []),
    ...(f.type === 'choice' || f.type === 'multi' ? [f.options.map((o, i) => `${o.group && o.group !== f.options[i - 1]?.group ? `{${o.group}} ` : ''}${o.label}${plus(o)}${o.refuse ? ' (no)' : o.quote ? ' (quote)' : ''}`).join(', ')] : []),
    ...(f.type === 'check' && (f.cents || f.minutes) ? [plus(f).trim()] : []),
    f.plans.length ? `for ${f.plans.map((i) => names[i] || i).join(', ')}` : '',
    !f.required && f.type !== 'check' ? 'optional' : '',
    f.mustTick ? 'required' : '',
    f.note ? `note ${f.note}` : ''
  ].filter(Boolean).join(' | ')}`).join('\n');
}
/** An answer in words, for emails, the order page and the preview: "Yes", "ISO 22196, JIS Z2801", "12 lb". Empty when unanswered. */
export function answerText(f, v) {
  if (v == null || v === '' || v === false || (Array.isArray(v) && !v.length)) return '';
  if (f.type === 'check') return 'Yes';
  if (Array.isArray(v)) return v.join(', ');
  return `${v}${f.unit ? ` ${f.unit}` : ''}`;
}

/** Prices by length: "2 hr $45", "90 min $60", "8 hr $110" per line. The lengths offered are exactly these. */
export function parseTiers(text) {
  return String(text).split('\n').map((l) => l.trim()).filter(Boolean).map((line) => {
    const m = /^(\d+(?:\.\d+)?)\s*(h|hr|hrs|hour|hours|m|min|mins|minutes)\s+\$?([\d.,]+)$/i.exec(line);
    if (!m) throw new Error(`Prices by length: write "2 hr $45" or "90 min $60" (got "${line}")`);
    return { minutes: Math.round(parseFloat(m[1]) * (/^h/i.test(m[2]) ? 60 : 1)), cents: toCents(m[3]) };
  }).sort((a, b) => a.minutes - b.minutes);
}
export const formatTiers = (tiers = []) => tiers.map((t) => `${t.minutes % 60 ? `${t.minutes} min` : `${t.minutes / 60} hr`} ${money(t.cents)}`).join('\n');

/** Fees added to every booking: "Cleaning fee $90" per line. */
export function parseFees(text) {
  return String(text).split('\n').map((l) => l.trim()).filter(Boolean).map((line) => {
    const m = /^(.+?)\s+\$?([\d.,]+)$/.exec(line);
    if (!m) throw new Error(`Fees: write "Cleaning fee $90" (got "${line}")`);
    return { label: m[1], cents: toCents(m[2]) };
  });
}
export const formatFees = (fees = []) => fees.map((f) => `${f.label} ${money(f.cents)}`).join('\n');

/** ZIP zones: "84102 84103 84111: $0" per line, optional label after the fee. */
export function parseZones(text) {
  return String(text).split('\n').map((l) => l.trim()).filter(Boolean).map((line) => {
    const m = /^([\d\s,]+):\s*\$?([\d.,]+)\s*(.*)$/.exec(line);
    if (!m) throw new Error(`ZIP zones: write "84102 84103: $15" (got "${line}")`);
    return { zips: m[1].split(/[\s,]+/).filter(Boolean), cents: toCents(m[2]), label: m[3].trim() };
  });
}
export const formatZones = (zones = []) => zones.map((z) => `${z.zips.join(' ')}: ${money(z.cents)}${z.label ? ` ${z.label}` : ''}`).join('\n');
export const zipOf = (address) => (String(address || '').match(/\b\d{5}\b/g) || []).pop() || null;

// ---- Price -------------------------------------------------------------------------------------------------------
/**
 * The price and its lines, from the service, the client's choices and where it happens.
 * len: chosen length in minutes; nights; qty: party size; answers: { fieldId: value };
 * trip: { miles, minutes, zoneCents, zoneLabel } from place.js. Returns { lines, total, extraMinutes, error, quote }.
 */
export function price(service, o, { len = service.minutes, nights = 0, qty = 1, answers = {}, start = null, weekday = null, minute = null, trip = null, plan = null, memberPrices = !!plan }) {
  const lines = [], surcharges = [];   // surcharges: percent extras (priority +30%), added after member pricing
  let error = null, quote = false, extraMinutes = 0, incomplete = null;
  const each = (x, list, member) => memberPrices && member != null ? member : list;   // a member's own price for an option, when their plan gets member prices
  if (o.unit === 'night') {
    const each = o.perPerson ? qty : 1;
    lines.push({ label: `${nights} night${nights === 1 ? '' : 's'} × ${money(service.price_cents)}${each > 1 ? ` × ${each}` : ''}`, cents: service.price_cents * nights * each });
  }
  else {
    const tier = o.tiers.find((t) => t.minutes === len);
    const pk = !tier && start != null && o.peak.find((p) => p.days.includes(weekday) && minute >= p.from && minute < p.to); // ponytail: peak prices don't apply to tiers
    const base = pk ? pk.cents : service.price_cents;
    const steps = o.flexMax && !tier ? Math.max(0, Math.round((len - service.minutes) / o.flexStep)) : 0;
    let cents = tier ? tier.cents : base + steps * o.extraCents;
    let label = tier || o.flexMax ? `${lengthText(len)}${pk ? ', peak' : ''}` : pk ? `${service.name}, peak` : service.regular_cents ? `${service.name}, sale` : service.name;
    if (o.perPerson && qty > 1) { label += ` × ${qty}`; cents *= qty; }
    if (cents || !o.fields.some((f) => f.type === 'multi')) lines.push({ label, cents });   // a price-list order: the ticked items are the price
  }
  for (const f of o.fields) {
    if (f.plans.length && !f.plans.includes(plan)) continue;   // a question only some members see
    const v = answers[f.id];
    const empty = v == null || v === '' || v === false || (Array.isArray(v) && !v.length);
    if (empty && f.mustTick) { incomplete = incomplete || `Tick "${f.label}".`; continue; }
    if (empty) { if (f.required && f.type !== 'check') incomplete = incomplete || `${f.type === 'choice' || f.type === 'multi' ? 'Choose' : 'Add'} ${f.label.charAt(0).toLowerCase()}${f.label.slice(1)}.`; continue; }
    if (f.type === 'number') {
      const n = Number(v);
      if (!Number.isFinite(n) || n < 0) { error = error || `${f.label}: enter a number.`; continue; }
      if (f.max != null && n > f.max) { error = error || `${f.label}: up to ${f.max}${f.unit ? ` ${f.unit}` : ''}. Ask for a quote for anything larger.`; quote = true; continue; }
      if (f.quoteOver != null && n > f.quoteOver) quote = true;
      const over = Math.max(0, n - f.free);
      const u = f.unit ? ` ${f.unit}` : '';
      if (f.perUnitCents && over) lines.push({ label: f.free ? `${f.label} over ${f.free}${u}: ${over}${u}` : `${f.label}: ${over}${u}`, cents: Math.round(over * each(f, f.perUnitCents, f.memberPerUnitCents)) });
    } else if (f.type === 'choice' || f.type === 'multi') {
      const picked = f.type === 'multi' ? (Array.isArray(v) ? v : [v]) : [v];
      for (const label of picked) {
        const opt = f.options.find((x) => x.label === label);
        if (!opt) { error = error || `${f.label}: pick from the choices.`; continue; }
        if (opt.refuse) { error = error || `${opt.label}: not something we can take.`; continue; }
        if (opt.quote) quote = true;
        const cents = each(opt, opt.cents, opt.memberCents);
        if (cents) lines.push({ label: f.type === 'multi' ? opt.label : `${f.label}: ${opt.label}`, cents });
        if (opt.pct) surcharges.push({ label: `${f.label}: ${opt.label}, +${opt.pct}%`, pct: opt.pct });
        extraMinutes += opt.minutes;
      }
    } else if (f.type === 'check') {
      if (f.cents) lines.push({ label: f.label, cents: f.cents });
      extraMinutes += f.minutes;
    }
  }
  for (const f of o.fees) lines.push({ label: f.label, cents: f.cents });
  if (trip) {
    if (trip.zoneCents) lines.push({ label: trip.zoneLabel || 'Travel', cents: trip.zoneCents });
    const billable = Math.max(0, (trip.miles || 0) - (o.place === 'client' ? o.freeMiles : 0));
    if (o.mileCents && billable > 0) lines.push({ label: `${o.place === 'route' ? 'Distance' : 'Travel'}, ${billable.toFixed(1)} mi`, cents: Math.round(billable * o.mileCents) });
  }
  return { lines, total: lines.reduce((a, l) => a + l.cents, 0), extraMinutes, error, quote, incomplete, surcharges };
}
/** Percent extras on what's due so far, after member pricing: the lines to add. */
export const surchargeLines = (list, total) => list.map((s) => ({ label: s.label, cents: Math.round(total * s.pct / 100) })).filter((l) => l.cents);
export const lengthText = (min) => { const h = Math.floor(min / 60), m = min % 60; return `${h ? `${h} hr` : ''}${h && m ? ' ' : ''}${m ? `${m} min` : ''}`; };

/** Opening hours: "Mon-Fri 9 am to 5 pm" per line. Returns { weekday: [opens, closes] } or null when empty. */
export function parseHours(text) {
  const out = {};
  for (const line of String(text).split('\n').map((l) => l.trim()).filter(Boolean)) {
    const m = /^([a-z ,-]+?)\s+(\S+(?:\s*[ap]m)?)\s+to\s+(\S+(?:\s*[ap]m)?)$/i.exec(line);
    const o = m && parseTime(m[2]), c = m && parseTime(m[3]);
    if (!m || o == null || c == null || c <= o) throw new Error(`Hours: write "Mon-Fri 9 am to 5 pm" (got "${line}")`);
    for (const d of parseDays(m[1])) out[d] = [o, c];
  }
  return Object.keys(out).length ? out : null;
}
export const formatHours = (h) => !h ? '' : Object.entries(h).map(([d, [o, c]]) => `${DAY_NAMES[d]} ${hm(o)} to ${hm(c)}`).join('\n');

/** Whether answers, distance or the time of day can raise the price. */
export const priceVaries = (o) => o.tiers.length > 1 || o.fields.some((f) => f.perUnitCents || f.cents || f.options.some((x) => x.cents || x.pct)) || o.place !== 'here' || o.peak.length > 0 || o.flexMax > 0;

/** The price in a few words, for the booking page's facts: "$180 a night", "from $35", "$30 for 1 hr, up to 3 hr". */
export function priceText(service, o, fmt) {
  const p = fmt(service.price_cents);
  if (o.unit === 'night') return `${p} a night${o.perPerson ? ' each' : ''}${o.nightsMin > 1 ? `, ${o.nightsMin} nights or more` : ''}`;
  if (o.unit === 'session') return `${p} ${o.perPerson ? 'a place' : 'a session'}`;
  if (o.unit === 'order') return `${priceVaries(o) ? 'from ' : ''}${p}${o.perPerson ? ' each' : ''}, ordered online`;
  const from = priceVaries(o) ? 'from ' : '';
  if (o.tiers.length) return o.tiers.map((t) => `${lengthText(t.minutes)} ${fmt(t.cents)}`).join(', ') + (o.perPerson ? ', each' : '');
  if (o.flexMax) return `${from}${p} for ${lengthText(service.minutes)}, up to ${lengthText(o.flexMax)}`;
  return `${from}${p}${o.perPerson ? ' a person' : ''}, ${lengthText(service.minutes)}${o.window ? ` (arrival in a ${lengthText(o.window)} window)` : ''}`;
}

/** How a service happens: its own setting, else the business default. */
const meetRaw = (biz, service) => service?.o?.meet || (biz.video ? 'video' : biz.call_mode && biz.call_mode !== 'off' ? biz.call_mode : 'in_person');
/** A bridged call needs a Twilio number; without one, staff call the client themselves. */
export const meetOf = (biz, service) => { const m = meetRaw(biz, service); return m === 'bridge' && !biz.twilio_from ? 'own' : m; };
/** SQL for a booking's call_mode and video, from its service (s) and business (z), so every query sees the service's own setting. */
export const MODE_SQL = `CASE COALESCE(json_extract(s.opts, '$.meet'), '') WHEN '' THEN (CASE WHEN z.call_mode = 'bridge' AND z.twilio_from IS NULL THEN 'own' ELSE z.call_mode END) WHEN 'bridge' THEN (CASE WHEN z.twilio_from IS NULL THEN 'own' ELSE 'bridge' END) WHEN 'own' THEN 'own' ELSE 'off' END AS call_mode,
  CASE COALESCE(json_extract(s.opts, '$.meet'), '') WHEN '' THEN z.video WHEN 'video' THEN 1 ELSE 0 END AS video`;
