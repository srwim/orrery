// Guards on how updates ship: site assets are cache-busted, the plugin zip matches its source, every migration is in the
// deploy script, and the version the worker reports is the one the README and plugin talk about.
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, readdirSync } from 'node:fs';
import { spawnSync } from 'node:child_process';
import { stamped } from '../scripts/stamp-site.mjs';
import { VERSION, COMMIT } from '../src/version.js';

test('site pages load the current orrery.css and app.js (run `npm run site` after changing either)', () => {
  for (const f of readdirSync('site').filter((x) => x.endsWith('.html'))) {
    const html = readFileSync(`site/${f}`, 'utf8');
    assert.equal(html, stamped(html), `${f} is stamped with the current asset versions`);
    assert.doesNotMatch(html, /(href|src)="(orrery\.css|app\.js)"/, `${f}: no unstamped asset`);
  }
});

test('the plugin zip on the site is built from wordpress/orrery as it stands', (t) => {
  for (const f of ['orrery.php', 'readme.txt']) {
    const r = spawnSync('unzip', ['-p', 'site/orrery-wordpress.zip', `orrery/${f}`], { encoding: 'utf8', maxBuffer: 1 << 24 });
    if (r.error) return t.skip('needs unzip');
    assert.equal(r.stdout, readFileSync(`wordpress/orrery/${f}`, 'utf8'), `${f} in the zip matches the source; rebuild the zip`);
  }
});

test('every numbered migration since 0007 is run by deploy.ps1', () => {
  const deploy = readFileSync('deploy.ps1', 'utf8');
  for (const f of readdirSync('migrations').filter((x) => /^\d{4}-/.test(x) && x >= '0007')) assert.ok(deploy.includes(`migrations/${f}`), `${f} is in deploy.ps1`);
});

test('one version everywhere: the worker, package.json and the README', () => {
  assert.match(VERSION, /^\d+\.\d+\.\d+$/);
  assert.equal(JSON.parse(readFileSync('package.json', 'utf8')).version, VERSION);
  assert.ok(readFileSync('README.md', 'utf8').startsWith(`# Orrery ${VERSION.split('.').slice(0, 2).join('.')}`), 'the README title carries the same major.minor');
  assert.equal(COMMIT, 'dev', 'a checkout reports dev; only a release zip carries a commit');
  assert.match(readFileSync('.gitattributes', 'utf8'), /^src\/version\.js export-subst$/m);
});

test('staging has its own address, database and files, and never production\'s', () => {
  const toml = readFileSync('wrangler.toml', 'utf8');
  const [prod, staging] = toml.split('[env.staging]');
  assert.ok(staging, 'wrangler.toml has a staging environment');
  // Routes are inherited unless the environment sets its own, so a missing line would point staging at the live address.
  assert.match(staging, /^routes = \[\{ pattern = "orrery-staging\.arok\.ai", custom_domain = true \}\]$/m);
  assert.match(staging, /^database_name = "orrery-staging"$/m);
  assert.match(staging, /^database_id = "REPLACE_WITH_STAGING_D1_DATABASE_ID"$/m);
  assert.match(staging, /^bucket_name = "orrery-staging-files"$/m);
  assert.match(staging, /^BASE_URL = "https:\/\/orrery-staging\.arok\.ai"$/m);
  for (const live of ['"orrery.arok.ai"', '"https://orrery.arok.ai"', 'database_name = "orrery"', 'bucket_name = "orrery-files"', 'REPLACE_WITH_D1_DATABASE_ID']) {
    assert.ok(prod.includes(live), `production has ${live}`);
    assert.ok(!staging.includes(live), `staging does not have ${live}`);
  }
  const deploy = readFileSync('deploy.ps1', 'utf8');
  assert.doesNotMatch(deploy.replace(/^#.*$/gm, ''), /orrery\.arok\.ai|d1 (execute|create) orrery\b/, 'deploy.ps1 takes every name and address from $name, so -Staging cannot touch production');
});

test('the product site on Cloudflare keeps the addresses Google and WordPress.org hold', () => {
  const toml = readFileSync('wrangler.site.toml', 'utf8');
  assert.match(toml, /^html_handling = "none"$/m, 'privacy.html and terms.html are served as named, not redirected to extensionless addresses');
  assert.match(toml, /pattern = "arok\.ai\/orrery\/\*"/);
  assert.doesNotMatch(toml, /pattern = "[^"]*arok\.ai\/(\*|orrery\*)"/, 'only /orrery and what is under it; the rest of arok.ai stays on its own host');
  const deploy = readFileSync('deploy.ps1', 'utf8');
  assert.ok(deploy.includes('/orrery/ /orrery/index.html 200'), 'deploy.ps1 writes the rule that serves the home page at /orrery/');
  for (const f of ['index.html', 'privacy.html', 'terms.html', 'dpa.html', 'roadmap.html', '404.html', 'orrery-wordpress.zip']) assert.ok(readdirSync('site').includes(f), `site/${f} exists`);
});

test('the deploy workflow tests first, deploys production from main only, and never holds a secret value', () => {
  const yml = readFileSync('.github/workflows/deploy.yml', 'utf8');
  assert.ok(yml.indexOf('npm test') > 0 && yml.indexOf('npm test') < yml.indexOf('deploy.ps1 -Staging'), 'tests run before the deploy step');
  assert.match(yml, /if: inputs\.target == 'staging' \|\| github\.ref == 'refs\/heads\/main'/);
  for (const f of readdirSync('.github/workflows')) {
    const text = readFileSync(`.github/workflows/${f}`, 'utf8');
    for (const m of text.matchAll(/^\s*(CLOUDFLARE_\w+|SVN_\w+): (.*)$/gm)) assert.match(m[2], /^\$\{\{ secrets\.\w+ \}\}$/, `${f}: ${m[1]} comes from a repository secret`);
  }
});
