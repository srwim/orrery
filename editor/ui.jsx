// Small form pieces for the editor: every one takes a value and an onChange, and writes nothing itself.
import { For, Show, createSignal } from 'solid-js';

export const dollars = (c) => c == null || c === '' ? '' : (Number(c) / 100).toFixed(Number(c) % 100 ? 2 : 0);
export const cents = (v) => { const n = Math.round(parseFloat(String(v).replace(/[$,]/g, '')) * 100); return Number.isFinite(n) && n >= 0 ? n : 0; };
export const hm = (m) => `${String(Math.floor((m || 0) / 60) % 24).padStart(2, '0')}:${String((m || 0) % 60).padStart(2, '0')}`;
export const mins = (v) => { const [h, m] = String(v || '').split(':').map(Number); return Number.isFinite(h) ? h * 60 + (m || 0) : 0; };
export const DAYS = ['S', 'M', 'T', 'W', 'T', 'F', 'S'], DAY_NAMES = ['Sunday', 'Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday'];

/** A labelled control. `id` lets a click in the preview find it. */
export function Field(props) {
  const inner = () => <><span class="ed-label">{props.label}</span>{props.children}<Show when={props.hint}><span class="ed-hint">{props.hint}</span></Show></>;
  // A group of several controls (rows, ticks) is a labelled group, not a <label>, so a click on its title doesn't wander.
  return <Show when={props.group} fallback={<label class={['ed-field', { wide: props.wide }]} for={props.id}>{inner()}</label>}><div class="ed-field" role="group" aria-label={props.label} id={props.id}>{inner()}</div></Show>;
}
export function Text(props) {
  return <Field label={props.label} hint={props.hint} id={props.id} wide={props.wide}>
    <Show when={props.long} fallback={<input id={props.id} value={props.value ?? ''} placeholder={props.placeholder || ''} maxLength={props.max || 200} onInput={(e) => props.onChange(e.currentTarget.value)} />}>
      <textarea id={props.id} rows={props.rows || 3} value={props.value ?? ''} placeholder={props.placeholder || ''} maxLength={props.max || 2000} spellcheck={props.code ? false : true} class={{ 'ed-code': props.code }} onInput={(e) => props.onChange(e.currentTarget.value)} />
    </Show>
  </Field>;
}
export function Num(props) {
  return <Field label={props.label} hint={props.hint} id={props.id}><input id={props.id} type="number" inputMode="numeric" min={props.min ?? 0} max={props.max} step={props.step || 1} value={props.value ?? ''} placeholder={props.placeholder || ''}
    onInput={(e) => { const v = e.currentTarget.value; props.onChange(v === '' ? (props.empty ?? 0) : Number(v)); }} /></Field>;
}
/** Money typed in dollars, kept in cents. Empty can mean "none" (null) when `nullable`. */
export function Money(props) {
  return <Field label={props.label} hint={props.hint} id={props.id}><span class="ed-money"><span aria-hidden="true">$</span><input id={props.id} inputMode="decimal" value={dollars(props.value)} placeholder={props.placeholder ?? '0'}
    onChange={(e) => { const v = e.currentTarget.value.trim(); props.onChange(v === '' && props.nullable ? null : cents(v)); e.currentTarget.value = dollars(v === '' && props.nullable ? null : cents(v)); }} /></span></Field>;
}
export function Time(props) {
  return <Field label={props.label} id={props.id}><input id={props.id} type="time" value={hm(props.value)} onChange={(e) => props.onChange(mins(e.currentTarget.value))} /></Field>;
}
export function Select(props) {
  return <Field label={props.label} hint={props.hint} id={props.id}><select id={props.id} value={props.value ?? ''} onChange={(e) => props.onChange(e.currentTarget.value)}>
    <For each={props.options}>{(o) => <option value={o[0]} selected={o[0] === (props.value ?? '')}>{o[1]}</option>}</For></select></Field>;
}
export function Check(props) {
  return <label class="ed-check"><input type="checkbox" class="check" id={props.id} checked={!!props.value} onChange={(e) => props.onChange(e.currentTarget.checked)} /><span>{props.label}<Show when={props.hint}><span class="ed-hint">{props.hint}</span></Show></span></label>;
}
/** One choice of a few, as a row of buttons. */
export function Seg(props) {
  return <div class="ed-field"><span class="ed-label" id={props.id + '-l'}>{props.label}</span><div class="ed-seg" role="radiogroup" aria-labelledby={props.id + '-l'} id={props.id}>
    <For each={props.options}>{(o) => <button type="button" role="radio" aria-checked={String(props.value === o[0])} onClick={() => props.onChange(o[0])}>{o[1]}</button>}</For></div></div>;
}
export function Days(props) {
  const on = (d) => (props.value || []).includes(d);
  return <div class="ed-days" role="group" aria-label="Days">
    <For each={DAYS}>{(l, i) => <button type="button" aria-pressed={String(on(i()))} aria-label={DAY_NAMES[i()]} onClick={() => props.onChange(on(i()) ? props.value.filter((x) => x !== i()) : [...(props.value || []), i()].sort())}>{l}</button>}</For></div>;
}
/** A list of rows with a column per field; add, remove, move. Each column: { k, label, type, w }. */
export function Rows(props) {
  const set = (i, k, v) => props.onChange(props.rows.map((r, j) => j === i ? { ...r, [k]: v } : r));
  const cell = (r, i, c) => {
    const v = r[c.k], ch = (x) => set(i, c.k, x), lab = c.label;
    if (c.type === 'money') return <span class="ed-money"><span aria-hidden="true">$</span><input aria-label={lab} inputMode="decimal" value={dollars(v)} placeholder="0" onChange={(e) => ch(c.nullable && !e.currentTarget.value.trim() ? null : cents(e.currentTarget.value))} /></span>;
    if (c.type === 'number') return <input aria-label={lab} type="number" min={c.min ?? 0} value={v ?? ''} placeholder={c.placeholder || ''} onInput={(e) => ch(e.currentTarget.value === '' ? (c.empty ?? 0) : Number(e.currentTarget.value))} />;
    if (c.type === 'time') return <input aria-label={lab} type="time" value={hm(v)} onChange={(e) => ch(mins(e.currentTarget.value))} />;
    if (c.type === 'date') return <input aria-label={lab} type="date" value={v || ''} onChange={(e) => ch(e.currentTarget.value)} />;
    if (c.type === 'days') return <Days value={v} onChange={ch} />;
    if (c.type === 'check') return <input aria-label={lab} type="checkbox" class="check" checked={!!v} onChange={(e) => ch(e.currentTarget.checked)} />;
    return <input aria-label={lab} value={v ?? ''} placeholder={c.placeholder || ''} maxLength={c.max || 80} onInput={(e) => ch(e.currentTarget.value)} />;
  };
  return <div class="ed-rows" id={props.id}>
    <Show when={props.rows.length} fallback={<p class="ed-hint">{props.empty || 'None yet.'}</p>}>
      <div class="ed-rows-grid" style={{ 'grid-template-columns': props.cols.map((c) => c.w || '1fr').join(' ') + ' auto' }}>
        <For each={props.cols}>{(c) => <span class="ed-rows-h">{c.label}</span>}</For><span />
        <For each={props.rows}>{(r, i) => <>
          <For each={props.cols}>{(c) => cell(r, i(), c)}</For>
          <button type="button" class="ed-x" aria-label={`Remove row ${i() + 1}`} onClick={() => props.onChange(props.rows.filter((_, j) => j !== i()))}>×</button>
        </>}</For>
      </div>
    </Show>
    <button type="button" class="ed-add" onClick={() => props.onChange([...props.rows, { ...(props.blank || {}) }])}>{props.add || 'Add'}</button>
  </div>;
}
/** Opens and closes; the summary says what's inside so a closed one still informs. */
export function Fold(props) {
  const [open, setOpen] = createSignal(() => !!props.open);
  return <section class={['ed-fold', { open: open() }]} id={props.id}>
    <button type="button" class="ed-fold-h" aria-expanded={String(open())} onClick={() => setOpen(!open())}><span>{props.title}</span><Show when={props.summary}><span class="ed-hint">{props.summary}</span></Show><span class="ed-chev" aria-hidden="true">›</span></button>
    <Show when={open()}><div class="ed-fold-b">{props.children}</div></Show>
  </section>;
}
