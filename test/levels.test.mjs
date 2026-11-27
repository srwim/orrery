// Membership levels on the Kestrel showcase: Setup reads back every new option the way it was written, and in a real
// browser the Sample Evaluation Request goes Preview, Edit, Preview, Submit, while a member's code reveals hidden tabs.
import test, { before, after } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { Miniflare } from 'miniflare';
import { sign } from '../src/util.js';
import { serviceOpts } from '../src/opts.js';

const KEY = 'test-signing-key-0123456789', ORIGIN = 'http://orrery.test';
let mf, db, cookie;
const get = (path) => mf.dispatchFetch(ORIGIN + path, { redirect: 'manual', headers: { cookie } });
const form = (path, data) => mf.dispatchFetch(ORIGIN + path, { method: 'POST', redirect: 'manual', headers: { cookie, origin: ORIGIN }, body: new URLSearchParams(data) });
const flash = (r) => new URL(r.headers.get('location'), ORIGIN).searchParams.get('flash') || '';
const opts = async (id) => JSON.parse((await db.prepare('SELECT opts FROM services WHERE id = ?').bind(id).first()).opts);
const perks = async (id) => JSON.parse((await db.prepare('SELECT perks FROM plans WHERE id = ?').bind(id).first()).perks);
const unescape = (s) => s.replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&quot;/g, '"').replace(/&#39;/g, "'").replace(/&amp;/g, '&');

before(async () => {
  mf = new Miniflare({
    modules: true, scriptPath: 'src/worker.js', modulesRoot: '.',
    modulesRules: [{ type: 'Text', include: ['**/*.client.js', '**/*.css'] }, { type: 'ESModule', include: ['**/*.js'] }, { type: 'Data', include: ['**/*.woff2'] }],
    compatibilityDate: '2026-09-01', d1Databases: ['DB'], bindings: { SIGNING_KEY: KEY, BASE_URL: ORIGIN }
  });
  db = await mf.getD1Database('DB');
  for (const f of ['schema.sql', 'migrations/showcase-industries.sql']) for (const s of readFileSync(f, 'utf8').replace(/--.*$/gm, '').split(';').map((x) => x.trim()).filter(Boolean)) await db.prepare(s).run();
  cookie = `orrery_s=${await sign(KEY, { staff: 'showcase-kestrel-ivy' }, 3600)}`;
});
after(() => mf.dispose());

test('Setup shows the Sample Evaluation Request, the plans and their tab discounts as plain lines, and saving them back changes nothing', async () => {
  const before = await opts('showcase-kestrel-ser');
  const page = await (await get('/app/setup')).text();
  const box = (name, id) => unescape(new RegExp(`action="/app/setup/${id}"[^]*?<textarea name="${name}"[^>]*>([^]*?)</textarea>`).exec(page)[1]);
  const lines = box('fields', 'service/showcase-kestrel-ser/opts');
  assert.match(lines, /^Tests \| multi \| {AATCC} AATCC TM100-2019 \+\$315 member \$220, /m);
  assert.match(lines, /^Priority \| choice \| Normal, Priority \+30% \| for Corporate \| optional \| note /m);
  assert.match(lines, /^## Sample identification\nSamples \| long \| note One per line/m);
  assert.match(box('cats', 'plan/showcase-kestrel-corporate'), /^Testing 20%\nCertification 20%\nCompliance 10%\nSeminar 20%$/);
  // Saved back as shown: the same questions, ids and prices.
  const r = await form('/app/setup/service/showcase-kestrel-ser/opts', { unit: 'order', place: 'here', category: 'Testing', preview: 'on', shareResults: 'on', invoice: 'on', orderNote: before.orderNote, fields: lines });
  assert.match(flash(r), /options saved/);
  assert.deepEqual((await opts('showcase-kestrel-ser')).fields, serviceOpts(before).fields);
  assert.equal((await opts('showcase-kestrel-ser')).invoice, true, 'still invoiceable');
});

test('Setup: which memberships can book a service, hidden, and discounts by tab; with the mistakes it refuses', async () => {
  const send = (data) => form('/app/setup/service/showcase-kestrel-coc/opts', { unit: 'order', place: 'here', category: 'Certification', member_price: '275', ...data });
  assert.match(flash(await send({ hidden: 'on' })), /Hidden is for members-only services/);
  assert.match(flash(await send({ 'plan_showcase-kestrel-corporate': 'on', hidden: 'on', preview: 'on' })), /options saved/);
  assert.deepEqual(await opts('showcase-kestrel-coc').then((o) => [o.plans, o.hidden, o.preview, o.memberCents]), [['showcase-kestrel-corporate'], true, true, 27500]);
  const cfg = await (await get('/v1/kestrel/config')).json();
  assert.ok(!cfg.services.some((s) => s.id === 'showcase-kestrel-coc'), 'now hidden from the public');
  const corp = await (await get('/v1/kestrel/member?code=CORPDEMO26')).json(), lab = await (await get('/v1/kestrel/member?code=LABDEMO26')).json();
  assert.ok(corp.services.some((s) => s.id === 'showcase-kestrel-coc' && s.only[0] === 'Corporate'));
  assert.ok(!lab.services.some((s) => s.id === 'showcase-kestrel-coc'));
  const plan = { name: 'Laboratory', price: '750', interval: 'year', unlimited: 'on', blurb: 'Labs.', invoice: 'on', invoice_join: 'on' };
  assert.match(flash(await form('/app/setup/plan/showcase-kestrel-laboratory', { ...plan, cats: 'Nope 10%' })), /Discounts by tab/);
  assert.match(flash(await form('/app/setup/plan/showcase-kestrel-laboratory', { ...plan, 'visit_showcase-kestrel-verify-iso-22196-2011': 'on', cats: 'Seminar 15%\nTesting 5%' })), /Laboratory/);
  assert.deepEqual(await perks('showcase-kestrel-laboratory').then((k) => [k.cats, k.invoice, k.invoiceJoin]), [{ Seminar: 15, Testing: 5 }, true, true]);
});

test('in a browser: tick tests, Preview shows the filled form, Edit keeps the answers, Submit says it\'s in; a member code reveals hidden tabs', async (t) => {
  let chromium;
  try { ({ chromium } = createRequire(import.meta.url)('playwright')); } catch { return t.skip('needs Playwright'); }
  const browser = await chromium.launch();
  try {
    const page = await browser.newPage({ viewport: { width: 1100, height: 900 } });
    const errors = []; page.on('pageerror', (e) => errors.push(e.message));
    await page.route('**/*', async (route) => {
      const u = new URL(route.request().url());
      if (u.host === 'site.test') return route.fulfill({ contentType: 'text/html', body: '<!doctype html><main><div data-orrery="kestrel"></div></main><script src="http://orrery.test/embed.js"></script>' });
      if (u.host !== 'orrery.test') return route.abort();
      const r = await mf.dispatchFetch(u.href, { method: route.request().method(), headers: route.request().headers(), body: route.request().postData() || undefined });
      return route.fulfill({ status: r.status, headers: Object.fromEntries(r.headers), body: Buffer.from(await r.arrayBuffer()) });
    });
    await page.goto('http://site.test/');
    const w = page.locator('.orrery-booking');
    await w.getByRole('heading', { name: 'Sample Evaluation Request' }).waitFor();
    assert.deepEqual(await w.getByRole('tab').allTextContents(), ['Testing', 'Certification', 'Compliance', 'Seminar']);
    assert.ok(await w.locator('.o-svc-s').isHidden(), 'one service in the tab: the tab chose it, so no list');
    await page.waitForFunction(() => /Tick what you need to see the price/.test(document.querySelector('.orrery-booking').shadowRoot.querySelector('.o-tl').textContent));
    assert.deepEqual(await w.locator('.o-multi .o-grp').allTextContents(), ['AATCC', 'ASTM', 'Kestrel methods (KAM)', 'ISO', 'JIS'], 'the price list in groups');
    await w.getByLabel('Company name').fill('Acme Textiles');
    await w.getByLabel('Address', { exact: true }).fill('1 Mill Street');
    await w.getByRole('checkbox', { name: 'AATCC TM100-2019' }).check();
    await w.getByRole('checkbox', { name: 'ISO 22196:2011' }).check();
    await w.getByLabel('Antimicrobial technology used').fill('Silver chloride');
    await w.getByRole('checkbox', { name: 'US EPA' }).check();
    await w.getByLabel('Application method').selectOption('Pad');
    await w.getByLabel('Intended addition level').fill('0.5%');
    await w.getByLabel('Substrate composition').fill('100% polyester');
    await w.getByLabel('Intended end-use of the treated article').fill('Athletic socks');
    await w.getByLabel('Samples').fill('#1 Control\n#2 Treated, 0.5%');
    await w.getByLabel('Your name').fill('Kim Lee');
    await w.getByLabel('Email for your receipt').fill('kim@example.com');
    const go = w.locator('.o-go').first();
    await page.waitForFunction(() => { const b = document.querySelector('.orrery-booking').shadowRoot.querySelector('.o-go'); return b && !b.disabled && b.textContent === 'Preview'; });
    await go.click();
    const doc = w.locator('.o-doc');
    await doc.waitFor();
    if (process.env.SHOTS) await page.screenshot({ path: process.env.SHOTS + '/ser-preview.png', fullPage: true });
    assert.match(await doc.textContent(), /Sample Evaluation Request.*Submitted byKim Lee.*TestsAATCC TM100-2019, ISO 22196:2011.*Samples#1 Control#2 Treated, 0\.5%.*Total\$593\.00/s);
    assert.ok(await w.locator('.o-grid').isHidden());
    await w.getByRole('button', { name: 'Edit' }).click();
    assert.ok(await w.locator('.o-grid').isVisible());
    assert.equal(await w.getByLabel('Company name').inputValue(), 'Acme Textiles', 'Edit keeps every answer');
    await go.click();
    await w.getByRole('button', { name: 'Submit' }).click();
    await w.getByRole('heading', { name: 'Submitted.' }).waitFor();
    assert.match(await w.locator('.o-done').textContent(), /Your Sample Evaluation Request is in with Kestrel Analytical\..*Showcase page: nothing was saved/s);
    // A Corporate code reveals Verification and Training; Not you? hides them again.
    await w.getByRole('button', { name: 'Book another' }).click();
    await w.getByRole('button', { name: 'Add your code' }).click();
    await w.getByLabel('Member code').fill('CORPDEMO26');
    await w.getByRole('button', { name: 'Use code' }).click();
    await page.waitForFunction(() => document.querySelector('.orrery-booking').shadowRoot.querySelectorAll('[role=tab]').length === 6);
    assert.deepEqual(await w.getByRole('tab').allTextContents(), ['Testing', 'Certification', 'Compliance', 'Seminar', 'Verification', 'Training']);
    await w.getByRole('tab', { name: 'Verification' }).click();
    assert.deepEqual(await w.locator('.o-sub').allTextContents(), ['ISO 22196', 'AATCC TM100', 'ASTM E2149', 'ASTM E3160', 'JIS L1902', 'ISO 20743', 'JIS Z2801'], 'a sub-tab per method');
    await w.getByRole('tab', { name: 'JIS Z2801' }).click();
    await w.getByRole('heading', { name: 'JIS Z2801:2012' }).waitFor();
    assert.ok(await w.locator('.o-svc-s').isHidden());
    const yn = w.getByRole('radiogroup').first();
    await yn.getByRole('radio', { name: 'Yes' }).check();
    assert.equal(await yn.locator('input:checked').getAttribute('value'), 'Yes', 'Yes / No as a two-way switch');
    await page.waitForFunction(() => /Included with Corporate/.test(document.querySelector('.orrery-booking').shadowRoot.querySelector('.o-tl').textContent));
    assert.doesNotMatch(await w.locator('.o-when').textContent(), /labels|sample/i, 'a form, not a sample order');
    if (process.env.SHOTS) await page.screenshot({ path: process.env.SHOTS + '/verify-corporate.png', fullPage: true });
    await w.getByRole('tab', { name: 'Testing' }).click();
    assert.ok(await w.getByLabel('Priority').isVisible(), 'Corporate sees Priority');
    if (process.env.SHOTS) await page.screenshot({ path: process.env.SHOTS + '/ser-corporate.png', fullPage: true });
    await w.getByRole('button', { name: 'Not you?' }).click();
    assert.deepEqual(await w.getByRole('tab').allTextContents(), ['Testing', 'Certification', 'Compliance', 'Seminar']);
    assert.equal(await w.getByLabel('Priority').count(), 0);
    // Joining: Laboratory and Corporate fees can be invoiced; Individual's can't.
    await w.getByRole('button', { name: 'Become a member' }).click();
    const card = (name) => w.locator('.o-plancard').filter({ has: page.locator('strong').getByText(name, { exact: true }) });
    assert.equal(await card('Laboratory').getByRole('button', { name: 'Invoice me, due in 30 days' }).count(), 1);
    assert.equal(await card('Corporate').getByRole('button', { name: 'Invoice me, due in 30 days' }).count(), 1);
    assert.equal(await card('Individual').getByRole('button', { name: /Invoice me/ }).count(), 0);
    if (process.env.SHOTS) await w.locator('.o-join').screenshot({ path: process.env.SHOTS + '/join-invoice.png' });
    // A Laboratory member ordering tests: card or invoice.
    await w.getByRole('button', { name: 'Close' }).click();
    await w.getByRole('button', { name: 'Add your code' }).click();
    await w.getByLabel('Member code').fill('LABDEMO26');
    await w.getByRole('button', { name: 'Use code' }).click();
    await w.getByRole('button', { name: 'Not you?' }).waitFor();
    await w.getByRole('checkbox', { name: 'AATCC TM100-2019' }).check();
    await w.getByRole('radio', { name: 'Invoice me, due in 30 days' }).check();
    await page.waitForFunction(() => /Invoice emailed to you/.test(document.querySelector('.orrery-booking').shadowRoot.querySelector('.o-tl').textContent));
    assert.equal(await w.locator('.o-go').first().textContent(), 'Preview');
    assert.deepEqual(errors, []);
  } finally { await browser.close(); }
});
