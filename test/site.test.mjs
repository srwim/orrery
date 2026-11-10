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
