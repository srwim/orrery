// The draft is a patch over the live page: only what changed, so edits made elsewhere (Setup, the setup guide, another
// person) survive a stale draft. Same shape as src/editor.js applyPatch reads. Plain functions, no Solid.
const eq = (a, b) => JSON.stringify(a) === JSON.stringify(b);
const FIELDS = ['name', 'minutes', 'price_cents', 'buffer_before', 'buffer_after'];

function keysDiff(a = {}, b = {}) {
  const out = {};
  for (const k of new Set([...Object.keys(a), ...Object.keys(b)])) if (!eq(a[k], b[k])) out[k] = b[k] === undefined ? '' : b[k];
  return out;
}

/** What `page` changes relative to `live`, or null when nothing does. */
export function diff(live, page) {
  const p = {};
  const look = keysDiff(live.look, page.look); if (Object.keys(look).length) p.look = look;
  const text = keysDiff(live.text, page.text); if (Object.keys(text).length) p.text = text;
  const button = keysDiff(live.button, page.button); if (Object.keys(button).length) p.button = button;
  if ((live.css || '') !== (page.css || '')) p.css = page.css || '';
  if (!eq(live.cats, page.cats)) p.cats = page.cats;
  const byId = new Map(live.services.map((s) => [s.id, s])), svc = {};
  const order = page.services.map((s) => s.id), liveOrder = live.services.map((s) => s.id).filter((id) => order.includes(id));
  const reordered = !eq(order.filter((id) => byId.has(id)), liveOrder) || page.services.some((s) => !byId.has(s.id));
  page.services.forEach((s, i) => {
    const l = byId.get(s.id);
    if (!l) { svc[s.id] = { ...s, sort: i }; return; }
    const d = {};
    for (const f of FIELDS) if (!eq(l[f], s[f])) d[f] = s[f];
    const o = keysDiff(l.opts, s.opts); if (Object.keys(o).length) d.opts = o;
    if (reordered) d.sort = i;
    if (Object.keys(d).length) svc[s.id] = d;
  });
  for (const id of byId.keys()) if (!order.includes(id)) svc[id] = { removed: true };
  if (Object.keys(svc).length) p.svc = svc;
  return Object.keys(p).length ? p : null;
}

/** The live page with a patch applied (the browser's copy of src/editor.js applyPatch). */
export function apply(live, patch) {
  if (!patch) return structuredClone(live);
  const out = structuredClone({ ...live, look: { ...live.look, ...(patch.look || {}) }, text: { ...live.text, ...(patch.text || {}) }, button: { ...live.button, ...(patch.button || {}) } });
  if (patch.css != null) out.css = patch.css;
  if (patch.cats) out.cats = structuredClone(patch.cats);
  const svc = patch.svc || {}, byId = new Map(live.services.map((s) => [s.id, s]));
  out.services = out.services.filter((s) => !svc[s.id]?.removed).map((s) => svc[s.id] ? { ...s, ...svc[s.id], opts: { ...s.opts, ...(svc[s.id].opts || {}) } } : s);
  for (const [k, v] of Object.entries(svc)) if (!byId.has(k) && !v.removed && v.name != null) out.services.push({ buffer_before: 0, buffer_after: 0, ...structuredClone(v), id: k, opts: structuredClone(v.opts || {}) });
  out.services.forEach((s, i) => { if (s.sort == null) s.sort = i; });
  out.services.sort((a, b) => a.sort - b.sort || String(a.name).localeCompare(String(b.name)));
  for (const k of Object.keys(out.text)) if (!out.text[k]) delete out.text[k];
  return out;
}

export const newId = () => 'new_' + Math.random().toString(36).slice(2, 10);
