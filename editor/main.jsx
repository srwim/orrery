// Orrery page editor: settings on the left, the real booking page on the right, updating as you change things.
// Changes save to a draft by themselves; the live page changes only on Publish. Undo and redo cover the session.
import { createSignal, createStore, createMemo, createEffect, onSettled, snapshot, Show, For, flush } from 'solid-js';
import { render } from '@solidjs/web';
import { diff, apply } from './patch.js';
import { LookPanel, TextPanel, ButtonPanel, AdvancedPanel } from './panels.jsx';
import { MenuPanel } from './menu.jsx';
import { mountRows } from './rows.jsx';

const post = (url, body) => fetch(url, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) }).then(async (r) => ({ status: r.status, ...(await r.json().catch(() => ({}))) }));
const TABS = [['look', 'Look'], ['menu', 'Menu and services'], ['text', 'Text'], ['button', 'Book button'], ['advanced', 'Advanced']];

function Editor(props) {
  const init = props.state, page0 = apply(init.live, init.draft);
  // Links from Setup and the guide open where they point: #tab=menu, #svc=<id>.
  const h = new URLSearchParams(location.hash.slice(1)), svc0 = page0.services.some((x) => x.id === h.get('svc')) ? h.get('svc') : null;
  const [s, set] = createStore({
    live: init.live, page: page0, rev: init.rev, meta: init.meta, versions: init.versions,
    status: init.draft ? 'draft' : 'live', msg: '', tab: svc0 ? 'menu' : TABS.some((t) => t[0] === h.get('tab')) ? h.get('tab') : 'look', svc: svc0, focus: '',
    view: { host: '', device: 'desktop', as: '' }, tick: 0
  });
  // Undo and redo: whole-page snapshots, one per burst of typing.
  let undo = [], redo = [], lastPush = 0, saveT = 0, saving = null, quiet = false;
  const [hist, setHist] = createSignal({ u: 0, r: 0 });
  const bumpHist = () => setHist({ u: undo.length, r: redo.length });

  /** Every change goes through here: `fn` edits the page draft-first; `opts.quiet` skips reloading the preview. */
  const change = (fn, opts = {}) => {
    const now = Date.now();
    if (now - lastPush > 700) { undo.push(JSON.stringify(snapshot(s.page))); if (undo.length > 100) undo.shift(); redo = []; bumpHist(); }
    lastPush = now;
    set((d) => { fn(d.page); });
    quiet = !!opts.quiet;
    schedule();
  };
  const schedule = () => { clearTimeout(saveT); set((d) => { d.status = 'saving'; }); saveT = setTimeout(save, 450); };
  async function save() {
    clearTimeout(saveT);
    flush();
    const draft = diff(snapshot(s.live), snapshot(s.page)), q = quiet;
    quiet = false;
    saving = post('/app/page/draft', { rev: s.rev, draft });
    const r = await saving;
    saving = null;
    if (r.status === 409) { set((d) => { d.rev = r.rev; d.page = apply(snapshot(d.live), r.draft); d.status = r.draft ? 'draft' : 'live'; d.msg = r.error; d.tick++; }); return; }
    if (r.status !== 200) { set((d) => { d.status = 'error'; d.msg = r.error || 'Couldn\'t save. Check your connection; your changes are still here.'; }); return; }
    set((d) => { d.rev = r.rev; d.status = draft ? 'draft' : 'live'; d.msg = ''; if (!q) d.tick++; });
  }
  const restore = (json) => { set((d) => { d.page = JSON.parse(json); }); schedule(); };
  const doUndo = () => { if (!undo.length) return; redo.push(JSON.stringify(snapshot(s.page))); restore(undo.pop()); lastPush = 0; bumpHist(); };
  const doRedo = () => { if (!redo.length) return; undo.push(JSON.stringify(snapshot(s.page))); restore(redo.pop()); lastPush = 0; bumpHist(); };

  async function reload() {
    const st = await fetch('/app/page/state').then((r) => r.json());
    set((d) => { d.live = st.live; d.page = apply(st.live, st.draft); d.rev = st.rev; d.meta = st.meta; d.versions = st.versions; d.tick++; });
  }
  async function publish() {
    if (saveT || saving) { await (saving || save()); }
    set((d) => { d.status = 'publishing'; d.msg = ''; });
    const r = await post('/app/page/publish', { rev: s.rev });
    if (r.status !== 200) { set((d) => { d.status = 'draft'; d.msg = r.error || 'Couldn\'t publish.'; }); if (r.where) jump(r.where); return; }
    await reload();
    set((d) => { d.status = 'published'; });
  }
  async function discard() {
    const r = await post('/app/page/draft', { rev: s.rev, draft: null });
    if (r.status === 200) { set((d) => { d.rev = r.rev; d.page = apply(snapshot(d.live), null); d.status = 'live'; d.tick++; }); undo = []; redo = []; bumpHist(); }
  }

  /** Go to a setting: from a click in the preview or a publishing problem. Keys: look:x, text:x, svc:id, cat:name. */
  function jump(key) {
    const [kind, ...rest] = key.split(':'), v = rest.join(':');
    set((d) => {
      if (kind === 'look') { d.tab = 'look'; d.focus = 'f-look-' + v; }
      else if (kind === 'text') { d.tab = 'text'; d.focus = 'f-text-' + v; }
      else if (kind === 'svc') { d.tab = 'menu'; d.svc = d.page.services.some((x) => x.id === v) ? v : null; d.focus = 'f-svc-name'; }
      else if (kind === 'cat') { d.tab = 'menu'; d.svc = null; d.focus = 'f-cat-' + v; }
    });
  }
  createEffect(() => s.focus, (id) => {
    if (!id) return;
    requestAnimationFrame(() => requestAnimationFrame(() => {
      const el = document.getElementById(id);
      if (el) { el.scrollIntoView({ block: 'center', behavior: 'smooth' }); el.focus({ preventScroll: true }); el.closest('.ed-field, .ed-check, .ed-tab-row')?.classList.add('ed-flash'); setTimeout(() => el.closest('.ed-flash')?.classList.remove('ed-flash'), 1200); }
      set((d) => { d.focus = ''; });
    }));
  });

  onSettled(() => {
    const onMsg = (e) => {
      if (e.origin !== location.origin || !e.data || !e.data.orrery) return;
      if (e.data.orrery === 'edit') jump(e.data.key);
      if (e.data.orrery === 'text') change((p) => { p.text[e.data.key] = e.data.value; }, { quiet: true });
    };
    const onKey = (e) => {
      if (!(e.metaKey || e.ctrlKey) || e.key.toLowerCase() !== 'z' || /INPUT|TEXTAREA|SELECT/.test(document.activeElement?.tagName)) return;
      e.preventDefault(); e.shiftKey ? doRedo() : doUndo();
    };
    const onLeave = (e) => { if (saveT || saving) { save(); e.preventDefault(); } };
    addEventListener('message', onMsg); addEventListener('keydown', onKey); addEventListener('beforeunload', onLeave);
    return () => { removeEventListener('message', onMsg); removeEventListener('keydown', onKey); removeEventListener('beforeunload', onLeave); };
  });

  const ctx = { s, set, change, jump, reload, discard, post };
  const statusText = createMemo(() => ({ live: 'Everything is live', draft: 'Draft saved: not live yet', saving: 'Saving…', publishing: 'Publishing…', published: 'Published. Your page is live with these changes.', error: 'Not saved' }[s.status]));
  return <div class="ed">
    <header class="ed-top">
      <a class="ed-back" href="/app/setup">Setup</a>
      <h1>Booking page</h1>
      <span class={['ed-status', s.status]} role="status">{statusText()}</span>
      <span class="ed-top-actions">
        <button type="button" class="btn btn-quiet btn-sm" disabled={!hist().u} onClick={doUndo} title="Undo (Ctrl+Z)">Undo</button>
        <button type="button" class="btn btn-quiet btn-sm" disabled={!hist().r} onClick={doRedo} title="Redo (Ctrl+Shift+Z)">Redo</button>
        <a class="btn btn-quiet btn-sm" href={`/b/${s.meta.slug}`} target="_blank" rel="noopener">Live page</a>
        <button type="button" class="btn btn-primary btn-sm" disabled={!(s.status === 'draft' || s.status === 'saving' || s.status === 'error')} onClick={publish}>Publish</button>
      </span>
    </header>
    <Show when={s.msg}><p class="ed-msg" role="alert">{s.msg}</p></Show>
    <Show when={s.meta.missing.length}><p class="ed-missing">Before this page takes bookings: {s.meta.missing.join(' ')} <a href="/app/setup">Open Setup</a></p></Show>
    <div class="ed-body">
      <aside class="ed-side">
        <nav class="ed-tabs" role="tablist" aria-label="What to edit">
          <For each={TABS}>{(t) => <button type="button" role="tab" aria-selected={String(s.tab === t[0])} onClick={() => set((d) => { d.tab = t[0]; d.svc = null; })}>{t[1]}</button>}</For>
        </nav>
        <div class="ed-panel" role="tabpanel">
          <Show when={s.tab === 'look'}><LookPanel ctx={ctx} /></Show>
          <Show when={s.tab === 'menu'}><MenuPanel ctx={ctx} /></Show>
          <Show when={s.tab === 'text'}><TextPanel ctx={ctx} /></Show>
          <Show when={s.tab === 'button'}><ButtonPanel ctx={ctx} /></Show>
          <Show when={s.tab === 'advanced'}><AdvancedPanel ctx={ctx} /></Show>
        </div>
      </aside>
      <Preview ctx={ctx} />
    </div>
  </div>;
}

/** Two frames: the next version loads out of sight and swaps in when ready, at the same scroll, so nothing flashes. */
function Preview(props) {
  const { s, set } = props.ctx;
  const [front, setFront] = createSignal(0);
  const frames = [];
  const src = createMemo(() => `/app/page/preview?t=${s.tick}${s.view.host ? `&host=${s.view.host}` : ''}${s.view.as ? `&as=${encodeURIComponent(s.view.as)}` : ''}`);
  createEffect(() => src(), (u) => {
    const back = frames[1 - front()], cur = frames[front()];
    if (!cur || !back) return;
    if (!cur.getAttribute('src')) { cur.src = u; return; } // first load
    back.onload = () => {
      try { back.contentWindow.scrollTo(0, cur.contentWindow.scrollY || 0); } catch { /* same origin; fine if not loaded yet */ }
      setFront(1 - front());
    };
    back.src = u;
  });
  const view = (k, v) => set((d) => { d.view[k] = v; });
  return <section class="ed-preview" aria-label="Preview">
    <div class="ed-preview-bar">
      <div class="ed-seg" role="radiogroup" aria-label="Show">
        <For each={[['', 'Booking page'], ['light', 'On a light site'], ['dark', 'On a dark site']]}>{(o) => <button type="button" role="radio" aria-checked={String(s.view.host === o[0])} onClick={() => view('host', o[0])}>{o[1]}</button>}</For>
      </div>
      <div class="ed-seg" role="radiogroup" aria-label="Screen">
        <For each={[['desktop', 'Desktop'], ['phone', 'Phone']]}>{(o) => <button type="button" role="radio" aria-checked={String(s.view.device === o[0])} onClick={() => view('device', o[0])}>{o[1]}</button>}</For>
      </div>
      <Show when={s.meta.plans.length}>
        <label class="ed-inline">As<select value={s.view.as} onChange={(e) => view('as', e.currentTarget.value)}><option value="">Anyone</option><For each={s.meta.plans}>{(p) => <option value={p.id}>A {p.name} member</option>}</For></select></label>
      </Show>
      <span class="ed-hint">Click anything to edit it. Double-click text to rewrite it.</span>
    </div>
    <div class={['ed-frame', s.view.device]}>
      <For each={[0, 1]}>{(i) => <iframe title="Preview of your booking page" ref={(el) => (frames[i] = el)} class={{ on: front() === i }} aria-hidden={String(front() !== i)} tabIndex={front() === i ? 0 : -1} />}</For>
    </div>
  </section>;
}

const el = document.getElementById('editor');
if (el) { const state = JSON.parse(el.getAttribute('data-state')); el.textContent = ''; render(() => <Editor state={state} />, el); }
mountRows();
