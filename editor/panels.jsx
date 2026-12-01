// Look, Text, Book button and Advanced.
import { For, Show, createSignal } from 'solid-js';
import { snapshot } from 'solid-js';
import { Text, Select, Seg, Check, Field } from './ui.jsx';
import { newId } from './patch.js';

const fmtDate = (ts) => new Date(ts * 1000).toLocaleString(undefined, { month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit' });

/** Shrinks a picked image in the browser and stores it (logo and cover change right away; they aren't part of the draft). */
function upload(kind, file, done) {
  const W = kind === 'logo' ? 600 : 1800, H = kind === 'logo' ? 240 : 900, type = kind === 'logo' ? 'image/webp' : 'image/jpeg', img = new Image();
  img.onload = () => {
    const r = Math.min(1, W / img.width, H / img.height), c = document.createElement('canvas');
    c.width = Math.round(img.width * r); c.height = Math.round(img.height * r);
    c.getContext('2d').drawImage(img, 0, 0, c.width, c.height);
    let d = c.toDataURL(type, 0.85); if (!d.startsWith('data:' + type)) d = c.toDataURL('image/png');
    fetch(`/app/setup/brand/${kind}`, { method: 'POST', body: new URLSearchParams({ image: d }) }).then(done, done);
  };
  img.src = URL.createObjectURL(file);
}

export function LookPanel(props) {
  const { s, change, reload, post } = props.ctx, L = () => s.page.look;
  const set = (k) => (v) => change((p) => { p.look[k] = v; if (k !== 'name' && k !== 'about') p.look.preset = ''; });
  const [site, setSite] = createSignal(''), [found, setFound] = createSignal(null), [busy, setBusy] = createSignal(false);
  const match = async () => { setBusy(true); setFound(await post('/app/page/match', { url: site() })); setBusy(false); };
  const useFound = () => { const f = found(); change((p) => { if (f.accent) p.look.accent = f.accent; p.look.theme = f.theme; p.look.heading = f.heading; p.look.preset = ''; }); };
  const photo = (kind) => <Field label={kind === 'logo' ? 'Logo' : 'Cover photo'} id={`f-look-${kind}`} hint={kind === 'cover' ? 'Across the top of your booking page.' : ''}>
    <span class="ed-photo">
      <Show when={s.meta[kind]}><img src={s.meta[kind]} alt="" class={kind} /></Show>
      <label class="btn btn-quiet btn-sm">{s.meta[kind] ? 'Change' : 'Add'}<input type="file" accept="image/*" hidden onChange={(e) => e.currentTarget.files[0] && upload(kind, e.currentTarget.files[0], reload)} /></label>
      <Show when={s.meta[kind]}><button type="button" class="btn btn-quiet btn-sm" onClick={() => fetch(`/app/setup/brand/${kind}`, { method: 'POST', body: new URLSearchParams({ remove: '1' }) }).then(reload)}>Remove</button></Show>
    </span>
  </Field>;
  return <div class="ed-stack">
    <section class="ed-group">
      <h2>Start from a look</h2>
      <div class="ed-presets">
        <For each={s.meta.presets}>{(p) => <button type="button" class="ed-preset" aria-pressed={String(L().preset === p.k)} onClick={() => change((d) => { Object.assign(d.look, { accent: p.accent, theme: p.theme, heading: p.heading, radius: p.radius, preset: p.k }); })}
          style={{ '--sw-bg': p.theme === 'night' ? '#14161a' : '#f6f2ea', '--sw-fg': p.theme === 'night' ? '#ece6da' : '#1c1b1f', '--sw-ac': p.accent, '--sw-r': { soft: '8px', round: '14px', square: '2px' }[p.radius] }}>
          <span class="ed-swatch" aria-hidden="true"><span class={['ed-sw-h', p.heading]}>Aa</span><span class="ed-sw-b" /></span>{p.name}</button>}</For>
      </div>
    </section>
    <section class="ed-group">
      <h2>Match your website</h2>
      <div class="ed-inline-form"><input aria-label="Your website address" placeholder="https://yoursite.com" value={site()} onInput={(e) => setSite(e.currentTarget.value)} onKeyDown={(e) => e.key === 'Enter' && match()} /><button type="button" class="btn btn-quiet btn-sm" disabled={busy() || !site()} onClick={match}>{busy() ? 'Reading…' : 'Read it'}</button></div>
      <Show when={found()}>{(f) => <Show when={!f().error} fallback={<p class="ed-hint ed-bad">{f().error}</p>}>
        <div class="ed-found">
          <p class="ed-hint">From {f().site}: {f().theme === 'night' ? 'a dark site' : 'a light site'}, {f().heading === 'sans' ? 'clean sans-serif headings' : 'serif headings'}{f().font ? ` (${f().font})` : ''}. Click a colour to use it as your accent.</p>
          <div class="ed-colors"><For each={f().colors}>{(c) => <button type="button" class="ed-color" style={{ background: c }} aria-label={`Use ${c}`} onClick={() => set('accent')(c)} />}</For></div>
          <button type="button" class="btn btn-quiet btn-sm" onClick={useFound}>Use these</button>
        </div>
      </Show>}</Show>
    </section>
    <section class="ed-group">
      <h2>Your business</h2>
      <Text label="Name" id="f-look-name" value={L().name} max={80} onChange={set('name')} />
      <Text label="About, under your name" id="f-look-about" long rows={3} max={600} value={L().about} onChange={set('about')} />
      {photo('logo')}{photo('cover')}
      <p class="ed-hint">Photos change on your page right away; everything else waits for Publish.</p>
    </section>
    <section class="ed-group">
      <h2>Colour and type</h2>
      <Field label="Accent colour" id="f-look-accent"><span class="ed-colorpick"><input type="color" id="f-look-accent" value={L().accent} onInput={(e) => set('accent')(e.currentTarget.value)} /><input aria-label="Accent colour as hex" value={L().accent} maxLength={7} onChange={(e) => /^#[0-9a-f]{6}$/i.test(e.currentTarget.value) && set('accent')(e.currentTarget.value.toLowerCase())} /></span></Field>
      <Seg label="Page" id="f-look-theme" value={L().theme} options={[['bone', 'Light'], ['night', 'Dark']]} onChange={set('theme')} />
      <Select label="Headings" id="f-look-heading" value={L().heading} options={[['display', 'Elegant serif'], ['serif', 'Book serif'], ['sans', 'Clean sans-serif']]} onChange={set('heading')} />
      <Seg label="Corners" id="f-look-radius" value={L().radius} options={[['square', 'Square'], ['soft', 'Soft'], ['round', 'Round']]} onChange={set('radius')} />
      <p class="ed-hint">On your own site the booking form takes on the site's font and colours, keeping your accent where it reads well. Check it with "On a light site" and "On a dark site" above the preview.</p>
    </section>
  </div>;
}

export function TextPanel(props) {
  const { s, change } = props.ctx;
  return <div class="ed-stack"><section class="ed-group">
    <h2>Words on your booking form</h2>
    <p class="ed-hint">Leave one empty to keep Orrery's wording. You can also double-click text in the preview and type over it.</p>
    <For each={s.meta.text}>{(t) => <Text label={t[1]} id={`f-text-${t[0]}`} placeholder={t[2]} max={120} value={s.page.text[t[0]] || ''} onChange={(v) => change((p) => { p.text[t[0]] = v; })} />}</For>
  </section></div>;
}

export function ButtonPanel(props) {
  const { s, change } = props.ctx, B = () => s.page.button, set = (k) => (v) => change((p) => { p.button[k] = v; });
  return <div class="ed-stack"><section class="ed-group">
    <h2>Book button</h2>
    <p class="ed-hint">A floating button that opens booking in a side panel on any page of your site. See it with "On a light site" or "On a dark site".</p>
    <Text label="Label" id="f-button-label" value={B().label} max={40} onChange={set('label')} />
    <Seg label="Shape" id="f-button-shape" value={B().shape} options={[['pill', 'Pill'], ['rounded', 'Rounded'], ['square', 'Square']]} onChange={set('shape')} />
    <Seg label="Size" id="f-button-size" value={B().size} options={[['regular', 'Regular'], ['large', 'Large']]} onChange={set('size')} />
    <Seg label="Corner" id="f-button-side" value={B().side} options={[['left', 'Bottom left'], ['right', 'Bottom right']]} onChange={set('side')} />
    <Check label="Its own colour" hint="Off: your accent colour. The text colour is picked for contrast." value={!!B().color} onChange={(v) => set('color')(v ? s.page.look.accent : '')} />
    <Show when={B().color}><Field label="Button colour"><input type="color" value={B().color} onInput={(e) => set('color')(e.currentTarget.value)} /></Field></Show>
    <Check label="Show the Orrery mark" value={B().icon} onChange={set('icon')} />
    <p class="ed-hint">Add it to your site once: <code>{`<a href="${s.meta.base}/b/${s.meta.slug}" data-orrery="button">Book</a><script src="${s.meta.base}/embed.js" defer></script>`}</code></p>
  </section></div>;
}

const VARS = [['--o-accent', 'Buttons, links, selected things'], ['--o-on-accent', 'Text on the accent'], ['--o-ground', 'Background'], ['--o-text', 'Text'], ['--o-font', 'Body font'], ['--o-display', 'Heading font'], ['--o-radius', 'Corners'], ['--o-line', 'Borders'], ['--o-raised', 'Panels'], ['--o-tint', 'Selected rows']];

export function AdvancedPanel(props) {
  const { s, change, discard } = props.ctx;
  const [note, setNote] = createSignal('');
  const exportPage = () => {
    const a = document.createElement('a');
    a.href = URL.createObjectURL(new Blob([JSON.stringify({ orrery: 'page', version: 1, exported: new Date().toISOString(), page: snapshot(s.page) }, null, 2)], { type: 'application/json' }));
    a.download = `${s.meta.slug}-page.json`; a.click(); URL.revokeObjectURL(a.href);
  };
  /** A page file from here or another Orrery page. Services keep their ids only on the page they came from; people,
   *  resources and memberships that don't exist here are dropped. It lands in the draft, so nothing is live yet. */
  const importPage = async (file) => {
    let d; try { d = JSON.parse(await file.text()); } catch { d = null; }
    if (!d || d.orrery !== 'page' || !d.page?.look || !Array.isArray(d.page.services)) { setNote('That isn\'t an Orrery page file.'); return; }
    const staff = new Set(s.meta.staff.map((x) => x.id)), plans = new Set(s.meta.plans.map((x) => x.id)), here = new Set(s.live.services.map((x) => x.id));
    const page = d.page;
    page.services = page.services.map((x) => {
      const o = { ...x.opts };
      if (o.who) o.who = o.who.filter((i) => staff.has(i)); if (o.also) o.also = o.also.filter((i) => staff.has(i));
      if (o.leader && !staff.has(o.leader)) o.leader = null;
      o.plans = (o.plans || []).filter((i) => plans.has(i));
      return { ...x, id: here.has(x.id) ? x.id : newId(), opts: o };
    });
    change((p) => { Object.assign(p, { look: { ...page.look }, text: page.text || {}, css: page.css || '', button: page.button || p.button, cats: page.cats || [], services: page.services }); });
    setNote(`Loaded ${file.name} into your draft. Check the preview, then Publish, or Undo.`);
  };
  const restore = async (v) => {
    const r = await fetch(`/app/page/version/${v.id}`).then((x) => x.json());
    if (!r.page) return;
    change((p) => { Object.assign(p, { look: r.page.look, text: r.page.text, css: r.page.css, button: r.page.button, cats: r.page.cats, services: r.page.services }); }); // ids are real: a service removed since comes back
    setNote(`The page as published ${fmtDate(v.created_at)} is in your draft. Publish to bring it back, or Undo.`);
  };
  return <div class="ed-stack">
    <section class="ed-group">
      <h2>Your own CSS</h2>
      <p class="ed-hint">Applied inside the booking form only, so it can't affect the rest of your site. No imports or outside images. These variables do most of the work:</p>
      <dl class="ed-vars"><For each={VARS}>{(v) => <><dt><code>{v[0]}</code></dt><dd>{v[1]}</dd></>}</For></dl>
      <Text label="CSS" id="f-css" long code rows={8} max={20000} value={s.page.css} placeholder={':host { --o-radius: 0; }\n.o-go { text-transform: uppercase; letter-spacing: .04em; }'} onChange={(v) => change((p) => { p.css = v; })} />
    </section>
    <section class="ed-group">
      <h2>Copy a page</h2>
      <p class="ed-hint">Save this page's look, text, menu and services as a file, or load one from another Orrery page into your draft.</p>
      <div class="ed-inline-form"><button type="button" class="btn btn-quiet btn-sm" onClick={exportPage}>Download page file</button>
        <label class="btn btn-quiet btn-sm">Load a page file<input type="file" accept="application/json,.json" hidden onChange={(e) => e.currentTarget.files[0] && importPage(e.currentTarget.files[0])} /></label></div>
    </section>
    <section class="ed-group">
      <h2>Earlier versions</h2>
      <Show when={s.versions.length} fallback={<p class="ed-hint">Each time you publish, the page is kept here.</p>}>
        <ul class="ed-versions"><For each={s.versions}>{(v) => <li><span>{fmtDate(v.created_at)}<span class="ed-hint"> by {v.by_name}</span></span><button type="button" class="btn btn-quiet btn-sm" onClick={() => restore(v)}>Restore</button></li>}</For></ul>
      </Show>
      <Show when={s.status === 'draft'}><button type="button" class="btn btn-quiet btn-sm" onClick={discard}>Discard the draft</button></Show>
    </section>
    <Show when={note()}><p class="ed-hint" role="status">{note()}</p></Show>
  </div>;
}
