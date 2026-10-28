// Time-zone helpers on Intl only (no libraries). All instants are Unix seconds.
const DOW = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'];
const MONTHS = ['January', 'February', 'March', 'April', 'May', 'June', 'July', 'August', 'September', 'October', 'November', 'December'];
const fmtCache = new Map();

function parts(ts, tz) {
  let f = fmtCache.get(tz);
  if (!f) {
    f = new Intl.DateTimeFormat('en-US', { timeZone: tz, hourCycle: 'h23', year: 'numeric', month: 'numeric', day: 'numeric', hour: 'numeric', minute: 'numeric', second: 'numeric', weekday: 'short' });
    fmtCache.set(tz, f);
  }
  const o = {};
  for (const p of f.formatToParts(new Date(ts * 1000))) o[p.type] = p.value;
  return { y: +o.year, m: +o.month, d: +o.day, h: +o.hour % 24, mi: +o.minute, s: +o.second, wd: DOW.indexOf(o.weekday) };
}

/** Minutes the zone is ahead of UTC at instant ts (Denver in winter: -420). */
export function offsetMin(ts, tz) {
  const p = parts(ts, tz);
  return (Date.UTC(p.y, p.m - 1, p.d, p.h, p.mi, p.s) / 1000 - ts) / 60;
}

/** The instant of a wall-clock time: date 'YYYY-MM-DD' plus minutes after local midnight. */
export function zonedTs(date, minutes, tz) {
  const [y, m, d] = date.split('-').map(Number);
  const naive = Date.UTC(y, m - 1, d) / 1000 + minutes * 60;
  const first = naive - offsetMin(naive, tz) * 60;
  return naive - offsetMin(first, tz) * 60; // second pass settles DST edges
}

export function local(ts, tz) {
  const p = parts(ts, tz);
  const pad = (n) => String(n).padStart(2, '0');
  return { date: `${p.y}-${pad(p.m)}-${pad(p.d)}`, weekday: p.wd, minutes: p.h * 60 + p.mi, y: p.y, m: p.m, d: p.d };
}

export function addDays(date, n) {
  const [y, m, d] = date.split('-').map(Number);
  return new Date(Date.UTC(y, m - 1, d + n)).toISOString().slice(0, 10);
}

export function fmtTime(ts, tz) {
  const { minutes } = local(ts, tz);
  const h = Math.floor(minutes / 60), mi = minutes % 60;
  return `${h % 12 || 12}:${String(mi).padStart(2, '0')} ${h < 12 ? 'am' : 'pm'}`;
}
export function fmtDay(ts, tz) {
  const p = local(ts, tz);
  return `${DOW[p.weekday]} ${p.d} ${MONTHS[p.m - 1]}`;
}
export function fmtWhen(ts, tz) { return `${fmtDay(ts, tz)}, ${fmtTime(ts, tz)}`; }
export function fmtShort(ts, tz) { const p = local(ts, tz); return `${p.d} ${MONTHS[p.m - 1].slice(0, 3)}`; }
