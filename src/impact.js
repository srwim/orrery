// Impact: what AROK.AI's tools measurably did, and what that is worth under stated, sourced assumptions.
// Counts come only from Orrery's own tables and GitHub's public release counters. AROK sends no telemetry;
// nothing here identifies a person or a business, and business-derived figures stay hidden until enough
// businesses contribute that no single one can be read off the totals.
import { esc } from './util.js';

export const MIN_BUSINESSES = 3;
const SCENARIOS = ['low', 'expected', 'high'];
const BLS_RECEPTION = 'https://www.bls.gov/ooh/office-and-administrative-support/receptionists.htm';
const BLS_SUPPORT = 'https://www.bls.gov/ooh/computer-and-information-technology/computer-support-specialists.htm';

/** Every number the estimate depends on that is not measured. Low and high bracket the expected value. */
export const ASSUMPTIONS = {
  booking_minutes: {
    low: 62 / 60, expected: 106 / 60, high: 232 / 60, unit: 'minutes of staff time per booking taken by phone',
    source: 'Stopwatch-timed appointment calls in one practice: 62 s (experienced staff), 106 s (average), 232 s (without a scripted opener). Counts only the call, not confirmations, reminders or reschedules.',
    url: 'https://www.aafp.org/pubs/fpm/issues/2008/0500/oa1.html'
  },
  staff_hourly: { low: 18.27, expected: 18.27, high: 18.27, unit: 'USD per staff hour', source: 'BLS median hourly wage, receptionists, May 2025. Wages only; no overhead.', url: BLS_RECEPTION },
  reminder_rr: {
    low: 1.03, expected: 1.14, high: 1.26, unit: 'attendance with a reminder ÷ attendance without',
    source: 'Cochrane review CD007458 (2013): text reminders vs none, RR 1.14 (95% CI 1.03 to 1.26). Orrery reminds by email and, when the client opts in, by text.',
    url: 'https://pubmed.ncbi.nlm.nih.gov/24310741/'
  },
  arok_retention: { low: 0.2, expected: 0.35, high: 0.5, unit: 'share of AROK installs still in use', source: 'Assumption. Never below the measured count of installs that downloaded the latest update.' },
  arok_issues: { low: 0.5, expected: 1, high: 2, unit: 'issues explained per active install per month', source: 'Assumption.' },
  arok_minutes: { low: 5, expected: 15, high: 30, unit: 'minutes saved per issue versus Task Manager, Event Viewer and searching', source: 'Assumption.' },
  support_hourly: { low: 30.24, expected: 30.24, high: 30.24, unit: 'USD per support hour', source: 'BLS median hourly wage, computer support specialists, May 2025.', url: BLS_SUPPORT }
};

/** Measured Orrery counts across real (non-showcase) businesses, US dollars only. */
export async function orreryCounts(db) {
  const b = await db.prepare(`SELECT
      COUNT(DISTINCT CASE WHEN b.status IN ('completed', 'no_show', 'cancelled') THEN b.business_id END) AS businesses,
      COALESCE(SUM(b.status IN ('completed', 'no_show', 'cancelled')), 0) AS handled,
      COALESCE(SUM(b.status IN ('completed', 'no_show') AND (b.notified & 3) != 0), 0) AS reminded,
      COALESCE(SUM(b.status = 'completed' AND (b.notified & 3) != 0), 0) AS reminded_kept,
      COALESCE(SUM(b.status = 'no_show'), 0) AS no_shows,
      COALESCE(ROUND(AVG(CASE WHEN b.status = 'completed' THEN b.price_cents END)), 0) AS avg_price_cents
    FROM bookings b JOIN businesses z ON z.id = b.business_id WHERE z.demo = 0 AND z.currency = 'usd'`).first();
  // Money a business kept when a client didn't show or cancelled late: deposits and charges, less refunds.
  const k = await db.prepare(`SELECT COALESCE(SUM(CASE WHEN p.kind IN ('now', 'balance') AND p.status = 'paid' THEN p.amount_cents
      WHEN p.kind = 'refund' AND p.status = 'refunded' THEN -p.amount_cents ELSE 0 END), 0) AS kept_cents
    FROM payments p JOIN bookings b ON b.id = p.booking_id JOIN businesses z ON z.id = b.business_id
    WHERE z.demo = 0 AND z.currency = 'usd' AND b.status IN ('no_show', 'cancelled')`).first();
  return { ...b, kept_cents: Math.max(0, k.kept_cents) };
}

/** Public GitHub download counters. AROK's updater fetches a .sha256 sidecar with every update, which
 *  people downloading by hand almost never do, so sidecar downloads count updates and installer
 *  downloads minus sidecar downloads count fresh installs. */
export async function releaseCounts(fetchFn, repo) {
  const r = await fetchFn(`https://api.github.com/repos/${repo}/releases?per_page=100`, {
    headers: { accept: 'application/vnd.github+json', 'user-agent': 'orrery-impact' }, cf: { cacheTtl: 3600, cacheEverything: true }
  });
  if (!r.ok) throw new Error(`GitHub ${repo}: HTTP ${r.status}`);
  const releases = (await r.json()).filter((x) => !x.draft && !x.prerelease);
  const sum = (rel, test) => rel.assets.filter((a) => test(a.name)).reduce((n, a) => n + a.download_count, 0);
  const isSha = (n) => n.endsWith('.sha256'), isBin = (n) => !isSha(n);
  const total = (test) => releases.reduce((n, rel) => n + sum(rel, test), 0);
  return { releases: releases.length, downloads: total(isBin), updates: total(isSha), latest_updates: releases[0] ? sum(releases[0], isSha) : 0 };
}

/** The formula. Pure: counts and assumptions in, ranged estimates out. */
export function estimate(counts, A = ASSUMPTIONS) {
  const range = (f) => Object.fromEntries(SCENARIOS.map((s) => [s, Math.round(f((name) => A[name][s]) * 10) / 10]));
  const out = {};
  const o = counts.orrery;
  if (o && !o.withheld) {
    const kept = o.reminded ? o.reminded_kept / o.reminded : 0; // measured attendance among reminded bookings
    // Without reminders attendance would have been kept / RR, so reminders saved reminded × kept × (1 - 1/RR) visits.
    const saved = (a) => o.reminded * kept * (1 - 1 / a('reminder_rr'));
    out.orrery = {
      staff_hours_saved: range((a) => o.handled * a('booking_minutes') / 60),
      staff_cost_saved_usd: range((a) => o.handled * a('booking_minutes') / 60 * a('staff_hourly')),
      no_shows_prevented: range(saved),
      revenue_recovered_usd: range((a) => saved(a) * o.avg_price_cents / 100),
      revenue_protected_usd: o.kept_cents / 100 // measured, not estimated
    };
  }
  const m = counts.arok_monitor;
  if (m) {
    const installs = Math.max(0, m.downloads - m.updates);
    const active = (a) => Math.max(m.latest_updates, installs * a('arok_retention'));
    const hours = (a) => active(a) * a('arok_issues') * a('arok_minutes') / 60;
    out.arok_monitor = {
      installs, active_installs: range(active),
      hours_saved_per_month: range(hours), cost_saved_per_month_usd: range((a) => hours(a) * a('support_hourly'))
    };
  }
  return out;
}

/** Counts plus estimates. A source that can't be read is reported as unavailable, never guessed. */
export async function impact(env, fetchFn = fetch) {
  const counts = {}, errors = [];
  try {
    const o = await orreryCounts(env.DB);
    counts.orrery = o.businesses >= MIN_BUSINESSES ? o : { businesses: o.businesses, withheld: true, reason: `shown once ${MIN_BUSINESSES} businesses have bookings` };
  } catch (e) { errors.push(`orrery: ${e.message}`); }
  for (const [key, repo] of [['arok_monitor', 'srwim/AROK-monitor'], ['arok_construct', 'srwim/AROK-Construct']]) {
    try { counts[key] = await releaseCounts(fetchFn, repo); } catch (e) { errors.push(e.message); }
  }
  return { generated: new Date().toISOString(), counts, estimates: estimate(counts), assumptions: ASSUMPTIONS, errors };
}

// ---------- the public page: figures first, then every assumption and its source ----------

const n = (x) => (Math.abs(x) < 10 && x % 1 ? x.toFixed(1) : Math.round(x).toLocaleString('en-US')); // small values keep a decimal
const usd = (x) => `$${n(x)}`;
const span = (r, f = n) => r.low === r.high ? f(r.expected) : `${f(r.expected)} <span class="muted">(${f(r.low)} to ${f(r.high)})</span>`;

/** The page body; the worker wraps it in the site shell. */
export function impactPage(d) {
  const { orrery: o, arok_monitor: m } = d.estimates, c = d.counts;
  const rows = (pairs) => `<dl class="impact">${pairs.map(([k, v]) => `<div><dt>${k}</dt><dd>${v}</dd></div>`).join('')}</dl>`;
  const orrerySection = o
    ? rows([
      ['Bookings handled without a phone call', n(c.orrery.handled)],
      ['Staff time saved', `${span(o.staff_hours_saved)} hours`],
      ['Staff cost saved', span(o.staff_cost_saved_usd, usd)],
      ['No-shows prevented by reminders', span(o.no_shows_prevented)],
      ['Revenue recovered from those visits', span(o.revenue_recovered_usd, usd)],
      ['Kept from no-shows and late cancellations (measured)', usd(o.revenue_protected_usd)]
    ])
    : `<p class="muted">${c.orrery ? `Figures appear once ${MIN_BUSINESSES} businesses have bookings, so no single business can be read off the totals.` : 'Unavailable right now.'}</p>`;
  const arokSection = m
    ? rows([
      ['Installs', n(m.installs)],
      ['In use (estimated)', span(m.active_installs)],
      ['Time saved per month', `${span(m.hours_saved_per_month)} hours`],
      ['Value of that time per month', span(m.cost_saved_per_month_usd, usd)]
    ])
    : '<p class="muted">Unavailable right now.</p>';
  const construct = c.arok_construct ? `<p>AROK Construct: ${n(c.arok_construct.downloads)} downloads.</p>` : '';
  const assumptions = Object.values(d.assumptions).map((a) => {
    const v = a.low === a.high ? +a.expected.toFixed(2) : `${+a.expected.toFixed(2)} (${+a.low.toFixed(2)} to ${+a.high.toFixed(2)})`;
    return `<li><strong>${v}</strong> ${esc(a.unit)}. <span class="muted">${esc(a.source)}${a.url ? ` <a href="${esc(a.url)}">Source</a>` : ''}</span></li>`;
  }).join('');
  const body = `<main class="wrap" style="max-width:760px;padding-block:56px;display:grid;gap:20px">
<h1 class="display" style="font-size:44px">What our tools saved</h1>
<p>Counts are measured. Savings are estimates: each shows the expected value and the range from our lowest to highest assumptions, all listed below with sources. AROK sends no telemetry; its counts are GitHub's public download counters.</p>
<h2>Orrery bookings</h2>${orrerySection}
<h2>AROK system monitor</h2>${arokSection}${construct}
<h2>How these are estimated</h2>
<ul class="impact-method">
<li>Staff time: bookings handled × minutes a phone booking takes.</li>
<li>No-shows prevented: reminded bookings × measured attendance × (1 − 1 ÷ reminder effect); recovered revenue values each at the average completed booking.</li>
<li>Kept revenue: deposits and charges actually collected on missed or late-cancelled bookings, less refunds.</li>
<li>AROK in use: installs × retention, never below installs that downloaded the latest update. Time saved: in use × issues a month × minutes per issue.</li>
</ul>
<h3>Assumptions</h3><ul class="impact-method">${assumptions}</ul>
<p class="muted">Updated ${esc(d.generated.slice(0, 10))}. <a href="/v1/impact">Raw data (JSON)</a></p>
</main>
<style>.impact{display:grid;gap:8px;margin:0}.impact div{display:flex;justify-content:space-between;gap:16px;border-bottom:1px solid var(--line);padding-block:8px}.impact dd{margin:0;text-align:right;font-variant-numeric:tabular-nums}.impact-method{display:grid;gap:8px;padding-left:20px}</style>`;
  return body;
}
