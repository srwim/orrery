// Menu and services: the tabs visitors pick from, the services in each (drag to arrange), and one service's settings in
// three layers: the basics, how it's booked, and everything else.
import { For, Show, createSignal, createMemo } from 'solid-js';
import { Text, Num, Money, Time, Select, Check, Seg, Field, Rows, Fold, Days, dollars } from './ui.jsx';
import { newId } from './patch.js';

const len = (m) => { const h = Math.floor(m / 60), r = m % 60; return (h ? `${h} hr` : '') + (h && r ? ' ' : '') + (r ? `${r} min` : '') || '0 min'; };
const money = (c) => '$' + dollars(c || 0);
/** Parents first, each followed by its own sub-tabs, so the order always reads as the booking page shows it. */
const tidy = (cats) => {
  const top = cats.filter((c) => !c.parent || !cats.some((p) => p.name === c.parent && !p.parent));
  return top.flatMap((t) => [{ ...t, parent: undefined }, ...cats.filter((c) => c.parent === t.name && c !== t)]).map((c) => { const x = { name: c.name, blurb: c.blurb || '' }; if (c.parent) x.parent = c.parent; return x; });
};
const summary = (x) => x.opts.unit === 'order' ? `Ordered, ${money(x.price_cents)}` : x.opts.unit === 'night' ? `${money(x.price_cents)} a night` : x.opts.unit === 'session' ? `Sessions, ${money(x.price_cents)}` : `${len(x.minutes)}, ${money(x.price_cents)}`;

export function MenuPanel(props) {
  const { s } = props.ctx;
  return <Show when={s.svc && s.page.services.some((x) => x.id === s.svc)} fallback={<Menu ctx={props.ctx} />}><ServicePanel ctx={props.ctx} /></Show>;
}

function Menu(props) {
  const { s, set, change } = props.ctx;
  const cats = () => s.page.cats;
  const groups = createMemo(() => cats().length ? [...cats().map((c) => [c.name, c.parent ? `${c.parent} / ${c.name}` : c.name]), ['', 'Not in a tab']] : [['', 'Services']]);
  const inGroup = (g) => s.page.services.filter((x) => (cats().some((c) => c.name === x.opts.category) ? x.opts.category : '') === g);
  const open = (id) => set((d) => { d.svc = id; d.focus = 'f-svc-name'; });
  const renameCat = (old, name) => change((p) => {
    name = name.trim().slice(0, 40); if (!name || p.cats.some((c) => c.name === name)) return;
    for (const c of p.cats) { if (c.name === old) c.name = name; if (c.parent === old) c.parent = name; }
    for (const x of p.services) if (x.opts.category === old) x.opts.category = name;
  });
  const moveCat = (name, by) => change((p) => {
    const sib = p.cats.filter((c) => (c.parent || '') === (p.cats.find((x) => x.name === name).parent || '')), i = sib.findIndex((c) => c.name === name), j = i + by;
    if (j < 0 || j >= sib.length) return;
    const a = p.cats.indexOf(sib[i]), b = p.cats.indexOf(sib[j]); [p.cats[a], p.cats[b]] = [p.cats[b], p.cats[a]];
    p.cats = tidy(p.cats);
  });
  const removeCat = (name) => change((p) => {
    p.cats = p.cats.filter((c) => c.name !== name).map((c) => c.parent === name ? { name: c.name, blurb: c.blurb } : c);
    for (const x of p.services) if (x.opts.category === name) x.opts.category = '';
  });
  const addCat = () => change((p) => { let n = 'New tab', i = 2; while (p.cats.some((c) => c.name === n)) n = `New tab ${i++}`; p.cats.push({ name: n, blurb: '' }); set((d) => { d.focus = 'f-cat-' + n; }); });
  const addSvc = (g) => { const id = newId(); change((p) => { p.services.push({ id, name: 'New service', minutes: 60, price_cents: 0, buffer_before: 0, buffer_after: 0, opts: { category: g, unit: 'slot' } }); }); open(id); };
  // Drag a service onto another (goes before it, into its tab) or onto a tab's empty space (goes last in it).
  const [drag, setDrag] = createSignal(null);
  const drop = (g, beforeId) => {
    const id = drag(); setDrag(null);
    if (!id || id === beforeId) return;
    change((p) => {
      const i = p.services.findIndex((x) => x.id === id), [x] = p.services.splice(i, 1);
      x.opts.category = g;
      const at = beforeId ? p.services.findIndex((y) => y.id === beforeId) : (() => { const last = p.services.map((y, k) => [y, k]).filter(([y]) => (y.opts.category || '') === g).pop(); return last ? last[1] + 1 : p.services.length; })();
      p.services.splice(at < 0 ? p.services.length : at, 0, x);
    });
  };
  const nudge = (id, by) => change((p) => { const i = p.services.findIndex((x) => x.id === id), j = i + by; if (j < 0 || j >= p.services.length) return; [p.services[i], p.services[j]] = [p.services[j], p.services[i]]; });

  return <div class="ed-stack">
    <section class="ed-group">
      <h2>Tabs</h2>
      <p class="ed-hint">Visitors see a short list of these first, then the services in the one they pick. A tab under a tab becomes a second, shorter list. Two or more tabs turn the menu on.</p>
      <ul class="ed-tabs-list">
        <For each={cats()}>{(c) => <li class={['ed-tab-row', { sub: !!c.parent }]}>
          <div class="ed-tab-main">
            <input id={`f-cat-${c.name}`} aria-label="Tab name" value={c.name} maxLength={40} onChange={(e) => renameCat(c.name, e.currentTarget.value)} />
            <span class="ed-tab-btns">
              <button type="button" class="ed-ic" aria-label={`Move ${c.name} up`} onClick={() => moveCat(c.name, -1)}>↑</button>
              <button type="button" class="ed-ic" aria-label={`Move ${c.name} down`} onClick={() => moveCat(c.name, 1)}>↓</button>
              <button type="button" class="ed-ic" aria-label={`Remove ${c.name}`} onClick={() => removeCat(c.name)}>×</button>
            </span>
          </div>
          <input class="ed-tab-blurb" aria-label={`Line under ${c.name}`} placeholder="A line under it (optional)" value={c.blurb} maxLength={200} onInput={(e) => change((p) => { p.cats.find((x) => x.name === c.name).blurb = e.currentTarget.value; })} />
          <label class="ed-inline">Under<select value={c.parent || ''} onChange={(e) => change((p) => { const x = p.cats.find((y) => y.name === c.name); if (e.currentTarget.value) x.parent = e.currentTarget.value; else delete x.parent; p.cats = tidy(p.cats); })}>
            <option value="">Nothing: a main tab</option>
            <For each={cats().filter((x) => !x.parent && x.name !== c.name && !cats().some((y) => y.parent === c.name))}>{(x) => <option value={x.name}>{x.name}</option>}</For>
          </select></label>
        </li>}</For>
      </ul>
      <button type="button" class="ed-add" onClick={addCat}>Add a tab</button>
    </section>
    <section class="ed-group">
      <h2>Services</h2>
      <p class="ed-hint">Drag to arrange, or use the arrows. Click one to open it.</p>
      <For each={groups()}>{(g) => <div class={['ed-svc-group', { over: drag() }]} onDragOver={(e) => e.preventDefault()} onDrop={(e) => { e.preventDefault(); drop(g[0], null); }}>
        <h3>{g[1]}</h3>
        <ul class="ed-svcs">
          <For each={inGroup(g[0])} fallback={<li class="ed-hint ed-empty">Drop a service here</li>}>{(x) => <li class={['ed-svc', { off: x.opts.off, dragging: drag() === x.id }]} draggable={true}
            onDragStart={(e) => { setDrag(x.id); e.dataTransfer.effectAllowed = 'move'; e.dataTransfer.setData('text/plain', x.id); }} onDragEnd={() => setDrag(null)}
            onDragOver={(e) => e.preventDefault()} onDrop={(e) => { e.preventDefault(); e.stopPropagation(); drop(g[0], x.id); }}>
            <span class="ed-grip" aria-hidden="true">⋮⋮</span>
            <button type="button" class="ed-svc-open" onClick={() => open(x.id)}><span class="ed-svc-name">{x.name || 'Untitled'}</span><span class="ed-hint">{summary(x)}{x.opts.off ? ' · off' : ''}{x.opts.membersOnly ? ' · members' : ''}</span></button>
            <span class="ed-tab-btns">
              <button type="button" class="ed-ic" aria-label={`Move ${x.name} up`} onClick={() => nudge(x.id, -1)}>↑</button>
              <button type="button" class="ed-ic" aria-label={`Move ${x.name} down`} onClick={() => nudge(x.id, 1)}>↓</button>
            </span>
          </li>}</For>
        </ul>
        <button type="button" class="ed-add" onClick={() => addSvc(g[0])}>Add a service{g[0] ? ` to ${g[0]}` : ''}</button>
      </div>}</For>
    </section>
  </div>;
}

const UNITS = [['slot', 'A start time'], ['night', 'Nights (check-in to check-out)'], ['session', 'Sessions on set dates'], ['order', 'Ordered, no calendar']];
const MEET = [['', 'As the business setting'], ['in_person', 'In person'], ['video', 'On Google Meet'], ['bridge', 'By phone: Orrery rings you, then the client'], ['own', 'By phone: you call the client']];
const PLACE = [['here', 'At your place'], ['client', "At the client's address"], ['route', 'Pickup to dropoff (delivery, moving)']];

/** Start times are kept by day ({ 1: [1080, 1170] }); here, one row per time with the days it runs. */
const startsRows = (st) => { const by = {}; for (const [d, l] of Object.entries(st || {})) for (const t of l) (by[t] = by[t] || []).push(+d); return Object.entries(by).map(([t, days]) => ({ time: +t, days: days.sort() })).sort((a, b) => a.time - b.time); };
const rowsStarts = (rows) => { const out = {}; for (const r of rows) for (const d of r.days || []) out[d] = [...new Set([...(out[d] || []), r.time || 0])].sort((a, b) => a - b); return Object.keys(out).length ? out : null; };

function ServicePanel(props) {
  const { s, set, change } = props.ctx;
  const x = () => s.page.services.find((y) => y.id === s.svc), o = () => x().opts;
  const edit = (fn) => change((p) => fn(p.services.find((y) => y.id === s.svc)));
  const f = (k) => (v) => edit((y) => { y[k] = v; });
  const op = (k) => (v) => edit((y) => { y.opts[k] = v; });
  const staff = (kind) => s.meta.staff.filter((p) => kind === 'resource' ? p.kind === 'resource' : p.kind !== 'resource');
  const tick = (k, idv) => (on) => edit((y) => { const l = new Set(y.opts[k] || []); on ? l.add(idv) : l.delete(idv); y.opts[k] = l.size ? [...l] : null; });
  const [sure, setSure] = createSignal(false);
  const duplicate = () => { const id = newId(); change((p) => { const i = p.services.findIndex((y) => y.id === s.svc), c = JSON.parse(JSON.stringify(p.services[i])); c.id = id; c.name = `${c.name} (copy)`.slice(0, 80); p.services.splice(i + 1, 0, c); }); set((d) => { d.svc = id; d.focus = 'f-svc-name'; }); };
  const remove = () => { change((p) => { p.services = p.services.filter((y) => y.id !== s.svc); }); set((d) => { d.svc = null; }); };
  const said = () => [o().who ? `${o().who.length} chosen` : 'anyone on the team', o().place !== 'here' ? PLACE.find((p) => p[0] === o().place)?.[1].toLowerCase() : '', o().fields?.length ? `${o().fields.length} question${o().fields.length === 1 ? '' : 's'}` : ''].filter(Boolean).join(' · ');
  const more = () => [o().flexMax ? 'choose length' : '', o().tiers?.length ? 'prices by length' : '', o().starts ? 'set start times' : '', o().peak?.length ? 'peak prices' : '', o().pack ? 'class pack' : '', o().waitlist ? 'waitlist' : '', o().membersOnly ? 'members only' : '', o().fees?.length ? 'fees' : '', o().waiver ? 'waiver' : '', o().holdCents ? 'damage hold' : ''].filter(Boolean).join(' · ') || 'Lengths, set times, prices, members, fees, rules';

  return <div class="ed-stack">
    <div class="ed-svc-head">
      <button type="button" class="ed-back-btn" onClick={() => set((d) => { d.svc = null; })}>‹ All services</button>
      <span class="ed-tab-btns">
        <button type="button" class="btn btn-quiet btn-sm" onClick={duplicate}>Duplicate</button>
        <Show when={sure()} fallback={<button type="button" class="btn btn-quiet btn-sm" onClick={() => setSure(true)}>Remove</button>}>
          <button type="button" class="btn btn-quiet btn-sm ed-danger" onClick={remove}>Remove it</button><button type="button" class="btn btn-quiet btn-sm" onClick={() => setSure(false)}>Keep</button>
        </Show>
      </span>
    </div>
    <section class="ed-group">
      <h2>Basics</h2>
      <Text label="Name" id="f-svc-name" value={x().name} max={80} onChange={f('name')} />
      <Check label="On the booking page" hint="Off keeps it, with its bookings, but visitors can't see or book it." value={!o().off} onChange={(v) => op('off')(!v)} />
      <Select label="Booked by" id="f-svc-unit" value={o().unit} options={UNITS.filter((u) => u[0] !== 'order' || s.meta.modules.orders || o().unit === 'order')} onChange={op('unit')} hint={o().unit === 'order' ? 'Bought online with no calendar: courses, products, samples to test, forms.' : ''} />
      <div class="ed-pair">
        <Show when={o().unit === 'slot' || o().unit === 'session'}><Num label="Length (minutes)" id="f-svc-minutes" min={5} max={1440} value={x().minutes} onChange={f('minutes')} /></Show>
        <Money label={o().unit === 'night' ? 'Price a night' : 'Price'} id="f-svc-price" value={x().price_cents} onChange={f('price_cents')} />
      </div>
      <Check label="On sale" hint="The regular price shows struck through, from the first day through the last, in your time zone." value={!!o().sale} onChange={(v) => { const d = new Date().toISOString().slice(0, 10); op('sale')(v ? { cents: Math.round(x().price_cents * 0.8), from: d, until: new Date(Date.now() + 30 * 864e5).toISOString().slice(0, 10) } : null); }} />
      <Show when={o().sale}><div class="ed-pair">
        <Money label="Sale price" id="f-svc-sale" value={o().sale.cents} onChange={(v) => edit((y) => { y.opts.sale.cents = v; })} />
        <Field label="First day" id="f-svc-sale-from"><input id="f-svc-sale-from" type="date" value={o().sale.from || ''} onChange={(e) => { const v = e.currentTarget.value; edit((y) => { y.opts.sale.from = v; }); }} /></Field>
        <Field label="Last day" id="f-svc-sale-until"><input id="f-svc-sale-until" type="date" required value={o().sale.until || ''} onChange={(e) => { const v = e.currentTarget.value; if (v) edit((y) => { y.opts.sale.until = v; }); }} /></Field>
      </div></Show>
      <Show when={s.page.cats.length}><Select label="Tab" id="f-svc-tab" value={o().category} options={[['', 'Not in a tab'], ...s.page.cats.map((c) => [c.name, c.parent ? `${c.parent} / ${c.name}` : c.name])]} onChange={op('category')} /></Show>
    </section>

    <Fold title="How it's booked" summary={said()} id="fold-booking" open={true}>
      <Show when={o().unit !== 'order'}>
        <Field group label="Who or what it books"><div class="ed-checks"><For each={s.meta.staff}>{(p) => <Check label={p.name + (p.kind === 'resource' ? (p.capacity > 1 ? ` (${p.capacity} at once)` : ' (resource)') : '')} value={o().who ? o().who.includes(p.id) : p.kind !== 'resource'} onChange={(v) => edit((y) => { const all = y.opts.who || s.meta.staff.filter((q) => q.kind !== 'resource').map((q) => q.id); const l = new Set(all); v ? l.add(p.id) : l.delete(p.id); y.opts.who = [...l]; })} />}</For></div></Field>
        <Text label="Called on the booking page" id="f-svc-label" value={o().label} max={30} placeholder="With, Court, Room, Cabin" onChange={op('label')} />
        <Show when={staff('resource').length}><Field group label="Also needs one of these at the same time" hint="A court with the coach, a room with the therapist."><div class="ed-checks"><For each={staff('resource')}>{(p) => <Check label={p.name} value={(o().also || []).includes(p.id)} onChange={tick('also', p.id)} />}</For></div></Field></Show>
        <Select label="Led by (classes at set times)" value={o().leader || ''} options={[['', 'Nobody in particular'], ...staff('person').map((p) => [p.id, p.name])]} onChange={(v) => op('leader')(v || null)} />
        <Select label="Happens" value={o().meet} options={MEET} onChange={op('meet')} />
        <Select label="Where" value={o().place} options={PLACE} onChange={op('place')} />
        <Show when={o().place !== 'here'}><div class="ed-pair"><Money label="Per mile" value={o().mileCents} onChange={op('mileCents')} /><Show when={o().place === 'client'}><Num label="Free miles" value={o().freeMiles} onChange={op('freeMiles')} /></Show><Show when={o().place === 'route'}><Num label="Drive estimate (minutes)" hint="Used without a Maps key." value={o().driveMinutes} onChange={op('driveMinutes')} /></Show></div></Show>
        <div class="ed-pair"><Num label="Up to (people or items)" min={1} max={500} value={o().partyMax} onChange={op('partyMax')} /></div>
        <Show when={o().partyMax > 1}><Check label="The price is for each one" value={o().perPerson} onChange={op('perPerson')} /></Show>
      </Show>
      <Show when={o().unit === 'order'}>
        <Text label="What to do after ordering" long rows={3} max={2000} value={o().orderNote} onChange={op('orderNote')} hint="Emailed with the order and shown on its page: where to send things, what happens next, how to start a course." />
        <Check label="A form, not something shipped" hint="Submitted, in review, reviewed: no labels or shipping." value={o().form} onChange={(v) => { op('form')(v); if (v) op('digital')(false); }} />
        <Check label="Digital: access arrives by email" hint="A course, a download, a membership: no labels, nothing to send. Use the note above to say how access arrives." value={o().digital} onChange={(v) => { op('digital')(v); if (v) op('form')(false); }} />
        <Check label="Clients may make a public link to their results" value={o().shareResults} onChange={op('shareResults')} />
        <Show when={s.meta.modules.invoices}><Check label="Can be paid by invoice" hint="For members whose plan allows it." value={o().invoice} onChange={op('invoice')} /></Show>
        <Text label="SKU" value={o().sku || ''} max={32} placeholder="GOV-101" onChange={(v) => op('sku')(v.toUpperCase())} hint="Lets another system, such as a course platform, find these orders in your order feed." />
      </Show>
    </Fold>

    <Fold title="Questions on the booking form" summary={o().fields?.length ? `${o().fields.length} question${o().fields.length === 1 ? '' : 's'}` : 'None: just name, email and the time'} id="fold-questions">
      <Questions ctx={props.ctx} fields={o().fields || []} onChange={op('fields')} />
      <Check label="Show the filled form before it's sent" hint="Visitors see Preview, then Edit or Submit." value={o().preview} onChange={op('preview')} />
    </Fold>

    <Fold title="Everything else" summary={more()} id="fold-more">
      <Show when={o().unit === 'slot'}>
        <h3 class="ed-h3">Time</h3>
        <div class="ed-pair"><Num label="Buffer before (minutes)" max={240} value={x().buffer_before} onChange={f('buffer_before')} /><Num label="Buffer after (minutes)" max={240} value={x().buffer_after} onChange={f('buffer_after')} /></div>
        <div class="ed-pair"><Num label="Arrival window (minutes)" hint="0 for a set time." max={720} value={o().window} onChange={op('window')} /><Num label="Weekly repeats, up to" max={26} value={o().repeatMax} onChange={op('repeatMax')} /></div>
        <Check label="Clients choose how long" value={o().flexMax > 0} onChange={(v) => op('flexMax')(v ? Math.max(x().minutes * 3, x().minutes) : 0)} />
        <Show when={o().flexMax > 0}><div class="ed-pair"><Num label="Up to (minutes)" min={x().minutes} max={1440} value={o().flexMax} onChange={op('flexMax')} /><Num label="In steps of" min={5} max={240} value={o().flexStep} onChange={op('flexStep')} /><Money label="Each step adds" value={o().extraCents} onChange={op('extraCents')} /></div></Show>
        <Field group label="Prices by length" hint="Clients pick one. Replaces choosing in steps."><Rows rows={o().tiers || []} onChange={op('tiers')} add="Add a length" blank={{ minutes: 60, cents: 0 }} empty="One price for the length above." cols={[{ k: 'minutes', label: 'Minutes', type: 'number', min: 5 }, { k: 'cents', label: 'Price', type: 'money' }]} /></Field>
        <Field group label="Set start times" hint="Leave empty to use your hours."><Rows rows={startsRows(o().starts)} onChange={(r) => op('starts')(rowsStarts(r))} add="Add a start time" blank={{ time: 1080, days: [1, 2, 3, 4, 5] }} empty="Any time in your hours." cols={[{ k: 'time', label: 'Starts', type: 'time', w: '7rem' }, { k: 'days', label: 'On', type: 'days', w: 'auto' }]} /></Field>
        <Field group label="Peak prices" hint="Replaces the price for starts in these times."><Rows rows={o().peak || []} onChange={op('peak')} add="Add a peak time" blank={{ days: [1, 2, 3, 4, 5], from: 1020, to: 1320, cents: 0 }} empty="Same price all day." cols={[{ k: 'days', label: 'Days', type: 'days', w: 'auto' }, { k: 'from', label: 'From', type: 'time' }, { k: 'to', label: 'To', type: 'time' }, { k: 'cents', label: 'Price', type: 'money' }]} /></Field>
        <h3 class="ed-h3">Packs and waitlist</h3>
        <Check label="Sell a pack of classes" value={!!o().pack} onChange={(v) => op('pack')(v ? { count: 10, cents: x().price_cents * 9, days: 120 } : null)} />
        <Show when={o().pack}><div class="ed-pair"><Num label="Classes" min={2} max={200} value={o().pack.count} onChange={(v) => edit((y) => { y.opts.pack.count = v; })} /><Money label="Pack price" value={o().pack.cents} onChange={(v) => edit((y) => { y.opts.pack.cents = v; })} /><Num label="Use within (days)" min={1} max={1095} value={o().pack.days} onChange={(v) => edit((y) => { y.opts.pack.days = v; })} /></div></Show>
        <Check label="Full set times offer a waitlist" hint="An opening is held for the first in line for two hours." value={o().waitlist} onChange={op('waitlist')} />
      </Show>
      <Show when={o().unit === 'night'}>
        <h3 class="ed-h3">Nights</h3>
        <div class="ed-pair"><Num label="Fewest nights" min={1} max={60} value={o().nightsMin} onChange={op('nightsMin')} /><Num label="Most nights" min={1} max={365} value={o().nightsMax} onChange={op('nightsMax')} /></div>
        <div class="ed-pair"><Time label="Check-in" value={o().checkin} onChange={op('checkin')} /><Time label="Check-out" value={o().checkout} onChange={op('checkout')} /></div>
        <Num label="Cleaning time between stays (minutes)" max={240} value={x().buffer_after} onChange={f('buffer_after')} />
      </Show>
      <Show when={o().unit === 'session'}>
        <h3 class="ed-h3">Sessions</h3>
        <Rows rows={o().sessions || []} onChange={(r) => op('sessions')(r.map((y, i) => ({ ...y, id: y.id || `s${i + 1}` })))} add="Add a session" blank={{ start: '', days: 5, from: 540, to: 900, label: '' }} empty="Add at least one date." cols={[{ k: 'start', label: 'Starts', type: 'date', w: '9rem' }, { k: 'days', label: 'Days', type: 'number', min: 1, w: '4rem' }, { k: 'from', label: 'From', type: 'time' }, { k: 'to', label: 'To', type: 'time' }, { k: 'label', label: 'Name', placeholder: 'Week 1' }]} />
        <Check label="Booked by a parent or guardian for children" value={o().guardian} onChange={op('guardian')} />
      </Show>
      <Show when={s.meta.modules.memberships}>
        <h3 class="ed-h3">Members</h3>
        <Money label="Member price" nullable placeholder="Plan's discount" value={o().memberCents} onChange={op('memberCents')} hint="Empty: the plan's percent off." />
        <Check label="Members only" hint="Others see it, but only members can book it." value={o().membersOnly} onChange={op('membersOnly')} />
        <Show when={s.meta.plans.length > 1}><Field group label="Only these memberships" hint="None ticked: any membership."><div class="ed-checks"><For each={s.meta.plans}>{(p) => <Check label={p.name} value={(o().plans || []).includes(p.id)} onChange={(v) => edit((y) => { const l = new Set(y.opts.plans || []); v ? l.add(p.id) : l.delete(p.id); y.opts.plans = [...l]; })} />}</For></div></Field></Show>
        <Check label="Hidden until a member signs in" hint="Only members who can book it see it." value={o().hidden} onChange={op('hidden')} />
      </Show>
      <h3 class="ed-h3">Fees and rules</h3>
      <Field group label="Fees added to every booking"><Rows rows={o().fees || []} onChange={op('fees')} add="Add a fee" blank={{ label: '', cents: 0 }} empty="No fees." cols={[{ k: 'label', label: 'Fee', placeholder: 'Cleaning fee' }, { k: 'cents', label: 'Amount', type: 'money', w: '7rem' }]} /></Field>
      <Money label="Damage hold on the card" hint="Not a charge. For each one when priced per person or item." value={o().holdCents} onChange={op('holdCents')} />
      <Text label="Waiver they sign by typing their name" long rows={4} max={8000} value={o().waiver} onChange={op('waiver')} hint="Shown in full before booking; the signed text is kept with the booking." />
    </Fold>
  </div>;
}

const TYPES = [['text', 'Short answer'], ['long', 'Paragraph'], ['number', 'Number'], ['choice', 'Pick one'], ['multi', 'Pick any'], ['check', 'Tick box'], ['address', 'Address']];
const blankQ = () => ({ id: '', label: 'New question', type: 'text', required: true, options: [], plans: [], section: '', note: '', unit: '', max: null, quoteOver: null, perUnitCents: 0, memberPerUnitCents: null, free: 0, cents: 0, minutes: 0, mustTick: false });

/** The questions on a service's form, as cards: what's asked, how it's answered, and what each answer costs or adds. */
function Questions(props) {
  const [openQ, setOpenQ] = createSignal(-1);
  const up = (i, patch) => props.onChange(props.fields.map((q, j) => j === i ? { ...q, ...patch } : q));
  const move = (i, by) => { const l = [...props.fields], j = i + by; if (j < 0 || j >= l.length) return; [l[i], l[j]] = [l[j], l[i]]; props.onChange(l); setOpenQ(j); };
  const plans = () => props.ctx.s.meta.plans;
  return <div class="ed-qs">
    <For each={props.fields}>{(q, i) => <div class={['ed-q', { open: openQ() === i() }]}>
      <div class="ed-q-h">
        <button type="button" class="ed-q-title" aria-expanded={String(openQ() === i())} onClick={() => setOpenQ(openQ() === i() ? -1 : i())}><span>{q.label || 'Untitled question'}</span><span class="ed-hint">{TYPES.find((t) => t[0] === q.type)?.[1]}{q.required && q.type !== 'check' ? '' : ' · optional'}{q.section ? ` · under "${q.section}"` : ''}</span></button>
        <span class="ed-tab-btns"><button type="button" class="ed-ic" aria-label="Move up" onClick={() => move(i(), -1)}>↑</button><button type="button" class="ed-ic" aria-label="Move down" onClick={() => move(i(), 1)}>↓</button><button type="button" class="ed-ic" aria-label="Remove question" onClick={() => props.onChange(props.fields.filter((_, j) => j !== i()))}>×</button></span>
      </div>
      <Show when={openQ() === i()}>
        <div class="ed-q-b">
          <Text label="Question" value={q.label} max={200} onChange={(v) => up(i(), { label: v, id: q.id || '' })} />
          <Select label="Answered as" value={q.type} options={TYPES} onChange={(v) => up(i(), { type: v, options: (v === 'choice' || v === 'multi') && !q.options.length ? [{ label: 'First choice', group: '', cents: 0, memberCents: null, pct: 0, minutes: 0, refuse: false, quote: false }] : q.options })} />
          <Show when={q.type === 'check'} fallback={<Check label="Required" value={q.required} onChange={(v) => up(i(), { required: v })} />}><Check label="Must be ticked to continue" hint="For confirmations: I have double-checked each entry." value={q.mustTick} onChange={(v) => up(i(), { mustTick: v })} /></Show>
          <Text label="Help under it" value={q.note} max={300} onChange={(v) => up(i(), { note: v })} />
          <Text label="Heading above it" value={q.section} max={60} placeholder="Starts a new section" onChange={(v) => up(i(), { section: v })} hint="On long forms, each heading becomes a step." />
          <Show when={q.type === 'number'}>
            <div class="ed-pair"><Text label="Unit" value={q.unit} max={12} placeholder="lb" onChange={(v) => up(i(), { unit: v })} /><Num label="Most allowed" empty={null} value={q.max} onChange={(v) => up(i(), { max: v })} /><Num label="Quote above" empty={null} value={q.quoteOver} onChange={(v) => up(i(), { quoteOver: v })} /></div>
            <div class="ed-pair"><Money label="Price per unit" value={q.perUnitCents} onChange={(v) => up(i(), { perUnitCents: v })} /><Num label="Free units" value={q.free} onChange={(v) => up(i(), { free: v })} /><Money label="Member per unit" nullable placeholder="Same" value={q.memberPerUnitCents} onChange={(v) => up(i(), { memberPerUnitCents: v })} /></div>
          </Show>
          <Show when={q.type === 'check'}><div class="ed-pair"><Money label="Adds" value={q.cents} onChange={(v) => up(i(), { cents: v })} /><Num label="Adds minutes" value={q.minutes} onChange={(v) => up(i(), { minutes: v })} /></div></Show>
          <Show when={q.type === 'choice' || q.type === 'multi'}><Options options={q.options} onChange={(v) => up(i(), { options: v })} members={props.ctx.s.meta.modules.memberships} /></Show>
          <Show when={plans().length}><Field group label="Only for these memberships" hint="None ticked: everyone sees it."><div class="ed-checks"><For each={plans()}>{(p) => <Check label={p.name} value={(q.plans || []).includes(p.id)} onChange={(v) => up(i(), { plans: v ? [...new Set([...(q.plans || []), p.id])] : (q.plans || []).filter((x) => x !== p.id) })} />}</For></div></Field></Show>
        </div>
      </Show>
    </div>}</For>
    <button type="button" class="ed-add" onClick={() => { props.onChange([...props.fields, blankQ()]); setOpenQ(props.fields.length); }}>Add a question</button>
  </div>;
}

/** The choices of a Pick one or Pick any question; each can add a price or time, be refused or need a quote. */
function Options(props) {
  const [more, setMore] = createSignal(-1);
  const up = (i, patch) => props.onChange(props.options.map((x, j) => j === i ? { ...x, ...patch } : x));
  return <div class="ed-opts">
    <span class="ed-label">Choices</span>
    <For each={props.options}>{(x, i) => <div class="ed-opt">
      <div class="ed-opt-row">
        <input aria-label="Choice" value={x.label} maxLength={60} onInput={(e) => up(i(), { label: e.currentTarget.value })} />
        <span class="ed-money"><span aria-hidden="true">+$</span><input aria-label="Adds" inputMode="decimal" value={dollars(x.cents)} placeholder="0" onChange={(e) => up(i(), { cents: Math.max(0, Math.round(parseFloat(e.currentTarget.value || '0') * 100) || 0) })} /></span>
        <button type="button" class="ed-ic" aria-expanded={String(more() === i())} aria-label={`More for ${x.label}`} onClick={() => setMore(more() === i() ? -1 : i())}>⋯</button>
        <button type="button" class="ed-ic" aria-label={`Remove ${x.label}`} onClick={() => props.onChange(props.options.filter((_, j) => j !== i()))}>×</button>
      </div>
      <Show when={more() === i()}><div class="ed-opt-more">
        <Text label="Price group" value={x.group} max={40} placeholder="Folds choices under a heading" onChange={(v) => up(i(), { group: v })} />
        <div class="ed-pair"><Show when={props.members}><Money label="Members add" nullable placeholder="Same" value={x.memberCents} onChange={(v) => up(i(), { memberCents: v })} /></Show><Num label="Adds percent" max={500} value={x.pct} onChange={(v) => up(i(), { pct: v })} /><Num label="Adds minutes" value={x.minutes} onChange={(v) => up(i(), { minutes: v })} /></div>
        <Check label="Not accepted" hint="Shown, but stops the booking with a note." value={x.refuse} onChange={(v) => up(i(), { refuse: v })} />
        <Check label="Needs a quote" value={x.quote} onChange={(v) => up(i(), { quote: v })} />
      </div></Show>
    </div>}</For>
    <button type="button" class="ed-add" onClick={() => props.onChange([...props.options, { label: '', group: props.options.at(-1)?.group || '', cents: 0, memberCents: null, pct: 0, minutes: 0, refuse: false, quote: false }])}>Add a choice</button>
  </div>;
}
