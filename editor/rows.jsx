// Setup's line-per-row boxes (ZIP zones, location hours, invoice fields, discounts by tab) as rows with add and remove.
// The rows write the same lines back into the box, so the form posts exactly what it always did; without JavaScript,
// or when a box holds lines these rows can't read, the box stays as it is.
import { createSignal } from 'solid-js';
import { render } from '@solidjs/web';
import { Rows, dollars, cents } from './ui.jsx';

const DAY = ['sun', 'mon', 'tue', 'wed', 'thu', 'fri', 'sat'], NAME = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'];
function time(s) {
  const t = String(s).trim().toLowerCase(); if (t === 'noon') return 720;
  const m = /^(\d{1,2})(?::(\d{2}))?\s*(am|pm)?$/.exec(t); if (!m) return null;
  let h = +m[1]; if (m[3] === 'pm' && h < 12) h += 12; if (m[3] === 'am' && h === 12) h = 0;
  return h * 60 + +(m[2] || 0);
}
const clock = (m) => { const h = Math.floor(m / 60); return `${h % 12 || 12}:${String(m % 60).padStart(2, '0')} ${h < 12 ? 'am' : 'pm'}`; };
function days(s) {
  const out = new Set();
  for (const part of String(s).toLowerCase().split(/[,\s]+/).filter(Boolean)) {
    const [a, b] = part.split('-').map((x) => DAY.indexOf(x.slice(0, 3)));
    if (a < 0) throw new Error(part);
    if (b == null || b < 0) { out.add(a); continue; }
    for (let d = a; ; d = (d + 1) % 7) { out.add(d); if (d === b) break; }
  }
  return [...out].sort();
}
const lines = (t) => String(t).split('\n').map((l) => l.trim()).filter(Boolean);

const KINDS = {
  zones: {
    cols: [{ k: 'zips', label: 'ZIP codes', placeholder: '84101 84102' }, { k: 'cents', label: 'Fee', type: 'money', w: '6rem' }, { k: 'label', label: 'Label', placeholder: 'Nearby' }],
    blank: { zips: '', cents: 0, label: '' }, add: 'Add a zone',
    read: (t) => lines(t).map((l) => { const m = /^([\d\s,]+):\s*\$?([\d.,]+)\s*(.*)$/.exec(l); if (!m) throw new Error(l); return { zips: m[1].trim(), cents: cents(m[2]), label: m[3].trim() }; }),
    write: (r) => r.filter((x) => String(x.zips).trim()).map((x) => `${String(x.zips).trim()}: $${dollars(x.cents) || 0}${x.label ? ` ${x.label}` : ''}`).join('\n')
  },
  hours: {
    cols: [{ k: 'days', label: 'Days', type: 'days', w: 'auto' }, { k: 'from', label: 'Opens', type: 'time' }, { k: 'to', label: 'Closes', type: 'time' }],
    blank: { days: [1, 2, 3, 4, 5], from: 540, to: 1020 }, add: 'Add hours', empty: 'Your business hours.',
    read: (t) => {
      const by = {};
      for (const l of lines(t)) { const m = /^([a-z ,-]+?)\s+(\S+(?:\s*[ap]m)?)\s+to\s+(\S+(?:\s*[ap]m)?)$/i.exec(l), o = m && time(m[2]), c = m && time(m[3]); if (o == null || c == null) throw new Error(l); for (const d of days(m[1])) (by[`${o}-${c}`] = by[`${o}-${c}`] || []).push(d); }
      return Object.entries(by).map(([k, d]) => ({ days: d.sort(), from: +k.split('-')[0], to: +k.split('-')[1] }));
    },
    write: (r) => r.filter((x) => x.days?.length).map((x) => `${x.days.map((d) => NAME[d]).join(', ')} ${clock(x.from)} to ${clock(x.to)}`).join('\n')
  },
  fields: {
    cols: [{ k: 'name', label: 'Name', placeholder: 'Tax ID' }, { k: 'value', label: 'Value', placeholder: '12-3456789' }],
    blank: { name: '', value: '' }, add: 'Add a field', max: 4,
    read: (t) => lines(t).map((l) => { const i = l.indexOf(':'); if (i < 1) throw new Error(l); return { name: l.slice(0, i).trim(), value: l.slice(i + 1).trim() }; }),
    write: (r) => r.filter((x) => x.name && x.value).map((x) => `${x.name}: ${x.value}`).join('\n')
  },
  discounts: {
    cols: [{ k: 'tab', label: 'Tab', placeholder: 'Testing' }, { k: 'pct', label: 'Percent off', type: 'number', w: '7rem' }],
    blank: { tab: '', pct: 10 }, add: 'Add a discount', empty: 'The plan\'s percent off for everything.',
    read: (t) => lines(t).map((l) => { const m = /^(.+?)\s+(\d{1,3})\s*%$/.exec(l); if (!m) throw new Error(l); return { tab: m[1], pct: +m[2] }; }),
    write: (r) => r.filter((x) => x.tab).map((x) => `${x.tab} ${x.pct || 0}%`).join('\n')
  }
};

export function mountRows() {
  for (const box of document.querySelectorAll('textarea[data-rows]')) {
    const k = KINDS[box.dataset.rows];
    if (!k || box.dataset.mounted) continue;
    let start;
    try { start = k.read(box.value); } catch { continue; } // lines these rows can't read: leave the box
    box.dataset.mounted = '1';
    box.hidden = true;
    const host = document.createElement('div');
    host.className = 'ed-isl';
    (box.closest('label') || box).after(host);
    render(() => {
      const [rows, setRows] = createSignal(start);
      return <Rows rows={rows()} cols={k.cols} blank={k.blank} add={k.add} empty={k.empty}
        onChange={(r) => { const next = k.max ? r.slice(0, k.max) : r; setRows(next); box.value = k.write(next); }} />;
    }, host);
  }
}
